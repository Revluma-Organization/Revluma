'use strict';

// Detector wave B orchestration: loads rows per detector, emits findings,
// marks cleared only on fresh data, never reads orders before certified
// coverage, ignores stale session snapshots and isolates detector failures.

const test = require('node:test');
const assert = require('node:assert/strict');

const { evaluateWaveBFindings } = require('../leakWaveBService');
const { WAVE_B_TYPES: T } = require('../leakWaveBContract');
const { waveBFunnelRows, waveBOrders } = require('./findingContractV2.fixtures');

const DAY = 86400000;
// Funnel fixture rows end on 2026-12-03 (ShopifyQL reports a day late).
const now = new Date('2026-12-05T12:00:00Z');
const store = { id: 'store-1', shop_domain: 'shop.example' };
const scope = { organizationId: '11111111-1111-4111-8111-111111111111', storeId: 'store-1' };
const DOMAINS = ['analytics.reports', 'content.blogs', 'products', 'product.media', 'variants', 'orders'];
const freshDomains = () => new Map(DOMAINS.map((domain) => [domain, { domain, status: 'ok', last_succeeded_at: new Date(now.getTime() - 0.1 * DAY) }]));

function fakeDb({ rows = waveBFunnelRows(), models = {} } = {}) {
  const products = Array.from({ length: 60 }, (_, i) => ({ external_id: String(i), parent_external_id: null, slug: `book-${i}`, status: 'ACTIVE',
    name: `Book ${i}`, type: 'Books', description: i < 20 ? '' : 'A clothbound edition with notes and an introduction by the translator.'.repeat(2) }));
  const calls = [];
  const db = {
    calls,
    funnel_daily_snapshots: { findMany: async (args) => { calls.push('funnel'); return rows.filter((r) => r.day >= args.where.day.gte && r.day < args.where.day.lt); } },
    commerce_resource_records: { findMany: async (args) => {
      calls.push(args.where.resource_id);
      if (args.where.resource_id === 'content.blogs') return [{ payload: { handle: 'blog', articles: { nodes: [{ handle: 'reading-list', productLinks: [] }] } } }];
      if (args.where.resource_id === 'product.media') return products.map((p) => ({ payload: { id: `gid://shopify/Product/${p.external_id}`, media: { nodes: [{ id: 'm' }] } } }));
      return [];
    } },
    products: { findMany: async () => products },
    product_variants: { findMany: async (args) => args.where.product_external_id.in.map((id) => ({ product_external_id: id, title: 'Hardcover', price: 16.99,
      compare_at_price: id === '3' ? 9.99 : null })) },
    orders: { findMany: async () => { calls.push('orders'); return waveBOrders(now).loyal; } },
    store_domains: { findMany: async () => [{ host: 'shop.example' }] },
    ...models,
  };
  return db;
}

test('fresh data: pilot-shaped conditions emit findings with contract facts and samples', async () => {
  const db = fakeDb();
  const result = await evaluateWaveBFindings(db, { store, scope, now, domainByKey: freshDomains(), storeProfile: { currency_code: 'NGN' }, orderHistoryCertified: true });
  const types = new Set(result.findings.map((f) => f.type));
  for (const type of [T.NON_BUYING_TRAFFIC, T.TRAFFIC_DECLINE, T.DEAD_END_SOURCE, T.DEVICE_GAP, T.CART_TO_CHECKOUT, T.STORE_CONVERSION_LOW,
    T.CONTENT_GAP, T.PRODUCT_CONTENT_GAP, T.PRICE_ANOMALY, T.ONE_AND_DONE, T.LAPSING_BUYERS]) assert.ok(types.has(type), type);
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.cleared.includes(T.COHORT_DECLINE), 'no cohort decline in the loyal fixture: cleared on fresh orders');
  for (const fact of ['funnel_window_current', 'traffic_classified', 'device_split_consistent', 'content_links_read', 'product_descriptions_read',
    'variant_prices_read', 'customer_order_history_read']) assert.equal(result.contract.facts[fact], true, fact);
  assert.ok(result.contract.samples.previous_sessions_28d >= 1000);
  assert.equal(result.contract.samples.active_products, 60);
  const price = result.findings.find((f) => f.type === T.PRICE_ANOMALY);
  assert.match(price.description, /₦/, 'store currency, never an assumed dollar');
  assert.equal(db.calls.filter((c) => c === 'funnel').length, 1, 'snapshots read once');
});

test('order history is never read before certified coverage', async () => {
  const db = fakeDb();
  const result = await evaluateWaveBFindings(db, { store, scope, now, domainByKey: freshDomains(), orderHistoryCertified: false });
  assert.ok(!db.calls.includes('orders'));
  for (const type of [T.ONE_AND_DONE, T.LAPSING_BUYERS, T.COHORT_DECLINE]) {
    assert.ok(!result.findings.some((f) => f.type === type), type);
    assert.ok(!result.cleared.includes(type), `${type} is not cleared without data`);
  }
  assert.equal(result.contract.facts.customer_order_history_read, undefined);
});

test('stale session snapshots produce no traffic findings and clear nothing', async () => {
  const later = new Date('2026-12-20T12:00:00Z');
  const domains = new Map([...freshDomains()].map(([k, v]) => [k, { ...v, last_succeeded_at: new Date(later.getTime() - 0.1 * DAY) }]));
  const result = await evaluateWaveBFindings(fakeDb(), { store, scope, now: later, domainByKey: domains });
  for (const type of [T.NON_BUYING_TRAFFIC, T.TRAFFIC_DECLINE, T.DEAD_END_SOURCE, T.DEVICE_GAP, T.CART_TO_CHECKOUT, T.STORE_CONVERSION_LOW, T.CONTENT_GAP]) {
    assert.ok(!result.findings.some((f) => f.type === type), type);
    assert.ok(!result.cleared.includes(type), type);
  }
  assert.equal(result.contract.facts.funnel_window_current, undefined);
  assert.ok(result.findings.some((f) => f.type === T.PRODUCT_CONTENT_GAP), 'catalogue detectors still run');
});

test('a failed sync domain blocks its detectors; healthy data with no condition is cleared', async () => {
  const domains = freshDomains();
  domains.set('analytics.reports', { domain: 'analytics.reports', status: 'failed', last_succeeded_at: null });
  const healthyRows = waveBFunnelRows();
  const blocked = await evaluateWaveBFindings(fakeDb({ rows: healthyRows }), { store, scope, now, domainByKey: domains });
  assert.ok(!blocked.findings.some((f) => f.evidence.source === 'shopifyql_sessions'));
  const fine = fakeDb({ models: { product_variants: { findMany: async (args) => args.where.product_external_id.in.map((id) => ({ product_external_id: id, price: 16.99 })) } } });
  const result = await evaluateWaveBFindings(fine, { store, scope, now, domainByKey: freshDomains() });
  assert.ok(result.cleared.includes(T.PRICE_ANOMALY));
});

test('one detector failing does not hide the others', async () => {
  const db = fakeDb({ models: { products: { findMany: async () => { throw Object.assign(new Error('boom'), { code: 'P1001' }); } } } });
  const result = await evaluateWaveBFindings(db, { store, scope, now, domainByKey: freshDomains(), orderHistoryCertified: true });
  assert.ok(result.diagnostics.some((x) => x.status === 'wave_b_detector_failed' && x.error_code === 'P1001'));
  assert.ok(result.findings.some((f) => f.type === T.NON_BUYING_TRAFFIC));
  assert.ok(result.findings.some((f) => f.type === T.ONE_AND_DONE));
});
