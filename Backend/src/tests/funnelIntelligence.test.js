'use strict';

// Full-funnel leak intelligence: statistics, ShopifyQL query building,
// detectors (thresholds, estimates, safe language), the finding contract,
// pixel normalization end to end with the storefront collector, pixel
// registration, and feedback-driven detector accuracy.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const stats = require('../services/funnelStats');
const ql = require('../services/shopifyqlClient');
const detectors = require('../services/funnelLeakDetectors');
const contract = require('../services/funnelFindingContract');
const { narrativeGuardrailErrors } = require('../services/revClaimGuardrails');
const { normalizePixelEvent } = require('../services/pixelEventNormalizer');
const { buildSnapshotEvidence, concentrationFor } = require('../services/funnelEvidenceService');

const scope = { organizationId: '11111111-1111-4111-8111-111111111111', storeId: '22222222-2222-4222-8222-222222222222' };
const window = { currentStart: '2026-10-21', currentEnd: '2026-11-18', windowDays: 28,
  baselineStart: '2026-09-16', baselineEnd: '2026-10-21', baselineDays: 35, changeSince: '2026-10-21T00:00:00.000Z' };
const observedAt = '2026-11-18T06:00:00.000Z';
const aov = { value: 50, currency: 'EUR', ordersCount: 120 };

function persisted(item) {
  return { ...item, store_id: scope.storeId, organization_id: scope.organizationId };
}

function assertSafe(item) {
  const errors = narrativeGuardrailErrors(`${item.title} ${item.description} ${item.action?.guidance || ''}`);
  assert.deepEqual(errors, [], `${item.type} language: ${errors.join(', ')}`);
}

test('statistics: wilson interval and two-proportion comparison', () => {
  const w = stats.wilson(10, 100);
  assert.ok(w.low < 0.1 && w.high > 0.1 && w.low > 0.05 && w.high < 0.18);
  assert.equal(stats.wilson(0, 0), null);
  const c = stats.compareProportions(60, 1000, 20, 1000);
  assert.ok(c.diff > 0.039 && c.diff < 0.041);
  assert.ok(c.diff_low > 0 && c.diff_low < c.diff);
  assert.ok(c.z > 4);
  assert.ok(stats.pValueFromZ(1.96) > 0.045 && stats.pValueFromZ(1.96) < 0.055);
});

test('ShopifyQL: query is human sessions only, validated window and dimension', () => {
  const q = ql.buildSessionsQuery({ dimension: 'session_device_type', since: '2026-10-01', until: '2026-10-31' });
  assert.match(q, /^FROM sessions SHOW /);
  assert.match(q, /WHERE human_or_bot_session = 'human'/);
  assert.match(q, /GROUP BY session_device_type, day/);
  assert.match(q, /SINCE 2026-10-01 UNTIL 2026-10-31/);
  assert.match(ql.buildSessionsQuery({ since: '2026-10-01', until: '2026-10-02' }), /TIMESERIES day/);
  assert.throws(() => ql.buildSessionsQuery({ dimension: 'customer_email', since: '2026-10-01', until: '2026-10-02' }), { code: 'SHOPIFYQL_INVALID_DIMENSION' });
  assert.throws(() => ql.buildSessionsQuery({ since: '2026-10-05', until: '2026-10-01' }), { code: 'SHOPIFYQL_INVALID_WINDOW' });
  assert.throws(() => ql.buildSessionsQuery({ since: "2026-10-01' OR 1", until: '2026-10-02' }), { code: 'SHOPIFYQL_INVALID_WINDOW' });
  const rows = ql.sessionRowsToSnapshots([{ day: '2026-10-01', session_device_type: '', sessions: '120', sessions_with_cart_additions: '9' }], 'session_device_type');
  assert.equal(rows[0].dimension_value, '(not set)');
  assert.equal(rows[0].sessions, 120);
  assert.equal(rows[0].cart_sessions, 9);
  assert.equal(rows[0].completed_sessions, 0);
});

