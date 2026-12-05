'use strict';

// Detector wave A (revenue-leak program Phase 3): pure analysis, detection
// thresholds, wording guardrails and contracts for every detector.

const test = require('node:test');
const assert = require('node:assert/strict');

const d = require('../leakWaveADetectors');
const { LEAK_TYPES, LEAK_FINDING_TYPES, RULES, EVIDENCE_KEYS, LIMITATIONS, RECOMMENDATIONS, UNASSESSABLE_TYPES } = require('../leakDetectorContract');
const { narrativeGuardrailErrors } = require('../revClaimGuardrails');
const v2 = require('../findingContractV2');
const { compareProportions } = require('../funnelStats');

const scope = { organizationId: '11111111-1111-4111-8111-111111111111', storeId: '22222222-2222-4222-8222-222222222222' };
const now = new Date('2026-12-05T12:00:00Z');
const observedAt = now.toISOString();
const DAY = 86400000;
const daysAgo = (n) => new Date(now.getTime() - n * DAY);

function assertCertified(item, type) {
  assert.ok(item, `${type} expected`);
  assert.equal(item.type, type);
  assert.equal(item.dedupe_key, `${type}:${scope.storeId}:current`);
  assert.deepEqual(narrativeGuardrailErrors(item.title), []);
  assert.deepEqual(narrativeGuardrailErrors(item.description), []);
  assert.ok(item.contract, 'contract attached');
  const result = v2.validateContract(item.contract, type);
  assert.deepEqual(Array.isArray(result) ? result : result.errors, []);
}

test('wave A types are registered in the finding contract and are not engine or funnel types', () => {
  // 13 wave A + 12 wave B (Phase 4) types share the leak contract.
  assert.equal(LEAK_FINDING_TYPES.length, 25);
  for (const type of LEAK_FINDING_TYPES) assert.ok(v2.CONTRACT_TYPES.includes(type), type);
  for (const type of Object.values(UNASSESSABLE_TYPES)) assert.ok(!v2.CONTRACT_TYPES.includes(type), type);
  for (const type of LEAK_FINDING_TYPES) {
    assert.ok(Array.isArray(LIMITATIONS[type]) && LIMITATIONS[type].length, `limitations ${type}`);
    assert.ok(Array.isArray(RECOMMENDATIONS[type]) && RECOMMENDATIONS[type].length, `recommendations ${type}`);
    for (const line of [...LIMITATIONS[type], ...RECOMMENDATIONS[type]]) assert.deepEqual(narrativeGuardrailErrors(line), [], line);
  }
  assert.ok(EVIDENCE_KEYS.includes('unconvertedContactableValue'));
});

test('thresholds match the ground-truth probe rules', () => {
  assert.deepEqual(RULES.recovery, { windowDays: 90, settleDays: 3, conversionDays: 14, minKnownCustomer: 10, maxConvertedShare: 0.05 });
  assert.equal(RULES.payment.minAttempts, 10);
  assert.equal(RULES.payment.minFailed, 2);
  assert.equal(RULES.payment.minShare, 0.05);
  assert.deepEqual(RULES.discount, { windowDays: 60, minOrders: 10, minShare: 0.6 });
  assert.deepEqual(RULES.policy, { minVariants: 20, minDigitalShare: 0.2 });
  assert.deepEqual(RULES.landing, { windowDays: 28, minDaysCovered: 21, minSessions: 10 });
});

// ---------------------------------------------------------------- helpers
test('processing promise: takes the longest business-day promise from processing sentences only', () => {
  const policy = '<p>Orders are processed within 2-3 business days (4–5 business days at peak times).</p><p>Delivery takes 5-10 business days.</p>';
  assert.equal(d.parseProcessingPromise(policy), 5);
  assert.equal(d.parseProcessingPromise('<p>Delivery takes 3 to 7 business days.</p>'), null);
  assert.equal(d.parseProcessingPromise('We ship fast.'), null);
  assert.equal(d.parseProcessingPromise('All orders ship within 1 working day.'), 1);
  assert.equal(d.parseProcessingPromise(null), null);
});

