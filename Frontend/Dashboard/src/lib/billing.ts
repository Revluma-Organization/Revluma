import { api, getApiBaseUrl } from "@/lib/api";
import { getAccessToken } from "@/lib/auth/session";
import { formatCurrency } from "@/lib/currency";
import { snapshotFromSubscription } from "@/lib/subscriptionState";

/**
 * Billing model for the dashboard.
 *
 * Plans mirror the public pricing page (Landing `PRICING`) and the backend
 * registry (subscriptionController `PLANS`): Starter $19, Premium $29, yearly
 * 20% off, Enterprise sold by the team. Invoices and the card on file come
 * from real Paystack payments (`/billing/invoices`, `/billing/payment-methods`).
 * Revluma never sees card numbers: only brand, last 4 and expiry.
 */

export type BillingCycle = "monthly" | "yearly";
export type PlanId = "starter" | "premium" | "enterprise";

export interface PlanDefinition {
  id: PlanId;
  name: string;
  tier: 1 | 2 | 3;
  description: string;
  /** USD per month for each cycle. Null for custom pricing. */
  price: { monthly: number; yearly: number } | null;
  includes?: string;
  features: string[];
  recommended?: boolean;
}

export const ENTERPRISE_CONTACT_HREF = "mailto:hello@getrevluma.com?subject=Revluma%20Enterprise";
export const TRIAL_DAYS = 7;
export const YEARLY_SAVING_LABEL = "Save 20%";

export const PLAN_CATALOG: PlanDefinition[] = [
  {
    id: "starter",
    name: "Starter",
    tier: 1,
    description: "For merchants getting started with operational intelligence.",
    price: { monthly: 19, yearly: 15 },
    features: [
      "1 Shopify store",
      "Core store intelligence",
      "Automated signal monitoring",
      "Ranked Top Priorities",
      "Evidence and reasoning",
      "Essential Rev Intelligence access",
      "Basic historical findings",
      "Standard support",
    ],
  },
  {
    id: "premium",
    name: "Premium",
    tier: 2,
    recommended: true,
    description: "For growing merchants who want deeper intelligence.",
    price: { monthly: 29, yearly: 23 },
    includes: "Everything in Starter, plus:",
    features: [
      "Deeper business investigations",
      "Higher Rev Intelligence allowance",
      "More extensive historical analysis",
      "Advanced findings and prioritisation",
      "More detailed evidence exploration",
      "Advanced business performance insights",
      "Priority support",
    ],
  },
  {
    id: "enterprise",
    name: "Enterprise",
    tier: 3,
    description: "For established businesses with complex requirements.",
    price: null,
    features: [
      "Custom intelligence allowances",
      "Multi-store capabilities",
      "Dedicated onboarding",
      "Custom reporting requirements",
      "Dedicated account support",
      "Custom commercial agreements",
    ],
  },
];

export function planById(id: string | null | undefined): PlanDefinition | undefined {
  const key = String(id ?? "").trim().toLowerCase();
  const alias: Record<string, PlanId> = { growth: "starter", scale: "premium" };
  return PLAN_CATALOG.find((plan) => plan.id === (alias[key] ?? key));
}

/** Backend uses "annual"; the UI says "yearly". */
export function toBackendCycle(cycle: BillingCycle): "monthly" | "annual" {
  return cycle === "yearly" ? "annual" : "monthly";
}
export function fromBackendCycle(cycle: string | null | undefined): BillingCycle {
  return cycle === "annual" || cycle === "yearly" ? "yearly" : "monthly";
}

// ── API shapes ──────────────────────────────────────────────────────────────

export type CardBrand = "visa" | "mastercard" | "verve" | "amex" | "discover" | "card";

export interface CardSummary {
  brand: CardBrand;
  last4: string | null;
  exp_month: number | null;
  exp_year: number | null;
  bank: string | null;
  channel: string | null;
  country: string | null;
}

export interface CardOnFile extends CardSummary {
  last_used_at: string | null;
}

export interface PaymentMethodsResponse {
  default: CardOnFile | null;
  last_payment_at: string | null;
}

