import { useEffect, useState, type FC } from "react";
import { ArrowRight, Info, Loader2 } from "lucide-react";
import { fetchPlanChangeQuote, formatMoney, type BillingCycle, type PlanChangeQuote, type PlanDefinition } from "@/lib/billing";
import { settingsUi as ui } from "@/lib/settingsStyles";
import { cn } from "@/lib/utils";

/**
 * Confirm a plan change with the number in front of you.
 *
 * The reference screen has no tier picker, and this is the gap that would open
 * if we copied it literally: Revluma charges plan changes immediately, prorated,
 * against the saved card. A merchant who clicks "Upgrade to Premium" and is then
 * quietly charged $9.34 has been ambushed, even if the maths is right.
 *
 * So the change is quoted first — before, during, and immediately after — and
 * the quote says which direction it is, what happens today, and what happens at
 * the next renewal:
 *
 *   upgrade   → charged the prorated difference now, renewal date unchanged
 *   downgrade → nothing charged now, the unused time becomes credit, the new
 *               (lower) price starts at the next renewal
 *
 * The quote comes from the server, never from arithmetic done in the browser:
 * tax and currency live there, and two implementations of the same price would
 * eventually disagree.
 */
export const PlanChangeConfirm: FC<{
  open: boolean;
  plan: PlanDefinition | null;
  cycle: BillingCycle;
  /** Known before the quote arrives, so the heading never says the wrong verb. */
  direction: "upgrade" | "downgrade" | "same";
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}> = ({ open, plan, cycle, direction, onCancel, onConfirm }) => {
  const [quote, setQuote] = useState<PlanChangeQuote | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [working, setWorking] = useState(false);

  // Depend on the identifiers, never on the plan object: `plan` is a fresh
  // reference on every render, so listing it here would refetch the quote in an
  // endless loop and the dialog would never settle.
  const planId = plan?.id ?? null;

  useEffect(() => {
    if (!open || !planId || planId === "enterprise") return;
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    setQuote(null);
    fetchPlanChangeQuote(planId as Parameters<typeof fetchPlanChangeQuote>[0], cycle)
      .then((next) => { if (!cancelled) setQuote(next); })
      .catch(() => { if (!cancelled) setFailed(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, planId, cycle]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !working) onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onCancel, working]);

  if (!open || !plan) return null;

  const upgrade = direction === "upgrade";
  const downgrade = direction === "downgrade";
  const chargedToday = quote ? quote.total_due : 0;
  const creditForward = quote ? quote.creditForward ?? 0 : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-4 sm:items-center">
      <button
        type="button"
        aria-label="Close"
        onClick={() => { if (!working) onCancel(); }}
        className="absolute inset-0 cursor-default bg-black/40 backdrop-blur-[2px]"
      />
      <div role="dialog" aria-modal="true" aria-labelledby="plan-change-title" className={cn(ui.dialog, "relative w-full p-5 sm:p-6")}>
        <h2 id="plan-change-title" className="text-[16px] font-semibold tracking-[-0.01em] text-ink">
          {upgrade ? `Upgrade to ${plan.name}` : downgrade ? `Switch to ${plan.name}` : `Change to ${plan.name}`}
        </h2>
        <p className="mt-1 text-[13px] leading-5 text-ink-muted">
          {cycle === "yearly" ? "Billed yearly" : "Billed monthly"}. You stay on the same account and keep everything you have.
        </p>

        {loading ? (
          <div className="mt-5 flex items-center gap-2 rounded-xl border border-line bg-subtle px-4 py-3 text-[13px] text-ink-muted" aria-busy="true">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Working out exactly what this costs…
          </div>
        ) : failed ? (
          <div className="mt-5 rounded-xl border border-line bg-subtle px-4 py-3 text-[13px] leading-5 text-ink-muted">
            We couldn&rsquo;t work out the price just now — but nothing has been charged. Try again in a moment.
          </div>
        ) : quote ? (
          <dl className="mt-5 divide-y divide-line rounded-xl border border-line bg-subtle px-4">
            <div className="flex items-baseline justify-between gap-4 py-2.5 text-[13px]">
              <dt className="text-ink-muted">New plan</dt>
              <dd className="font-medium text-ink">{plan.name} · {formatMoney(Math.round((plan.price?.[cycle] ?? 0) * 100))}/mo</dd>
            </div>
            {quote.credit > 0 ? (
              <div className="flex items-baseline justify-between gap-4 py-2.5 text-[13px]">
                <dt className="text-ink-muted">Credit for unused time</dt>
                <dd className="font-medium tabular-nums text-success">−{formatMoney(quote.credit)}</dd>
              </div>
            ) : null}
            {quote.due > 0 ? (
              <div className="flex items-baseline justify-between gap-4 py-2.5 text-[13px]">
                <dt className="text-ink-muted">Prorated difference</dt>
                <dd className="font-medium tabular-nums text-ink">{formatMoney(quote.due)}</dd>
              </div>
            ) : null}
            {quote.tax > 0 ? (
              <div className="flex items-baseline justify-between gap-4 py-2.5 text-[13px]">
                <dt className="text-ink-muted">{quote.tax_label || "Tax"}</dt>
                <dd className="font-medium tabular-nums text-ink">{formatMoney(quote.tax)}</dd>
              </div>
            ) : null}
            <div className="flex items-baseline justify-between gap-4 py-3">
              <dt className="text-[13px] font-semibold text-ink">Estimated today</dt>
              <dd className="text-[15px] font-semibold tabular-nums text-ink">{formatMoney(chargedToday)}</dd>
            </div>
          </dl>
        ) : null}

        {/* The consequence, in plain words. This is the part a merchant reads. */}
        {quote && !loading ? (
          <p className="mt-3 flex items-start gap-2 text-[12.5px] leading-5 text-ink-muted">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {upgrade
              ? "You'll review and approve the new plan on Shopify's confirmation screen. Shopify applies prorated billing automatically on your store invoice."
              : creditForward > 0
                ? `${formatMoney(creditForward)} of unused time is credited by Shopify App Billing toward future cycles. You'll confirm the change on Shopify.`
                : "You'll confirm the new plan on Shopify's approval screen. Your updated pricing applies on your Shopify billing cycle."}
          </p>
        ) : null}

        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onCancel} disabled={working} className={ui.secondaryButton}>
            Cancel
          </button>
          <button
            type="button"
            disabled={working || loading || failed || !quote}
            onClick={async () => {
              setWorking(true);
              try {
                await onConfirm();
              } finally {
                setWorking(false);
              }
            }}
            className={ui.primaryButton}
          >
            {working ? "Opening Shopify…" : chargedToday > 0 ? `Continue (${formatMoney(chargedToday)})` : "Continue to Shopify"}
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
};
