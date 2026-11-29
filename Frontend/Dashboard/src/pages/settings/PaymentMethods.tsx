import { useCallback, useEffect, useState, type FC, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { AlertCircle, AlertTriangle, ArrowRight, BadgeCheck, Fingerprint, LockKeyhole, RefreshCw, ShieldCheck } from "lucide-react";
import { BillingPageHeader, brandSurface, panelClass } from "@/components/billing/BillingPageHeader";
import { PAYMENT_BRAND_LABELS, PaymentBrandLogo, type PaymentBrand } from "@/components/billing/PaymentBrandLogo";
import {
  brandLabel, channelLabel, expiryStatus, fetchPaymentMethods, formatBillingDate, formatExpiry, type CardOnFile,
} from "@/lib/billing";
import { settingsUi as ui } from "@/lib/settingsStyles";
import { cn } from "@/lib/utils";

/**
 * Payment methods. Revluma takes payment through Paystack's hosted checkout,
 * so there is no card form here: the card used for the latest payment is
 * the card on file, and a different card is chosen at the next checkout.
 * Card details shown are brand, last 4 and expiry only.
 */

const ACCEPTED_METHODS: { group: string; brands: PaymentBrand[] }[] = [
  { group: "Cards", brands: ["visa", "mastercard", "verve", "amex"] },
  { group: "Wallets", brands: ["applepay", "googlepay", "paypal"] },
  { group: "Processors", brands: ["stripe", "paystack"] },
];

function AcceptedMethods() {
  return (
    <section aria-labelledby="accepted-methods-title" className={cn(panelClass, "overflow-hidden")}>
      <div className="flex flex-col gap-1 border-b border-line px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <h2 id="accepted-methods-title" className="text-[14px] font-semibold text-ink">Accepted payment methods</h2>
        <p className="text-[12.5px] text-ink-muted">Pay with the card or wallet you already use, and other local options at checkout.</p>
      </div>
      <div className="grid grid-cols-1 divide-y divide-line sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {ACCEPTED_METHODS.map(({ group, brands }) => (
          <div key={group} className="px-5 py-4 sm:px-6">
            <p className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-ink-muted">{group}</p>
            <ul className="mt-3 flex flex-wrap gap-2" aria-label={`Accepted ${group.toLowerCase()}`}>
              {brands.map((brand) => (
                <li key={brand}>
                  <PaymentBrandLogo brand={brand} size="lg" labelled />
                  <span className="sr-only">{PAYMENT_BRAND_LABELS[brand]}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <p className="border-t border-line bg-subtle px-5 py-3 text-[12.5px] text-ink-muted sm:px-6">
        Also available where supported: bank transfer, USSD and mobile money. All charges are in USD.
      </p>
    </section>
  );
}

/** A card face in Revluma's band style: brand mark, masked number, expiry. */
function CardFace({ card }: { card: CardOnFile }) {
  const expiry = formatExpiry(card);
  return (
    <div
      aria-hidden="true"
      className={cn("relative aspect-[1.586] w-full max-w-[300px] shrink-0 overflow-hidden rounded-2xl p-5 text-white shadow-[0_18px_40px_-18px_rgba(31,6,172,0.6)] ring-1 ring-inset ring-white/10", brandSurface)}
    >
      <div className="pointer-events-none absolute -right-10 -top-16 h-44 w-44 rounded-full bg-white/10" />
      <div className="pointer-events-none absolute -bottom-20 -left-8 h-44 w-44 rounded-full bg-white/[0.06]" />
      <div className="relative flex h-full flex-col justify-between">
        <div className="flex items-start justify-between">
          <span className="h-7 w-9 rounded-md bg-gradient-to-br from-white/70 to-white/30 ring-1 ring-inset ring-white/40" />
          <PaymentBrandLogo brand={card.brand} size="md" className="border-white/30" />
        </div>
        <div>
          <p className="font-mono text-[17px] tracking-[0.18em] tabular-nums">•••• •••• •••• {card.last4 ?? "••••"}</p>
          <div className="mt-3 flex items-end justify-between text-[11px] uppercase tracking-[0.08em] text-white/70">
            <span className="truncate pr-3">{card.bank ?? brandLabel(card.brand)}</span>
            {expiry ? <span className="shrink-0"><span className="mr-1.5 text-white/55">Exp</span><span className="font-mono text-[12.5px] text-white">{expiry}</span></span> : null}
          </div>
        </div>
      </div>
    </div>
  );
}

const Fact: FC<{ label: string; children: ReactNode }> = ({ label, children }) => (
  <div className="flex items-baseline justify-between gap-4 py-2.5 text-[13.5px] sm:grid sm:grid-cols-[8.5rem_minmax(0,1fr)] sm:justify-start">
    <dt className="text-ink-muted">{label}</dt>
    <dd className="min-w-0 text-right text-ink sm:text-left">{children}</dd>
  </div>
);

function CardOnFilePanel({ card }: { card: CardOnFile }) {
  const status = expiryStatus(card);
  const expiry = formatExpiry(card);
  return (
    <div className={cn(panelClass, "p-5 sm:p-6")} data-testid="card-on-file">
      <div className="flex flex-col gap-6 md:flex-row md:items-center md:gap-8">
        <CardFace card={card} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-[15px] font-semibold text-ink">{brandLabel(card.brand)} ending in {card.last4 ?? "····"}</p>
            <span className={ui.badgeBrand}><BadgeCheck className="h-3 w-3" aria-hidden="true" />Default</span>
            {status === "expired" ? <span className={ui.badgeWarning}><AlertTriangle className="h-3 w-3" aria-hidden="true" />Expired</span> : null}
            {status === "expiring" ? <span className={ui.badgeWarning}><AlertTriangle className="h-3 w-3" aria-hidden="true" />Expires soon</span> : null}
          </div>
          <dl className="mt-3 divide-y divide-line">
            <Fact label="Expires">{expiry ?? "Not provided"}</Fact>
            {card.bank ? <Fact label="Issued by">{card.bank}</Fact> : null}
            <Fact label="Type">{channelLabel(card.channel) ?? "Card"}</Fact>
            <Fact label="Last used">{formatBillingDate(card.last_used_at) ?? "Not recorded"}</Fact>
          </dl>
          <p className="mt-4 text-[12.5px] leading-5 text-ink-muted">
            {status === "expired" || status === "expiring"
              ? "Use a new card at your next checkout and it becomes the card on file."
              : "To use a different card, choose it at your next checkout. It replaces this one automatically."}
          </p>
        </div>
      </div>
    </div>
  );
}

function EmptyCard() {
  return (
    <div className={cn(panelClass, "flex flex-col items-center px-6 py-10 text-center")} data-testid="card-empty">
      <div className="relative">
        <div className="flex h-[62px] w-[96px] items-center justify-center rounded-xl border border-dashed border-line-strong bg-subtle">
          <LockKeyhole className="h-5 w-5 text-ink-muted" aria-hidden="true" />
        </div>
      </div>
      <h3 className="mt-4 text-[15px] font-semibold text-ink">No card on file yet</h3>
      <p className="mt-1 max-w-sm text-[13px] leading-5 text-ink-muted">
        When you pay for a plan, Paystack keeps your card securely and it shows up here. Nothing is stored until your first payment.
      </p>
      <Link to="/dashboard/settings/subscription" className={cn(ui.primaryButton, "mt-5")}>
        Choose a plan<ArrowRight className="h-4 w-4" aria-hidden="true" />
      </Link>
    </div>
  );
}

const SECURITY = [
  { icon: ShieldCheck, title: "PCI DSS Level 1", body: "Card details are handled by Paystack, certified to the highest payment security standard." },
  { icon: LockKeyhole, title: "Never stored by Revluma", body: "We only keep the brand, last 4 digits and expiry, to show you which card is used." },
  { icon: Fingerprint, title: "Verified by your bank", body: "3-D Secure and one-time codes are used whenever your bank asks for them." },
];

export const PaymentMethods: FC = () => {
  const [card, setCard] = useState<CardOnFile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const data = await fetchPaymentMethods();
      setCard(data.default);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  return (
    <div className="space-y-8">
      <BillingPageHeader title="Payment methods" description="How your Revluma plan is paid. Payments run on Paystack's secure checkout." />

      <AcceptedMethods />

      <section aria-labelledby="card-on-file-title" className="space-y-3">
        <div className="px-1">
          <h2 id="card-on-file-title" className="text-[15px] font-semibold leading-6 tracking-[-0.01em] text-ink">Card on file</h2>
          <p className="text-[13px] leading-5 text-ink-muted">Used for your plan's renewals.</p>
        </div>
        {loading ? (
          <div className={cn(panelClass, "flex flex-col gap-6 p-6 md:flex-row")} aria-busy="true" aria-label="Loading payment method">
            <div className="aspect-[1.586] w-full max-w-[300px] animate-pulse rounded-2xl bg-skeleton" />
            <div className="flex-1 space-y-3 pt-2">
              <div className="h-4 w-48 animate-pulse rounded bg-skeleton" />
              <div className="h-3 w-full max-w-xs animate-pulse rounded bg-skeleton" />
              <div className="h-3 w-full max-w-[14rem] animate-pulse rounded bg-skeleton" />
            </div>
          </div>
        ) : error ? (
          <div role="alert" className={cn(panelClass, "flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between")}>
            <p className="flex items-center gap-2 text-[13.5px] text-ink"><AlertCircle className="h-4 w-4 text-danger" aria-hidden="true" />We couldn't load your payment method.</p>
            <button type="button" onClick={() => void load()} className={ui.secondaryButton}><RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />Try again</button>
          </div>
        ) : card ? (
          <CardOnFilePanel card={card} />
        ) : (
          <EmptyCard />
        )}
      </section>

      <section aria-labelledby="payment-security-title" className="space-y-3">
        <h2 id="payment-security-title" className="px-1 text-[15px] font-semibold leading-6 tracking-[-0.01em] text-ink">Security</h2>
        <ul className={cn(panelClass, "grid grid-cols-1 divide-y divide-line sm:grid-cols-3 sm:divide-x sm:divide-y-0")}>
          {SECURITY.map(({ icon: Icon, title, body }) => (
            <li key={title} className="px-5 py-4 sm:px-6">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-brand-soft text-brand-strong ring-1 ring-inset ring-brand-line dark:text-brand-bright">
                <Icon className="h-4 w-4" aria-hidden="true" />
              </span>
              <p className="mt-3 text-[13.5px] font-semibold text-ink">{title}</p>
              <p className="mt-1 text-[12.5px] leading-5 text-ink-muted">{body}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
};

export default PaymentMethods;
