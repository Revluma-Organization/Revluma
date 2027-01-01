'use strict';

// Dashboard money is shown in the store's default currency (store_profiles.currency_code),
// never a hardcoded dollar sign.
const test = require('node:test');
const assert = require('node:assert/strict');

let profiles = [{ currency_code: 'NGN' }];
const fakePrisma = {
  stores: { findMany: async () => [{ id: 'store-1' }] },
  store_profiles: { findMany: async () => profiles },
  orders: { aggregate: async () => ({ _sum: { total: 125000 }, _count: 2 }) },
  abandoned_carts: {
    count: async () => 5,
    aggregate: async () => ({ _sum: { cart_value: 48250.5 } }),
    findMany: async () => [{ id: 'c1', cart_value: 12000, currency: null, status: 'pending', abandoned_at: new Date(), customers: null }],
    groupBy: async () => [{ status: 'abandoned', _count: { _all: 1 } }],
  },
  customers: { count: async () => 3 },
  events: { findMany: async () => [{ id: 'e1', event_type: 'cart_abandoned', payload: { cart_value: 9000 }, created_at: new Date() }] },
};

function mockModule(relativePath, exports) {
  const id = require.resolve(relativePath);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
mockModule('../../configs/database', { prisma: fakePrisma });
mockModule('../../utils/organizationContext', { requireMembership: async () => ({ organization_id: 'org-1' }) });
const controller = require('../dashboardController');

async function call(handler) {
  let body;
  const headers = {};
  const res = {
    headers,
    set(name, value) { headers[String(name).toLowerCase()] = value; return this; },
    status() { return this; },
    json(payload) { body = payload; return this; },
  };
  await handler({ user: { id: 'u1', tenantId: 'org-1' } }, res, (error) => { throw error; });
  return body.data;
}

test('KPIs, activity and cart recovery use the Naira sign for a Nigerian store', async () => {
  profiles = [{ currency_code: 'NGN' }];
  const { kpi } = await call(controller.getKpis);
  assert.equal(kpi.find((k) => k.id === 'rev').value, '₦125,000.00');
  assert.equal(kpi.find((k) => k.id === 'risk').value, '₦48,250.50');
  assert.equal(kpi.find((k) => k.id === 'carts').atRisk, '₦48,250.50 at risk');
  assert.ok(!JSON.stringify(kpi).includes('$'));
  const { activity } = await call(controller.getActivity);
  assert.equal(activity[0].amt, '₦9,000.00');
  const recovery = await call(controller.getCartRecovery);
  assert.equal(recovery.currency, 'NGN');
  assert.equal(recovery.carts[0].currency, 'NGN', 'a cart without a currency falls back to the store currency, not USD');
});

test('a dollar store keeps $, and an unknown currency gets no sign at all', async () => {
  profiles = [{ currency_code: 'USD' }];
  assert.equal((await call(controller.getKpis)).kpi.find((k) => k.id === 'rev').value, '$125,000.00');
  profiles = [];
  const unknown = (await call(controller.getKpis)).kpi.find((k) => k.id === 'rev').value;
  assert.equal(unknown, '125,000');
  assert.equal((await call(controller.getCartRecovery)).carts[0].currency, null);
});