test('segment gap: emits a certified, safely worded finding with a conservative estimate', () => {
  const total = { sessions: 6000, completed: 150 };
  const segments = [{ dimension: 'session_device_type', value: 'Mobile', sessions: 3000, completed: 45,
    weekly: [1, 2, 3, 4].map(() => ({ sessions: 750, completed: 11, restSessions: 750, restCompleted: 26 })) }];
  const [item] = detectors.detectSegmentConversionGaps({ scope, total, segments, window, aov, observedAt });
  assert.ok(item, 'gap detected');
  assert.equal(item.type, contract.FUNNEL_TYPES.SEGMENT_CONVERSION_GAP);
  assert.equal(item.evidence.recurring, true);
  assert.equal(item.evidence.estimateLabel, 'estimate');
  assert.equal(item.evidence.estimateMethod, contract.ESTIMATE_METHOD);
  // Conservative: lower-bound orders never exceed the point estimate.
  assert.ok(item.evidence.estimatedOrdersLow > 0 && item.evidence.estimatedOrdersLow <= item.evidence.estimatedOrders);
  // Value = orders (lower bound) x AOV; orders are rounded to 0.1 for display.
  assert.ok(Math.abs(item.evidence.estimatedValueLow - item.evidence.estimatedOrdersLow * 50) <= 0.05 * 50 + 0.01);
  assert.equal(item.evidence.currency, 'EUR');
  assert.match(item.description, /This is an estimate, not a recorded amount\./);
  assertSafe(item);
  assert.equal(contract.certifiedFunnelFinding(persisted(item)), true);
});

test('segment gap: small samples and noise produce nothing', () => {
  const small = detectors.detectSegmentConversionGaps({ scope, total: { sessions: 500, completed: 20 },
    segments: [{ dimension: 'session_device_type', value: 'Mobile', sessions: 250, completed: 2 }], window, aov, observedAt });
  assert.deepEqual(small, []);
  const noise = detectors.detectSegmentConversionGaps({ scope, total: { sessions: 6000, completed: 150 },
    segments: [{ dimension: 'session_device_type', value: 'Mobile', sessions: 3000, completed: 72 }], window, aov, observedAt });
  assert.deepEqual(noise, []);
  const unknown = detectors.detectSegmentConversionGaps({ scope, total: { sessions: 6000, completed: 150 },
    segments: [{ dimension: 'session_device_type', value: '(not set)', sessions: 3000, completed: 10 }], window, aov, observedAt });
  assert.deepEqual(unknown, []);
});

test('stage drop: compares the store with its own baseline and lists coinciding changes without claiming cause', () => {
  const current = { sessions: 4000, cart: 160, checkout: 90, completed: 60 };
  const baseline = { sessions: 5000, cart: 400, checkout: 220, completed: 150 };
  const changes = [{ kind: 'theme_published', label: 'Theme "Dawn 2" published', at: '2026-10-25T09:00:00.000Z' }];
  const items = detectors.detectStageRateDrops({ scope, current, baseline, window, aov, changes, observedAt });
  const addToCart = items.find((item) => item.evidence.stage === 'add_to_cart');
  assert.ok(addToCart);
  assert.equal(addToCart.evidence.coincidingChangesCount, 1);
  assert.match(addToCart.description, /has not established that any of them explains it/);
  assert.equal(addToCart.evidence.previousStart, window.baselineStart);
  for (const item of items) {
    assertSafe(item);
    assert.equal(contract.certifiedFunnelFinding(persisted(item)), true, item.evidence.stage);
  }
  assert.deepEqual(detectors.detectStageRateDrops({ scope, current: { ...baseline }, baseline, window, aov, observedAt }), []);
});

test('pixel-based detectors: shipping shock, checkout errors, payment, search, out of stock', () => {
  const shipping = detectors.detectShippingCostShock({ scope, high: { completed: 8, abandoned: 32 }, low: { completed: 70, abandoned: 50 }, thresholdShare: 0.22, window, aov, observedAt });
  const errors = detectors.detectCheckoutErrors({ scope, checkouts: { withAlert: 40, withAlertCompleted: 6, withoutAlert: 200, withoutAlertCompleted: 110 },
    topAlerts: [{ label: 'Shipping not available', count: 20 }], window, aov, observedAt });
  const payment = detectors.detectPaymentFailures({ scope, transactions: { ordersWithPaymentAttempt: 80, ordersWithFailure: 12, failedAttempts: 19, topErrorCodes: [] }, window, aov, observedAt });
  const search = detectors.detectZeroResultSearches({ scope, searches: { total: 120, zeroResult: 30 }, topQueries: [{ query: 'linen', count: 9 }], window, aov, observedAt });
  const stock = detectors.detectOutOfStockInAbandonedCheckouts({ scope, checkouts: 4, products: [{ name: 'Mug', checkouts: 3 }], value: 210, currency: 'EUR', window, observedAt });
  for (const item of [shipping, errors, payment, search, stock]) {
    assert.ok(item, 'detected');
    assertSafe(item);
    assert.equal(contract.certifiedFunnelFinding(persisted(item)), true, item.type);
  }
  assert.equal(payment.evidence.source, 'order_transactions');
  assert.equal(detectors.detectShippingCostShock({ scope, high: { completed: 2, abandoned: 5 }, low: { completed: 70, abandoned: 50 }, thresholdShare: 0.22, window, aov, observedAt }), null);
  assert.equal(detectors.detectOutOfStockInAbandonedCheckouts({ scope, checkouts: 2, window, observedAt }), null);
});

