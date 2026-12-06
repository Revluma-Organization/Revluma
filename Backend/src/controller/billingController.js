/**
 * Billing records for the dashboard: invoices and the card on file.
 *
 * Every invoice is a successful Paystack payment row (payment_transactions)
 * of the caller's workspace. Owner-only, like the rest of billing, and the
 * organization always comes from the session, never from the request.
 */

const logger = require('../utils/logger');
const { prisma } = require('../configs/database');
const { getAuthenticatedOrg } = require('./subscriptionController');
const { INVOICE_STATUSES, UUID_RE, toInvoice, safeCardFromAuthorization } = require('../utils/billingRecords');
const { renderInvoicePdf, renderCreditNotePdf } = require('../services/invoiceDocument');
const { quotePlanChange, describeQuote } = require('../services/proration');
const { computeTax, taxNote } = require('../services/tax');

const INVOICE_SELECT = {
  id:                 true,
  paystack_reference: true,
  plan:               true,
  amount_kobo:        true,
  currency:           true,
  status:             true,
  metadata:           true,
  created_at:         true,
};

const MAX_INVOICES = 100;

function billTo(org, user) {
  return {
    name:  org.company_name || null,
    email: typeof user?.email === 'string' ? user.email : null,
  };
}

// GET /api/v1/billing/invoices
exports.listInvoices = async (req, res, next) => {
  try {
    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);
    const rows = await prisma.payment_transactions.findMany({
      where:   { organization_id: org.id, status: { in: INVOICE_STATUSES } },
      orderBy: { created_at: 'desc' },
      take:    MAX_INVOICES,
      select:  INVOICE_SELECT,
    });
    const customer = billTo(org, req.user);
    return res.status(200).json({
      success: true,
      data: rows.map((row) => ({ ...toInvoice(row), bill_to: customer })),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Billing country for a workspace, used to decide tax on new invoices.
 *
 * A missing or unrecognised country is not an error: `computeTax` returns 0%
 * and a reason, so the invoice says "not collected" instead of inventing a rate.
 */
async function billingCountry(organizationId) {
  const org = await prisma.organizations.findUnique({
    where: { id: organizationId },
    select: { country: true },
  });
  return org?.country || null;
}

/**
 * GET /api/v1/billing/invoices/:id/pdf
 *
 * The document, not the JSON. Same ownership rule as `getInvoice`: the row is
 * scoped by organization, so another workspace's invoice is a plain 404.
 *
 * Rendered on demand rather than stored. An invoice is a deterministic function
 * of the row, so there is nothing to keep in sync and nothing to go stale when
 * the layout changes.
 */
exports.getInvoicePdf = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (typeof id !== 'string' || !UUID_RE.test(id)) {
      return res.status(404).json({ success: false, error: 'Invoice not found.' });
    }
    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);
    const row = await prisma.payment_transactions.findFirst({
      where:  { id, organization_id: org.id, status: { in: INVOICE_STATUSES } },
      select: INVOICE_SELECT,
    });
    if (!row) return res.status(404).json({ success: false, error: 'Invoice not found.' });

    const invoice = { ...toInvoice(row), bill_to: billTo(org, req.user) };
    if (row.status === 'refunded') {
      const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
      const reversal = meta.reversal && typeof meta.reversal === 'object' ? meta.reversal : {};
      const pdf = renderCreditNotePdf(invoice, {
        refund: {
          amount: invoice.total,
          status: 'processed',
          refund_reference: reversal.refund_reference || null,
        },
        reason: 'Refund',
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="credit-note-${invoice.number}.pdf"`);
      return res.status(200).send(pdf);
    }

    const pdf = renderInvoicePdf(invoice);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="invoice-${invoice.number}.pdf"`);
    return res.status(200).send(pdf);
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/billing/plan-change/quote?plan=premium&billing_cycle=monthly
 *
 * What a plan change costs right now, computed before the merchant commits.
 * The dashboard uses this to show "$9.03 today" instead of "$29", which is the
 * difference between an upgrade that completes and one that gets abandoned at
 * the card form.
 *
 * A quote is advisory: the charge is always recomputed server-side at the moment
 * it is taken, because a quote from ten minutes ago is not a promise.
 */
exports.getPlanChangeQuote = async (req, res, next) => {
  try {
    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);
    const toPlan = String(req.query.plan || '').toLowerCase();
    const toCycle = req.query.billing_cycle === 'annual' ? 'annual' : 'monthly';

    const sub = await prisma.subscriptions.findUnique({
      where: { organization_id: org.id },
      select: { plan: true, billing_cycle: true, status: true, current_period_start: true, current_period_end: true },
    });

    if (!sub || !['active', 'trialing', 'past_due'].includes(sub.status)) {
      return res.status(409).json({
        success: false,
        error: 'No active plan to change from. Start a subscription instead.',
        code: 'NO_ACTIVE_PLAN',
      });
    }

    const quote = quotePlanChange({
      fromPlan: sub.plan,
      fromCycle: sub.billing_cycle === 'annual' ? 'annual' : 'monthly',
      toPlan,
      toCycle,
      periodStart: sub.current_period_start,
      periodEnd: sub.current_period_end,
    });

    if (!quote.ok) {
      return res.status(400).json({ success: false, error: 'Unknown plan.', code: 'UNKNOWN_PLAN' });
    }

    // Tax on the amount actually being charged today, not on the full plan
    // price: an upgrade mid-cycle is a smaller taxable amount than a fresh
    // subscription, and quoting tax on the headline price would overstate it.
    const country = await billingCountry(org.id);
    const tax = computeTax(quote.due, country);

    return res.status(200).json({
      success: true,
      data: {
        ...quote,
        tax: tax.tax,
        tax_label: tax.label,
        tax_note: taxNote(tax),
        total_due: tax.total,
        description: describeQuote(quote),
      },
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/v1/billing/invoices/:id
exports.getInvoice = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (typeof id !== 'string' || !UUID_RE.test(id)) {
      return res.status(404).json({ success: false, error: 'Invoice not found.' });
    }
    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);
    // Scoped by organization: another workspace's invoice id is a plain 404.
    const row = await prisma.payment_transactions.findFirst({
      where:  { id, organization_id: org.id, status: { in: INVOICE_STATUSES } },
      select: INVOICE_SELECT,
    });
    if (!row) return res.status(404).json({ success: false, error: 'Invoice not found.' });
    return res.status(200).json({ success: true, data: { ...toInvoice(row), bill_to: billTo(org, req.user) } });
  } catch (error) {
    next(error);
  }
};

// GET /api/v1/billing/payment-methods
// The card used for the most recent successful payment. Paystack keeps the
// card itself; Revluma only knows brand, last 4 and expiry.
exports.getPaymentMethods = async (req, res, next) => {
  try {
    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);
    const rows = await prisma.payment_transactions.findMany({
      where:   { organization_id: org.id, status: 'success' },
      orderBy: { created_at: 'desc' },
      take:    12,
      select:  { id: true, metadata: true, created_at: true },
    });
    const latest = rows.find((row) => row.metadata && typeof row.metadata === 'object' && row.metadata.card);
    const card = latest ? safeCardFromAuthorization(latest.metadata.card) : null;
    if (!card) {
      return res.status(200).json({ success: true, data: { default: null, last_payment_at: rows[0]?.created_at || null } });
    }
    return res.status(200).json({
      success: true,
      data: {
        default: { ...card, last_used_at: latest.created_at || null },
        last_payment_at: rows[0]?.created_at || null,
      },
    });
  } catch (error) {
    if (!error.statusCode) logger.error('billing_payment_methods_failed', { error: error.message });
    next(error);
  }
};
