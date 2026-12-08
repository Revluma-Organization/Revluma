import { type FC } from "react";
import { CreditCard, ShieldCheck, Wallet } from "lucide-react";
import { BillingPageHeader } from "@/components/billing/BillingPageHeader";
import { BillingSection, useBillingData } from "@/components/billing/BillingSurface";
import { PaymentBrandLogo, PAYMENT_BRAND_LABELS, type PaymentBrand } from "@/components/billing/PaymentBrandLogo";
import { PaymentMethodsSection } from "@/components/billing/PaymentMethodsSection";
import { cn } from "@/lib/utils";

/**
 * Payment methods — Shopify App Billing.
 *
 * Shopify collects and manages the merchant's payment method directly inside
 * Shopify Admin → Settings → Billing.
 */

const ACCEPTED: { group: string; brands: PaymentBrand[] }[] = [
  { group: "Billing platform", brands: ["shopify"] },
  { group: "Cards", brands: ["visa", "mastercard", "amex"] },
  { group: "Wallets", brands: ["applepay", "googlepay", "paypal"] },
];

export const PaymentMethods: FC = () => {
  const { snapshot, loading, reload } = useBillingData();

  return (
    <div className="space-y-6">
      <BillingPageHeader
        title="Payment methods"
        description="Your subscription is billed securely through Shopify App Billing."
      />

      <PaymentMethodsSection
        card={snapshot?.card ?? null}
        manageUrl={snapshot?.manageUrl ?? null}
        shopDomain={snapshot?.shopDomain ?? null}
        loading={loading}
        failed={Boolean(snapshot?.failed.card)}
        onRetry={() => void reload()}
        onUpdated={() => void reload()}
      />

      <BillingSection
        id="accepted-methods"
        title="Accepted payment methods"
        description="Shopify supports these billing methods depending on your store's region and Shopify plan."
      >
        <div className="grid grid-cols-1 divide-y divide-line sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          {ACCEPTED.map(({ group, brands }) => (
            <div key={group} className="px-5 py-4 sm:px-6">
              <p className="text-[11.5px] font-semibold uppercase tracking-[0.05em] text-ink-muted">{group}</p>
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
        <p className="border-t border-line bg-subtle px-5 py-3 text-[12.5px] leading-5 text-ink-muted sm:px-6">
          All charges are processed in US dollars (USD) on your Shopify invoice.
        </p>
      </BillingSection>

      <BillingSection id="card-security" title="How billing data is handled">
        <dl className="grid grid-cols-1 divide-y divide-line sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          {[
            { icon: ShieldCheck, title: "Shopify App Billing", body: "Subscriptions, trials, and renewals are processed natively by Shopify on your store invoice." },
            { icon: CreditCard, title: "Never stored by Revluma", body: "Revluma never sees, collects, or stores your credit card details." },
            { icon: Wallet, title: "Managed in Shopify Admin", body: "Update your payment card or billing preferences anytime from Shopify Admin → Settings → Billing." },
          ].map(({ icon: Icon, title, body }) => (
            <div key={title} className="px-5 py-5 sm:px-6">
              <div className={cn("flex h-8 w-8 items-center justify-center rounded-lg bg-brand-soft text-brand-deep")}>
                <Icon className="h-4 w-4" aria-hidden="true" />
              </div>
              <dt className="mt-3 text-[13px] font-semibold text-ink">{title}</dt>
              <dd className="mt-1 text-[12.5px] leading-5 text-ink-muted">{body}</dd>
            </div>
          ))}
        </dl>
      </BillingSection>
    </div>
  );
};

export default PaymentMethods;
