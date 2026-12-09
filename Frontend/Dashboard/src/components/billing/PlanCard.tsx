import { useEffect, useState, type FC, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, CalendarClock, Check, RotateCcw, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { PlanEmblem } from "@/components/billing/PlanEmblem";
import {
  TRIAL_DAYS, cancelPlan, formatBillingDate, formatMoney, planById, planStateOf,
  syncShopifyBilling, type SubscriptionSummary,
} from "@/lib/billing";
import { navigateTopOrAppBridge } from "@/lib/shopify/appBridge";
import { queryClient } from "@/lib/queryClient";
import { settingsUi as ui } from "@/lib/settingsStyles";
import { cn } from "@/lib/utils";

/**
 * The plan card.
 *
 * Modelled on the card at the top of ChatGPT's Billing panel, which is the best
 * thing in that screen: it answers *what am I on, what does it cost, when does
 * it change* in one glance, and it shows exactly one primary action. Nothing
 * else competes with it — there is no tier picker here, because choosing a plan
 * is a decision that deserves its own surface with prices and a quote, not a
 * dropdown buried in a settings card.
 *
 * The states are modelled the same way, and the copy matters more than the
 * layout:
 *
 *   active    → "Renews 7 Jan 2027"      · Turn off auto-renewal
 *   cancelled → "Access until 7 Jan 2027" · Resume renewal
 *   past_due  → "Payment failed"          · Try payment again
 *   trialing  → "Trial ends 12 Dec"       · Choose a plan
 *
 * A cancelled plan never says "Cancelled" and stops. It says when access ends,
 * because that is the question the merchant actually has.
 */

type Tone = "neutral" | "brand" | "success" | "warning";

const BADGE: Record<string, { label: string; tone: Tone }> = {
  none: { label: "No plan", tone: "neutral" },
  trialing: { label: "Free trial", tone: "brand" },
  active: { label: "Active", tone: "success" },
  past_due: { label: "Payment failed", tone: "warning" },
  cancelled: { label: "Ends soon", tone: "neutral" },
  expired: { label: "View-only", tone: "warning" },
  refunded: { label: "Refunded", tone: "neutral" },
};

const TONE: Record<Tone, string> = {
  neutral: ui.badgeNeutral,
  brand: ui.badgeBrand,
  success: ui.badgeSuccess,
  warning: ui.badgeWarning,
};

/**
 * A destructive/irreversible action behind an explicit confirm.
 *
 * The skill flags confirmation for destructive actions as High severity, and
 * the important part is not the dialog — it is that the dialog states the
 * consequence in dates, so nobody clicks through it blind.
 */
function ConfirmAction({
  label, title, body, confirmLabel, onConfirm, busy, variant = "ghost",
}: {
  label: ReactNode;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  onConfirm: () => Promise<void>;
  busy: boolean;
  variant?: "ghost" | "danger";
}) {
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={busy}
        className={variant === "danger" ? ui.dangerGhostButton : ui.ghostButton}
      >
        {label}
      </button>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            aria-label="Close"
            onClick={() => setOpen(false)}
            className="absolute inset-0 cursor-default bg-black/40 backdrop-blur-[2px]"
          />
          <div role="dialog" aria-modal="true" aria-labelledby="confirm-title" className={cn(ui.dialog, "relative p-5 sm:p-6")}>
            <h2 id="confirm-title" className="text-[16px] font-semibold tracking-[-0.01em] text-ink">{title}</h2>
            <div className="mt-2 text-[13.5px] leading-6 text-ink-muted">{body}</div>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setOpen(false)} className={ui.secondaryButton} autoFocus>
                Keep my plan
              </button>
              <button
                type="button"
                disabled={working}
                onClick={async () => {
                  setWorking(true);
                  try {
                    await onConfirm();
                    setOpen(false);
                  } finally {
                    setWorking(false);
                  }
                }}
                className={cn(ui.primaryButton, "bg-danger hover:bg-danger/90")}
              >
                {working ? "Working…" : confirmLabel}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

export interface PlanCardProps {
  sub: SubscriptionSummary | null;
  loading: boolean;
  failed: boolean;
  onReload: () => Promise<void>;
  onRetryLoad: () => void;
}

/**
 * Heading level: the plan card is the page's primary content, so its title is an
 * `h2` under the page `h1`, and the regions that follow (`BillingSection`) use
 * `h2` as well. Nothing here hard-codes `h1` — a page that embeds this under a
 * differently-levelled heading should not end up with two top-level headings.
 */
export const PlanCard: FC<PlanCardProps> = ({ sub, loading, failed, onReload, onRetryLoad }) => {
  const [busy, setBusy] = useState(false);

  if (loading && !sub) {
    return (
      <section className="overflow-hidden rounded-2xl border border-line bg-panel" aria-busy="true" aria-label="Loading your plan">
        <div className="flex items-center gap-4 p-6">
          <span className="h-11 w-11 animate-pulse rounded-xl bg-skeleton" />
          <span className="flex-1 space-y-2">
            <span className="block h-4 w-40 animate-pulse rounded bg-skeleton" />
            <span className="block h-3 w-56 animate-pulse rounded bg-skeleton" />
          </span>
        </div>
      </section>
    );
  }

  if (failed && !sub) {
    return (
      <section className="overflow-hidden rounded-2xl border border-line bg-panel">
        <div className="flex flex-col gap-3 p-6 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[13.5px] text-ink">We couldn&rsquo;t load your plan.</p>
          <button type="button" onClick={onRetryLoad} className={ui.secondaryButton}>Try again</button>
        </div>
      </section>
    );
  }

  const state = planStateOf(sub);
  const plan = planById(sub?.plan);
  const badge = BADGE[state] ?? BADGE.none;
  const renewal = formatBillingDate(sub?.current_period_end);
  const trialEnds = formatBillingDate(sub?.trial_ends_at);
  const cycle = sub?.billing_cycle === "annual" ? "yearly" : "monthly";
  const price = plan?.price ? plan.price[cycle] : null;

  /** The single sentence that answers "what happens next?". */
  const headline = (() => {
    switch (state) {
      case "none": return `No plan yet — start a ${TRIAL_DAYS}-day free trial through Shopify App Billing.`;
      case "trialing": return trialEnds ? `Your free trial ends ${trialEnds}. Pick a plan when you are ready — nothing is charged until then.` : "Your free trial is running — nothing is charged until you approve a plan.";
      case "active": return renewal ? `Renews ${renewal}.` : "Your plan is active.";
      case "cancelled": return renewal ? `You keep everything until ${renewal}, then it stops. Nothing is charged again.` : "Auto-renewal is off. Nothing is charged again.";
      case "past_due": return "Your last payment didn't go through. Everything is still here — retry the card and it clears.";
      case "expired": return "View-only. Everything you've made is still here — choose a plan to start new work.";
      case "refunded": return "Your last charge was refunded. View-only until you choose a plan again.";
      default: return "Your plan is active.";
    }
  })();

  const syncSubscription = async () => {
    setBusy(true);
    try {
      const result = await syncShopifyBilling();
      if (result.active) {
        toast.success("Subscription synced from Shopify. You're all set.");
      } else {
        toast.error("Your Shopify subscription is not active yet. Manage your payment method in Shopify Admin.");
      }
      void queryClient.invalidateQueries({ queryKey: ["subscription-state"] });
      await onReload();
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : "Could not check Shopify billing status.");
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    setBusy(true);
    try {
      const result = await cancelPlan();
      if (result.needsAttention) {
        toast.error("Turned off here, but we couldn't confirm it with Shopify. Check Shopify Admin or email hello@getrevluma.com.");
      } else {
        toast.success(result.periodEnd ? `Auto-renewal is off. You keep access until ${formatBillingDate(result.periodEnd)}.` : "Auto-renewal is off.");
      }
      void queryClient.invalidateQueries({ queryKey: ["subscription-state"] });
      await onReload();
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : "We couldn't cancel. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-labelledby="plan-card-title"
      data-testid="plan-card"
      className="overflow-hidden rounded-2xl border border-line bg-panel shadow-[0_1px_2px_rgba(16,24,40,0.04)]"
    >
      {/* A state stripe rather than a full colour card: colour as a signal, not a
          surface, so the text keeps its contrast in both themes. */}
      <div
        aria-hidden="true"
        className={cn("h-1 w-full", {
          "bg-brand-strong": state === "active" || state === "trialing",
          "bg-warning": state === "past_due" || state === "expired",
          "bg-line-strong": state === "none" || state === "cancelled" || state === "refunded",
        })}
      />

      <div className="flex flex-col gap-5 p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-start gap-3.5">
            <PlanEmblem tier={plan?.tier ?? 1} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="plan-card-title" className="text-[17px] font-semibold tracking-[-0.01em] text-ink">
                  {plan
                    ? `${plan.name} plan`
                    : state === "trialing"
                      ? `${TRIAL_DAYS}-day free trial`
                      : state === "expired"
                        ? `${TRIAL_DAYS}-day free trial ended`
                        : "No plan yet"}
                </h2>
                <span className={TONE[badge.tone]}>{badge.label}</span>
              </div>
              {price !== null ? (
                <p className="mt-1 text-[13.5px] text-ink-soft">
                  <span className="font-semibold tabular-nums text-ink">{formatMoney(price * 100)}</span>
                  <span className="text-ink-muted">/month</span>
                  {cycle === "yearly" ? <span className="text-ink-muted"> · billed yearly</span> : null}
                </p>
              ) : state === "none" || state === "trialing" || state === "expired" ? (
                <p className="mt-1 text-[13.5px] text-ink-muted">Plans from $19/month via Shopify Billing</p>
              ) : null}
            </div>
          </div>

          {/* Exactly one primary action, chosen by state. */}
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {state === "none" || state === "trialing" || state === "expired" || state === "refunded" ? (
              <Link to="/dashboard/settings/subscription" className={ui.primaryButton}>
                {state === "trialing" ? "Choose a plan" : "See plans"}
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            ) : null}

            {state === "active" ? (
              <>
                <Link to="/dashboard/settings/subscription" className={ui.secondaryButton}>Change plan</Link>
                <ConfirmAction
                  label="Turn off auto-renewal"
                  busy={busy}
                  title="Turn off auto-renewal?"
                  body={renewal
                    ? <>Your plan keeps working until <strong className="font-semibold text-ink">{renewal}</strong>. Nothing is charged after that, and you can turn it back on any time before then.</>
                    : <>Your plan keeps working until the end of the period you paid for. Nothing is charged after that.</>}
                  confirmLabel="Turn off auto-renewal"
                  onConfirm={cancel}
                />
              </>
            ) : null}

            {state === "cancelled" ? (
              <>
                <Link to="/dashboard/settings/subscription" className={ui.primaryButton}>
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  Resume renewal
                </Link>
              </>
            ) : null}

            {state === "past_due" ? (
              <>
                {sub?.manage_url ? (
                  <button type="button" onClick={() => navigateTopOrAppBridge(sub.manage_url!)} className={ui.primaryButton}>
                    Manage in Shopify
                  </button>
                ) : (
                  <Link to="/dashboard/settings/subscription" className={ui.primaryButton}>Choose a plan</Link>
                )}
                <button type="button" onClick={() => void syncSubscription()} disabled={busy} className={ui.secondaryButton}>
                  {busy ? "Checking…" : "Refresh status"}
                </button>
              </>
            ) : null}
          </div>
        </div>

        <p className="max-w-2xl text-[13.5px] leading-6 text-ink-muted">{headline}</p>

        {/* The facts that matter, in the order a merchant asks them. */}
        {state !== "none" && (plan || state === "trialing") ? (
          <dl className="grid grid-cols-1 gap-x-6 gap-y-3 border-t border-line pt-4 sm:grid-cols-3">
            <div className="min-w-0">
              <dt className="flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-[0.05em] text-ink-muted">
                <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                {state === "cancelled" ? "Access ends" : state === "trialing" ? "Trial ends" : "Next payment"}
              </dt>
              <dd className="mt-1 text-[13.5px] font-medium text-ink">
                {state === "trialing" ? (trialEnds ?? "—") : (renewal ?? "—")}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[11.5px] font-semibold uppercase tracking-[0.05em] text-ink-muted">Billing</dt>
              <dd className="mt-1 text-[13.5px] font-medium text-ink">
                {plan ? (
                  <>
                    {cycle === "yearly" ? "Yearly" : "Monthly"}
                    {price !== null ? <span className="text-ink-muted"> · {formatMoney(price * 100)}/mo</span> : null}
                  </>
                ) : (
                  <span className="text-ink-muted">No plan selected yet</span>
                )}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-[0.05em] text-ink-muted">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Renewal
              </dt>
              <dd className="mt-1 flex items-center gap-1.5 text-[13.5px] font-medium text-ink">
                {state === "active" ? (
                  <><Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />Automatic</>
                ) : state === "trialing" ? (
                  <span className="text-ink-muted">Starts after Shopify approval</span>
                ) : state === "past_due" ? (
                  <span className="text-warning">Paused until paid</span>
                ) : (
                  <span className="text-ink-muted">Off</span>
                )}
              </dd>
            </div>
          </dl>
        ) : null}
      </div>
    </section>
  );
};
