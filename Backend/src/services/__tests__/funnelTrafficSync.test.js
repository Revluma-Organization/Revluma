'use strict';

// Revenue-leak program, Phase 1: the funnel sync reads the qualified-sessions
// reference from ShopifyQL and probes product-level traffic; the funnel
// evidence uses qualified sessions and ignores the non-split dimensions.

const test = require('node:test');
const assert = require('node:assert/strict');
const { syncStoreFunnel } = require('../funnelSnapshotService');
const {
  buildQualifiedSessionsQuery, buildProductTrafficQuery, productRowsToSnapshots,
} = require('../shopifyqlClient');
const { buildSnapshotEvidence, buildTrafficQualityEvidence } = require('../funnelEvidenceService');
const tq = require('../leakProgram/trafficQuality');
const { buildSnapshotRows } = require('./fixtures/funnelSnapshotFixture');

const STORE = { id: '00000000-0000-4000-8000-000000000001', granted_scopes: 'read_orders,read_reports' };
const SOURCE = buildSnapshotRows({ end: '2026-12-04' });
const dayOf = (value) => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));

function fakePrisma(initialRows, domainRow = null) {
  let rows = initialRows.map((row) => ({ ...row, store_id: STORE.id, day: new Date(`${row.day}T00:00:00Z`) }));
  const matches = (row, where = {}) => {
    if (where.store_id && row.store_id !== where.store_id) return false;
    if (typeof where.dimension === 'string' && row.dimension !== where.dimension) return false;
    if (where.dimension?.in && !where.dimension.in.includes(row.dimension)) return false;
    if (where.day?.gte && row.day < where.day.gte) return false;
    if (where.day?.lte && row.day > where.day.lte) return false;
    return true;
  };
  const model = {
    findMany: async ({ where }) => rows.filter((row) => matches(row, where)),
    findFirst: async ({ where }) => rows.filter((row) => matches(row, where)).sort((a, b) => b.day - a.day)[0] || null,
    deleteMany: async ({ where }) => { const before = rows.length; rows = rows.filter((row) => !matches(row, where)); return { count: before - rows.length }; },
    createMany: async ({ data }) => { rows.push(...data); return { count: data.length }; },
  };
  const prisma = {
    funnel_daily_snapshots: model,
    store_sync_domain_states: { findUnique: async () => domainRow },
    $transaction: async (fn) => fn(prisma),
    rows: () => rows.map((row) => ({ ...row, day: dayOf(row.day) })),
  };
  return prisma;
}

function recorder() {
  const calls = [];
  const record = (name) => async (...args) => { calls.push([name, ...args.slice(0, 3)]); return true; };
  return { calls, beginAttempt: record('begin'), recordSuccess: record('success'), recordFailure: record('failure'),
    recordBlocked: record('blocked'), mergeCheckpoint: record('checkpoint') };
}

const METRIC = { sessions: 'sessions', cart_sessions: 'sessions_with_cart_additions', checkout_sessions: 'sessions_that_reached_checkout',
  completed_sessions: 'sessions_that_completed_checkout', bounces: 'bounces', avg_session_seconds: 'average_session_duration' };
const toShopify = (row, extra = {}) => ({ day: row.day, ...Object.fromEntries(Object.entries(METRIC).map(([col, metric]) => [metric, row[col]])), ...extra });

function fakeShopify({ productError = true, rejectNeChain = false } = {}) {
  const queries = [];
  const graphql = async (store, document, { query }) => {
    queries.push(query);
    const [, since, until] = /SINCE (\S+) UNTIL (\S+)/.exec(query);
    const inWindow = (row) => row.day >= since && row.day <= until;
    if (query.startsWith('FROM products')) {
      if (productError) return { shopifyqlQuery: { tableData: null, parseErrors: ["Table 'products' doesn't exist"] } };
      return { shopifyqlQuery: { tableData: { columns: [], rows: [{ day: until, product_id: '123', view_sessions: 40, cart_sessions: 3, checkout_sessions: 1, purchase_sessions: 1 }] }, parseErrors: [] } };
    }
    const excluded = [...query.matchAll(/'([^']+)'/g)].map((m) => m[1]).filter((value) => value !== 'human');
    if (/session_country/.test(query) && /WHERE/.test(query) && excluded.length) {
      if (rejectNeChain && query.includes('!=')) return { shopifyqlQuery: { tableData: null, parseErrors: ['Unexpected token !='] } };
      const daily = tq.qualifiedDaily(SOURCE.filter(inWindow), excluded);
      return { shopifyqlQuery: { tableData: { columns: [], rows: daily.map((d) => ({ day: d.day, sessions: d.sessions, sessions_with_cart_additions: d.cart,
        sessions_that_reached_checkout: d.checkout, sessions_that_completed_checkout: d.completed })) }, parseErrors: [] } };
    }
    if (query.includes('TIMESERIES day')) {
      return { shopifyqlQuery: { tableData: { columns: [], rows: SOURCE.filter((row) => row.dimension === 'total' && inWindow(row)).map((row) => toShopify(row)) }, parseErrors: [] } };
    }
    if (query.includes('GROUP BY session_country')) {
      return { shopifyqlQuery: { tableData: { columns: [], rows: SOURCE.filter((row) => row.dimension === 'session_country' && inWindow(row))
        .map((row) => toShopify(row, { session_country: row.dimension_value })) }, parseErrors: [] } };
    }
    return { shopifyqlQuery: { tableData: { columns: [], rows: [] }, parseErrors: [] } };
  };
  return { graphql, queries };
}

