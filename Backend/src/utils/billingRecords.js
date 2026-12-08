/**
 * Billing records: turn payment transaction rows into merchant invoices.
 *
 * Subscriptions and invoices are billed through Shopify App Billing. Revluma
 * never sees or stores raw card numbers. Display-safe summary fields are kept
 * when present while any legacy gateway tokens are dropped.
 */

const PLAN_LABELS = { starter: 'Starter', premium: 'Premium' };

// Paystack's card_type / brand strings, normalised to the brands the dashboard
// has logos for. Anything unrecognised is shown as a generic card.
const BRAND_ALIASES = [
  ['visa', 'visa'],
  ['master', 'mastercard'],
  ['verve', 'verve'],
  ['american', 'amex'],
  ['amex', 'amex'],
  ['discover', 'discover'],
];

const INVOICE_STATUSES = ['success', 'refunded'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeBrand(raw) {
  const value = String(raw || '').trim().toLowerCase();
  if (!value) return 'card';
  const hit = BRAND_ALIASES.find(([needle]) => value.includes(needle));
  return hit ? hit[1] : 'card';
}

function cleanText(value, max = 60) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function cleanMonth(value) {
  const n = Number.parseInt(value, 10);
  return Number.isInteger(n) && n >= 1 && n <= 12 ? n : null;
}

function cleanYear(value) {
  const n = Number.parseInt(value, 10);
  if (!Number.isInteger(n)) return null;
  const year = n < 100 ? 2000 + n : n;
  return year >= 2000 && year <= 2100 ? year : null;
}

/**
 * Display-safe card details from a Paystack `authorization` object, or null
 * when the payment was not made with a card we can describe.
 */
function safeCardFromAuthorization(authorization) {
  if (!authorization || typeof authorization !== 'object') return null;
  const last4 = /^\d{4}$/.test(String(authorization.last4 || '')) ? String(authorization.last4) : null;
  const channel = cleanText(authorization.channel, 30);
  if (!last4 && !channel) return null;
  return {
    brand:     normalizeBrand(authorization.card_type || authorization.brand),
    last4,
    exp_month: cleanMonth(authorization.exp_month),
    exp_year:  cleanYear(authorization.exp_year),
    bank:      cleanText(authorization.bank),
    channel,
    country:   cleanText(authorization.country_code || authorization.country, 3),
  };
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function isoOrNull(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function addPeriod(start, cycle) {
  const end = new Date(start);
  if (cycle === 'annual') end.setFullYear(end.getFullYear() + 1);
  else end.setMonth(end.getMonth() + 1);
  return end;
}

/**
 * Stable, human-readable invoice number derived from the payment row:
 * RVL-<yyyymm>-<first 8 hex of the row id>. Same row, same number, always.
 */
function invoiceNumber(row) {
  const created = new Date(row.created_at || Date.now());
  const stamp = Number.isNaN(created.getTime())
    ? '000000'
    : `${created.getUTCFullYear()}${String(created.getUTCMonth() + 1).padStart(2, '0')}`;
  const suffix = String(row.id || '').replace(/-/g, '').slice(0, 8).toUpperCase() || 'UNKNOWN';
  return `RVL-${stamp}-${suffix}`;
}

/**
 * Shape a payment_transactions row as an invoice for the dashboard.
 *
 * `country` is the workspace's billing country, from `organizations.country`,
 * and it decides whether tax appears on the invoice. Prices are quoted
 * tax-exclusive, so the amount Paystack charged is the sum of the plan line and
 * the tax line, never both at once.
 *
 * Existing rows were charged with no tax, so a historic invoice must not sprout
 * a VAT line that was never collected. `metadata.tax_minor` is the record of what
 * was actually charged: absent means zero, which is the truth about every
 * invoice issued before this existed.
 */
function toInvoice(row, { country = null } = {}) {
  const meta = asObject(row.metadata);
  const plan = typeof row.plan === 'string' ? row.plan.toLowerCase() : null;
  const planName = PLAN_LABELS[plan] || 'Revluma';
  const cycle = meta.billing_cycle === 'annual' ? 'annual' : 'monthly';
  const rawMinor = row.amount_cents ?? row.amount_kobo;
  const amount = Number.isFinite(Number(rawMinor)) ? Number(rawMinor) : 0;
  const paidAt = isoOrNull(meta.paid_at) || isoOrNull(row.created_at);
  const periodStart = isoOrNull(meta.period_start) || paidAt;
  const periodEnd = isoOrNull(meta.period_end) || (periodStart ? addPeriod(periodStart, cycle).toISOString() : null);
  const card = meta.card && typeof meta.card === 'object' ? safeCardFromAuthorization(meta.card) : null;
  const description = `Revluma ${planName} plan, billed ${cycle === 'annual' ? 'yearly' : 'monthly'}`;

  // Tax actually charged on this row. Never recomputed, because the rate may
  // have changed since; the invoice has to match the money that moved.
  const chargedTax = Number.isFinite(Number(meta.tax_minor)) ? Number(meta.tax_minor) : 0;
  const taxLabel = typeof meta.tax_label === 'string' && meta.tax_label ? meta.tax_label : (chargedTax ? 'Tax' : null);
  const subtotal = amount - chargedTax;
  const provider = cleanText(row.provider, 30) || 'shopify';

  return {
    id:            row.id,
    number:        invoiceNumber(row),
    status:        row.status === 'refunded' ? 'refunded' : 'paid',
    issued_at:     isoOrNull(row.created_at),
    paid_at:       paidAt,
    plan,
    plan_name:     planName,
    billing_cycle: cycle,
    period_start:  periodStart,
    period_end:    periodEnd,
    currency:      String(row.currency || 'USD').toUpperCase(),
    subtotal:      subtotal,
    tax:           chargedTax,
    tax_label:     taxLabel,
    total:         amount,
    amount_paid:   row.status === 'refunded' ? 0 : amount,
    line_items: [
      { description, quantity: 1, unit_amount: subtotal, amount: subtotal },
      ...(chargedTax
        ? [{ description: taxLabel, quantity: 1, unit_amount: chargedTax, amount: chargedTax, kind: 'tax' }]
        : []),
    ],
    payment: {
      provider,
      reference: cleanText(row.external_reference || row.paystack_reference, 120),
      channel:   card?.channel || cleanText(meta.channel, 30) || (provider === 'shopify' ? 'shopify_billing' : null),
      card,
    },
  };
}

module.exports = {
  INVOICE_STATUSES,
  UUID_RE,
  normalizeBrand,
  safeCardFromAuthorization,
  invoiceNumber,
  toInvoice,
  addPeriod,
};
