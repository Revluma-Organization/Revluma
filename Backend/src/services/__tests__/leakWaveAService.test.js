'use strict';

// Detector wave A orchestration: loads rows per detector, emits findings,
// marks cleared only on fresh data, reports contract facts, and isolates
// failures per detector.

const test = require('node:test');
const assert = require('node:assert/strict');

const { evaluateWaveAFindings } = require('../leakWaveAService');
const { LEAK_TYPES } = require('../leakDetectorContract');

const now = new Date('2026-12-05T12:00:00Z');
const DAY = 86400000;
const daysAgo = (n) => new Date(now.getTime() - n * DAY);
const store = { id: 'store-1', shop_domain: 'shop.example' };
const scope = { organizationId: '11111111-1111-4111-8111-111111111111', storeId: 'store-1' };

const DOMAINS = ['abandoned_checkouts', 'orders', 'transactions', 'shop.policies', 'products', 'analytics.reports', 'content.redirects',
  'content.pages', 'content.blogs', 'collections', 'fulfillments', 'order.risk', 'refunds', 'inventory', 'themes'];
const freshDomains = () => new Map(DOMAINS.map((domain) => [domain, { domain, status: 'ok', last_succeeded_at: daysAgo(0.1) }]));

function fakeDb(overrides = {}) {
  const resources = {
    'shop.policies': [
      { type: 'REFUND_POLICY', body: '<p>Return items within 30 days.</p>' },
      { type: 'PRIVACY_POLICY', body: 'x' }, { type: 'TERMS_OF_SERVICE', body: 'x' },
      { type: 'SHIPPING_POLICY', body: '<p>Orders are processed within 2-3 business days.</p>' },
    ],
    'content.redirects': [{ path: '/products/old', target: '/products/gone-1' }, { path: '/products/old2', target: '/products/gone-2' },
      { path: '/products/old3', target: '/products/gone-3' }],
    'content.pages': [{ productLinks: [] }],
    'content.blogs': [],
    'order.risk': [{ id: 'gid://shopify/Order/1', risk: { recommendation: 'CANCEL', assessments: [] } }],
    themes: [{ role: 'MAIN', name: 'Dawn', updatedAt: '2026-06-01T00:00:00Z' }],
    ...overrides.resources,
  };
  const ordersRows = Array.from({ length: 12 }, (_, i) => ({ external_order_id: String(i + 1), customer_id: `buyer-${i}`, ordered_at: daysAgo(10 + i),
    total: 40, discount_amount: 10, coupon_code: 'SAVE', currency: 'USD', display_fulfillment_status: 'FULFILLED' }));
  const db = {
    calls: [],
    commerce_resource_records: { findMany: async (args) => (resources[args.where.resource_id] || []).map((payload) => ({ payload })) },
    abandoned_carts: { findMany: async () => Array.from({ length: 11 }, (_, i) => ({ source_resource: 'abandonedCheckouts', customer_id: `c${i}`,
      cart_value: 10, currency: 'USD', abandoned_at: daysAgo(10) })) },
    orders: { findMany: async () => ordersRows },
    order_transactions: { findMany: async () => [] },
    products: { findMany: async () => Array.from({ length: 25 }, (_, i) => ({ external_id: `p${i}`, slug: `prod-${i}`, status: 'ACTIVE' })) },
    product_variants: { findMany: async () => Array.from({ length: 25 }, (_, i) => ({ product_external_id: `p${i}`, requires_shipping: i < 10 })) },
    inventory_items: { findMany: async () => [] },
    funnel_daily_snapshots: { findFirst: async () => null, findMany: async () => [] },
    order_fulfillments: { findMany: async () => ordersRows.map((o) => ({ external_order_id: o.external_order_id, created_at: new Date(o.ordered_at.getTime() + 14 * DAY), status: 'SUCCESS' })) },
    order_refunds: { findMany: async () => [] },
    order_items: { findMany: async () => [] },
    store_domains: { findMany: async () => [{ host: 'shop.example' }] },
    ...overrides.models,
  };
  return db;
}

test('fresh data: present conditions emit findings, absent ones are cleared, facts are reported', async () => {
  const result = await evaluateWaveAFindings(fakeDb(), { store, scope, now, orderHistoryCertified: true, domainByKey: freshDomains(), outOfStockVariantIds: new Set() });
  const types = result.findings.map((f) => f.type).sort();
  assert.deepEqual(types, [
    LEAK_TYPES.CHECKOUT_RECOVERY_GAP, LEAK_TYPES.BROKEN_LINKS, LEAK_TYPES.DISCOUNT_DEPENDENCE,
    LEAK_TYPES.HIGH_RISK_FULFILLED, LEAK_TYPES.LATE_FULFILLMENT, LEAK_TYPES.POLICY_CATALOGUE_MISMATCH,
  ].sort());
  assert.deepEqual(result.diagnostics, []);
  for (const type of [LEAK_TYPES.PAYMENT_DECLINES, LEAK_TYPES.POLICIES_MISSING, LEAK_TYPES.PRODUCT_REFUNDS, LEAK_TYPES.DEMAND_STOCKOUTS,
    LEAK_TYPES.THEME_CHANGE_DROP, LEAK_TYPES.DISCOUNT_CODE_SPIKE]) assert.ok(result.cleared.includes(type), `cleared ${type}`);
  assert.ok(!result.cleared.includes(LEAK_TYPES.TRAFFIC_TO_UNAVAILABLE), 'no landing data: never all-clear');
  assert.equal(result.contract.facts.shipping_promise_known, true);
  assert.equal(result.contract.facts.refund_policy_present, true);
  assert.equal(result.contract.samples.known_customer_checkouts, 11);
  const late = result.findings.find((f) => f.type === LEAK_TYPES.LATE_FULFILLMENT);
  assert.equal(late.evidence.promisedBusinessDays, 3);
});

