import { type FC } from "react";
import { useLocation } from "react-router-dom";
import { CreditCard, ShieldCheck, Wallet } from "lucide-react";
import { BillingPageHeader } from "@/components/billing/BillingPageHeader";
import { BillingSection, useBillingData } from "@/components/billing/BillingSurface";
import { PaymentBrandLogo, PAYMENT_BRAND_LABELS, type PaymentBrand } from "@/components/billing/PaymentBrandLogo";
import { PaymentMethodsSection } from "@/components/billing/PaymentMethodsSection";
import { cn } from "@/lib/utils";

/**
 * Payment methods.
 *
 * The card itself now lives in `PaymentMethodsSection`, shared with Overview so
 * the two can never disagree. What stays here is what only makes sense with
 * room to explain it: which methods Paystack accepts, and how card data is
 * handled.
 *
 * Note what is *not* here any more: a "set as default" control, a remove
 * control, an "add payment method" form. Paystack exposes exactly one card to
 * us and manages it on its own hosted page. Buttons that cannot work are worse
 * than no buttons.
 */

const ACCEPTED: { group: string; brands: PaymentBrand[] }[] = [
  { group: "Cards", brands: ["visa", "mastercard", "verve", "amex"] },
  { group: "Wallets", brands: ["applepay", "googlepay", "paypal"] },
  { group: "Processors", brands: ["stripe", "paystack"] },
];

export const PaymentMethods: FC = () => {
  const { pathname } = useLocation();
  const { snapshot, loading, reload } = useBillingData();

  return (
    <div className="space-y-6">
      <BillingPageHeader
        title="Payment methods"
        description="The card that pays for your plan, and what we can see of it."
      />

      <PaymentMethodsSection
        card={snapshot?.card ?? null}
        loading={loading}
        failed={Boolean(snapshot?.failed.card)}
        onRetry={() => void reload()}
        onUpdated={() => void reload()}
      />

      <BillingSection
        id="accepted-methods"
        title="Accepted payment methods"
        description="Paystack accepts these at checkout, depending on your country."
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
          Bank transfer, USSD and mobile money are also available where Paystack supports them. All charges are in USD.
        </p>
      </BillingSection>

      <BillingSection id="card-security" title="How card data is handled">
        <dl className="grid grid-cols-1 divide-y divide-line sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          {[
            { icon: ShieldCheck, title: "PCI DSS Level 1", body: "Cards are processed by Paystack, certified to the highest payment security standard." },
            { icon: CreditCard, title: "Never stored by Revluma", body: "We keep only the brand, last four digits and expiry, so you can see which card is charged." },
            { icon: Wallet, title: "One card, replaced in place", body: "Replacing your card opens Paystack's secure form right here with a temporary $1 verification charge that is refunded right away. Your plan and renewal date don't change." },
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
