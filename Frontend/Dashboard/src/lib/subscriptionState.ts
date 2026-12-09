/**
 * What the workspace is allowed to do right now, from the browser's side.
 *
 * The server is the authority, and `GET /billing/subscription` already returns a
 * *computed* status plus `read_only`, `days_remaining` and `reason`. This module
 * exists so the dashboard can say so before a merchant discovers it by hitting a
 * wall mid-investigation.
 *
 * The rule this module was rewritten around: **the date decides, not the stored
 * status.** `subscriptions.status` is only ever written by a webhook or a human
 * click, and nothing in the system flips a row to `expired` when a trial lapses.
 * So a row can sit at `status: 'trialing'` for a year with a `trial_ends_at` in
 * the past. Trusting that string made the banner invisible for every expired
 * account in production — the exact bug this module exists to prevent. The
 * browser already receives the date, so it derives the state itself and treats
 * the stored status as authoritative only where a human or a payment wrote it
 * (`active`, `cancelled`).
 *
 * The distinction that matters: an expired workspace is read-only, not locked.
 * Everything already generated stays visible. The banner's job is to make that
 * trade explicit — "here is what you have, here is what it costs to keep
 * building" — rather than to nag.
 *
 * Note this deliberately does NOT re-export `TRIAL_DAYS`; `@/lib/billing`
 * already owns it, and two constants that must agree are one constant too many.
 * If the server sends no `trial_ends_at` there is no trial to count down: an
 * absent date is "unknown", never "expired", because flashing a paywall at a
 * merchant whose state has not loaded costs more than a missed reminder.
 */

export type SubscriptionStatus = "active" | "trialing" | "past_due" | "expired" | "cancelled" | "refunded";

/**
 * Why the workspace is read-only, when the status alone does not say enough.
 *
 * `expired` covers three different stories — a trial that ran out, a renewal
 * that never landed, and a failed card whose grace window ran out — and the
 * merchant needs to be told which one. A merchant whose card bounced should see
 * "update your payment method", not "choose a plan".
 */
export type SubscriptionReason =
  | "trial_ended"
  | "period_ended"
  | "past_due_grace_exhausted"
  | "cancelled"
  | "refunded";

export interface SubscriptionSnapshot {
  status: SubscriptionStatus;
  read_only: boolean;
  days_remaining: number | null;
  trial_ends_at: string | null;
  plan: string | null;
  reason: SubscriptionReason | null;
}

/** The 402 body the backend's subscription gate returns. */
export interface SubscriptionBlockBody {
  code: "SUBSCRIPTION_EXPIRED" | "SUBSCRIPTION_CANCELLED" | "SUBSCRIPTION_REFUNDED";
  error: string;
  data?: {
    state: SubscriptionStatus;
    read_only: boolean;
    days_remaining: number;
    trial_ends_at: string | null;
    reason?: SubscriptionReason | null;
  };
}

/** The raw payload from `GET /billing/subscription`. Every field is optional: it may be a cached older build. */
export interface RawSubscription {
  status?: string | null;
  read_only?: boolean;
  days_remaining?: number | null;
  trial_ends_at?: string | null;
  current_period_end?: string | null;
  cancelled_at?: string | null;
  created_at?: string | null;
  plan?: string | null;
  reason?: string | null;
}

/**
 * How urgent the banner should be.
 *
 * `quiet` exists on purpose: a merchant two days into a seven-day trial does not
 * need a warning, and showing one trains them to ignore the banner before it
 * ever matters.
 */
export type BannerTone = "none" | "quiet" | "warning" | "blocked";

/** Below this many days, a trialling workspace gets a visible reminder. */
export const REMINDER_THRESHOLD_DAYS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Legacy spellings the API still emits: `startTrial` answers `in_trial`, older rows say `canceled`. */
const STATUS_ALIASES: Record<string, SubscriptionStatus> = {
  in_trial: "trialing",
  canceled: "cancelled",
};

const KNOWN: ReadonlySet<string> = new Set(["active", "trialing", "past_due", "expired", "cancelled", "refunded"]);

function toDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const REASONS: ReadonlySet<string> = new Set([
  "trial_ended",
  "period_ended",
  "past_due_grace_exhausted",
  "cancelled",
  "refunded",
]);