test('business days skip weekends', () => {
  // Friday 12:00 -> Monday 12:00 = 1 business day.
  assert.equal(d.businessDaysBetween('2026-12-04T12:00:00Z', '2026-12-07T12:00:00Z'), 1);
  assert.equal(d.businessDaysBetween('2026-12-07T00:00:00Z', '2026-12-14T00:00:00Z'), 5);
  assert.equal(d.businessDaysBetween('2026-12-07T00:00:00Z', '2026-12-06T00:00:00Z'), 0);
});

test('paths normalize host, query, case and trailing slash; foreign hosts are external', () => {
  assert.deepEqual(d.normalizePath('https://www.Shop.example/Products/Mug/?x=1#a', ['shop.example']), { external: false, path: '/products/mug' });
  assert.deepEqual(d.normalizePath('https://other.example/products/mug', ['shop.example']), { external: true, path: null });
  assert.equal(d.productHandleOf('/collections/all/products/mug'), 'mug');
  assert.equal(d.productHandleOf('/fr/products/mug'), 'mug');
  assert.equal(d.productHandleOf('/pages/about'), null);
});

// ---------------------------------------------------------------- 1. recovery
test('checkout recovery: unconverted known-customer checkouts above the floor are flagged with their cart value', () => {
  const checkouts = Array.from({ length: 12 }, (_, i) => ({ source_resource: 'abandonedCheckouts', customer_id: `c${i}`, cart_value: 10, currency: 'USD',
    abandoned_at: daysAgo(10 + i), source_checkout_token: `t${i}` }));
  checkouts.push({ source_resource: 'abandonedCheckouts', customer_id: null, cart_value: 99, currency: 'USD', abandoned_at: daysAgo(20) });
  checkouts.push({ source_resource: 'abandonedCheckouts', customer_id: 'late', cart_value: 50, currency: 'USD', abandoned_at: daysAgo(1) }); // not settled
  const evidence = d.analyzeCheckoutRecovery(checkouts, [], { now });
  assert.equal(evidence.abandonedCheckoutsCount, 13);
  assert.equal(evidence.knownCustomerCheckoutsCount, 12);
  assert.equal(evidence.convertedCheckoutsCount, 0);
  assert.equal(evidence.unconvertedContactableValue, 120);
  const item = d.detectCheckoutRecoveryGap({ scope, evidence, observedAt });
  assertCertified(item, LEAK_TYPES.CHECKOUT_RECOVERY_GAP);
  assert.equal(item.contract.money.low, 120);
  assert.equal(item.contract.overlap_group, 'conversion_loss');
});

test('checkout recovery: conversions by token, completion or the same customer clear it', () => {
  const checkouts = Array.from({ length: 12 }, (_, i) => ({ source_resource: 'abandonedCheckouts', customer_id: `c${i}`, cart_value: 10, currency: 'USD',
    abandoned_at: daysAgo(20), source_checkout_token: `t${i}` }));
  const orders = [
    { customer_id: 'x', ordered_at: daysAgo(19), source_checkout_token: 't0' },
    { customer_id: 'c1', ordered_at: daysAgo(15) },
  ];
  checkouts[2].completed_at = daysAgo(19);
  const evidence = d.analyzeCheckoutRecovery(checkouts, orders, { now });
  assert.equal(evidence.convertedCheckoutsCount, 3);
  assert.equal(d.detectCheckoutRecoveryGap({ scope, evidence, observedAt }), null, '25% converted is above the 5% ceiling');
  // Same customer ordering after the 14-day window does not count.
  const late = d.analyzeCheckoutRecovery(checkouts.slice(3), [{ customer_id: 'c3', ordered_at: daysAgo(1) }], { now });
  assert.equal(late.convertedCheckoutsCount, 0);
});

test('checkout recovery: below 10 known-customer checkouts nothing is claimed', () => {
  const checkouts = Array.from({ length: 9 }, (_, i) => ({ source_resource: 'abandonedCheckouts', customer_id: `c${i}`, cart_value: 10, currency: 'USD', abandoned_at: daysAgo(10) }));
  assert.equal(d.detectCheckoutRecoveryGap({ scope, evidence: d.analyzeCheckoutRecovery(checkouts, [], { now }), observedAt }), null);
});

