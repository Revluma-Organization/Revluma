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