test('contract: fails closed on incomplete or foreign evidence', () => {
  const [item] = detectors.detectSegmentConversionGaps({ scope, total: { sessions: 6000, completed: 150 },
    segments: [{ dimension: 'session_device_type', value: 'Mobile', sessions: 3000, completed: 45 }], window, aov, observedAt });
  const good = persisted(item);
  assert.equal(contract.certifiedFunnelFinding(good), true);
  assert.equal(contract.certifiedFunnelFinding({ ...good, store_id: '33333333-3333-4333-8333-333333333333' }), false, 'store mismatch');
  assert.equal(contract.certifiedFunnelFinding({ ...good, evidence: { ...good.evidence, complete: false } }), false);
  assert.equal(contract.certifiedFunnelFinding({ ...good, evidence: { ...good.evidence, source: 'guess' } }), false);
  assert.equal(contract.certifiedFunnelFinding({ ...good, evidence: { ...good.evidence, zScore: 1.2 } }), false);
  assert.equal(contract.certifiedFunnelFinding({ ...good, evidence: { ...good.evidence, estimateLabel: 'recorded' } }), false);
  assert.equal(contract.certifiedFunnelFinding({ ...good, type: 'unknown_type' }), false);
  const observations = contract.funnelObservations(good, {
    count: (value, label, period) => ({ label, value, unit: 'count', period }),
    money: (value, label, period) => ({ label, value, unit: 'money', period }),
    statusObs: (value, label) => ({ label, value, unit: 'status' }),
  });
  assert.ok(observations.some((o) => o.estimate === true && o.unit === 'money'));
  assert.ok(contract.funnelLimitations(good).length >= 1);
});

test('snapshot evidence: windows, totals and where a drop concentrates', () => {
  const now = new Date('2026-11-18T06:00:00Z');
  const rows = [];
  for (let d = 1; d <= 63; d += 1) {
    const day = new Date(now.getTime() - d * 86400000);
    const current = d <= 28;
    rows.push({ day, dimension: 'total', dimension_value: 'all', sessions: 100, cart_sessions: current ? 4 : 8, checkout_sessions: current ? 3 : 5, completed_sessions: 2, bounces: 40, avg_session_seconds: 60 });
    rows.push({ day, dimension: 'session_device_type', dimension_value: 'Mobile', sessions: 60, cart_sessions: current ? 1 : 5, checkout_sessions: 1, completed_sessions: 1, bounces: 30, avg_session_seconds: 40 });
    rows.push({ day, dimension: 'session_device_type', dimension_value: 'Desktop', sessions: 40, cart_sessions: 3, checkout_sessions: 2, completed_sessions: 1, bounces: 10, avg_session_seconds: 90 });
  }
  const snap = buildSnapshotEvidence(rows, now);
  assert.equal(snap.status, 'ok');
  assert.equal(snap.current.sessions, 2800);
  assert.equal(snap.current.cart, 112);
  assert.equal(snap.baseline.sessions, 3500);
  const where = concentrationFor('add_to_cart', snap.stageSplits);
  assert.ok(where && /Mobile/.test(JSON.stringify(where)));
  assert.equal(buildSnapshotEvidence([], now).status, 'no_data');
});