// ---------------------------------------------------------------- 2. payments
test('payment declines: failure share, top code and gateway, outage spike day', () => {
  const tx = Array.from({ length: 30 }, (_, i) => ({ kind: 'SALE', status: 'SUCCESS', gateway: 'shopify_payments', external_order_id: `o${i}`, processed_at: daysAgo(30 - i) }));
  tx.push({ kind: 'AUTHORIZATION', status: 'FAILURE', gateway: 'shopify_payments', error_code: 'DO_NOT_HONOR', external_order_id: 'f1', processed_at: daysAgo(5) });
  tx.push({ kind: 'AUTHORIZATION', status: 'FAILURE', gateway: 'shopify_payments', error_code: 'DO_NOT_HONOR', external_order_id: 'f1', processed_at: daysAgo(5) });
  tx.push({ kind: 'REFUND', status: 'FAILURE', gateway: 'shopify_payments', external_order_id: 'r', processed_at: daysAgo(5) }); // not an attempt
  const evidence = d.analyzePaymentAttempts(tx, { now });
  assert.equal(evidence.paymentAttemptsCount, 32);
  assert.equal(evidence.failedAttemptsCount, 2);
  assert.equal(evidence.topErrorCode, 'DO_NOT_HONOR');
  assert.equal(evidence.spikeDay, null, 'two failures is below the spike floor');
  const item = d.detectPaymentDeclines({ scope, evidence, observedAt });
  assertCertified(item, LEAK_TYPES.PAYMENT_DECLINES);
  assert.equal(item.contract.finding_kind, 'non_money');

  const outage = [...tx, ...Array.from({ length: 4 }, (_, i) => ({ kind: 'SALE', status: 'ERROR', gateway: 'paypal', external_order_id: `p${i}`, processed_at: daysAgo(2) }))];
  assert.equal(d.analyzePaymentAttempts(outage, { now }).spikeDay, daysAgo(2).toISOString().slice(0, 10));
});

test('payment declines: one failure or a 2% share is not flagged', () => {
  const tx = Array.from({ length: 100 }, (_, i) => ({ kind: 'SALE', status: i < 2 ? 'FAILURE' : 'SUCCESS', external_order_id: `o${i}`, processed_at: daysAgo(10) }));
  assert.equal(d.detectPaymentDeclines({ scope, evidence: d.analyzePaymentAttempts(tx, { now }), observedAt }), null);
});

// ---------------------------------------------------------------- 3. discounts
test('discount dependence: share of live orders with a discount; test and cancelled orders ignored', () => {
  const orders = Array.from({ length: 12 }, (_, i) => ({ total: 40, discount_amount: i < 9 ? 10 : 0, coupon_code: i < 6 ? 'SWALLOWS40' : null,
    currency: 'USD', ordered_at: daysAgo(5 + i) }));
  orders.push({ total: 500, discount_amount: 100, currency: 'USD', ordered_at: daysAgo(3), test_flag: true });
  orders.push({ total: 500, discount_amount: 100, currency: 'USD', ordered_at: daysAgo(3), cancel_reason: 'CUSTOMER' });
  const { dependence } = d.analyzeDiscounts(orders, { now });
  assert.equal(dependence.ordersCount, 12);
  assert.equal(dependence.discountedOrdersCount, 9);
  assert.equal(dependence.discountTotal, 90);
  assert.equal(dependence.topCode, 'SWALLOWS40');
  assert.equal(dependence.automaticDiscountOrders, 3);
  const item = d.detectDiscountDependence({ scope, evidence: dependence, observedAt });
  assertCertified(item, LEAK_TYPES.DISCOUNT_DEPENDENCE);
  assert.equal(item.contract.money.low, 90);
  assert.equal(item.contract.overlap_group, 'discount_given');
  // 50% discounted is below the 60% floor.
  const half = orders.slice(0, 12).map((o, i) => ({ ...o, discount_amount: i < 6 ? 10 : 0 }));
  assert.equal(d.detectDiscountDependence({ scope, evidence: d.analyzeDiscounts(half, { now }).dependence, observedAt }), null);
});

