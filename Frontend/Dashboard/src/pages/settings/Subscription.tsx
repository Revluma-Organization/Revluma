import { useCallback, useEffect, useState, type FC } from "react";
import { useNavigate } from "react-router-dom";
import { AlertCircle, ArrowRight, Check, Loader2, LockKeyhole, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { BillingPageHeader, brandSurface, panelClass } from "@/components/billing/BillingPageHeader";
import { PlanEmblem } from "@/components/billing/PlanEmblem";
import { PlanChangeConfirm } from "@/components/billing/PlanChangeConfirm";
import { useLocation } from "react-router-dom";
import { PaymentBrandLogo } from "@/components/billing/PaymentBrandLogo";
import {
  ENTERPRISE_CONTACT_HREF, PLAN_CATALOG, TRIAL_DAYS, YEARLY_SAVING_LABEL, fetchSubscription, formatBillingDate,
  changePlan, fetchCardUpdateLink, formatMoney, fromBackendCycle, planById, planCta,
  cancelPlan, planStateOf, PlanChangePaymentRequired, retryFailedPayment, startTrial, toBackendCycle,
  type BillingCycle, type PlanCta as Cta, type PlanDefinition, type PlanState, type SubscriptionSummary,
} from "@/lib/billing";
import { queryClient } from "@/lib/queryClient";
import { settingsUi as ui } from "@/lib/settingsStyles";
import { cn } from "@/lib/utils";

/**
 * Plan: the public pricing page, inside the product. Same plans, prices and
 * Monthly / Yearly switch as the landing page (Premium raised as the
 * recommended card, Enterprise through sales), plus where the workspace
 * stands today and the one action that makes sense for each plan.
 */

function CycleSwitch({ cycle, onChange }: { cycle: BillingCycle; onChange: (cycle: BillingCycle) => void }) {
  return (
    <div role="radiogroup" aria-label="Billing period" className="relative inline-grid grid-cols-2 rounded-full border border-line bg-wash p-1">
      <span
        aria-hidden="true"
        className={cn(
          "absolute inset-y-1 left-1 w-[calc(50%-4px)] rounded-full bg-[linear-gradient(180deg,#2B13CF,#1F06AC)] shadow-[0_6px_16px_-6px_rgba(31,6,172,0.55)] transition-transform duration-300 [transition-timing-function:cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none",
          cycle === "yearly" && "translate-x-full",
        )}
      />
      {(["monthly", "yearly"] as const).map((option) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={cycle === option}
          onClick={() => onChange(option)}
          className={cn(
            ui.focusRing,
            "relative z-10 inline-flex h-9 cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[13px] font-semibold transition-colors duration-200",
            cycle === option ? "text-white" : "text-ink-soft hover:text-ink",
          )}
        >
          {option === "monthly" ? "Monthly" : "Yearly"}
          {option === "yearly" ? (
            <span className={cn(
              "rounded-full px-1.5 py-px text-[10.5px] font-bold uppercase tracking-[0.04em] transition-colors",
              cycle === "yearly" ? "bg-white/20 text-white" : "bg-success-soft text-success",
            )}>
              {YEARLY_SAVING_LABEL}
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

function statusLine(state: PlanState, sub: SubscriptionSummary | null): string | null {
  if (!sub) return null;
  const renews = formatBillingDate(sub.current_period_end);
  const trialEnds = formatBillingDate(sub.trial_ends_at);
  switch (state) {
    case "trialing": return trialEnds ? `Free trial ends ${trialEnds}. Subscribe any time to keep going.` : "Free trial in progress.";
    case "active": return renews ? `Renews ${renews}.` : "Active.";
    case "past_due": return "Your last payment did not go through. Subscribe again to keep access.";
    case "cancelled": return renews ? `Cancelled. Access continues until ${renews}.` : "Cancelled.";
    case "expired": return "Read-only. Everything you have made is still here — choose a plan to start new work.";
    case "refunded": return "Your last payment was refunded. Read-only until you choose a plan again.";
    default: return null;
  }
}

const STATE_BADGE: Record<Exclude<PlanState, "none">, { label: string; className: string }> = {
  trialing: { label: "Free trial", className: ui.badgeBrand },
  active: { label: "Active", className: ui.badgeSuccess },
  past_due: { label: "Payment due", className: ui.badgeWarning },
  expired: { label: "Read-only", className: ui.badgeWarning },
  cancelled: { label: "Cancelled", className: ui.badgeNeutral },
  refunded: { label: "Refunded", className: ui.badgeNeutral },
};

/**
 * Recovery for a failed payment, where the merchant actually is.
 *
 * Three ways out, in the order they are likely to work: retry the card that
 * failed (Paystack never retries on its own — it waits a month), replace the card
 * on Paystack's hosted page, or subscribe afresh through checkout. Showing only
 * "payment due" and leaving them to guess is how a temporary decline becomes a
 * churned customer.
 */
function PastDueActions({ onSettled }: { onSettled: () => Promise<void> | void }) {
  const [busy, setBusy] = useState<"retry" | "card" | "support" | null>(null);

  const retry = async () => {
    setBusy("retry");
    try {
      const result = await retryFailedPayment();
      if (result.authorizationUrl) {
        window.location.assign(result.authorizationUrl);
        return;
      }
      toast.success("Payment received. Your workspace is active again.");
      await queryClient.invalidateQueries({ queryKey: ["subscription-state"] });
      await onSettled();
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : "The payment was declined again. Try another card.");
    } finally {
      setBusy(null);
    }
  };

  const changeCard = async () => {
    setBusy("card");
    try {
      const url = await fetchCardUpdateLink();
      if (url) {
        window.location.assign(url);
        return;
      }
      // No hosted page to go to: the merchant still needs a route, and the
      // billing page cannot take a new card while a plan is active.
      toast.error("We couldn't open the card form. Email support@getrevluma.com and we'll sort it out.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mt-1 flex flex-wrap items-center gap-2">
      <button type="button" onClick={() => void retry()} disabled={busy !== null} className={cn(ui.focusRing, "inline-flex h-7 items-center rounded-md bg-brand-strong px-2.5 text-[12px] font-semibold text-white disabled:opacity-60")}>
        {busy === "retry" ? "Trying…" : "Try payment again"}
      </button>
      <button type="button" onClick={() => void changeCard()} disabled={busy !== null} className={cn(ui.focusRing, "inline-flex h-7 items-center rounded-md border border-line-strong px-2.5 text-[12px] font-semibold text-ink disabled:opacity-60")}>
        {busy === "card" ? "Opening…" : "Update card"}
      </button>
    </div>
  );
}

/**
 * Turn off auto-renewal.
 *
 * Deliberately understated and behind a confirm: cancelling is not a mistake to
 * make easy, and the merchant is told exactly what happens and when access ends,
 * because "cancel" that silently stops billing today would be a lie about what
 * they paid for.
 */
function CancelLink({ onSettled }: { onSettled: () => Promise<void> | void }) {
  const [busy, setBusy] = useState(false);

  const cancel = async () => {
    const confirmed = window.confirm(
      "Turn off auto-renewal? Your plan keeps working until the end of the period you have paid for, and nothing is charged again after that.",
    );
    if (!confirmed) return;
    setBusy(true);
    try {
      const result = await cancelPlan();
      if (result.needsAttention) {
        // The local record says cancelled but the card may still be chargeable.
        toast.error("Cancelled here, but we could not confirm with the payment provider. Email support@getrevluma.com so we can check it.");
      } else {
        toast.success("Auto-renewal is off. You keep access until the end of your paid period.");
      }
      void queryClient.invalidateQueries({ queryKey: ["subscription-state"] });
      await onSettled();
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : "We couldn't cancel. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-1">
      <button type="button" onClick={() => void cancel()} disabled={busy} className={cn(ui.focusRing, "inline-flex h-7 items-center rounded-md border border-line-strong px-2.5 text-[12px] font-semibold text-ink-muted hover:text-ink disabled:opacity-60")}>
        {busy ? "Cancelling…" : "Turn off auto-renewal"}
      </button>
    </div>
  );
}

function CurrentPlanBar({ sub, loading, error, onRetry }: { sub: SubscriptionSummary | null; loading: boolean; error: boolean; onRetry: (() => void) | ((...args: never[]) => void) }) {
  if (loading) {
    return <div className={cn(panelClass, "h-[72px] animate-pulse bg-skeleton/40")} aria-busy="true" aria-label="Loading your plan" />;
  }
  if (error) {
    return (
      <div role="alert" className={cn(panelClass, "flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between")}>
        <p className="flex items-center gap-2 text-[13.5px] text-ink"><AlertCircle className="h-4 w-4 text-danger" aria-hidden="true" />We couldn't load your current plan.</p>
        <button type="button" onClick={onRetry} className={ui.secondaryButton}><RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />Try again</button>
      </div>
    );
  }
  const state = planStateOf(sub);
  const plan = planById(sub?.plan);
  if (state === "none" || !plan) {
    return (
      <div className={cn(panelClass, "flex items-center gap-4 px-5 py-4")} data-testid="current-plan">
        <PlanEmblem tier={1} />
        <div className="min-w-0">
          <p className="text-[14px] font-semibold text-ink">No plan yet</p>
          <p className="text-[13px] text-ink-muted">Try Starter or Premium free for {TRIAL_DAYS} days. No card needed to start.</p>
        </div>
      </div>
    );
  }
  const badge = STATE_BADGE[state];
  return (
    <div className={cn(panelClass, "flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between")} data-testid="current-plan">
      <div className="flex min-w-0 items-center gap-4">
        <PlanEmblem tier={plan.tier} />
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-[14px] font-semibold text-ink">
            {plan.name} plan
            <span className="text-[12.5px] font-medium text-ink-muted">· {fromBackendCycle(sub?.billing_cycle) === "yearly" ? "Billed yearly" : "Billed monthly"}</span>
            <span className={badge.className}>{badge.label}</span>
          </p>
          <p className="text-[13px] text-ink-muted">{statusLine(state, sub)}</p>
          {state === "past_due" ? <PastDueActions onSettled={() => onRetry()} /> : null}
          {state === "active" ? <CancelLink onSettled={() => onRetry()} /> : null}
        </div>
      </div>
    </div>
  );
}

function PlanPrice({ plan, cycle, featured }: { plan: PlanDefinition; cycle: BillingCycle; featured: boolean }) {
  if (!plan.price) {
    return (
      <div>
        <p className={cn("font-display text-[30px] font-semibold leading-[38px] tracking-[-0.03em]", featured ? "text-white" : "text-ink")}>Custom</p>
        <p className={cn("mt-1 text-[12.5px]", featured ? "text-white/75" : "text-ink-muted")}>Tailored to your business</p>
      </div>
    );
  }
  const perMonth = plan.price[cycle];
  return (
    <div>
      <p className="flex items-baseline gap-1">
        <span key={`${plan.id}-${cycle}`} className={cn("font-display text-[38px] font-semibold leading-[38px] tracking-[-0.04em] tabular-nums animate-in fade-in-0 duration-300", featured ? "text-white" : "text-ink")}>
          ${perMonth}
        </span>
        <span className={cn("text-[13px] font-medium", featured ? "text-white/75" : "text-ink-muted")}>/month</span>
      </p>
      <p className={cn("mt-1 text-[12.5px]", featured ? "text-white/75" : "text-ink-muted")}>
        {cycle === "yearly" ? `Billed yearly · $${perMonth * 12}/year` : "Billed monthly"}
      </p>
    </div>
  );
}

interface PlanCardProps {
  plan: PlanDefinition;
  cycle: BillingCycle;
  cta: Cta;
  busy: boolean;
  onAction: (plan: PlanDefinition, cta: Cta) => void;
}

function PlanCard({ plan, cycle, cta, busy, onAction }: PlanCardProps) {
  const featured = Boolean(plan.recommended);
  const isCurrent = cta.kind === "current";
  const quiet = plan.id === "enterprise" || (cta.kind === "checkout" && cta.quiet);
  const buttonClass = cn(
    ui.focusRing,
    "inline-flex h-10 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[10px] px-4 text-[13.5px] font-semibold transition-[background-color,border-color,color,filter,box-shadow] duration-200 disabled:cursor-not-allowed disabled:opacity-60",
    featured
      ? "bg-white text-[#1F06AC] shadow-[0_8px_20px_-8px_rgba(0,0,0,0.35)] hover:bg-white/90 focus-visible:ring-white focus-visible:ring-offset-[#3B22DF]"
      : quiet
        ? "border border-line-strong bg-panel text-ink hover:bg-wash"
        : "bg-brand-strong text-white hover:brightness-110",
    isCurrent && (featured
      ? "bg-white/15 text-white shadow-none ring-1 ring-inset ring-white/30 hover:bg-white/15 disabled:opacity-100"
      : "border border-line-strong bg-wash text-ink-soft hover:bg-wash hover:brightness-100 disabled:opacity-100"),
  );

  return (
    <article
      aria-labelledby={`plan-${plan.id}`}
      data-testid={`plan-card-${plan.id}`}
      className={cn(
        "relative flex min-w-0 flex-col rounded-2xl p-6 transition-shadow duration-200",
        featured
          ? `${brandSurface} text-white shadow-[0_24px_48px_-20px_rgba(31,6,172,0.55)] ring-1 ring-inset ring-white/10 lg:-my-3 lg:py-9`
          : "border border-line bg-panel shadow-[0_1px_2px_rgba(16,24,40,0.04)] hover:shadow-[0_8px_24px_-12px_rgba(16,24,40,0.18)]",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <PlanEmblem tier={plan.tier} tone={featured ? "inverse" : plan.id === "enterprise" ? "ink" : "brand"} />
        {featured ? (
          <span className="rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-bold uppercase tracking-[0.06em] text-white ring-1 ring-inset ring-white/25">Recommended</span>
        ) : null}
        {isCurrent && !featured ? <span className={ui.badgeSuccess}><Check className="h-3 w-3" aria-hidden="true" />Current</span> : null}
      </div>

      <h2 id={`plan-${plan.id}`} className={cn("mt-5 text-[17px] font-semibold tracking-[-0.01em]", featured ? "text-white" : "text-ink")}>{plan.name}</h2>
      <p className={cn("mt-1 min-h-[40px] text-[13px] leading-5", featured ? "text-white/80" : "text-ink-muted")}>{plan.description}</p>

      <div className="mt-5">
        <PlanPrice plan={plan} cycle={cycle} featured={featured} />
      </div>

      <div className="mt-6">
        {cta.kind === "contact" ? (
          <a href={ENTERPRISE_CONTACT_HREF} className={buttonClass}>
            {cta.label}<ArrowRight className="h-4 w-4" aria-hidden="true" />
          </a>
        ) : (
          <button type="button" disabled={isCurrent || busy} onClick={() => onAction(plan, cta)} className={buttonClass} aria-label={isCurrent ? `${plan.name} is your current plan` : `${cta.label}, ${plan.name}`}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {isCurrent ? <Check className="h-4 w-4" aria-hidden="true" /> : null}
            {cta.label}
          </button>
        )}
      </div>

      <div className={cn("mt-6 border-t pt-5", featured ? "border-white/15" : "border-line")}>
        {plan.includes ? <p className={cn("mb-3 text-[12.5px] font-semibold", featured ? "text-white" : "text-ink")}>{plan.includes}</p> : null}
        <ul className="space-y-2.5">
          {plan.features.map((feature) => (
            <li key={feature} className={cn("flex items-start gap-2.5 text-[13px] leading-5", featured ? "text-white/90" : "text-ink-soft")}>
              <span className={cn(
                "mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full",
                featured ? "bg-white/20 text-white" : "bg-brand-soft text-brand-deeper dark:text-brand-bright",
              )} aria-hidden="true">
                <Check className="h-2.5 w-2.5" strokeWidth={3.2} />
              </span>
              {feature}
            </li>
          ))}
        </ul>
      </div>
    </article>
  );
}

export const Subscription: FC = () => {
  const navigate = useNavigate();
  const [sub, setSub] = useState<SubscriptionSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [cycle, setCycle] = useState<BillingCycle>("monthly");
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  const [pending, setPending] = useState<{ plan: PlanDefinition; direction: "upgrade" | "downgrade" | "same" } | null>(null);
  const { pathname } = useLocation();

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const next = await fetchSubscription();
      setSub(next);
      if (next && planStateOf(next) !== "none") setCycle(fromBackendCycle(next.billing_cycle));
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const handleAction = async (plan: PlanDefinition, cta: Cta) => {
    if (cta.kind === "checkout") {
      navigate("/dashboard/checkout", { state: { plan: plan.id, cycle: toBackendCycle(cycle) } });
      return;
    }

    /**
     * A live plan changes in place.
     *
     * The charge is prorated against the days already paid for and taken from the
     * saved card, so there is no second checkout page and no re-entering details.
     * The one exception is a card that insists on 3-D Secure for a repeat charge:
     * that comes back as a URL and is a redirect, not an error.
     */
    /**
     * A live plan changes through a quote, never straight to a charge.
     *
     * Upgrades are charged the prorated difference immediately, so the merchant
     * sees the exact amount — tax included — before they commit. The number
     * comes from the server; the browser never does this arithmetic.
     */
    if (cta.kind === "change" && plan.id !== "enterprise") {
      setPending({ plan, direction: cta.direction });
      return;
    }
    if (cta.kind !== "trial" || plan.id === "enterprise") return;
    setBusyPlan(plan.id);
    try {
      await startTrial(plan.id, cycle);
      toast.success(`Your ${TRIAL_DAYS}-day ${plan.name} trial has started.`);
      // The shell's banner polls on a five-minute interval; a merchant who just
      // bought a trial should not keep staring at "Your trial has ended" until
      // it comes round. Drop the cached snapshot so the next render refetches.
      void queryClient.invalidateQueries({ queryKey: ["subscription-state"] });
      await load();
    } catch {
      toast.error("We couldn't start the trial. It may already have been used on this workspace.");
    } finally {
      setBusyPlan(null);
    }
  };

  /** Runs only after the merchant has seen and accepted the quoted amount. */
  const confirmChange = async () => {
    if (!pending) return;
    const { plan } = pending;
    setBusyPlan(plan.id);
    try {
      const result = await changePlan(plan.id, cycle);
      toast.success(
        result.due_today_minor > 0
          ? `You're on ${plan.name}. We charged ${formatMoney(result.due_today_minor, "USD")} today and your renewal date is unchanged.`
          : `You're on ${plan.name}. Your renewal date is unchanged.`,
      );
      if (!result.recurring) {
        // Honest: the plan is active, but nothing will renew it automatically.
        toast.error("Your plan is active, but we could not set up automatic renewal. Please contact support.");
      }
      void queryClient.invalidateQueries({ queryKey: ["subscription-state"] });
      await load();
    } catch (error) {
      if (error instanceof PlanChangePaymentRequired && error.authorizationUrl) {
        window.location.assign(error.authorizationUrl);
        return;
      }
      toast.error(error instanceof Error ? error.message : "We couldn't change your plan.");
    } finally {
      setBusyPlan(null);
      setPending(null);
    }
  };

  return (
    <div className="space-y-8">
      <BillingPageHeader
        title="Plans"
        description="Simple, transparent pricing. Every plan is built for Shopify and grounded in your store's evidence."
        actions={<CycleSwitch cycle={cycle} onChange={setCycle} />}
      />

      <CurrentPlanBar sub={sub} loading={loading} error={error} onRetry={() => void load()} />

      <div className="grid grid-cols-1 items-stretch gap-4 lg:grid-cols-3 lg:gap-3 lg:py-3">
        {PLAN_CATALOG.map((plan) => (
          <PlanCard
            key={plan.id}
            plan={plan}
            cycle={cycle}
            cta={loading || error ? (plan.id === "enterprise" ? { kind: "contact", label: "Contact sales" } : { kind: "checkout", label: `Choose ${plan.name}` }) : planCta(plan, sub, cycle)}
            busy={busyPlan === plan.id}
            onAction={handleAction}
          />
        ))}
      </div>

      <footer className={cn(panelClass, "flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-center sm:justify-between")}>
        <p className="flex items-start gap-2.5 text-[13px] leading-5 text-ink-soft">
          <LockKeyhole className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
          <span>
            {TRIAL_DAYS}-day free trial on Starter and Premium. Prices in USD, cancel any time.
            <span className="block text-ink-muted">Payments are processed securely by Paystack; Revluma never sees your card number.</span>
          </span>
        </p>
        <div className="flex shrink-0 items-center gap-1.5" aria-label="Accepted cards" role="group">
          {(["visa", "mastercard", "verve", "amex"] as const).map((brand) => <PaymentBrandLogo key={brand} brand={brand} size="sm" labelled />)}
        </div>
      </footer>

      <PlanChangeConfirm
        open={pending !== null}
        plan={pending?.plan ?? null}
        direction={pending?.direction ?? "same"}
        cycle={cycle}
        onCancel={() => setPending(null)}
        onConfirm={confirmChange}
      />
    </div>
  );
};

export default Subscription;