test('pixel pipeline: storefront collector output is accepted by the backend normalizer, without personal data', async () => {
  const collectorUrl = pathToFileURL(path.join(__dirname, '../../../shopify-app/extensions/revluma-pixel/src/collector.js')).href;
  const { toCollectEvent } = await import(collectorUrl);
  const now = new Date('2026-11-18T10:00:05.000Z');
  const shopifyEvent = {
    name: 'checkout_shipping_info_submitted', id: 'sh-evt-0001', timestamp: '2026-11-18T10:00:00.000Z', clientId: 'client-0001',
    context: { document: { location: { href: 'https://shop.example-demo.com/checkouts/cn/abc?key=secret' }, referrer: 'https://www.instagram.com/' }, navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile' } },
    data: { checkout: { token: 'raw-checkout-token', email: 'shopper@example-demo.com', phone: '+46700000000',
      subtotalPrice: { amount: '40.00', currencyCode: 'EUR' }, shippingLine: { price: { amount: '14.00', currencyCode: 'EUR' } },
      totalPrice: { amount: '54.00', currencyCode: 'EUR' }, currencyCode: 'EUR', lineItems: [{}], discountApplications: [],
      shippingAddress: { countryCode: 'SE', address1: 'Hidden road 9', firstName: 'Shopper' } } },
  };
  const raw = toCollectEvent(shopifyEvent, { sessionId: 'session-0001', consent: { analytics: true, marketing: false } });
  const row = normalizePixelEvent(scope.storeId, raw, { now });
  assert.ok(row, 'accepted');
  assert.equal(row.event_type, 'CHECKOUT_STEP');
  assert.equal(row.payload.step, 'shipping');
  assert.equal(row.payload.shipping, 14);
  assert.equal(row.payload.subtotal, 40);
  assert.equal(row.payload.device, 'mobile');
  assert.equal(row.payload.path, '/checkouts/cn/abc');
  assert.equal(row.payload.referrer_host, 'www.instagram.com');
  assert.match(row.payload.checkout_token_hash, /^[0-9a-f]{32}$/);
  const stored = JSON.stringify(row);
  for (const secret of ['raw-checkout-token', 'shopper@', '+4670', 'Hidden road', 'Shopper"', 'key=secret', 'iPhone OS']) {
    assert.ok(!stored.includes(secret), `never stored: ${secret}`);
  }
  const search = normalizePixelEvent(scope.storeId, toCollectEvent({ ...shopifyEvent, id: 'sh-evt-0002', name: 'search_submitted',
    data: { searchResult: { query: 'Linen Shirt', productVariants: [] } } }, { sessionId: 'session-0001' }), { now });
  assert.equal(search.payload.search_query, 'linen shirt');
  assert.equal(search.payload.search_results, 0);
});

test('pixel registration: creates once, updates after, refuses without scope, never leaks the key', async () => {
  const pixel = require('../services/pixelConnectionService');
  const rows = new Map();
  const prisma = { store_pixel_connections: {
    findUnique: async ({ where }) => rows.get(where.store_id) || null,
    upsert: async ({ where, create, update }) => { const next = { ...(rows.get(where.store_id) || create), ...update }; rows.set(where.store_id, next); return next; },
  } };
  const ledger = [];
  const recorder = { recordSuccess: async (...a) => ledger.push(['ok', a[1]]), recordFailure: async (...a) => ledger.push(['fail', a[1]]), recordBlocked: async (...a) => ledger.push(['blocked', a[1]]) };
  const calls = [];
  const graphql = async (store, query, variables) => {
    calls.push({ query, variables });
    if (/webPixel \{ id \} \}$/.test(query.trim()) && !/mutation/.test(query)) return { webPixel: null };
    if (/webPixelCreate/.test(query)) return { webPixelCreate: { userErrors: [], webPixel: { id: 'gid://shopify/WebPixel/1' } } };
    if (/webPixelUpdate/.test(query)) return { webPixelUpdate: { userErrors: [], webPixel: { id: 'gid://shopify/WebPixel/1' } } };
    return {};
  };
  const store = { id: scope.storeId, organization_id: scope.organizationId, granted_scopes: 'read_orders,write_pixels,read_customer_events' };
  const env = { PIXEL_COLLECT_BASE_URL: 'https://api.getrevluma.com/' };

  const blocked = await pixel.connectPixel(prisma, { ...store, granted_scopes: 'read_orders' }, { graphql, env, recorder });
  assert.equal(blocked.status, 'missing_scope');
  assert.deepEqual(blocked.missing_scopes, ['write_pixels', 'read_customer_events']);
  assert.equal(calls.length, 0, 'no Shopify call without scope');

  const first = await pixel.connectPixel(prisma, store, { graphql, env, recorder });
  assert.equal(first.status, 'connected');
  const created = calls.find((c) => /webPixelCreate/.test(c.query));
  const settings = JSON.parse(created.variables.webPixel.settings);
  assert.equal(settings.endpoint, 'https://api.getrevluma.com/api/v1/pixel/collect');
  assert.ok(settings.trackingKey.startsWith(`${scope.storeId}.`));

  const second = await pixel.connectPixel(prisma, store, { graphql, env, recorder });
  assert.equal(second.status, 'connected');
  assert.ok(calls.some((c) => /webPixelUpdate/.test(c.query)), 'existing pixel is updated, not duplicated');
  assert.equal(calls.filter((c) => /webPixelCreate/.test(c.query)).length, 1);

  const status = await pixel.pixelStatus(prisma, store);
  assert.equal(status.state, 'awaiting_events');
  assert.ok(!JSON.stringify(status).includes(settings.trackingKey));
  assert.deepEqual(ledger.map((l) => l[0]), ['blocked', 'ok', 'ok']);
});