test('money in descriptions uses the store currency sign: ₦ for a Nigerian store, never $', () => {
  const orders = Array.from({ length: 12 }, (_, i) => ({ total: 40000, discount_amount: i < 9 ? 12500 : 0, coupon_code: 'LAGOS10',
    currency: 'NGN', ordered_at: daysAgo(5 + i) }));
  const { dependence } = d.analyzeDiscounts(orders, { now });
  const item = d.detectDiscountDependence({ scope, evidence: dependence, observedAt });
  assertCertified(item, LEAK_TYPES.DISCOUNT_DEPENDENCE);
  assert.match(item.description, /₦112,500\.00/);
  assert.doesNotMatch(item.description, /\$|NGN \d/);
  assert.equal(item.contract.money.currency, 'NGN');
});

test('discount code spike: last 7 days against the code\'s own weekly average', () => {
  const orders = [];
  for (let i = 0; i < 6; i++) orders.push({ total: 40, discount_amount: 8, coupon_code: 'leak10', currency: 'USD', ordered_at: daysAgo(1 + i * 0.5) });
  orders.push({ total: 40, discount_amount: 8, coupon_code: 'LEAK10', currency: 'USD', ordered_at: daysAgo(30) });
  const { spike } = d.analyzeDiscounts(orders, { now });
  assert.equal(spike.spikeCode, 'LEAK10');
  assert.equal(spike.spikeCodeUses, 6);
  assertCertified(d.detectDiscountCodeSpike({ scope, evidence: spike, observedAt }), LEAK_TYPES.DISCOUNT_CODE_SPIKE);
  // A code always used at this rate is not a spike.
  const steady = [...orders];
  for (let w = 1; w <= 8; w++) for (let i = 0; i < 6; i++) steady.push({ total: 40, discount_amount: 8, coupon_code: 'LEAK10', currency: 'USD', ordered_at: daysAgo(7 * w + 1 + i * 0.5) });
  assert.equal(d.analyzeDiscounts(steady, { now }).spike, null);
});

// ---------------------------------------------------------------- 4. policies
test('policies: refund policy without digital wording on a mostly digital catalogue is a mismatch', () => {
  const policies = [{ type: 'REFUND_POLICY', body: '<p>Return items within 30 days in original condition.</p>' },
    { type: 'PRIVACY_POLICY', body: 'x' }, { type: 'TERMS_OF_SERVICE', body: 'x' }, { type: 'SHIPPING_POLICY', body: 'x' }];
  const variants = Array.from({ length: 30 }, (_, i) => ({ requires_shipping: i >= 18 }));
  const result = d.analyzePolicies(policies, variants);
  assert.equal(result.mismatch.digitalVariantsCount, 18);
  assert.equal(result.missing.missingPoliciesCount, 0);
  assert.equal(d.detectPoliciesMissing({ scope, evidence: result.missing, observedAt }), null);
  assertCertified(d.detectPolicyCatalogueMismatch({ scope, evidence: result.mismatch, observedAt }), LEAK_TYPES.POLICY_CATALOGUE_MISMATCH);
  const covered = d.analyzePolicies([{ type: 'REFUND_POLICY', body: 'Digital downloads (e-books) are not refundable.' }], variants);
  assert.equal(d.detectPolicyCatalogueMismatch({ scope, evidence: covered.mismatch, observedAt }), null);
});

