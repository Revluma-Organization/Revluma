import type { FC } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  CreditCard,
  ExternalLink,
  LockKeyhole,
  ShieldCheck,
} from "lucide-react";
import { BillingSection } from "@/components/billing/BillingSurface";
import { PaymentBrandLogo } from "@/components/billing/PaymentBrandLogo";
import {
  brandLabel,
  channelLabel,
  expiryStatus,
  formatBillingDate,
  formatExpiry,
  type CardOnFile,
} from "@/lib/billing";
import { navigateTopOrAppBridge } from "@/lib/shopify/appBridge";
import { settingsUi as ui } from "@/lib/settingsStyles";
import { cn } from "@/lib/utils";

/**
 * Payment methods — managed natively inside Shopify Admin → Settings → Billing.
 *
 * Revluma never collects, processes, or stores credit card numbers. All
 * subscription charges appear directly on the merchant's Shopify invoice.
 */

export interface PaymentMethodsSectionProps {
  card: CardOnFile | null;
  manageUrl?: string | null;
  shopDomain?: string | null;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  onUpdated?: () => void | Promise<void>;
}

const Fact: FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex items-baseline justify-between gap-4 py-2.5 text-[13px] sm:grid sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:justify-start">
    <dt className="text-ink-muted">{label}</dt>
    <dd className="min-w-0 text-right text-ink sm:text-left">{children}</dd>
  </div>
);

/** A card face in the house band style: brand mark, masked number, expiry. */
const CardFace: FC<{ card: CardOnFile }> = ({ card }) => {
  const expiry = formatExpiry(card);
  return (
    <div
      aria-hidden="true"
      data-testid="card-face"
      className="relative aspect-[1.586] w-full max-w-[280px] shrink-0 overflow-hidden rounded-2xl bg-[linear-gradient(160deg,#6250F2_0%,#3B22DF_55%,#2B13CF_100%)] p-5 text-white shadow-[0_18px_40px_-18px_rgba(31,6,172,0.55)] ring-1 ring-inset ring-white/10"
    >
      <div className="pointer-events-none absolute -right-10 -top-16 h-40 w-40 rounded-full bg-white/10" />
      <div className="pointer-events-none absolute -bottom-20 -left-8 h-40 w-40 rounded-full bg-white/[0.06]" />
      <div className="relative flex h-full flex-col justify-between">
        <div className="flex items-start justify-between">
          <span className="h-7 w-9 rounded-md bg-gradient-to-br from-white/70 to-white/30 ring-1 ring-inset ring-white/40" />
          <PaymentBrandLogo brand={card.brand} size="md" className="border-white/30" />
        </div>
        <div>
          <p className="font-mono text-[16px] tracking-[0.18em] tabular-nums">•••• •••• •••• {card.last4 ?? "••••"}</p>
          <div className="mt-3 flex items-end justify-between text-[10.5px] uppercase tracking-[0.08em] text-white/70">
            <span className="truncate pr-3">{card.bank ?? brandLabel(card.brand)}</span>
            {expiry ? <span className="shrink-0"><span className="mr-1.5 text-white/55">Exp</span><span className="font-mono text-[12px] text-white">{expiry}</span></span> : null}
          </div>
        </div>
      </div>
    </div>
  );
};

