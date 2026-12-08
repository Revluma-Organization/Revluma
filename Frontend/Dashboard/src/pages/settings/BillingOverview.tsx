import { useCallback, useEffect, useState, type FC } from "react";
import { BillingPageHeader } from "@/components/billing/BillingPageHeader";
import { useBillingData } from "@/components/billing/BillingSurface";
import { BillingDetailsSection } from "@/components/billing/BillingDetailsSection";
import { InvoicesSection } from "@/components/billing/InvoicesSection";
import { PaymentMethodsSection } from "@/components/billing/PaymentMethodsSection";
import { PlanCard } from "@/components/billing/PlanCard";
import { InvoiceDetailDialog } from "@/components/billing/InvoiceDetailDialog";
import { useLocation } from "react-router-dom";
import { fetchBillingInformation, type BillingInformation, type Invoice } from "@/lib/billing";

/**
 * Billing overview: one document, four regions.
 *
 * Deliberately ordered the way a merchant reads it and the way the reference
 * screen orders it — what am I on, how is it paid, what have I been charged,
 * what goes on the paperwork. Nothing is duplicated between tabs, and every
 * region degrades on its own instead of blanking the page.
 */
export const BillingOverview: FC = () => {
  const { pathname } = useLocation();
  const { snapshot, loading, reload, planState, subscription } = useBillingData();
  const [open, setOpen] = useState<Invoice | null>(null);
  const [billing, setBilling] = useState<BillingInformation | null>(null);

  // The billing-details region loads its own form state, but the *fallback*
  // sentence ("your invoices say …") belongs to this page, so it is fetched here
  // too. It is a single indexed lookup and it never blocks the plan card.
  const loadBilling = useCallback(async () => {
    try {
      setBilling(await fetchBillingInformation());
    } catch {
      // A missing fallback only weakens a sentence; it never blocks the page.
    }
  }, []);

  useEffect(() => { void loadBilling(); }, [loadBilling]);

  const failed = snapshot?.failed;

  return (
    <div className="space-y-6">
      <BillingPageHeader title="Billing" description="Your plan, how it's paid, and what you've been charged." />

      <PlanCard
        sub={subscription}
        loading={loading}
        failed={Boolean(failed?.subscription)}
        onReload={reload}
        onRetryLoad={() => void reload()}
      />

      <PaymentMethodsSection
        card={snapshot?.card ?? null}
        manageUrl={snapshot?.manageUrl ?? null}
        shopDomain={snapshot?.shopDomain ?? null}
        loading={loading}
        failed={Boolean(failed?.card)}
        onRetry={() => void reload()}
        onUpdated={() => void reload()}
      />

      <InvoicesSection
        invoices={snapshot?.invoices ?? []}
        loading={loading}
        failed={Boolean(failed?.invoices)}
        onRetry={() => void reload()}
        onOpen={setOpen}
        initialCount={4}
        showViewAllHref="/dashboard/settings/invoices"
      />

      <BillingDetailsSection
        fallbackName={billing?.fallback.name ?? null}
        fallbackEmail={billing?.fallback.email ?? null}
      />

      <InvoiceDetailDialog
        invoice={open}
        open={open !== null}
        onOpenChange={(next) => { if (!next) setOpen(null); }}
        onDownloadFailed={() => {
          // The dialog owns its own error surface; this keeps the toast from
          // the previous page so a failed download is never silent.
        }}
      />

      <span className="sr-only" data-testid="billing-plan-state">{planState}</span>
    </div>
  );
};

export default BillingOverview;