test('policies: missing refund and shipping policies are listed; shipping only required for physical goods', () => {
  const result = d.analyzePolicies([{ type: 'PRIVACY_POLICY', body: 'x' }, { type: 'TERMS_OF_SERVICE', body: 'x' }, { type: 'REFUND_POLICY', body: '  ' }],
    [{ requires_shipping: true }]);
  assert.equal(result.missing.missingPolicies, 'refund policy, shipping policy');
  assert.equal(result.refundPolicyPresent, false);
  assertCertified(d.detectPoliciesMissing({ scope, evidence: result.missing, observedAt }), LEAK_TYPES.POLICIES_MISSING);
  const digitalOnly = d.analyzePolicies([{ type: 'PRIVACY_POLICY', body: 'x' }, { type: 'TERMS_OF_SERVICE', body: 'x' }, { type: 'REFUND_POLICY', body: 'x' }],
    [{ requires_shipping: false }]);
  assert.equal(digitalOnly.missing.missingPoliciesCount, 0);
});

// ---------------------------------------------------------------- 5. landing pages
test('landing sessions on product pages with no active product and no redirect', () => {
  const windowEnd = Date.UTC(2026, 11, 4);
  const windowStart = windowEnd - 28 * DAY;
  const rows = [];
  for (let i = 0; i < 28; i++) {
    const day = new Date(windowStart + i * DAY);
    rows.push({ day, dimension_value: '/', sessions: 50 });
    if (i < 6) rows.push({ day, dimension_value: '/products/xingu', sessions: 2 });
    if (i < 3) rows.push({ day, dimension_value: '/products/gone', sessions: 1 });
    if (i < 5) rows.push({ day, dimension_value: '/products/redirected', sessions: 5 });
    if (i < 5) rows.push({ day, dimension_value: '/products/live', sessions: 5 });
  }
  const evidence = d.analyzeLandingPages(rows, { activeHandles: new Set(['live']), knownHandles: new Map([['xingu', 'draft'], ['live', 'active']]),
    redirectPaths: new Set(['/products/redirected']), windowStart, windowEnd });
  assert.equal(evidence.landingDaysCovered, 28);
  assert.equal(evidence.unavailableHandlesCount, 2);
  assert.equal(evidence.unavailableSessions, 15);
  assert.equal(evidence.topHandle, 'xingu');
  assert.equal(evidence.topHandleStatus, 'draft');
  assert.equal(evidence.missingHandlesCount, 1);
  assertCertified(d.detectTrafficToUnavailable({ scope, evidence, observedAt }), LEAK_TYPES.TRAFFIC_TO_UNAVAILABLE);
  assert.equal(d.detectTrafficToUnavailable({ scope, evidence: { ...evidence, landingDaysCovered: 20 }, observedAt }), null, 'needs 21 reported days');
  assert.equal(d.detectTrafficToUnavailable({ scope, evidence: { ...evidence, unavailableSessions: 9 }, observedAt }), null);
});

// ---------------------------------------------------------------- 6. links
test('redirects: chains are followed, loops counted, redirects from live product pages ignored', () => {
  const redirects = [
    { path: '/products/old-a', target: '/products/draft-book' },
    { path: '/products/old-b', target: '/old-c' },
    { path: '/old-c', target: 'https://shop.example/products/draft-book?ref=x' },
    { path: '/loop-1', target: '/loop-2' },
    { path: '/loop-2', target: '/loop-1' },
    { path: '/products/live', target: '/products/draft-book' }, // never fires: page is live
    { path: '/products/ok', target: '/products/live' },
    { path: '/elsewhere', target: 'https://other.example/products/draft-book' },
  ];
  const evidence = d.analyzeRedirects(redirects, { activeHandles: new Set(['live']), knownHandles: new Map([['draft-book', 'draft']]), storeHosts: ['shop.example'] });
  assert.equal(evidence.redirectsCount, 7);
  assert.equal(evidence.redirectsToUnavailableCount, 3, 'old-a, old-b (two hops) and old-c');
  assert.equal(evidence.redirectLoopsCount, 2);
  assert.equal(evidence.redirectChainsCount, 1);
  assert.equal(evidence.topBrokenTarget, 'draft-book');
  assert.equal(evidence.topBrokenTargetStatus, 'draft');
  const links = d.analyzeContentLinks(
    [{ productLinks: [{ handle: 'gone', host: null }, { handle: 'live', host: 'www.shop.example' }, { handle: 'x', host: 'other.example' }] }],
    [{ articles: { nodes: [{ productLinks: [{ handle: 'draft-book', host: null }] }] } }],
    { activeHandles: new Set(['live']), redirectPaths: new Set(), storeHosts: ['shop.example'] });
  assert.deepEqual(links, { contentLinksCheckedCount: 3, contentLinksToUnavailableCount: 2 });
  const item = d.detectBrokenInternalLinks({ scope, evidence: { ...evidence, ...links }, observedAt });
  assertCertified(item, LEAK_TYPES.BROKEN_LINKS);
  assert.equal(d.detectBrokenInternalLinks({ scope, evidence: { ...evidence, redirectsToUnavailableCount: 0, redirectLoopsCount: 0, contentLinksToUnavailableCount: 2 }, observedAt }), null);
  assert.equal(d.detectBrokenInternalLinks({ scope, evidence, observedAt }), null, 'content link count is required');
});