export interface InvoiceLineItem {
  description: string;
  quantity: number;
  unit_amount: number;
  amount: number;
}

export interface Invoice {
  id: string;
  number: string;
  status: "paid" | "refunded";
  issued_at: string | null;
  paid_at: string | null;
  plan: string | null;
  plan_name: string;
  billing_cycle: "monthly" | "annual";
  period_start: string | null;
  period_end: string | null;
  currency: string;
  subtotal: number;
  tax: number;
  total: number;
  amount_paid: number;
  line_items: InvoiceLineItem[];
  payment: { provider: string; reference: string | null; channel: string | null; card: CardSummary | null };
  bill_to: { name: string | null; email: string | null };
}

export interface SubscriptionSummary {
  plan: string;
  billing_cycle: string | null;
  status: string;
  current_period_end: string | null;
  trial_ends_at?: string | null;
  cancelled_at?: string | null;
  created_at?: string | null;
  /** Computed server-side by `resolveSubscriptionState`; absent on older builds. */
  read_only?: boolean;
  days_remaining?: number | null;
  reason?: string | null;
}

interface Envelope<T> { success: boolean; data: T }

const quiet = { skipAuthRedirect: true } as const;

export async function fetchSubscription(): Promise<SubscriptionSummary | null> {
  const res = await api.get<Envelope<SubscriptionSummary>>("/billing/subscription", undefined, quiet);
  return res.data?.data ?? null;
}

export async function fetchInvoices(): Promise<Invoice[]> {
  const res = await api.get<Envelope<Invoice[]>>("/billing/invoices", undefined, quiet);
  return Array.isArray(res.data?.data) ? res.data.data : [];
}

export async function fetchInvoice(id: string): Promise<Invoice | null> {
  const res = await api.get<Envelope<Invoice>>(`/billing/invoices/${encodeURIComponent(id)}`, undefined, quiet);
  return res.data?.data ?? null;
}

/**
 * Download an invoice as a PDF.
 *
 * Deliberately a fetch + blob rather than a plain `<a href>` to the endpoint: the
 * route is behind `authenticateToken`, and a browser navigation cannot attach the
 * `Authorization` header. A link would land the merchant on a 401 JSON page
 * instead of a document.
 *
 * The server answers with a credit note for a refunded invoice, so one function
 * covers both documents and the caller does not need to know which it will get.
 */