function toReason(value: string | null | undefined): SubscriptionReason | null {
  return value && REASONS.has(value) ? (value as SubscriptionReason) : null;
}

/**
 * Normalise whatever the server sent into a snapshot.
 *
 * @param now injectable clock; the state is a function of wall time, so tests
 *            must never depend on the day they happen to run.
 */
export function snapshotFromSubscription(raw: RawSubscription | null | undefined, now: Date = new Date()): SubscriptionSnapshot | null {
  if (!raw) return null;

  const stored = String(raw.status ?? "").toLowerCase();
  const status: SubscriptionStatus | null = STATUS_ALIASES[stored] ?? (KNOWN.has(stored) ? (stored as SubscriptionStatus) : null);

  const trialEndsAt = raw.trial_ends_at ?? null;
  const trialEnd = toDate(trialEndsAt);
  const periodEnd = toDate(raw.current_period_end);
  const plan = raw.plan ?? null;

  // An unrecognised status with no date to reason from is genuinely unknown.
  // Rendering nothing beats asserting either "you owe money" or "you're fine".
  if (!status && !trialEnd) return null;

  const base = { days_remaining: null as number | null, trial_ends_at: trialEndsAt, plan };

  // A human or a webhook wrote this, and time does not contradict it.
  if (status === "cancelled") {
    return { ...base, status: "cancelled", read_only: true, days_remaining: 0, reason: "cancelled" };
  }

  // A refunded charge bought nothing, so it is read-only. Kept distinct from a
  // lapsed trial: "your money came back" and "your trial ran out" need
  // different sentences and different next steps.
  if (status === "refunded") {
    return { ...base, status: "refunded", read_only: true, days_remaining: 0, reason: "refunded" };
  }

  // A paid subscription. Honoured until its period end passes without a
  // renewal landing, which is the same rule the server applies.
  if (status === "active") {
    if (raw.read_only === true) {
      // The server knows something the fields here do not (a failed renewal it
      // has already judged). Never overrule it into "you're fine".
      return { ...base, status: "expired", read_only: true, days_remaining: 0, reason: toReason(raw.reason) ?? "period_ended" };
    }
    if (periodEnd && periodEnd.getTime() <= now.getTime()) {
      return { ...base, status: "expired", read_only: true, days_remaining: 0, reason: "period_ended" };
    }
    return { ...base, status: "active", read_only: false, days_remaining: null, reason: null };
  }

  // A failed renewal. Its grace window is anchored server-side to
  // `subscriptions.updated_at`, which the browser never receives, so this is
  // the one state the client cannot compute — it reads the server's verdict.
  if (status === "past_due") {
    const served = typeof raw.days_remaining === "number" ? raw.days_remaining : null;
    const exhausted = raw.read_only === true || (served !== null && served <= 0);
    if (exhausted) {
      return { ...base, status: "expired", read_only: true, days_remaining: 0, reason: "past_due_grace_exhausted" };
    }
    return { ...base, status: "past_due", read_only: false, days_remaining: served, reason: null };
  }

  // The trial, and the case the banner was invisible for: the row still says
  // `trialing`, the date says otherwise.
  if (trialEnd) {
    const remainingMs = trialEnd.getTime() - now.getTime();
    if (remainingMs <= 0 || raw.read_only === true) {
      return { ...base, status: "expired", read_only: true, days_remaining: 0, reason: toReason(raw.reason) ?? "trial_ended" };
    }
    return { ...base, status: "trialing", read_only: false, days_remaining: Math.ceil(remainingMs / DAY_MS), reason: null };
  }

  // No date to compute from. A recognisable status is the only evidence left.
  if (status === "expired") {
    return { ...base, status: "expired", read_only: true, days_remaining: 0, reason: toReason(raw.reason) ?? "trial_ended" };
  }
  if (status === "trialing") {
    return { ...base, status: "trialing", read_only: false, reason: null };
  }

  return null;
}

