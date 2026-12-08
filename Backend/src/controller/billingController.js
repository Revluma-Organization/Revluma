/**
 * Billing records for the dashboard: invoices, billing details, and Shopify
 * Billing status.
 *
 * Subscriptions and billing are processed natively through Shopify App Billing.
 */

const logger = require('../utils/logger');
const { prisma } = require('../configs/database');
const { getAuthenticatedOrg } = require('./subscriptionController');
const { INVOICE_STATUSES, UUID_RE, toInvoice, safeCardFromAuthorization } = require('../utils/billingRecords');
const { renderInvoicePdf, renderCreditNotePdf } = require('../services/invoiceDocument');
const { quotePlanChange, describeQuote } = require('../services/proration');
const { computeTax, taxNote } = require('../services/tax');
const { findActiveShopifyStore, shopifyBillingManageUrl } = require('../services/shopifyBilling');

const INVOICE_SELECT = {
  id:                 true,
  external_reference: true,
  provider:           true,
  plan:               true,
  amount_cents:       true,
  currency:           true,
  status:             true,
  metadata:           true,
  created_at:         true,
};

const MAX_INVOICES = 100;

function billTo(org, user, profile = null) {
  const p = profile && typeof profile === 'object' ? profile : {};
  const line2 = [p.city, p.state_region, p.postal_code].filter(Boolean).join(', ');
  return {
    name:        p.legal_name || org.company_name || null,
    email:       p.email || (typeof user?.email === 'string' ? user.email : null),
    address:     p.address_line1 || null,
    address2:    [p.address_line2, line2].filter(Boolean).join(', ') || null,
    country:     p.country || null,
    tax_id:      p.tax_id || null,
    tax_id_type: p.tax_id_type || null,
  };
}

async function loadBillingProfile(organizationId) {
  if (!prisma.billing_profiles?.findUnique) return null;
  try {
    return await prisma.billing_profiles.findUnique({ where: { organization_id: organizationId } });
  } catch (error) {
    logger.warn('billing_profile_unavailable', { error_type: error?.code || 'lookup_failed' });
    return null;
  }
}

exports.listInvoices = async (req, res, next) => {
  try {
    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);
    const rows = await prisma.payment_transactions.findMany({
      where:   { organization_id: org.id, status: { in: INVOICE_STATUSES } },
      orderBy: { created_at: 'desc' },
      take:    MAX_INVOICES,
      select:  INVOICE_SELECT,
    });
    const customer = billTo(org, req.user, await loadBillingProfile(org.id));
    return res.status(200).json({
      success: true,
      data: rows.map((row) => ({ ...toInvoice(row), bill_to: customer })),
    });
  } catch (error) {
    next(error);
  }
};

async function billingCountry(organizationId) {
  const org = await prisma.organizations.findUnique({
    where: { id: organizationId },
    select: { country: true },
  });
  return org?.country || null;
}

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

    const invoice = { ...toInvoice(row), bill_to: billTo(org, req.user, await loadBillingProfile(org.id)) };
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
        shopify_managed: true,
      },
    });
  } catch (error) {
    next(error);
  }
};

exports.getInvoice = async (req, res, next) => {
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
    return res.status(200).json({
      success: true,
      data: { ...toInvoice(row), bill_to: billTo(org, req.user, await loadBillingProfile(org.id)) },
    });
  } catch (error) {
    next(error);
  }
};

exports.getPaymentMethods = async (req, res, next) => {
  try {
    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);
    const [rows, store] = await Promise.all([
      prisma.payment_transactions.findMany({
        where:   { organization_id: org.id, status: { in: ['success'] } },
        orderBy: { created_at: 'desc' },
        take:    12,
        select:  { id: true, metadata: true, created_at: true },
      }),
      findActiveShopifyStore(prisma, org.id).catch(() => null),
    ]);
    const latest = rows.find((row) => row.metadata && typeof row.metadata === 'object' && row.metadata.card);
    const card = latest ? safeCardFromAuthorization(latest.metadata.card) : null;
    const manageUrl = store?.shop_domain ? shopifyBillingManageUrl(store.shop_domain) : null;

    return res.status(200).json({
      success: true,
      data: {
        provider: 'shopify',
        managed_in_shopify: true,
        shop_domain: store?.shop_domain || null,
        manage_url: manageUrl,
        default: card ? { ...card, last_used_at: latest.created_at || null } : null,
        last_payment_at: rows[0]?.created_at || null,
      },
    });
  } catch (error) {
    if (!error.statusCode) logger.error('billing_payment_methods_failed', { error: error.message });
    next(error);
  }
};

const BILLING_FIELDS = [
  'legal_name', 'email', 'address_line1', 'address_line2', 'city',
  'state_region', 'postal_code', 'country', 'tax_id', 'tax_id_type',
];

const MAX_FIELD_LENGTH = 200;

function cleanBillingField(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().replace(/\s+/g, ' ');
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_FIELD_LENGTH);
}

exports.getBillingInformation = async (req, res, next) => {
  try {
    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);
    const profile = await loadBillingProfile(org.id);
    return res.status(200).json({
      success: true,
      data: {
        profile: profile ? Object.fromEntries(BILLING_FIELDS.map((f) => [f, profile[f] ?? null])) : null,
        fallback: { name: org.company_name || null, email: typeof req.user?.email === 'string' ? req.user.email : null },
        country_hint: org.country || null,
      },
    });
  } catch (error) {
    if (!error.statusCode) logger.error('billing_information_read_failed', { error: error.message });
    next(error);
  }
};

exports.updateBillingInformation = async (req, res, next) => {
  try {
    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);
    const body = req.body && typeof req.body === 'object' ? req.body : {};

    const data = {};
    for (const field of BILLING_FIELDS) {
      if (!(field in body)) continue;
      const cleaned = cleanBillingField(body[field]);
      if (cleaned === undefined) {
        return res.status(400).json({ success: false, error: `${field} must be text.` });
      }
      data[field] = cleaned;
    }

    if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
      return res.status(400).json({ success: false, error: 'Enter a valid email address.', field: 'email' });
    }

    if (!prisma.billing_profiles) {
      return res.status(503).json({ success: false, error: 'Billing details are unavailable right now.' });
    }

    const profile = await prisma.billing_profiles.upsert({
      where:  { organization_id: org.id },
      create: { organization_id: org.id, ...data },
      update: { ...data, updated_at: new Date() },
    });

    logger.info('billing_information_updated', { orgId: org.id, fields: Object.keys(data) });
    return res.status(200).json({
      success: true,
      data: { profile: Object.fromEntries(BILLING_FIELDS.map((f) => [f, profile[f] ?? null])) },
      message: 'Saved. Your next invoice will use these details.',
    });
  } catch (error) {
    if (!error.statusCode) logger.error('billing_information_update_failed', { error: error.message });
    next(error);
  }
};
