/** Payment brands Revluma can show, with their display names. */
export type PaymentBrand =
  | "visa" | "mastercard" | "verve" | "amex" | "discover" | "card"
  | "applepay" | "googlepay" | "paypal" | "stripe" | "paystack";

export const PAYMENT_BRAND_LABELS: Record<PaymentBrand, string> = {
  visa: "Visa",
  mastercard: "Mastercard",
  verve: "Verve",
  amex: "American Express",
  discover: "Discover",
  card: "Card",
  applepay: "Apple Pay",
  googlepay: "Google Pay",
  paypal: "PayPal",
  stripe: "Stripe",
  paystack: "Paystack",
};

export function normalizePaymentBrand(brand: string | null | undefined): PaymentBrand {
  const key = String(brand ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (key in PAYMENT_BRAND_LABELS) return key as PaymentBrand;
  if (key.startsWith("master")) return "mastercard";
  if (key.startsWith("american")) return "amex";
  return "card";
}

