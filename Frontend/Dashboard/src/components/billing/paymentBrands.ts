/** Payment brands Revluma can show, with their display names. */
export type PaymentBrand =
  | "shopify" | "visa" | "mastercard" | "amex" | "discover" | "card"
  | "applepay" | "googlepay" | "paypal" | "stripe" | "verve";

export const PAYMENT_BRAND_LABELS: Record<PaymentBrand, string> = {
  shopify: "Shopify Billing",
  visa: "Visa",
  mastercard: "Mastercard",
  amex: "American Express",
  discover: "Discover",
  card: "Card",
  applepay: "Apple Pay",
  googlepay: "Google Pay",
  paypal: "PayPal",
  stripe: "Stripe",
  verve: "Verve",
};

export function normalizePaymentBrand(brand: string | null | undefined): PaymentBrand {
  const key = String(brand ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (key in PAYMENT_BRAND_LABELS) return key as PaymentBrand;
  if (key.startsWith("shopify")) return "shopify";
  if (key.startsWith("master")) return "mastercard";
  if (key.startsWith("american")) return "amex";
  return "card";
}