test('redirects: hops stop at pages that resolve (homepage, published articles, pages, collections)', () => {
  const livePaths = d.liveContentPaths({
    collections: [{ handle: 'Ebooks' }],
    pages: [{ handle: 'about', isPublished: true }, { handle: 'hidden', isPublished: false }],
    blogs: [{ handle: 'blog', articles: { nodes: [{ handle: 'live-post', publishedAt: '2026-01-01T00:00:00Z' }, { handle: 'draft-post', publishedAt: null }] } }],
  });
  for (const path of ['/', '/collections/ebooks', '/pages/about', '/blogs/blog', '/blogs/blog/live-post']) assert.ok(livePaths.has(path), path);
  for (const path of ['/pages/hidden', '/blogs/blog/draft-post']) assert.ok(!livePaths.has(path), path);
  const redirects = [
    { path: '/old-post', target: '/blogs/blog/live-post' },           // ends on a live article: one hop, not broken
    { path: '/blogs/blog/live-post', target: '/' },                   // never fires: the article resolves
    { path: '/', target: '/products/draft-book' },                    // never fires: homepage
    { path: '/old-page', target: '/pages/hidden' },                   // hidden page does not resolve: followed
    { path: '/pages/hidden', target: '/products/draft-book' },
    { path: '/old-collection', target: '/collections/ebooks' },
    { path: '/collections/ebooks', target: '/products/draft-book' },  // never fires
  ];
  const evidence = d.analyzeRedirects(redirects, { activeHandles: new Set(), knownHandles: new Map([['draft-book', 'draft']]), storeHosts: [], livePaths });
  assert.equal(evidence.redirectsCount, 4, 'redirects from live paths are not considered');
  assert.equal(evidence.redirectsToUnavailableCount, 2, '/old-page (two hops) and /pages/hidden');
  assert.equal(evidence.redirectChainsCount, 1, 'only the hop through the unpublished page is a chain');
  assert.equal(evidence.redirectLoopsCount, 0);
  // Without content paths the same data overstates chains and broken redirects.
  const naive = d.analyzeRedirects(redirects, { activeHandles: new Set(), knownHandles: new Map(), storeHosts: [], livePaths: new Set() });
  assert.ok(naive.redirectChainsCount > evidence.redirectChainsCount);
  assert.ok(naive.redirectsToUnavailableCount > evidence.redirectsToUnavailableCount);
});

// ---------------------------------------------------------------- 7. fulfilment
test('late fulfilment against the policy promise, in business days', () => {
  const orders = [];
  const fulfillments = [];
  for (let i = 0; i < 6; i++) {
    const ordered = new Date(Date.UTC(2026, 10, 2, 10)); // Monday
    orders.push({ external_order_id: `o${i}`, ordered_at: ordered, display_fulfillment_status: 'FULFILLED' });
    // 3 on time (2 business days), 3 late (10 business days).
    fulfillments.push({ external_order_id: `o${i}`, created_at: new Date(ordered.getTime() + (i < 3 ? 2 : 14) * DAY), status: 'SUCCESS' });
  }
  orders.push({ external_order_id: 'open', ordered_at: daysAgo(3), display_fulfillment_status: 'UNFULFILLED' });
  const evidence = d.analyzeFulfillment(orders, fulfillments, { now, promisedBusinessDays: 5 });
  assert.equal(evidence.fulfilledOrdersCount, 6);
  assert.equal(evidence.lateOrdersCount, 3);
  assert.equal(evidence.slowestFulfillmentBusinessDays, 10);
  assertCertified(d.detectLateFulfillment({ scope, evidence, observedAt }), LEAK_TYPES.LATE_FULFILLMENT);
  const generous = d.analyzeFulfillment(orders, fulfillments, { now, promisedBusinessDays: 10 });
  assert.equal(d.detectLateFulfillment({ scope, evidence: generous, observedAt }), null);
});

