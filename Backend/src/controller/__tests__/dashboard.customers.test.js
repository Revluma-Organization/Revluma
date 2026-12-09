'use strict';

// The Customers screen must show the organization's synced customers, in the
// store's own currency, and must never invent a zero for a workspace that has
// no store yet.
const test = require('node:test');
const assert = require('node:assert/strict');

let customers = [];
let profiles = [{ currency_code: 'NGN' }];
let available = true;

const fakePrisma = {
  stores: { findMany: async () => (available ? [{ id: 'store-1' }] : []) },
  store_profiles: { findMany: async () => profiles },
  customers: {
    findMany: async ({ take }) => customers.slice(0, take),
    count: async ({ where }) => (where.consent_email
      ? customers.filter((customer) => customer.consent_email === true).length
      : customers.length),
  },
};

function mockModule(relativePath, exports) {
  const id = require.resolve(relativePath);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
mockModule('../../configs/database', { prisma: fakePrisma });
mockModule('../../utils/organizationContext', { requireMembership: async () => ({ organization_id: 'org-1' }) });
const controller = require('../dashboardController');

async function call(query = {}) {
  let body;
  const res = {
    status() { return this; },
    set() { return this; },
    json(payload) { body = payload; return this; },
  };
  await controller.getCustomers({ user: { id: 'u1', tenantId: 'org-1' }, query }, res, (error) => { throw error; });
  return body;
}

test.beforeEach(() => {
  available = true;
  profiles = [{ currency_code: 'NGN' }];
  customers = [
    {
      id: 'c1', store_id: 'store-1', email: 'ada@example.com', full_name: 'Ada Lovelace',
      orders_count: 9, ltv: '1204500.00', ltv_currency: null, rfm_segment: 'champion', consent_email: true,
    },
    {
      id: 'c2', store_id: 'store-1', email: 'grace@example.com', full_name: null,
      orders_count: 2, ltv: '40000.00', ltv_currency: 'USD', rfm_segment: null, consent_email: false,
    },
  ];
});

test('returns the synced customers with real counts and store-currency amounts', async () => {
  const payload = await call();
  assert.equal(payload.success, true);
  assert.equal(payload.data.currency, 'NGN');
  assert.deepEqual(payload.data.stats, { total_customers: 2, active_subscribers: 1 });
  assert.equal(payload.data.customers[0].ltv, '₦1,204,500.00');
  assert.equal(payload.data.customers[0].rfm_segment, 'champion');
  // A customer whose LTV is in another currency keeps that currency's sign
  // rather than being relabelled as naira.
  assert.equal(payload.data.customers[1].ltv, '$40,000.00');
  // A customer without a name falls back to their email, never a blank row.
  assert.equal(payload.data.customers[1].full_name, 'grace@example.com');
});

test('reports an honest empty payload before a store is connected', async () => {
  available = false;
  const payload = await call();
  assert.equal(payload.data.store_id, null);
  assert.equal(payload.data.currency, null);
  assert.deepEqual(payload.data.stats, { total_customers: 0, active_subscribers: 0 });
  assert.deepEqual(payload.data.customers, []);
});

test('an unknown currency shows amounts with no sign instead of dollars', async () => {
  profiles = [];
  const payload = await call();
  assert.equal(payload.data.customers[0].ltv, '1,204,500');
});

test('bounds the page size so one workspace cannot stream the whole customer book', async () => {
  customers = Array.from({ length: 300 }, (_, index) => ({
    id: `c${index}`, store_id: 'store-1', email: `c${index}@example.com`, full_name: `Customer ${index}`,
    orders_count: 1, ltv: '0.00', ltv_currency: null, rfm_segment: null, consent_email: false,
  }));
  const payload = await call({ limit: '5000' });
  assert.equal(payload.data.customers.length, 200);
  assert.equal(payload.data.stats.total_customers, 300);
});