export async function downloadInvoicePdf(invoice: Invoice): Promise<void> {
  const token = getAccessToken();
  const res = await fetch(
    `${getApiBaseUrl()}/billing/invoices/${encodeURIComponent(invoice.id)}/pdf`,
    { headers: token ? { Authorization: `Bearer ${token}` } : {} },
  );
  if (!res.ok) {
    throw new Error(res.status === 404 ? "Invoice not found." : "Could not download the invoice.");
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${invoice.status === "refunded" ? "credit-note" : "invoice"}-${invoice.number}.pdf`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoke on the next tick: Safari aborts the download if the URL disappears
  // while it is still reading it.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** What a plan change costs today, before the merchant commits to it. */
export interface PlanChangeQuote {
  direction: "upgrade" | "downgrade" | "same";
  due: number;
  credit: number;
  charge: number;
  creditForward: number;
  currency: string;
  tax: number;
  tax_label: string | null;
  tax_note: string | null;
  total_due: number;
  daysRemaining?: number;
  description: string;
}

export async function fetchPlanChangeQuote(
  plan: Exclude<PlanId, "enterprise">,
  cycle: BillingCycle,
): Promise<PlanChangeQuote | null> {
  const res = await api.get<Envelope<PlanChangeQuote>>(
    `/billing/plan-change/quote?plan=${encodeURIComponent(plan)}&billing_cycle=${cycle === "yearly" ? "annual" : "monthly"}`,
    undefined,
    quiet,
  );
  return res.data?.data ?? null;
}

export async function fetchPaymentMethods(): Promise<PaymentMethodsResponse> {
  const res = await api.get<Envelope<PaymentMethodsResponse>>("/billing/payment-methods", undefined, quiet);
  return res.data?.data ?? { default: null, last_payment_at: null };
}

export async function startTrial(plan: PlanId, cycle: BillingCycle): Promise<void> {
  await api.post("/billing/start-trial", { plan, billing_cycle: toBackendCycle(cycle) }, quiet);
}

// ── Subscription state ──────────────────────────────────────────────────────

export type PlanState = "none" | "trialing" | "active" | "past_due" | "expired" | "cancelled" | "refunded";

/**
 * The plan card's state, which is the billing page's answer to the same
 * question the banner asks.
 *
 * It used to read `status` alone, which meant the settings page said "Free
 * trial" with a smiling badge for a workspace whose trial had ended months ago —
 * the banner and the billing page disagreed about the same account, and the
 * merchant had no way to tell which was lying. The date decides here too, using
 * the one classifier the rest of the dashboard already trusts.
 *
 * `expired` is its own state rather than folded into `cancelled`: a trial that
 * ran out and a subscription someone stopped are different stories, and the
 * page offers a different next step for each.
 */
export function planStateOf(sub: SubscriptionSummary | null | undefined, now: Date = new Date()): PlanState {
  if (!sub || !planById(sub.plan) || sub.plan === "free") return "none";
  const snapshot = snapshotFromSubscription(
    {
      status: sub.status,
      read_only: (sub as { read_only?: boolean }).read_only,
      days_remaining: (sub as { days_remaining?: number | null }).days_remaining,
      trial_ends_at: sub.trial_ends_at ?? null,
      current_period_end: sub.current_period_end ?? null,
      plan: sub.plan,
    },
    now,
  );
  return snapshot?.status ?? "none";
}

/** The one action that makes sense on each plan card. */
export type PlanCta =
  | { kind: "current"; label: string }
  | { kind: "trial"; label: string }
  | { kind: "checkout"; label: string; quiet?: boolean }
  | { kind: "change"; label: string; quiet?: boolean; direction: "upgrade" | "downgrade" | "same" }
  | { kind: "contact"; label: string };

export function planCta(plan: PlanDefinition, sub: SubscriptionSummary | null, cycle: BillingCycle): PlanCta {
  if (plan.id === "enterprise") return { kind: "contact", label: "Contact sales" };
  const state = planStateOf(sub);
  const current = planById(sub?.plan);
  const sameCycle = fromBackendCycle(sub?.billing_cycle) === cycle;

  // Nothing has ever been paid: a trial, a lapsed trial, or a workspace that has
  // not chosen. All three start with a checkout, because a checkout is how the
  // first card gets saved.
  if (state === "none") return { kind: "trial", label: "Start free trial" };

  /**
   * A live plan changes through `/plan-change`, never through checkout.
   *
   * This used to route every action to `/dashboard/checkout`, which the server
   * refuses with a 409 while a plan is active — the "upgrade endpoint" the error
   * message named did not exist, so an upgrade simply could not be completed.
   * `plan-change` charges the prorated difference against the saved card.
   */
  const live = state === "active" || state === "past_due";

  if (current?.id === plan.id) {
    if (state === "active" && sameCycle) return { kind: "current", label: "Current plan" };
    // Changing cycle on the plan you already have is still a paid change.
    if (live) return { kind: "change", label: cycle === "yearly" ? "Switch to yearly" : "Switch to monthly", direction: "same" };
    // A live trial and a lapsed one have both never been charged, so both are a
    // first purchase. "Resubscribe" is only honest for a plan that was paid for
    // and then cancelled.
    if (state === "trialing" || state === "expired") return { kind: "checkout", label: "Subscribe now" };
    return { kind: "checkout", label: "Resubscribe" };
  }

  if (live) {
    const upgrade = (current?.tier ?? 0) < plan.tier;
    return upgrade
      ? { kind: "change", label: `Upgrade to ${plan.name}`, direction: "upgrade" }
      : { kind: "change", label: `Switch to ${plan.name}`, quiet: true, direction: "downgrade" };
  }

  /**
   * trialing or expired on a different plan: there is no card on file yet.
   *
   * A lapsed trial has never been charged, so "Subscribe now" names a first
   * purchase honestly. "Resubscribe" would imply a subscription that never
   * existed, and "Choose a plan" was vaguer than it needed to be — the plan is
   * right there on the card.
   */
  return { kind: "checkout", label: "Subscribe now" };
}

// ── Formatting ──────────────────────────────────────────────────────────────

/** Minor units to "$29.00" / "₦29,000.00", in the invoice's own currency. */
export function formatMoney(minor: number, currency = "USD", locale?: string): string {
  const value = Number.isFinite(minor) ? minor / 100 : 0;
  if (!locale) {
    const formatted = formatCurrency(value, currency, { fractionDigits: 2 });
    if (formatted) return formatted;
  }
  try {
    return new Intl.NumberFormat(locale ?? "en-US", { style: "currency", currency: currency.toUpperCase() }).format(value);
  } catch {
    return `${currency.toUpperCase()} ${value.toFixed(2)}`;
  }
}

/** "Nov 20, 2026"; null when the value is missing or invalid (never a fake date). */
export function formatBillingDate(value: string | null | undefined, locale?: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(locale ?? "en-US", { year: "numeric", month: "short", day: "numeric" }).format(date);
}

export function formatPeriod(start: string | null, end: string | null): string | null {
  const from = formatBillingDate(start);
  const to = formatBillingDate(end);
  if (from && to) return `${from} – ${to}`;
  return from ?? to;
}

const BRAND_LABELS: Record<CardBrand, string> = {
  visa: "Visa",
  mastercard: "Mastercard",
  verve: "Verve",
  amex: "American Express",
  discover: "Discover",
  card: "Card",
};

export function brandLabel(brand: string | null | undefined): string {
  return BRAND_LABELS[(brand ?? "card") as CardBrand] ?? "Card";
}

export function channelLabel(channel: string | null | undefined): string | null {
  const labels: Record<string, string> = {
    card: "Card",
    bank: "Bank account",
    bank_transfer: "Bank transfer",
    ussd: "USSD",
    mobile_money: "Mobile money",
    apple_pay: "Apple Pay",
    qr: "QR",
    eft: "EFT",
  };
  if (!channel) return null;
  return labels[channel] ?? channel.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

export function formatExpiry(card: Pick<CardSummary, "exp_month" | "exp_year">): string | null {
  if (!card.exp_month || !card.exp_year) return null;
  return `${String(card.exp_month).padStart(2, "0")}/${String(card.exp_year).slice(-2)}`;
}

/** Short description for a payment: "Visa •••• 4081", "Bank transfer", ... */
export function describePayment(card: CardSummary | null | undefined, channel?: string | null): string {
  if (card?.last4) return `${brandLabel(card.brand)} •••• ${card.last4}`;
  return channelLabel(card?.channel ?? channel) ?? "Paystack";
}

/** Expired, expiring within 60 days, or fine. */
export function expiryStatus(card: Pick<CardSummary, "exp_month" | "exp_year">, now = new Date()): "expired" | "expiring" | "ok" | "unknown" {
  if (!card.exp_month || !card.exp_year) return "unknown";
  // Cards are valid through the last day of the expiry month.
  const lastValid = new Date(card.exp_year, card.exp_month, 0, 23, 59, 59);
  if (lastValid < now) return "expired";
  const soon = new Date(now);
  soon.setDate(soon.getDate() + 60);
  return lastValid <= soon ? "expiring" : "ok";
}

// ── Export and print ────────────────────────────────────────────────────────

function csvCell(value: string | number | null | undefined): string {
  const text = value == null ? "" : String(value);
  // Neutralise spreadsheet formulas and quote everything.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function invoicesToCsv(invoices: Invoice[]): string {
  const header = ["Invoice", "Status", "Issued", "Plan", "Billing", "Period start", "Period end", "Amount", "Currency", "Payment", "Reference"];
  const rows = invoices.map((invoice) => [
    invoice.number,
    invoice.status,
    invoice.issued_at?.slice(0, 10) ?? "",
    invoice.plan_name,
    invoice.billing_cycle === "annual" ? "Yearly" : "Monthly",
    invoice.period_start?.slice(0, 10) ?? "",
    invoice.period_end?.slice(0, 10) ?? "",
    (invoice.total / 100).toFixed(2),
    invoice.currency,
    describePayment(invoice.payment.card, invoice.payment.channel),
    invoice.payment.reference ?? "",
  ]);
  return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
}

export function downloadTextFile(filename: string, contents: string, type = "text/csv;charset=utf-8") {
  const blob = new Blob([contents], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeHtml(value: string | number | null | undefined): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Standalone, printable invoice document (the browser's "Save as PDF" makes the PDF). */
export function invoiceDocumentHtml(invoice: Invoice): string {
  const money = (minor: number) => escapeHtml(formatMoney(minor, invoice.currency));
  const status = invoice.status === "refunded" ? "Refunded" : "Paid";
  const rows = invoice.line_items
    .map((item) => `<tr><td>${escapeHtml(item.description)}<div class="sub">${escapeHtml(formatPeriod(invoice.period_start, invoice.period_end) ?? "")}</div></td><td class="num">${escapeHtml(item.quantity)}</td><td class="num">${money(item.unit_amount)}</td><td class="num">${money(item.amount)}</td></tr>`)
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(invoice.number)} · Revluma invoice</title>
<style>
*{box-sizing:border-box}body{margin:0;font:14px/1.5 "Instrument Sans",system-ui,-apple-system,"Segoe UI",sans-serif;color:#17191f;background:#fff}
.page{max-width:760px;margin:0 auto;padding:48px 40px}
.top{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;padding-bottom:28px;border-bottom:1px solid #e6e6ec}
.brand{font-size:22px;font-weight:700;letter-spacing:-.02em;color:#1f06ac}.muted{color:#5b5f6b}.sub{color:#80848f;font-size:12.5px}
h1{margin:0;font-size:26px;letter-spacing:-.02em}.badge{display:inline-block;margin-top:6px;padding:2px 10px;border-radius:999px;font-size:12px;font-weight:600;border:1px solid #b7e4c7;background:#ecfdf3;color:#067647}
.badge.refunded{border-color:#e6e6ec;background:#f5f5f7;color:#5b5f6b}
.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:24px;padding:28px 0;border-bottom:1px solid #e6e6ec}
.label{font-size:11.5px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:#80848f;margin-bottom:4px}
table{width:100%;border-collapse:collapse;margin-top:28px}th{font-size:11.5px;letter-spacing:.06em;text-transform:uppercase;color:#80848f;text-align:left;padding:0 0 10px;border-bottom:1px solid #e6e6ec}
td{padding:14px 0;border-bottom:1px solid #f0f0f3;vertical-align:top}.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.totals{margin-left:auto;width:280px;margin-top:16px}.totals div{display:flex;justify-content:space-between;padding:6px 0;font-variant-numeric:tabular-nums}
.totals .total{border-top:1px solid #e6e6ec;margin-top:6px;padding-top:12px;font-weight:700;font-size:16px}
.foot{margin-top:40px;padding-top:20px;border-top:1px solid #e6e6ec;color:#80848f;font-size:12.5px}
@media print{.page{padding:0}@page{margin:18mm}}
</style></head><body><div class="page">
<div class="top"><div><div class="brand">Revluma</div><div class="sub">Operational intelligence for Shopify</div></div>
<div style="text-align:right"><h1>Invoice</h1><div class="muted">${escapeHtml(invoice.number)}</div><span class="badge ${invoice.status}">${status}</span></div></div>
<div class="grid">
<div><div class="label">Billed to</div><div><strong>${escapeHtml(invoice.bill_to.name ?? "Your workspace")}</strong></div><div class="muted">${escapeHtml(invoice.bill_to.email ?? "")}</div></div>
<div><div class="label">From</div><div><strong>Revluma</strong></div><div class="muted">Payments processed by Paystack</div></div>
<div><div class="label">Date issued</div><div>${escapeHtml(formatBillingDate(invoice.issued_at) ?? "-")}</div></div>
<div><div class="label">Date paid</div><div>${escapeHtml(formatBillingDate(invoice.paid_at) ?? "-")}</div></div>
<div><div class="label">Payment method</div><div>${escapeHtml(describePayment(invoice.payment.card, invoice.payment.channel))}</div></div>
<div><div class="label">Reference</div><div style="font-family:ui-monospace,monospace;font-size:12.5px">${escapeHtml(invoice.payment.reference ?? "-")}</div></div>
</div>
<table><thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Unit price</th><th class="num">Amount</th></tr></thead><tbody>${rows}</tbody></table>
<div class="totals"><div><span class="muted">Subtotal</span><span>${money(invoice.subtotal)}</span></div><div><span class="muted">Tax</span><span>${money(invoice.tax)}</span></div>
<div class="total"><span>Total</span><span>${money(invoice.total)}</span></div><div><span class="muted">Amount paid</span><span>${money(invoice.amount_paid)}</span></div></div>
<div class="foot">Amounts in ${escapeHtml(invoice.currency)}. Thank you for building with Revluma.</div>
</div><script>window.addEventListener("load",function(){setTimeout(function(){window.print()},150)})</script></body></html>`;
}

/**
 * Opens the invoice in a print window; returns false when pop-ups are blocked.
 *
 * Superseded by `downloadInvoicePdf`, which fetches a real server-rendered PDF.
 * Kept because `invoiceDocumentHtml` is still the readable fallback for a browser
 * that cannot download, and because removing a public helper to save a line is a
 * worse trade than leaving a documented one behind.
 */
export function printInvoice(invoice: Invoice): boolean {
  const win = window.open("", "_blank", "width=860,height=1000");
  if (!win) return false;
  win.opener = null;
  win.document.open();
  win.document.write(invoiceDocumentHtml(invoice));
  win.document.close();
  return true;
}

// ── Plan changes, cancellation, past-due recovery ───────────────────────────
//
// These are the endpoints that make billing close. Before them the dashboard
// sent every action to `/dashboard/checkout`, which the server refuses with a
// 409 while a plan is active — so an upgrade had nowhere to go.

export interface PlanChangeResult {
  plan: string;
  billing_cycle: string;
  direction: "upgrade" | "downgrade" | "same";
  due_today_minor: number;
  credit_remaining_minor: number;
  period_end: string | null;
  recurring: boolean;
  old_subscription_disabled: boolean;
}

export class PlanChangePaymentRequired extends Error {
  constructor(
    readonly authorizationUrl: string | null,
    readonly dueTodayMinor: number | null,
    readonly reference: string | null,
  ) {
    super("Payment required to change plan");
    this.name = "PlanChangePaymentRequired";
  }
}

/**
 * Change plan.
 *
 * Resolves on success. Throws `PlanChangePaymentRequired` when Paystack wants the
 * merchant in a browser (3-D Secure on a repeat charge), carrying the URL — the
 * caller redirects rather than showing an error, because nothing has failed.
 */
export async function changePlan(plan: PlanId, cycle: BillingCycle): Promise<PlanChangeResult> {
  const res = await api.post<Envelope<PlanChangeResult> & { data?: PlanChangeResult }>(
    "/billing/subscriptions/plan-change",
    { plan, billing_cycle: toBackendCycle(cycle) },
    quiet,
  );
  const payload = res.data as unknown as {
    success?: boolean;
    data?: PlanChangeResult;
    code?: string;
    error?: string;
    detail?: { authorization_url?: string | null; due_today_minor?: number | null; reference?: string | null };
  };
  if (payload?.code === "PAYMENT_REQUIRED") {
    throw new PlanChangePaymentRequired(
      payload.detail?.authorization_url ?? null,
      payload.detail?.due_today_minor ?? null,
      payload.detail?.reference ?? null,
    );
  }
  if (!payload?.data) throw new Error(payload?.error || "Could not change plan.");
  return payload.data;
}

/**
 * Turn off auto-renewal.
 *
 * Returns whether Paystack actually stopped the debits. `needsAttention` means
 * the local record says cancelled but the card may still be chargeable — worth
 * telling the merchant, because the alternative is a charge they did not expect.
 */
export async function cancelPlan(): Promise<{ periodEnd: string | null; paystackDisabled: boolean; needsAttention: boolean }> {
  const res = await api.post<{ success?: boolean; data?: { period_end?: string | null; paystack_disabled?: boolean; needs_attention?: boolean } }>(
    "/billing/subscriptions/cancel",
    {},
    quiet,
  );
  const data = res.data?.data;
  return {
    periodEnd: data?.period_end ?? null,
    paystackDisabled: data?.paystack_disabled === true,
    needsAttention: data?.needs_attention === true,
  };
}

/**
 * Retry a failed payment.
 *
 * Paystack does not retry a failed subscription charge — it waits a month — so
 * this button is the retry. Returns the URL when the bank wants the merchant to
 * confirm before the charge completes.
 */
export async function retryFailedPayment(): Promise<{ paid: boolean; authorizationUrl?: string | null; periodEnd?: string | null }> {
  const res = await api.post<{ success?: boolean; code?: string; data?: { authorization_url?: string | null; period_end?: string | null }; reason?: string }>(
    "/billing/subscriptions/retry-payment",
    {},
    quiet,
  );
  const payload = res.data;
  if (payload?.code === "PAYMENT_REQUIRED") {
    return { paid: false, authorizationUrl: payload.data?.authorization_url ?? null };
  }
  if (!payload?.success) throw new Error(payload?.reason || "The payment could not be completed.");
  return { paid: true, periodEnd: payload.data?.period_end ?? null };
}

/** The hosted page where a live subscription's card can actually be replaced. */
export async function fetchCardUpdateLink(): Promise<string | null> {
  try {
    const res = await api.get<Envelope<{ url: string }>>("/subscriptions/card-update-link", undefined, quiet);
    return res.data?.data?.url ?? null;
  } catch {
    // No recurring subscription, or Paystack is down. The caller falls back to
    // support; an error toast here would be noise on a page they can still use.
    return null;
  }
}

export interface CheckoutInitializeResult {
  authorization_url: string | null;
  access_code: string | null;
  public_key: string | null;
  reference: string;
  plan: string;
  billing_cycle: string;
}

export type CheckoutVerifyResult =
  | {
      pending: false;
      plan: string;
      billing_cycle: string;
      status: string;
      recurring: boolean;
      already_verified?: boolean;
    }
  | {
      pending: true;
      message: string;
    };

export async function initializeCheckout(
  plan: "starter" | "premium",
  billingCycle: "monthly" | "annual",
): Promise<CheckoutInitializeResult> {
  const res = await api.post<{ success?: boolean; data?: CheckoutInitializeResult; error?: string }>(
    "/subscriptions/initialize",
    { plan, billing_cycle: billingCycle, currency: "USD" },
    { skipAuthRedirect: true },
  );
  if (!res.data?.data) {
    throw new Error(res.data?.error || "Could not start checkout. Please try again.");
  }
  return res.data.data;
}

export async function verifyCheckoutPayment(reference: string): Promise<CheckoutVerifyResult> {
  const res = await api.get<{
    success?: boolean;
    pending?: boolean;
    error?: string;
    message?: string;
    data?: {
      plan?: string;
      billing_cycle?: string;
      status?: string;
      recurring?: boolean;
      already_verified?: boolean;
    };
  }>(`/subscriptions/verify/${encodeURIComponent(reference)}`, undefined, { skipAuthRedirect: true });

  if (res.status === 202 || res.data?.pending) {
    return {
      pending: true,
      message:
        res.data?.error ||
        res.data?.message ||
        "Waiting for bank confirmation. We will activate your plan as soon as Paystack confirms it.",
    };
  }

  const data = res.data?.data;
  if (!res.data?.success || !data) {
    throw new Error(res.data?.error || "Payment could not be verified. Please contact support@getrevluma.com.");
  }

  return {
    pending: false,
    plan: data.plan || "starter",
    billing_cycle: data.billing_cycle || "monthly",
    status: data.status || "active",
    recurring: data.recurring === true,
    already_verified: data.already_verified,
  };
}

export interface CardUpdateInitializeResult {
  access_code: string | null;
  public_key: string | null;
  reference: string;
  authorization_url: string | null;
}

export interface CardUpdateCompleteResult {
  updated: boolean;
  already_completed?: boolean;
  card: CardSummary | null;
  old_subscription_disabled: boolean;
  refunded?: boolean;
}

export async function initializeCardUpdate(): Promise<CardUpdateInitializeResult> {
  const res = await api.post<Envelope<CardUpdateInitializeResult>>(
    "/subscriptions/card-update-initialize",
    {},
    quiet,
  );
  if (!res.data?.data) {
    throw new Error("Could not initialize card replacement.");
  }
  return res.data.data;
}

export async function completeCardUpdate(reference: string): Promise<CardUpdateCompleteResult> {
  const res = await api.post<Envelope<CardUpdateCompleteResult>>(
    "/subscriptions/card-update-complete",
    { reference },
    quiet,
  );
  if (!res.data?.data) {
    throw new Error("Could not finish replacing your card.");
  }
  return res.data.data;
}

// ── Billing details (the invoicing identity) ────────────────────────────────

export interface BillingProfile {
  legal_name: string | null;
  email: string | null;
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  state_region: string | null;
  postal_code: string | null;
  country: string | null;
  tax_id: string | null;
  tax_id_type: string | null;
}

export const EMPTY_BILLING_PROFILE: BillingProfile = {
  legal_name: null, email: null, address_line1: null, address_line2: null,
  city: null, state_region: null, postal_code: null, country: null,
  tax_id: null, tax_id_type: null,
};

export interface BillingInformation {
  profile: BillingProfile | null;
  /** What the invoice says if the merchant has saved nothing. */
  fallback: { name: string | null; email: string | null };
  country_hint: string | null;
}

export async function fetchBillingInformation(): Promise<BillingInformation> {
  const res = await api.get<Envelope<BillingInformation>>("/billing/billing-information", undefined, quiet);
  return res.data?.data ?? { profile: null, fallback: { name: null, email: null }, country_hint: null };
}

export async function saveBillingInformation(profile: BillingProfile): Promise<BillingProfile> {
  const res = await api.put<Envelope<{ profile: BillingProfile }>>("/billing/billing-information", profile, quiet);
  return res.data?.data?.profile ?? profile;
}

/**
 * Everything the Billing surface needs, fetched once.
 *
 * The four tabs used to fetch independently — Overview pulled subscription, card
 * and invoices; Plan pulled the subscription again; Payment methods pulled the
 * card again — so opening Billing issued up to six requests for three facts and
 * each tab could show a different snapshot. One loader, one truth, and a single
 * retry that fixes all of them.
 */
export interface BillingSnapshot {
  subscription: SubscriptionSummary | null;
  card: CardOnFile | null;
  invoices: Invoice[];
  /** Per-source failure, so one dead endpoint does not blank the whole page. */
  failed: { subscription: boolean; card: boolean; invoices: boolean };
}

export async function fetchBillingSnapshot(): Promise<BillingSnapshot> {
  const [sub, methods, invoices] = await Promise.allSettled([
    fetchSubscription(),
    fetchPaymentMethods(),
    fetchInvoices(),
  ]);
  return {
    subscription: sub.status === "fulfilled" ? sub.value : null,
    card: methods.status === "fulfilled" ? methods.value.default : null,
    invoices: invoices.status === "fulfilled" ? invoices.value : [],
    failed: {
      subscription: sub.status === "rejected",
      card: methods.status === "rejected",
      invoices: invoices.status === "rejected",
    },
  };
}