// ---------------------------------------------------------------- 8. risk
test('high-risk orders that were fulfilled; Shopify gids match numeric order ids', () => {
  const orders = [
    { external_order_id: '1', ordered_at: daysAgo(5), total: 80, currency: 'USD', display_fulfillment_status: 'FULFILLED' },
    { external_order_id: '2', ordered_at: daysAgo(5), total: 60, currency: 'USD', display_fulfillment_status: 'UNFULFILLED' },
    { external_order_id: '3', ordered_at: daysAgo(5), total: 70, currency: 'USD', display_fulfillment_status: 'FULFILLED' },
  ];
  const risk = [
    { id: 'gid://shopify/Order/1', risk: { recommendation: 'CANCEL', assessments: [] } },
    { id: 'gid://shopify/Order/2', risk: { recommendation: 'INVESTIGATE', assessments: [{ riskLevel: 'HIGH' }] } },
    { id: 'gid://shopify/Order/3', risk: { recommendation: 'ACCEPT', assessments: [{ riskLevel: 'LOW' }] } },
  ];
  const evidence = d.analyzeRisk(risk, orders, { now });
  assert.equal(evidence.ordersAssessedCount, 3);
  assert.equal(evidence.highRiskOrdersCount, 2);
  assert.equal(evidence.highRiskFulfilledCount, 1);
  assert.equal(evidence.highRiskFulfilledValue, 80);
  const item = d.detectHighRiskFulfilled({ scope, evidence, observedAt });
  assertCertified(item, LEAK_TYPES.HIGH_RISK_FULFILLED);
  assert.equal(item.contract.overlap_group, 'chargeback_exposure');
  const accepted = d.analyzeRisk(risk.map((r) => ({ ...r, risk: { recommendation: 'ACCEPT', assessments: [] } })), orders, { now });
  assert.equal(d.detectHighRiskFulfilled({ scope, evidence: accepted, observedAt }), null);
});

// ---------------------------------------------------------------- 9. refunds
test('refunds concentrated on one product; refunds without line items are not attributed', () => {
  const items = [
    ...Array.from({ length: 5 }, (_, i) => ({ external_line_item_id: `a${i}`, external_product_id: 'p1', product_name: 'Apron', quantity: 2, ordered_at: daysAgo(20) })),
    { external_line_item_id: 'b0', external_product_id: 'p2', product_name: 'Mug', quantity: 20, ordered_at: daysAgo(20) },
  ];
  const refunds = [
    { refund_line_items: [{ line_item_id: 'a0', quantity: 2, amount: '30.00', currency: 'USD' }, { line_item_id: 'a1', quantity: 1, amount: '15.00', currency: 'USD' }] },
    { refund_line_items: [{ line_item_id: 'b0', quantity: 1, amount: '5.00', currency: 'USD' }] },
    { refund_line_items: [] },
  ];
  const evidence = d.analyzeProductRefunds(refunds, items, { now });
  assert.equal(evidence.productsFlaggedCount, 1);
  assert.equal(evidence.topProductName, 'Apron');
  assert.equal(evidence.topProductRefundedUnits, 3);
  assert.equal(evidence.topProductSoldUnits, 10);
  assert.equal(evidence.flaggedRefundAmount, 45);
  const item = d.detectProductRefunds({ scope, evidence, observedAt });
  assertCertified(item, LEAK_TYPES.PRODUCT_REFUNDS);
  assert.equal(item.contract.overlap_group, 'refund_excess');
});