const NOW = new Date('2026-12-05T13:00:00Z');
const STORED = SOURCE.filter((row) => row.day <= '2026-12-03');

test('the sync stores ShopifyQL\'s qualified sessions under the exclusion signature', async () => {
  const prisma = fakePrisma(STORED);
  const shopify = fakeShopify();
  const rec = recorder();
  const result = await syncStoreFunnel(prisma, STORE, { now: NOW, graphql: shopify.graphql, force: true, recorder: rec });
  assert.equal(result.status, 'ok');
  assert.equal(result.until, '2026-12-04');
  assert.equal(result.traffic_quality.status, 'ok');
  assert.equal(result.traffic_quality.variant, 'ne_chain');
  assert.deepEqual(result.traffic_quality.exclusions, ['Botland']);
  const qualifiedQuery = shopify.queries.find((query) => query.includes("session_country != 'Botland'"));
  assert.ok(qualifiedQuery, 'ShopifyQL is asked for the same days without the non-buying country');
  assert.match(qualifiedQuery, /WHERE human_or_bot_session = 'human' AND session_country != 'Botland' TIMESERIES day SINCE 2026-10-10 UNTIL 2026-12-04/);

  const stored = prisma.rows().filter((row) => row.dimension === tq.QUALIFIED_DIMENSION);
  assert.equal(stored.length, 56);
  assert.ok(stored.every((row) => row.dimension_value === 'excl:Botland'));

  // Gate 1.3 on the synced rows.
  const all = prisma.rows();
  const classification = tq.classifyTrafficSegments(all);
  const reconciliation = tq.reconcileQualified(all, classification);
  assert.equal(reconciliation.status, 'reconciled');
  assert.equal(reconciliation.qualified.diffPct, 0);
  assert.equal(reconciliation.raw.diffPct, 0);

  const checkpoint = rec.calls.find((call) => call[0] === 'checkpoint');
  assert.equal(checkpoint[2], 'analytics.reports');
  assert.equal(checkpoint[3].traffic_quality.status, 'ok');
});

test('product traffic is probed: an unsupported dataset is recorded and re-probed only weekly', async () => {
  const prisma = fakePrisma(STORED);
  const shopify = fakeShopify({ productError: true });
  const rec = recorder();
  const first = await syncStoreFunnel(prisma, STORE, { now: NOW, graphql: shopify.graphql, force: true, recorder: rec });
  assert.equal(first.status, 'ok', 'an unsupported products dataset never fails the funnel sync');
  assert.equal(first.product_traffic.status, 'unsupported');
  assert.match(first.product_traffic.reason, /products/);
  const checkpoint = rec.calls.find((call) => call[0] === 'checkpoint')[3].product_traffic;
  assert.equal(checkpoint.status, 'unsupported');

  // Next pass, 7 hours later: the probe is skipped and the original probe time kept.
  const later = new Date(NOW.getTime() + 7 * 3600000);
  const prisma2 = fakePrisma(STORED, { status: 'ok', last_succeeded_at: NOW, last_attempted_at: NOW, checkpoint: { product_traffic: checkpoint } });
  const shopify2 = fakeShopify({ productError: true });
  const rec2 = recorder();
  const second = await syncStoreFunnel(prisma2, STORE, { now: later, graphql: shopify2.graphql, recorder: rec2 });
  assert.equal(second.product_traffic.skipped, 'recently_probed');
  assert.ok(!shopify2.queries.some((query) => query.startsWith('FROM products')));
  assert.equal(rec2.calls.find((call) => call[0] === 'checkpoint')[3].product_traffic.checked_at, checkpoint.checked_at);

  // Eight days later it is probed again.
  const prisma3 = fakePrisma(STORED, { status: 'ok', last_succeeded_at: NOW, last_attempted_at: NOW, checkpoint: { product_traffic: checkpoint } });
  const shopify3 = fakeShopify({ productError: false });
  const third = await syncStoreFunnel(prisma3, STORE, { now: new Date(NOW.getTime() + 8 * 86400000), graphql: shopify3.graphql, recorder: recorder() });
  assert.equal(third.product_traffic.status, 'ok');
  const products = prisma3.rows().filter((row) => row.dimension === 'product_id');
  assert.equal(products.length, 1);
  assert.equal(products[0].source, 'shopifyql_products');
  assert.equal(products[0].sessions, 40);
  assert.equal(products[0].completed_sessions, 1);
});