export function bannerToneFor(snapshot: SubscriptionSnapshot | null | undefined): BannerTone {
  if (!snapshot) return "none";
  if (snapshot.read_only) return "blocked";
  // A failed payment is urgent the moment it happens, even though the workspace
  // still works: the merchant has a few days to fix a card before losing
  // access, and nobody reads an email about it.
  if (snapshot.status === "past_due") return "warning";
  if (snapshot.status !== "trialing") return "none";
  const days = snapshot.days_remaining;
  if (days == null) return "none";
  if (days <= 0) return "blocked";
  return days <= REMINDER_THRESHOLD_DAYS ? "warning" : "quiet";
}

/**
 * The banner's sentence, in one place so tests can pin the wording and the
 * component cannot drift from it.
 *
 * Every variant names what still works. "Your trial ended" alone reads as a
 * lockout, and a merchant who believes they have lost access does not open the
 * billing page — they leave.
 */
export function bannerCopy(snapshot: SubscriptionSnapshot): {
  title: string;
  detail: string;
  action: string | null;
} {
  switch (snapshot.status) {
    case "trialing": {
      const days = snapshot.days_remaining ?? 0;
      const plural = days === 1 ? "day" : "days";
      return {
        title: `${days} ${plural} left in your trial`,
        detail: "Everything works until then. Pick a plan when you are ready — nothing is charged automatically.",
        action: "Choose a plan",
      };
    }
    case "past_due": {
      const days = snapshot.days_remaining ?? 0;
      const plural = days === 1 ? "day" : "days";
      return {
        title: "We could not charge your card",
        detail:
          days > 0
            ? `Everything still works for ${days} ${plural}. Update your payment method to keep your workspace active.`
            : "Everything still works while we retry the charge. Update your payment method to keep your workspace active.",
        action: "Update payment",
      };
    }
    case "cancelled":
      return {
        title: "Your subscription is cancelled",
        detail: "You can still see everything in your workspace. Starting new investigations needs an active plan.",
        action: "Reactivate",
      };
    case "refunded":
      return {
        title: "This charge was refunded",
        detail:
          "Your access is view-only because the last payment was returned. Everything you have made is still here — choose a plan to start new work again.",
        action: "Choose a plan",
      };
    case "expired": {
      // Three different stories end in `expired`. Naming the right one is the
      // difference between a merchant fixing their card and a merchant leaving.
      if (snapshot.reason === "past_due_grace_exhausted") {
        return {
          title: "We could not charge your card",
          detail:
            "Your workspace is view-only until the payment goes through. Everything you have made is still here — update your payment method to start working again.",
          action: "Update payment",
        };
      }
      if (snapshot.reason === "period_ended") {
        return {
          title: "Your subscription needs renewing",
          detail:
            "We have not received your renewal payment yet. Your findings and history are still here and always will be — renew to keep starting new work.",
          action: "Renew plan",
        };
      }
      return {
        title: "Your trial has ended",
        detail:
          "Your findings, stores and history are all still here and always will be. Starting new investigations needs a plan.",
        action: "Choose a plan",
      };
    }
    case "active":
    default:
      return { title: "", detail: "", action: null };
  }
}

/**
 * Read a 402 into a snapshot, so one blocked request can update the same UI
 * state a successful `/billing/subscription` would have.
 *
 * Returns null for every other status. A 402 is the only response that means
 * "pay"; treating a 500 or a 403 as a billing problem would send merchants to a
 * checkout page to fix an outage.
 */
export function snapshotFromBlock(status: number, body: unknown): SubscriptionSnapshot | null {
  if (status !== 402) return null;
  const parsed = body as Partial<SubscriptionBlockBody> | null;
  const data = parsed?.data;
  const reason = toReason(data?.reason ?? null);
  const state: SubscriptionStatus =
    data?.state
    ?? (parsed?.code === "SUBSCRIPTION_CANCELLED" ? "cancelled"
      : parsed?.code === "SUBSCRIPTION_REFUNDED" ? "refunded"
        : "expired");
  return {
    status: state,
    read_only: true,
    days_remaining: data?.days_remaining ?? 0,
    trial_ends_at: data?.trial_ends_at ?? null,
    plan: null,
    // A 402 is the server saying "not writable"; if it also names a reason,
    // keep it so the banner explains the right failure.
    reason: reason ?? (state === "cancelled" ? "cancelled" : state === "refunded" ? "refunded" : null),
  };
}