// ---------------------------------------------------------------- 10. stockouts
test('demand-weighted stockouts: only out-of-stock variants that sold', () => {
  const items = [
    { external_variant_id: 'v1', product_name: 'Mug', variant_title: 'Blue', quantity: 4, line_total: 80, currency: 'USD', ordered_at: daysAgo(10) },
    { external_variant_id: 'v1', product_name: 'Mug', variant_title: 'Blue', quantity: 1, line_total: 20, currency: 'USD', ordered_at: daysAgo(70) },
    { external_variant_id: 'v2', product_name: 'Cup', quantity: 1, line_total: 10, currency: 'USD', ordered_at: daysAgo(10) },
    { external_variant_id: 'v3', product_name: 'In stock', quantity: 9, line_total: 90, currency: 'USD', ordered_at: daysAgo(10) },
  ];
  const evidence = d.analyzeStockDemand(items, new Set(['v1', 'v2']), { now });
  assert.equal(evidence.variantsWithSalesCount, 1, 'v2 sold one unit, below the floor');
  assert.equal(evidence.unitsSold, 4);
  assert.equal(evidence.salesValue, 80);
  assert.equal(evidence.topVariantName, 'Mug - Blue');
  const item = d.detectDemandStockouts({ scope, evidence, observedAt });
  assertCertified(item, LEAK_TYPES.DEMAND_STOCKOUTS);
  assert.equal(item.contract.certainty_class, 'deterministic');
  assert.equal(item.contract.money.low, 80);
});

// ---------------------------------------------------------------- 11. theme
test('theme change followed by a significant conversion drop; small or noisy drops are not flagged', () => {
  const changedAt = Date.UTC(2026, 10, 10, 15);
  const rows = [];
  for (let i = -14; i <= 14; i++) {
    const day = new Date(Date.UTC(2026, 10, 10) + i * DAY);
    if (i < 0) rows.push({ day, sessions: 300, completed_sessions: 6 });
    if (i > 0) rows.push({ day, sessions: 300, completed_sessions: 3 });
    if (i === 0) rows.push({ day, sessions: 300, completed_sessions: 0 }); // change day excluded
  }
  const latestDay = Date.UTC(2026, 10, 24);
  const evidence = d.analyzeThemeChange(rows, { changedAt, themeName: 'Dawn', latestDay });
  assert.equal(evidence.beforeDays, 14);
  assert.equal(evidence.afterDays, 14);
  assert.equal(evidence.beforeCompleted, 84);
  assert.equal(evidence.afterCompleted, 42);
  const comparison = compareProportions(evidence.beforeCompleted, evidence.beforeSessions, evidence.afterCompleted, evidence.afterSessions);
  const item = d.detectThemeChangeDrop({ scope, evidence, comparison, observedAt });
  assertCertified(item, LEAK_TYPES.THEME_CHANGE_DROP);
  assert.equal(item.contract.certainty_class, 'statistical');
  const flat = { ...evidence, afterCompleted: 80 };
  assert.equal(d.detectThemeChangeDrop({ scope, evidence: flat, comparison: compareProportions(84, 4200, 80, 4200), observedAt }), null);
  assert.equal(d.detectThemeChangeDrop({ scope, evidence: { ...evidence, afterDays: 6 }, comparison, observedAt }), null);
});

test('every detector returns null without a scope or evidence', () => {
  const detectors = ['detectCheckoutRecoveryGap', 'detectPaymentDeclines', 'detectDiscountDependence', 'detectDiscountCodeSpike', 'detectPolicyCatalogueMismatch',
    'detectPoliciesMissing', 'detectTrafficToUnavailable', 'detectBrokenInternalLinks', 'detectLateFulfillment', 'detectHighRiskFulfilled',
    'detectProductRefunds', 'detectDemandStockouts', 'detectThemeChangeDrop'];
  for (const name of detectors) {
    assert.equal(d[name]({ scope: null, evidence: {}, observedAt }), null, name);
    assert.equal(d[name]({ scope, evidence: null, observedAt }), null, name);
  }
});