test('a ShopifyQL that rejects != falls back to NOT ... IN', async () => {
  const prisma = fakePrisma(STORED);
  const shopify = fakeShopify({ rejectNeChain: true });
  const result = await syncStoreFunnel(prisma, STORE, { now: NOW, graphql: shopify.graphql, force: true, recorder: recorder() });
  assert.equal(result.traffic_quality.status, 'ok');
  assert.equal(result.traffic_quality.variant, 'not_in');
  assert.ok(shopify.queries.some((query) => query.includes("NOT session_country IN ('Botland')")));
});

test('query builders: allowlisted shapes only', () => {
  assert.throws(() => buildQualifiedSessionsQuery({ since: '2026-11-01', until: '2026-11-30', excludeCountries: ["x' OR 1=1"] }), /never interpolated/);
  assert.throws(() => buildQualifiedSessionsQuery({ since: '2026-11-01', until: '2026-11-30', excludeCountries: [] }), /at least one/);
  assert.throws(() => buildQualifiedSessionsQuery({ since: '2026-12-01', until: '2026-11-30', excludeCountries: ['China'] }), /since/);
  assert.equal(buildProductTrafficQuery({ since: '2026-11-01', until: '2026-11-28' }),
    'FROM products SHOW view_sessions, cart_sessions, checkout_sessions, purchase_sessions GROUP BY product_id, day SINCE 2026-11-01 UNTIL 2026-11-28 ORDER BY day ASC LIMIT 5000');
  assert.deepEqual(productRowsToSnapshots([{ day: '2026-11-02', product_id: 'gid://x', view_sessions: 1 }, { day: '2026-11-02', product_id: 77, view_sessions: '5', cart_sessions: null }]), [
    { day: '2026-11-02', dimension: 'product_id', dimension_value: '77', visitors: null, bounces: null, pageviews: null, avg_session_seconds: null,
      sessions: 5, cart_sessions: 0, checkout_sessions: 0, completed_sessions: 0 },
  ]);
});

test('funnel evidence: stage inputs on qualified sessions, non-split dimensions ignored', async () => {
  const prisma = fakePrisma(STORED);
  await syncStoreFunnel(prisma, STORE, { now: NOW, graphql: fakeShopify({ productError: false }).graphql, force: true, recorder: recorder() });
  const rows = prisma.rows();
  assert.ok(rows.some((row) => row.dimension === 'product_id'));
  const quality = buildTrafficQualityEvidence(rows);
  assert.deepEqual(quality.exclusions, ['Botland']);
  assert.equal(quality.summary.reconciliation.status, 'reconciled');
  assert.equal(quality.summary.segments[0].value, 'Botland');
  assert.equal(quality.weeklyTrend.status, 'ok');
  assert.equal(quality.baselines.total.denominator, 'qualified_sessions');

  const snap = buildSnapshotEvidence(rows, NOW, { exclusions: quality.exclusions, nonBuying: quality.nonBuying });
  assert.equal(snap.status, 'ok');
  assert.deepEqual(snap.inconsistentDimensions, [], 'qualified_sessions and product_id are not treated as splits');
  assert.equal(snap.denominator, 'qualified_sessions');
  const botsInWindow = rows.filter((row) => row.dimension_value === 'Botland' && row.day >= snap.window.currentStart && row.day < snap.window.currentEnd)
    .reduce((sum, row) => sum + row.sessions, 0);
  assert.equal(snap.current.rawSessions - snap.current.sessions, botsInWindow);
  assert.equal(snap.current.excludedSessions, botsInWindow);
  assert.ok(!snap.segments.some((segment) => segment.value === 'Botland'), 'non-buying segments are not offered to the segment detector');

  const raw = buildSnapshotEvidence(rows, NOW);
  assert.equal(raw.denominator, 'sessions');
  assert.equal(raw.current.sessions, snap.current.rawSessions);
});