test('accuracy: latest answer per finding, auto-disable only with enough clearly bad feedback', () => {
  const accuracy = require('../services/findingAccuracyService');
  const type = contract.FUNNEL_TYPES.SEGMENT_CONVERSION_GAP;
  const at = (n) => new Date(Date.UTC(2026, 10, 1, 0, n)).toISOString();
  const few = accuracy.summarize([...Array(4)].map((_, i) => ({ finding_id: `f${i}`, verdict: 'incorrect', updated_at: at(i) })), type);
  assert.equal(few.disable, false, 'four answers never switch a detector off');
  const bad = accuracy.summarize([...Array(14)].map((_, i) => ({ finding_id: `f${i}`, verdict: i < 1 ? 'correct' : 'incorrect', updated_at: at(i) })), type);
  assert.equal(bad.disable, true);
  assert.ok(bad.precision_high < 0.5);
  const mixed = accuracy.summarize([...Array(14)].map((_, i) => ({ finding_id: `f${i}`, verdict: i < 6 ? 'correct' : 'incorrect', updated_at: at(i) })), type);
  assert.equal(mixed.disable, false, 'uncertain precision keeps the detector on');
  const changedMind = accuracy.summarize([
    { finding_id: 'a', verdict: 'incorrect', updated_at: at(1) },
    { finding_id: 'a', verdict: 'correct', updated_at: at(2) },
  ], type);
  assert.deepEqual(changedMind.counts, { correct: 1, incorrect: 0, unsure: 0 });
  const record = accuracy.summarize([...Array(14)].map((_, i) => ({ finding_id: `f${i}`, verdict: 'incorrect', updated_at: at(i) })), contract.FUNNEL_TYPES.OUT_OF_STOCK_ITEMS);
  assert.equal(record.disable, false, 'record checks are never auto-disabled');
});

test('accuracy: feedback is organization scoped and validated', async () => {
  const accuracy = require('../services/findingAccuracyService');
  const findingId = '44444444-4444-4444-8444-444444444444';
  const userId = '55555555-5555-4555-8555-555555555555';
  const feedback = [];
  const detector = new Map();
  const prisma = {
    intelligence_findings: { findFirst: async ({ where }) => (where.id === findingId && where.organization_id === scope.organizationId
      ? { id: findingId, store_id: scope.storeId, type: contract.FUNNEL_TYPES.SEGMENT_CONVERSION_GAP } : null) },
    finding_feedback: {
      upsert: async ({ create, update }) => { const i = feedback.findIndex((r) => r.finding_id === create.finding_id && r.user_id === create.user_id);
        if (i >= 0) Object.assign(feedback[i], update); else feedback.push({ ...create, updated_at: new Date() }); },
      findMany: async () => feedback,
    },
    detector_accuracy: {
      findUnique: async ({ where }) => detector.get(where.finding_type) || null,
      upsert: async ({ where, create, update }) => detector.set(where.finding_type, { ...(detector.get(where.finding_type) || create), ...update }),
    },
  };
  await assert.rejects(accuracy.recordFeedback(prisma, { organizationId: scope.organizationId, userId, findingId, verdict: 'maybe' }), { code: 'INVALID_VERDICT' });
  await assert.rejects(accuracy.recordFeedback(prisma, { organizationId: '66666666-6666-4666-8666-666666666666', userId, findingId, verdict: 'correct' }), { code: 'FINDING_NOT_FOUND' });
  const result = await accuracy.recordFeedback(prisma, { organizationId: scope.organizationId, userId, findingId, verdict: 'correct', note: '  ok  ' });
  assert.equal(result.detector.judged, 1);
  assert.equal(feedback[0].note, 'ok');
  await accuracy.recordFeedback(prisma, { organizationId: scope.organizationId, userId, findingId, verdict: 'incorrect' });
  assert.equal(feedback.length, 1, 'one answer per user per finding');
  assert.equal(detector.get(contract.FUNNEL_TYPES.SEGMENT_CONVERSION_GAP).incorrect_count, 1);
});

test('install scopes: write_pixels is the only write scope a pilot or reauth may request', () => {
  const { OBSERVATION_WRITE_SCOPES } = require('../utils/shopify');
  assert.deepEqual([...OBSERVATION_WRITE_SCOPES], ['write_pixels']);
});