export const PaymentMethodsSection: FC<PaymentMethodsSectionProps> = ({
  card,
  manageUrl,
  shopDomain,
  loading,
  failed,
  onRetry,
}) => {
  const status = card ? expiryStatus(card) : null;
  const needsCard = !loading && (status === "expired" || status === "expiring");

  return (
    <BillingSection
      id="payment-method"
      title="Payment method"
      description="All Revluma subscriptions are billed through your Shopify account."
      testId="payment-method"
    >
      {loading ? (
        <div className="flex flex-col gap-6 p-5 sm:p-6 md:flex-row md:items-center" aria-busy="true" aria-label="Loading payment method">
          <span className="aspect-[1.586] w-full max-w-[280px] animate-pulse rounded-2xl bg-skeleton" />
          <span className="flex-1 space-y-2">
            <span className="block h-4 w-44 animate-pulse rounded bg-skeleton" />
            <span className="block h-3 w-32 animate-pulse rounded bg-skeleton" />
          </span>
        </div>
      ) : failed ? (
        <div role="alert" className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
          <p className="text-[13px] text-ink">We couldn&rsquo;t load your payment details.</p>
          <button type="button" onClick={onRetry} className={ui.secondaryButton}>Try again</button>
        </div>
      ) : !card ? (
        <div className="flex flex-col items-center px-6 py-10 text-center" data-testid="card-empty">
          <div className="flex h-[58px] w-[90px] items-center justify-center rounded-xl border border-dashed border-line-strong bg-subtle">
            <PaymentBrandLogo brand="shopify" size="lg" labelled />
          </div>
          <h3 className="mt-4 text-[15px] font-semibold text-ink">Managed through Shopify Billing</h3>
          <p className="mt-1 max-w-md text-[13px] leading-5 text-ink-muted">
            {shopDomain
              ? `Subscriptions for ${shopDomain} are billed directly on your Shopify invoice. Update your payment method anytime in Shopify Admin.`
              : "Revluma subscriptions are billed directly through Shopify App Billing on your Shopify invoice. Revluma never collects or stores card numbers."}
          </p>
          {manageUrl ? (
            <button
              type="button"
              onClick={() => navigateTopOrAppBridge(manageUrl)}
              className={cn(ui.primaryButton, "mt-5")}
            >
              Manage billing in Shopify Admin
              <ExternalLink className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : (
            <Link to="/dashboard/integrations" className={cn(ui.primaryButton, "mt-5")}>
              Connect Shopify store
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          )}
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-6 p-5 sm:p-6 md:flex-row md:items-center md:gap-8">
            <CardFace card={card} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-[15px] font-semibold text-ink">
                  {brandLabel(card.brand)} ending in {card.last4 ?? "••••"}
                </p>
                <span className={ui.badgeBrand}><BadgeCheck className="h-3 w-3" aria-hidden="true" />On file</span>
                {status === "expired" ? <span className={ui.badgeWarning}><AlertTriangle className="h-3 w-3" aria-hidden="true" />Expired</span> : null}
                {status === "expiring" ? <span className={ui.badgeWarning}><AlertTriangle className="h-3 w-3" aria-hidden="true" />Expires soon</span> : null}
              </div>
              <dl className="mt-3 divide-y divide-line">
                <Fact label="Expires">{formatExpiry(card) ?? "Not provided"}</Fact>
                {card.bank ? <Fact label="Issued by">{card.bank}</Fact> : null}
                <Fact label="Type">{channelLabel(card.channel) ?? "Card"}</Fact>
                <Fact label="Last used">{formatBillingDate(card.last_used_at) ?? "Not recorded"}</Fact>
              </dl>
              {manageUrl ? (
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => navigateTopOrAppBridge(manageUrl)}
                    className={ui.secondaryButton}
                  >
                    <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                    Update in Shopify Admin
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              ) : null}
            </div>
          </div>

          {needsCard ? (
            <p role="status" className="flex items-start gap-2 border-t border-warning-line bg-warning-soft px-5 py-3 text-[12.5px] leading-5 text-warning sm:px-6">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              This card {status === "expired" ? "has expired" : "expires soon"}. Update your billing method in Shopify Admin to prevent interruptions.
            </p>
          ) : null}
        </>
      )}

      <div className="grid grid-cols-1 border-t border-line sm:grid-cols-2">
        <p className="flex items-start gap-2 px-5 py-3.5 text-[12px] leading-5 text-ink-muted sm:px-6">
          <LockKeyhole className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Revluma never sees or stores your card number. Shopify handles payment collection on your regular Shopify bill.
        </p>
        <p className="flex items-start gap-2 border-t border-line px-5 py-3.5 text-[12px] leading-5 text-ink-muted sm:border-l sm:border-t-0 sm:px-6">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          To change your card or billing tax details, visit Settings → Billing inside your Shopify Admin.
        </p>
      </div>
    </BillingSection>
  );
};
