/**
 * What the workspace is allowed to do right now, from the browser's side.
 *
 * The server is the authority. `GET /billing/subscription` (which is
 * `subscriptionController.getCurrent`) now returns a *computed* `status`, plus
 * `read_only` and `days_remaining`, and gated endpoints answer 402 when the
 * trial is over. This module exists so the dashboard can say so before a
 * merchant discovers it by hitting a wall mid-investigation.
 *
 * The distinction that matters: an expired workspace is read-only, not locked.
 * Everything already generated stays visible. The banner's job is to make that
 * trade explicit — "here is what you have, here is what it costs to keep
 * building" — rather than to nag.
 *
 * Note this deliberately does NOT re-export `TRIAL_DAYS`; `@/lib/billing`
 * already owns it, and two constants that must agree are one constant too many.
 */

export type SubscriptionStatus = "active" | "trialing" | "past_due" | "expired" | "cancelled";

export interface SubscriptionSnapshot {
  status: SubscriptionStatus;
  read_only: boolean;
  days_remaining: number | null;
  trial_ends_at: string | null;
  plan: string | null;
}

/** The 402 body the backend's subscription gate returns. */
export interface SubscriptionBlockBody {
  code: "SUBSCRIPTION_EXPIRED" | "SUBSCRIPTION_CANCELLED";
  error: string;
  data?: {
    state: SubscriptionStatus;
    read_only: boolean;
    days_remaining: number;
    trial_ends_at: string | null;
  };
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

/**
 * Normalise whatever the server sent into a snapshot.
 *
 * Older server builds answered `status: 'active'` for a workspace with no
 * subscription row; that is exactly the bug the backend fix removed. If an old
 * response is still in a cached tab, treat a missing `read_only` as "unknown,
 * do not render anything" rather than asserting the merchant is paid up.
 */
export function snapshotFromSubscription(raw: {
  status?: string | null;
  read_only?: boolean;
  days_remaining?: number | null;
  trial_ends_at?: string | null;
  plan?: string | null;
} | null | undefined): SubscriptionSnapshot | null {
  if (!raw) return null;
  const status = String(raw.status ?? "").toLowerCase();
  const known = new Set(["active", "trialing", "past_due", "expired", "cancelled"]);
  if (!known.has(status)) {
    return null;
  }
  const readOnly = typeof raw.read_only === "boolean" ? raw.read_only : status === "expired" || status === "cancelled";
  return {
    status: status as SubscriptionStatus,
    read_only: readOnly,
    days_remaining: typeof raw.days_remaining === "number" ? raw.days_remaining : null,
    trial_ends_at: raw.trial_ends_at ?? null,
    plan: raw.plan ?? null,
  };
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
        detail: `Everything still works for ${days} ${plural}. Update your payment method to keep your workspace active.`,
        action: "Update payment",
      };
    }
    case "cancelled":
      return {
        title: "Your subscription is cancelled",
        detail: "You can still see everything in your workspace. Starting new investigations needs an active plan.",
        action: "Reactivate",
      };
    case "expired":
      return {
        title: "Your trial has ended",
        detail:
          "Your findings, stores and history are all still here and always will be. Starting new investigations needs a plan.",
        action: "Choose a plan",
      };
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
  const state: SubscriptionStatus =
    data?.state ?? (parsed?.code === "SUBSCRIPTION_CANCELLED" ? "cancelled" : "expired");
  return {
    status: state,
    read_only: true,
    days_remaining: data?.days_remaining ?? 0,
    trial_ends_at: data?.trial_ends_at ?? null,
    plan: null,
  };
}
