// Invoices and the card on file come from successful Paystack payment rows.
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
    id: ROW_ID, organization_id: ORG, paystack_reference: 'RVL-abc', plan: 'premium', amount_kobo: 75600, currency: 'USD', status: 'success',
    created_at: new Date('2026-11-20T10:00:00Z'),
    metadata: {
      billing_cycle: 'annual', paid_at: '2026-11-20T10:00:00.000Z', period_start: '2026-11-20T10:00:00.000Z', period_end: '2027-11-20T10:00:00.000Z',
      card: { brand: 'mastercard', last4: '5559', exp_month: 4, exp_year: 2029, bank: 'Zenith', channel: 'card', country: 'NG', authorization_code: 'AUTH_leak' },
    },
  },
  {
    id: '11111111-2222-4333-8444-555555555555', organization_id: ORG, paystack_reference: 'RVL-old', plan: 'starter', amount_kobo: 2900, currency: 'usd', status: 'success',
    created_at: new Date('2026-10-01T09:00:00Z'), metadata: { billing_cycle: 'monthly' },
  },
  {
    id: '99999999-2222-4333-8444-555555555555', organization_id: OTHER_ORG, paystack_reference: 'RVL-x', plan: 'starter', amount_kobo: 2900, currency: 'USD', status: 'success',
    created_at: new Date('2026-11-21T09:00:00Z'), metadata: { card: { brand: 'visa', last4: '1111' } },
  },
  {
    id: '88888888-2222-4333-8444-555555555555', organization_id: ORG, paystack_reference: 'RVL-pending', plan: 'starter', amount_kobo: 2900, currency: 'USD', status: 'pending',
    created_at: new Date('2026-11-22T09:00:00Z'), metadata: {},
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
const prisma = {
  payment_transactions: {
    findMany: async ({ where, orderBy, take }) => {
      queries.push(where);
      assert.deepEqual(orderBy, { created_at: 'desc' });
      return dataset.filter((row) => matches(row, where)).sort((a, b) => b.created_at - a.created_at).slice(0, take);
    },
    findFirst: async ({ where }) => { queries.push(where); return dataset.find((row) => matches(row, where)) || null; },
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
  // Pure helpers
  assert.equal(records.normalizeBrand('visa DEBIT'), 'visa');
  assert.equal(records.normalizeBrand('MasterCard'), 'mastercard');
  assert.equal(records.normalizeBrand('verve'), 'verve');
  assert.equal(records.normalizeBrand('american express'), 'amex');
  assert.equal(records.normalizeBrand(''), 'card');
  assert.equal(records.normalizeBrand('something new'), 'card');
  assert.equal(records.safeCardFromAuthorization(null), null);
  assert.equal(records.safeCardFromAuthorization({ authorization_code: 'AUTH_x' }), null);
  assert.deepEqual(
    records.safeCardFromAuthorization({ last4: '12345', exp_month: '13', exp_year: '29', channel: 'bank_transfer', authorization_code: 'AUTH_x' }),
    { brand: 'card', last4: null, exp_month: null, exp_year: 2029, bank: null, channel: 'bank_transfer', country: null },
  );
  assert.equal(records.invoiceNumber(rows[0]), 'RVL-202611-3F2A9C1E');
  assert.equal(records.invoiceNumber(rows[0]), records.invoiceNumber({ ...rows[0] }), 'stable');

  const invoice = records.toInvoice(rows[0]);
  assert.equal(invoice.status, 'paid');
  assert.equal(invoice.total, 75600);
  assert.equal(invoice.plan_name, 'Premium');
  assert.equal(invoice.billing_cycle, 'annual');
  assert.equal(invoice.line_items.length, 1);
  assert.equal(invoice.line_items[0].description, 'Revluma Premium plan, billed yearly');
  assert.equal(invoice.payment.card.last4, '5559');
  assert.ok(!JSON.stringify(invoice).includes('AUTH_leak'), 'authorization code is never returned');

  const legacy = records.toInvoice(rows[1]);
  assert.equal(legacy.currency, 'USD');
  assert.equal(legacy.payment.card, null);
  assert.equal(legacy.period_start, '2026-10-01T09:00:00.000Z');
  assert.equal(legacy.period_end, '2026-11-01T09:00:00.000Z', 'monthly period derived when missing');

  // GET /billing/invoices: only this workspace's paid rows, newest first.
  let { res, error } = await call(controller.listInvoices);
  assert.equal(error, null);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.data.map((row) => row.id), [ROW_ID, '11111111-2222-4333-8444-555555555555']);
  // With no saved billing profile the block falls back to the workspace name and
  // the account email, and every address/tax field is null rather than an empty
  // string pretending to be data.
  assert.deepEqual(res.body.data[0].bill_to, {
    name: 'Test Store',
    email: 'owner@example.test',
    address: null,
    address2: null,
    country: null,
    tax_id: null,
    tax_id_type: null,
  });
  assert.ok(queries.every((where) => where.organization_id === ORG), 'every query is scoped to the caller org');

  // GET /billing/invoices/:id
  ({ res } = await call(controller.getInvoice, { id: ROW_ID }));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.number, 'RVL-202611-3F2A9C1E');
  ({ res } = await call(controller.getInvoice, { id: '99999999-2222-4333-8444-555555555555' }));
  assert.equal(res.statusCode, 404, "another workspace's invoice is not found");
  ({ res } = await call(controller.getInvoice, { id: '88888888-2222-4333-8444-555555555555' }));
  assert.equal(res.statusCode, 404, 'a pending payment is not an invoice');
  ({ res } = await call(controller.getInvoice, { id: 'not-a-uuid' }));
  assert.equal(res.statusCode, 404);

  // GET /billing/payment-methods: card from the latest paid row with a card.
  ({ res } = await call(controller.getPaymentMethods));
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.default.brand, 'mastercard');
  assert.equal(res.body.data.default.last4, '5559');
  assert.ok(!JSON.stringify(res.body).includes('AUTH_leak'));

  dataset = [];
  ({ res } = await call(controller.getPaymentMethods));
  assert.deepEqual(res.body.data, { default: null, last_payment_at: null }, 'empty state before the first payment');
  ({ res } = await call(controller.listInvoices));
  assert.deepEqual(res.body.data, []);

  // Owner only.
  role = 'admin';
  for (const handler of [controller.listInvoices, controller.getPaymentMethods]) {
    ({ error } = await call(handler));
    assert.equal(error?.statusCode, 403);
  }

  console.log('billing records: all assertions passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