test('a failed or stale domain blocks its detectors; unknown domains run but never clear', async () => {
  const domains = freshDomains();
  domains.set('orders', { domain: 'orders', status: 'failed', last_succeeded_at: daysAgo(5) });
  const result = await evaluateWaveAFindings(fakeDb(), { store, scope, now, orderHistoryCertified: true, domainByKey: domains, outOfStockVariantIds: new Set() });
  const types = new Set(result.findings.map((f) => f.type));
  assert.ok(!types.has(LEAK_TYPES.DISCOUNT_DEPENDENCE));
  assert.ok(!types.has(LEAK_TYPES.CHECKOUT_RECOVERY_GAP));
  assert.ok(types.has(LEAK_TYPES.POLICY_CATALOGUE_MISMATCH));

  const unknown = await evaluateWaveAFindings(fakeDb(), { store, scope, now, orderHistoryCertified: true, domainByKey: new Map(), outOfStockVariantIds: new Set() });
  assert.ok(unknown.findings.length > 0);
  assert.deepEqual(unknown.cleared, []);
});

test('one detector failing is reported and does not hide the others', async () => {
  const db = fakeDb({ models: { order_transactions: { findMany: async () => { throw Object.assign(new Error('boom'), { code: 'P2010' }); } } } });
  const result = await evaluateWaveAFindings(db, { store, scope, now, orderHistoryCertified: true, domainByKey: freshDomains(), outOfStockVariantIds: new Set() });
  assert.deepEqual(result.diagnostics.map((x) => [x.status, x.detector, x.error_code]), [['wave_a_detector_failed', 'payment_declines', 'P2010']]);
  assert.ok(result.findings.some((f) => f.type === LEAK_TYPES.DISCOUNT_DEPENDENCE));
});

test('uncertified order history: order-based detectors never read orders; catalogue and content detectors still run', async () => {
  const db = fakeDb();
  let orderReads = 0;
  for (const model of ['orders', 'order_transactions', 'order_fulfillments', 'order_refunds', 'order_items', 'abandoned_carts']) {
    const inner = db[model].findMany;
    db[model].findMany = async (args) => { orderReads += 1; return inner(args); };
  }
  const result = await evaluateWaveAFindings(db, { store, scope, now, domainByKey: freshDomains(), outOfStockVariantIds: new Set() });
  assert.equal(orderReads, 0);
  assert.deepEqual(result.findings.map((f) => f.type).sort(), [LEAK_TYPES.BROKEN_LINKS, LEAK_TYPES.POLICY_CATALOGUE_MISMATCH].sort());
  assert.ok(!result.cleared.includes(LEAK_TYPES.DISCOUNT_DEPENDENCE));
});

test('no stock state: demand stockouts are not evaluated and the contract fact is false', async () => {
  const result = await evaluateWaveAFindings(fakeDb(), { store, scope, now, orderHistoryCertified: true, domainByKey: freshDomains(), outOfStockVariantIds: null });
  assert.equal(result.contract.facts.stock_state_known, false);
  assert.ok(!result.cleared.includes(LEAK_TYPES.DEMAND_STOCKOUTS));
});

test('a recent theme change compares complete days before and after', async () => {
  const rows = [];
  for (let i = -14; i <= 9; i++) {
    rows.push({ day: new Date(Date.UTC(2026, 10, 25) + i * DAY), sessions: 400, completed_sessions: i < 0 ? 12 : 4 });
  }
  const db = fakeDb({
    resources: { themes: [{ role: 'MAIN', name: 'Dawn', updatedAt: '2026-11-25T15:00:00Z' }] },
    models: { funnel_daily_snapshots: { findFirst: async () => null, findMany: async (args) => (args.where.dimension === 'total' ? rows : []) } },
  });
  const result = await evaluateWaveAFindings(db, { store, scope, now, orderHistoryCertified: true, domainByKey: freshDomains(), outOfStockVariantIds: new Set() });
  const theme = result.findings.find((f) => f.type === LEAK_TYPES.THEME_CHANGE_DROP);
  assert.ok(theme, 'theme drop expected');
  assert.equal(theme.evidence.afterDays, 9);
  assert.equal(result.contract.facts.theme_comparison_possible, true);
});
