// Invoices and billing provenance come from Shopify Billing transaction rows.
// Runs without a database: dependencies are stubbed before the controller loads.
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

const records = require(path.join(__dirname, '..', '..', 'utils', 'billingRecords.js'));

const ORG = 'org-12345678';
const OTHER_ORG = 'org-other';
const ROW_ID = '3f2a9c1e-7b4d-4c2a-9e1f-0a1b2c3d4e5f';
const rows = [
  {
    id: ROW_ID,
    organization_id: ORG,
    external_reference: 'gid://shopify/AppSubscription/1001',
    provider: 'shopify',
    plan: 'premium',
    amount_cents: 27600,
    currency: 'USD',
    status: 'success',
    created_at: new Date('2026-11-20T10:00:00Z'),
    metadata: {
      billing_cycle: 'annual',
      paid_at: '2026-11-20T10:00:00.000Z',
      period_start: '2026-11-20T10:00:00.000Z',
      period_end: '2027-11-20T10:00:00.000Z',
      channel: 'shopify_billing',
    },
  },
  {
    id: '11111111-2222-4333-8444-555555555555',
    organization_id: ORG,
    external_reference: 'gid://shopify/AppSubscription/1000',
    provider: 'shopify',
    plan: 'starter',
    amount_cents: 1900,
    currency: 'usd',
    status: 'success',
    created_at: new Date('2026-10-01T09:00:00Z'),
    metadata: { billing_cycle: 'monthly' },
  },
  {
    id: '99999999-2222-4333-8444-555555555555',
    organization_id: OTHER_ORG,
    external_reference: 'gid://shopify/AppSubscription/2000',
    provider: 'shopify',
    plan: 'starter',
    amount_cents: 1900,
    currency: 'USD',
    status: 'success',
    created_at: new Date('2026-11-21T09:00:00Z'),
    metadata: {},
  },
  {
    id: '88888888-2222-4333-8444-555555555555',
    organization_id: ORG,
    external_reference: 'gid://shopify/AppSubscription/1002',
    provider: 'shopify',
    plan: 'starter',
    amount_cents: 1900,
    currency: 'USD',
    status: 'pending',
    created_at: new Date('2026-11-22T09:00:00Z'),
    metadata: {},
  },
];

function matches(row, where) {
  if (where.id && row.id !== where.id) return false;
  if (where.organization_id && row.organization_id !== where.organization_id) return false;
  if (typeof where.status === 'string' && row.status !== where.status) return false;
  if (where.status?.in && !where.status.in.includes(row.status)) return false;
  return true;
}
const queries = [];
let dataset = rows;
let activeStore = { id: 'store-1', shop_domain: 'acme-test.myshopify.com', status: 'active' };
const prisma = {
  stores: {
    findFirst: async () => activeStore,
  },
  payment_transactions: {
    findMany: async ({ where, orderBy, take }) => {
      queries.push(where);
      assert.deepEqual(orderBy, { created_at: 'desc' });
      return dataset.filter((row) => matches(row, where)).sort((a, b) => b.created_at - a.created_at).slice(0, take);
    },
    findFirst: async ({ where }) => {
      queries.push(where);
      return dataset.find((row) => matches(row, where)) || null;
    },
  },
};
let role = 'owner';
const stubs = {
  '../configs/database': { prisma },
  '../utils/logger': { info() {}, warn() {}, error() {} },
  './subscriptionController': {
    getAuthenticatedOrg: async () => {
      if (role !== 'owner') throw Object.assign(new Error('Owner access required.'), { statusCode: 403 });
      return { id: ORG, company_name: 'Test Store' };
    },
  },
};
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
  return originalLoad.call(this, request, parent, isMain);
};
const controller = require(path.join(__dirname, '..', 'billingController.js'));
Module._load = originalLoad;

async function call(handler, params = {}) {
  const res = { statusCode: 0, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  let error = null;
  await handler({ params, user: { id: 'user-1', tenantId: ORG, email: 'owner@example.test' } }, res, (err) => { error = err; });
  return { res, error };
}

(async () => {
  assert.equal(records.normalizeBrand('visa DEBIT'), 'visa');
  assert.equal(records.normalizeBrand('MasterCard'), 'mastercard');
  assert.equal(records.safeCardFromAuthorization(null), null);
  assert.equal(records.invoiceNumber(rows[0]), 'RVL-202611-3F2A9C1E');
  assert.equal(records.invoiceNumber(rows[0]), records.invoiceNumber({ ...rows[0] }), 'stable');

  const invoice = records.toInvoice(rows[0]);
  assert.equal(invoice.status, 'paid');
  assert.equal(invoice.total, 27600);
  assert.equal(invoice.plan_name, 'Premium');
  assert.equal(invoice.billing_cycle, 'annual');
  assert.equal(invoice.payment.provider, 'shopify');
  assert.equal(invoice.payment.reference, 'gid://shopify/AppSubscription/1001');
  assert.equal(invoice.payment.channel, 'shopify_billing');
  assert.equal(invoice.line_items[0].description, 'Revluma Premium plan, billed yearly');

  // GET /billing/invoices
  let { res, error } = await call(controller.listInvoices);
  assert.equal(error, null);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.data.map((row) => row.id), [ROW_ID, '11111111-2222-4333-8444-555555555555']);
  assert.ok(queries.every((where) => where.organization_id === ORG));

  // GET /billing/invoices/:id
  ({ res } = await call(controller.getInvoice, { id: ROW_ID }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.number, 'RVL-202611-3F2A9C1E');
  ({ res } = await call(controller.getInvoice, { id: '99999999-2222-4333-8444-555555555555' }));
  assert.equal(res.statusCode, 404);
  ({ res } = await call(controller.getInvoice, { id: '88888888-2222-4333-8444-555555555555' }));
  assert.equal(res.statusCode, 404);
  ({ res } = await call(controller.getInvoice, { id: 'not-a-uuid' }));
  assert.equal(res.statusCode, 404);

  // GET /billing/payment-methods returns Shopify billing management metadata
  ({ res } = await call(controller.getPaymentMethods));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.provider, 'shopify');
  assert.equal(res.body.data.managed_in_shopify, true);
  assert.equal(res.body.data.shop_domain, 'acme-test.myshopify.com');
  assert.match(res.body.data.manage_url, /^https:\/\/admin\.shopify\.com\/store\/acme-test/);

  dataset = [];
  activeStore = null;
  ({ res } = await call(controller.getPaymentMethods));
  assert.equal(res.body.data.default, null);
  assert.equal(res.body.data.last_payment_at, null);
  assert.equal(res.body.data.provider, 'shopify');
  assert.equal(res.body.data.managed_in_shopify, true);

  // Owner only
  role = 'admin';
  for (const handler of [controller.listInvoices, controller.getPaymentMethods]) {
    ({ error } = await call(handler));
    assert.equal(error?.statusCode, 403);
  }

  console.log('billing records (Shopify App Billing): all assertions passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
