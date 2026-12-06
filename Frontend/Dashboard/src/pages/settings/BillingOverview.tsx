import { useCallback, useEffect, useState, type FC, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AlertCircle, ArrowRight, ChevronRight, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { BillingPageHeader, brandSurface, panelClass } from "@/components/billing/BillingPageHeader";
import { InvoiceDetailDialog, InvoiceStatusBadge } from "@/components/billing/InvoiceDetailDialog";
import { PaymentBrandLogo } from "@/components/billing/PaymentBrandLogo";
import { PlanEmblem } from "@/components/billing/PlanEmblem";
import {
  TRIAL_DAYS, brandLabel, fetchInvoices, fetchPaymentMethods, fetchSubscription, formatBillingDate, formatExpiry, formatMoney,
  fromBackendCycle, planById, planStateOf, toBackendCycle,
  type CardOnFile, type Invoice, type PlanState, type SubscriptionSummary,
} from "@/lib/billing";
import { settingsUi as ui } from "@/lib/settingsStyles";
import { cn } from "@/lib/utils";

/**
 * Billing overview: the plan, the card on file and the latest invoice, each
 * from the real billing API. Nothing here is estimated or filled in: missing
 * data shows as an empty state, a failed request as a retry.
 */

interface OverviewState {
  sub: SubscriptionSummary | null;
  card: CardOnFile | null;
  latest: Invoice | null;
  failed: boolean;
}

const STATE_COPY: Record<PlanState, { badge: string; className: string }> = {
  none: { badge: "No plan", className: ui.badgeNeutral },
  trialing: { badge: "Free trial", className: ui.badgeBrand },
  active: { badge: "Active", className: ui.badgeSuccess },
  past_due: { badge: "Payment due", className: ui.badgeWarning },
  expired: { badge: "Read-only", className: ui.badgeWarning },
  cancelled: { badge: "Cancelled", className: ui.badgeNeutral },
  refunded: { badge: "Refunded", className: ui.badgeNeutral },
};

function SummaryCard({ title, action, children, testId }: { title: string; action: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section className={cn(panelClass, "flex min-w-0 flex-col")} aria-label={title} data-testid={testId}>
      <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
        <h2 className="text-[13.5px] font-semibold text-ink">{title}</h2>
        {action}
      </div>
      <div className="flex flex-1 items-center px-5 py-5">{children}</div>
    </section>
  );
}

export const BillingOverview: FC = () => {
  const navigate = useNavigate();
  const [state, setState] = useState<OverviewState>({ sub: null, card: null, latest: null, failed: false });
  const [loading, setLoading] = useState(true);
  const [invoiceOpen, setInvoiceOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const [sub, methods, invoices] = await Promise.allSettled([fetchSubscription(), fetchPaymentMethods(), fetchInvoices()]);
    setState({
      sub: sub.status === "fulfilled" ? sub.value : null,
      card: methods.status === "fulfilled" ? methods.value.default : null,
      latest: invoices.status === "fulfilled" ? invoices.value[0] ?? null : null,
      failed: [sub, methods, invoices].some((result) => result.status === "rejected"),
    });
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const planState = planStateOf(state.sub);
  const plan = planById(state.sub?.plan);
  const cycle = fromBackendCycle(state.sub?.billing_cycle);
  const price = plan?.price ? plan.price[cycle] : null;
  const renewal = formatBillingDate(state.sub?.current_period_end);
  const trialEnds = formatBillingDate(state.sub?.trial_ends_at);
  const copy = STATE_COPY[planState];

  const statusLine =
    planState === "none" ? `Start a ${TRIAL_DAYS}-day free trial of Starter or Premium. No card needed.`
      : planState === "trialing" ? (trialEnds ? `Trial ends ${trialEnds}.` : "Trial in progress.")
        : planState === "active" ? (renewal ? `Renews ${renewal}.` : "Active.")
          : planState === "past_due" ? "Your last payment did not go through."
            : planState === "expired" ? "Read-only. Everything you have made is still here — choose a plan to start new work."
              : planState === "refunded" ? "The last charge was refunded. Read-only until you choose a plan again."
                : renewal ? `Access continues until ${renewal}.` : "Cancelled.";

  const subscribe = () => {
    if (!plan || plan.id === "enterprise") return navigate("/dashboard/settings/subscription");
    navigate("/dashboard/checkout", { state: { plan: plan.id, cycle: toBackendCycle(cycle) } });
  };

  return (
    <div className="space-y-6">
      <BillingPageHeader title="Billing" description="Your plan, how it's paid and your latest invoice." />

      {state.failed && !loading ? (
        <div role="alert" className={cn(panelClass, "flex flex-col gap-3 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between")}>
          <p className="flex items-center gap-2 text-[13.5px] text-ink"><AlertCircle className="h-4 w-4 text-danger" aria-hidden="true" />Some billing details couldn't be loaded.</p>
          <button type="button" onClick={() => void load()} className={ui.secondaryButton}><RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />Try again</button>
        </div>
      ) : null}

      {/* Plan */}
      <section aria-label="Current plan" data-testid="overview-plan" className={cn(panelClass, "relative overflow-hidden")}>
        <div className={cn("pointer-events-none absolute inset-x-0 top-0 h-1", brandSurface)} aria-hidden="true" />
        {loading ? (
          <div className="flex items-center gap-4 p-6" aria-busy="true" aria-label="Loading plan">
            <span className="h-10 w-10 animate-pulse rounded-xl bg-skeleton" />
            <span className="flex-1 space-y-2"><span className="block h-4 w-40 animate-pulse rounded bg-skeleton" /><span className="block h-3 w-56 animate-pulse rounded bg-skeleton" /></span>
          </div>
        ) : (
          <div className="flex flex-col gap-5 p-6 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-start gap-4">
              <PlanEmblem tier={plan?.tier ?? 1} />
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="text-[17px] font-semibold tracking-[-0.01em] text-ink">{planState === "none" || !plan ? "No plan yet" : `${plan.name} plan`}</span>
                  <span className={copy.className}>{copy.badge}</span>
                </p>
                {price !== null && planState !== "none" ? (
                  <p className="mt-1 text-[13.5px] text-ink-soft">
                    <span className="font-semibold tabular-nums text-ink">${price}</span>/month{cycle === "yearly" ? `, billed yearly ($${price * 12})` : ", billed monthly"}
                  </p>
                ) : null}
                <p className="mt-0.5 text-[13px] text-ink-muted">{statusLine}</p>
              </div>
            </div>
            <div className="flex shrink-0 flex-col-reverse gap-2 sm:flex-row">
              {planState === "trialing" || planState === "past_due" || planState === "cancelled" || planState === "expired" || planState === "refunded" ? (
                <>
                  <Link to="/dashboard/settings/subscription" className={ui.secondaryButton}>Compare plans</Link>
                  <button type="button" onClick={subscribe} className={ui.primaryButton}>{planState === "trialing" || planState === "expired" || planState === "refunded" ? "Subscribe now" : "Resubscribe"}</button>
                </>
              ) : planState === "active" ? (
                <Link to="/dashboard/settings/subscription" className={ui.secondaryButton}>Change plan</Link>
              ) : (
                <Link to="/dashboard/settings/subscription" className={ui.primaryButton}>See plans<ArrowRight className="h-4 w-4" aria-hidden="true" /></Link>
              )}
            </div>
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <SummaryCard
          title="Payment method"
          testId="overview-card"
          action={<Link to="/dashboard/settings/payment-methods" className={ui.textLink}>Manage</Link>}
        >
          {loading ? (
            <div className="h-10 w-full animate-pulse rounded-lg bg-skeleton" />
          ) : state.card ? (
            <div className="flex min-w-0 items-center gap-3.5">
              <PaymentBrandLogo brand={state.card.brand} size="lg" />
              <div className="min-w-0">
                <p className="truncate text-[14px] font-semibold text-ink">{brandLabel(state.card.brand)} •••• {state.card.last4 ?? "····"}</p>
                <p className="text-[12.5px] text-ink-muted">{formatExpiry(state.card) ? `Expires ${formatExpiry(state.card)}` : "Card on file"}</p>
              </div>
            </div>
          ) : (
            <p className="text-[13px] leading-5 text-ink-muted">No card on file. Your card is saved securely by Paystack the first time you pay.</p>
          )}
        </SummaryCard>

        <SummaryCard
          title="Latest invoice"
          testId="overview-invoice"
          action={<Link to="/dashboard/settings/invoices" className={ui.textLink}>View all</Link>}
        >
          {loading ? (
            <div className="h-10 w-full animate-pulse rounded-lg bg-skeleton" />
          ) : state.latest ? (
            <button
              type="button"
              onClick={() => setInvoiceOpen(true)}
              className={cn(ui.focusRing, "-m-2 flex w-[calc(100%+1rem)] min-w-0 cursor-pointer items-center justify-between gap-3 rounded-xl p-2 text-left transition-colors hover:bg-wash")}
              aria-label={`Open invoice ${state.latest.number}`}
            >
              <span className="min-w-0">
                <span className="block truncate font-mono text-[13px] font-semibold text-ink">{state.latest.number}</span>
                <span className="mt-0.5 flex items-center gap-2 text-[12.5px] text-ink-muted">
                  {formatBillingDate(state.latest.issued_at)}
                  <InvoiceStatusBadge status={state.latest.status} />
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <span className="text-[15px] font-semibold tabular-nums text-ink">{formatMoney(state.latest.total, state.latest.currency)}</span>
                <ChevronRight className="h-4 w-4 text-ink-faint" aria-hidden="true" />
              </span>
            </button>
          ) : (
            <p className="text-[13px] leading-5 text-ink-muted">No invoices yet. They appear here after your first payment.</p>
          )}
        </SummaryCard>
      </div>

      <InvoiceDetailDialog
        invoice={state.latest}
        open={invoiceOpen}
        onOpenChange={setInvoiceOpen}
        onDownloadFailed={() => toast.error("Could not download the invoice. Try again in a moment.")}
      />
    </div>
  );
};

export default BillingOverview;
