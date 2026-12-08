import type { Invoice } from "./billing";

/** Test fixture: a paid yearly Premium invoice, shaped like GET /billing/invoices. */
export const invoice: Invoice = {
  id: "3f2a9c1e-7b4d-4c2a-9e1f-0a1b2c3d4e5f",
  number: "RVL-202611-3F2A9C1E",
  status: "paid",
  issued_at: "2026-11-20T10:00:00.000Z",
  paid_at: "2026-11-20T10:00:00.000Z",
  plan: "premium",
  plan_name: "Premium",
  billing_cycle: "annual",
  period_start: "2026-11-20T10:00:00.000Z",
  period_end: "2027-11-20T10:00:00.000Z",
  currency: "USD",
  subtotal: 75600,
  tax: 0,
  total: 75600,
  amount_paid: 75600,
  line_items: [{ description: "Revluma Premium plan, billed yearly", quantity: 1, unit_amount: 75600, amount: 75600 }],
  payment: { provider: "shopify", reference: "RVL-abc", channel: "shopify_billing", card: { brand: "mastercard", last4: "5559", exp_month: 4, exp_year: 2029, bank: "Zenith", channel: "card", country: "NG" } },
  bill_to: { name: "Northwind Goods", email: "owner@example.test" },
};
