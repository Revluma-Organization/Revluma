'use strict';

// Detector wave B (revenue-leak program Phase 4): thresholds pinned to the
// ground-truth probes, minimum samples (gate 4.1), intervals on every
// statistical finding, pilot-shaped data covering the ground-truth entries
// (gate 4.3), wording guardrails and store-currency money.

const test = require('node:test');
const assert = require('node:assert/strict');

const d = require('../leakWaveBDetectors');
const contract = require('../leakWaveBContract');
const leak = require('../leakDetectorContract');
const v2 = require('../findingContractV2');
const { narrativeGuardrailErrors } = require('../revClaimGuardrails');
const { classifyTrafficSegments } = require('../leakProgram/trafficQuality');
const { getProbe } = require('../leakProgram/groundTruthProbes');
const { waveBFunnelRows, waveBOrders, scopeA, observedAt } = require('./findingContractV2.fixtures');

const { WAVE_B_TYPES: T, RULES } = contract;
const DAY = 86400000;
const now = new Date(observedAt);

function pilotFindings(rows = waveBFunnelRows()) {
  const classification = classifyTrafficSegments(rows);
  const exclusions = new Set(classification.exclusions);
  const stages = d.analyzeStageRates(rows, { exclusions });
  const blogs = [{ handle: 'blog', articles: { nodes: [{ handle: 'reading-list', productLinks: [] }] } }];
  return [
    d.detectNonBuyingTraffic({ scope: scopeA, observedAt, evidence: d.analyzeNonBuyingTraffic(rows, classification) }),
    d.detectTrafficDecline({ scope: scopeA, observedAt, evidence: d.analyzeTrafficDecline(rows, { exclusions }) }),
    ...d.detectDeadEndSources({ scope: scopeA, observedAt, analysis: d.analyzeDeadEndSources(rows) }),
    d.detectDeviceGap({ scope: scopeA, observedAt, analysis: d.analyzeDeviceGap(rows) }),
    d.detectCartToCheckoutDrop({ scope: scopeA, observedAt, analysis: stages }),
    d.detectStoreConversionLow({ scope: scopeA, observedAt, analysis: stages }),
    d.detectContentCommerceGap({ scope: scopeA, observedAt, evidence: d.analyzeContentCommerce(rows, blogs, { activeHandles: new Set(['book-1']) }) }),
  ].filter(Boolean);
}

const products = (count, thin) => Array.from({ length: count }, (_, i) => ({ external_id: String(i), slug: `book-${i}`, status: 'ACTIVE', name: `Book ${i}`,
  type: 'Books', parent_external_id: null, description: i < thin ? '' : 'A clothbound edition with notes and an introduction by the translator.'.repeat(2) }));

test('wave B types are registered in the leak contract and the finding contract', () => {
  assert.equal(contract.WAVE_B_FINDING_TYPES.length, 12);
  for (const type of contract.WAVE_B_FINDING_TYPES) {
    assert.ok(leak.LEAK_TYPE_SET.has(type), type);
    assert.ok(v2.CONTRACT_TYPES.includes(type), type);
    assert.equal(v2.TYPE_PROFILES[type].kind, v2.KIND.NON_MONEY, `${type}: wave B states no money`);
    assert.ok(Array.isArray(leak.LIMITATIONS[type]) && leak.LIMITATIONS[type].length, type);
    assert.ok(Array.isArray(leak.RECOMMENDATIONS[type]) && leak.RECOMMENDATIONS[type].length, type);
    for (const line of [...leak.LIMITATIONS[type], ...leak.RECOMMENDATIONS[type]]) assert.deepEqual(narrativeGuardrailErrors(line), [], line);
    assert.ok(leak.SYNC_DOMAIN[type] && leak.CATEGORY[type] && Number.isInteger(leak.URGENCY[type]), type);
  }
  for (const type of contract.WAVE_B_STATISTICAL_TYPES) {
    assert.equal(v2.TYPE_PROFILES[type].certainty, v2.CERTAINTY.STATISTICAL, type);
    assert.ok(Number.isInteger(v2.MIN_SAMPLE[type]), `${type} declares a minimum sample`);
  }
  // Phase 5: the pixel-only product view-to-cart detector is now a funnel type.
  assert.deepEqual(contract.WAVE_B_PIXEL_TYPES, {});
  assert.ok(v2.CONTRACT_TYPES.includes('product_view_to_cart_gap'));
  assert.ok(!Object.values(leak.UNASSESSABLE_TYPES).includes('product_view_to_cart_gap'));
});

test('thresholds match the ground-truth probe rules and the contract minimum samples', () => {
  assert.equal(RULES.window.days, 28);
  assert.equal(RULES.window.minDaysCovered, 21);
  assert.deepEqual([RULES.cartToCheckout.minCarts, RULES.cartToCheckout.reviewLine], [50, 0.3]);
  assert.deepEqual([RULES.storeConversion.minSessions, RULES.storeConversion.reviewLine], [1000, 0.005]);
  assert.deepEqual([RULES.nonBuying.minSessions, RULES.nonBuying.minShare], [300, 0.1]);
  assert.deepEqual([RULES.deadEnd.minSessions, RULES.deadEnd.minRestCarts, RULES.deadEnd.maxRelativeRate], [500, 20, 0.25]);
  assert.deepEqual([RULES.device.minMobileSessions, RULES.device.minDesktopCarts, RULES.device.maxRelativeRate, RULES.device.minZ], [500, 20, 0.5, 2.58]);
  assert.deepEqual([RULES.decline.maxRatio, RULES.decline.minPreviousSessions, RULES.decline.minDays], [0.75, 1000, 21]);
  assert.deepEqual([RULES.content.minSessions, RULES.content.maxCartRate], [300, 0.005]);
  assert.deepEqual([RULES.productContent.minChars, RULES.productContent.minProducts, RULES.productContent.minShare], [80, 20, 0.2]);
  assert.equal(v2.MIN_SAMPLE.traffic_decline, RULES.decline.minPreviousSessions);
  assert.equal(v2.MIN_SAMPLE.dead_end_traffic_source, RULES.deadEnd.minSessions);
  assert.equal(v2.MIN_SAMPLE.device_conversion_gap, RULES.device.minMobileSessions);
  assert.equal(v2.MIN_SAMPLE.cart_to_checkout_drop, RULES.cartToCheckout.minCarts);
  assert.equal(v2.MIN_SAMPLE.store_conversion_low, RULES.storeConversion.minSessions);
  assert.equal(v2.MIN_SAMPLE.one_and_done_rate, RULES.oneAndDone.minBuyers);
  assert.equal(v2.MIN_SAMPLE.cohort_repeat_decline, RULES.cohort.minBuyers);
});

test('pilot-shaped sessions: each ground-truth entry is covered in full by its wave B finding (gate 4.3)', () => {
  const found = pilotFindings();
  const byType = new Map(found.map((f) => [f.type, f]));
  const probes = {
    cart_to_checkout_drop: T.CART_TO_CHECKOUT,
    store_conversion_critically_low: T.STORE_CONVERSION_LOW,
    non_buying_traffic_segment: T.NON_BUYING_TRAFFIC,
    search_referral_dead_end: T.DEAD_END_SOURCE,
    mobile_cart_rate_gap: T.DEVICE_GAP,
    traffic_decline: T.TRAFFIC_DECLINE,
    content_traffic_without_commerce: T.CONTENT_GAP,
  };
  for (const [probeId, type] of Object.entries(probes)) {
    const finding = byType.get(type);
    assert.ok(finding, `${type} fires on pilot-shaped data`);
    const matcher = getProbe(probeId).matches.find((m) => m.coverage === 'full' && m.type === type);
    assert.ok(matcher, `${probeId} has a full matcher for ${type}`);
    assert.ok(!matcher.where || matcher.where(finding.evidence, { segments: [{ value: 'China' }] }), `${probeId} accepts the finding`);
  }
  const productProbe = getProbe('empty_product_descriptions').matches.find((m) => m.coverage === 'full');
  const productFinding = d.detectProductContentGap({ scope: scopeA, observedAt, evidence: d.analyzeProductContent(products(100, 40), [], []) });
  assert.ok(productFinding && productProbe.where(productFinding.evidence, {}));
  // Dead end: search only, never blog or product landings (left to their own detectors).
  const deadEnds = found.filter((f) => f.type === T.DEAD_END_SOURCE);
  assert.deepEqual(deadEnds.map((f) => f.evidence.dimensionValue), ['search']);
  assert.notEqual(deadEnds[0].dedupe_key, `${T.DEAD_END_SOURCE}:${scopeA.storeId}:current`, 'dead-end keys are per source');
});

test('every finding certifies, carries a valid contract and passes the wording guardrails', () => {
  const orders = waveBOrders(now);
  const findings = [
    ...pilotFindings(),
    d.detectProductContentGap({ scope: scopeA, observedAt, evidence: d.analyzeProductContent(products(60, 20), [], []) }),
    d.detectOneAndDone({ scope: scopeA, observedAt, evidence: d.analyzeOneAndDone(orders.loyal, { now }) }),
    d.detectLapsingBuyers({ scope: scopeA, observedAt, evidence: d.analyzeLapsingBuyers(orders.loyal, { now }) }),
    d.detectCohortRepeatDecline({ scope: scopeA, observedAt, analysis: d.analyzeCohortRepeat(orders.cohorts, { now }) }),
  ];
  assert.equal(new Set(findings.map((f) => f.type)).size, 11);
  for (const f of findings) {
    assert.ok(leak.certifiedLeakFinding({ ...f, store_id: scopeA.storeId }), `${f.type} certifies`);
    assert.deepEqual(v2.validateContract(f.contract, f.type), [], f.type);
    assert.deepEqual(narrativeGuardrailErrors(`${f.title} ${f.description} ${f.action.guidance}`), [], f.type);
    assert.equal(f.contract.money, null, `${f.type}: no money claim`);
    // Gate 4.1: every statistical finding carries a 95% interval above its minimum sample.
    if (contract.WAVE_B_STATISTICAL_SET.has(f.type)) {
      const { interval, sample_size: size } = f.contract.confidence;
      assert.ok(interval && Number.isFinite(interval.low) && Number.isFinite(interval.high) && interval.low <= interval.high, `${f.type} interval`);
      assert.equal(interval.level, 0.95);
      assert.ok(size.n >= size.minimum, `${f.type} sample ${size.n} >= ${size.minimum}`);
      assert.match(f.description, /95% interval/, `${f.type} states its interval`);
    }
  }
});

test('gate 4.1: statistical detectors stay silent below their minimum sample', () => {
  const rows = waveBFunnelRows();
  // Cart-to-checkout: 49 carts.
  const stages = d.analyzeStageRates(rows);
  const small = { ...stages, current: { ...stages.current, carts: 49, checkouts: 5 } };
  assert.equal(d.detectCartToCheckoutDrop({ scope: scopeA, observedAt, analysis: small }), null);
  // Store conversion: 999 qualified sessions.
  assert.equal(d.detectStoreConversionLow({ scope: scopeA, observedAt, analysis: { ...stages, current: { ...stages.current, sessions: 999, orders: 0 } } }), null);
  // Too few reported days.
  assert.equal(d.detectCartToCheckoutDrop({ scope: scopeA, observedAt, analysis: { ...stages, current: { ...stages.current, days: 20 } } }), null);
  // Device gap: under 500 mobile sessions.
  const device = d.analyzeDeviceGap(rows);
  assert.equal(d.detectDeviceGap({ scope: scopeA, observedAt, analysis: { ...device, evidence: { ...device.evidence, mobileSessions: 499 } } }), null);
  // Dead end: a 400-session source never qualifies.
  const thin = rows.map((r) => (r.dimension === 'referrer_source' && r.dimension_value === 'search' ? { ...r, sessions: 14 } : r));
  assert.ok(d.analyzeDeadEndSources(thin).candidates.every((c) => c.value !== 'search'));
  // Traffic decline: previous window under 1,000 sessions.
  const decline = d.analyzeTrafficDecline(rows);
  assert.equal(d.detectTrafficDecline({ scope: scopeA, observedAt, evidence: { ...decline, previousSessions: 999 } }), null);
  // Retention: 49 matured buyers / 49 per cohort.
  const one = d.analyzeOneAndDone(waveBOrders(now).loyal, { now });
  assert.equal(d.detectOneAndDone({ scope: scopeA, observedAt, evidence: { ...one, maturedBuyersCount: 49, oneOrderBuyersCount: 49 } }), null);
  const cohorts = d.analyzeCohortRepeat(waveBOrders(now).cohorts, { now });
  assert.equal(d.detectCohortRepeatDecline({ scope: scopeA, observedAt, analysis: { ...cohorts, evidence: { ...cohorts.evidence, latestCohortBuyers: 49 } } }), null);
});

test('traffic decline is read per reported day: a shorter window is not a drop, steady traffic is not a decline', () => {
  const rows = waveBFunnelRows();
  const steady = rows.map((r) => {
    const age = Math.round((Date.UTC(2026, 11, 3) - r.day.getTime()) / DAY);
    return age >= 28 && r.dimension === 'total' ? { ...r, sessions: Math.round(r.sessions / 2) } : r;
  });
  const evidence = d.analyzeTrafficDecline(steady);
  assert.ok(evidence.dailyChangePct > -25, `change ${evidence.dailyChangePct}`);
  assert.equal(d.detectTrafficDecline({ scope: scopeA, observedAt, evidence }), null);
  // Remove 6 reported days from the current window: fewer days, same daily rate.
  const end = Date.UTC(2026, 11, 3);
  const gappy = rows.filter((r) => { const age = Math.round((end - r.day.getTime()) / DAY); return !(age >= 1 && age <= 6); });
  const e2 = d.analyzeTrafficDecline(gappy);
  assert.equal(e2.currentDays, 22);
  assert.ok(Math.abs(e2.currentDailySessions - d.analyzeTrafficDecline(rows).currentDailySessions) < 15, 'daily average holds');
});

test('review-line detectors hedge when the interval still reaches the line', () => {
  const stages = d.analyzeStageRates(waveBFunnelRows());
  const borderline = { ...stages, current: { ...stages.current, carts: 60, checkouts: 16 } };
  const f = d.detectCartToCheckoutDrop({ scope: scopeA, observedAt, analysis: borderline });
  assert.ok(f);
  assert.equal(f.evidence.significant, false);
  assert.equal(f.severity, 'low');
  assert.match(f.description, /rate to watch/);
  assert.equal(f.contract.confidence.level, 'not_significant');
});

test('product content, prices and lapsing buyers use the store currency and stay silent on a healthy store', () => {
  assert.equal(d.detectProductContentGap({ scope: scopeA, observedAt, evidence: d.analyzeProductContent(products(100, 10), [], []) }), null, '10% thin is below the 20% line');
  const media = products(30, 0).map((p, i) => ({ id: `gid://shopify/Product/${p.external_id}`, media: { nodes: i < 25 ? [] : [{ id: 'm' }] } }));
  const bare = d.detectProductContentGap({ scope: scopeA, observedAt, evidence: d.analyzeProductContent(products(30, 0), media, []) });
  assert.ok(bare && /no images/.test(bare.title));
  const list = products(30, 0);
  const variants = list.map((p, i) => ({ product_external_id: p.external_id, title: 'Hardcover', price: i === 0 ? 2500 : 16.99, compare_at_price: i === 1 ? 9.99 : null }));
  const evidence = d.analyzePrices(variants, list);
  assert.deepEqual([evidence.compareAtBelowPriceCount, evidence.priceOutliersCount], [1, 1]);
  const ngn = d.detectPriceAnomalies({ scope: scopeA, observedAt, evidence, currency: 'NGN' });
  assert.match(ngn.description, /₦/);
  assert.doesNotMatch(ngn.description, /\$/);
  const giftCards = list.map((p, i) => (i === 0 ? { ...p, name: 'Gift Card' } : p));
  assert.equal(d.analyzePrices(variants, giftCards).priceOutliersCount, 0, 'gift cards are left out');
  assert.equal(d.detectPriceAnomalies({ scope: scopeA, observedAt, evidence: d.analyzePrices(list.map((p) => ({ product_external_id: p.external_id, price: 16.99 })), list) }), null);
  const lapsing = d.analyzeLapsingBuyers(waveBOrders(now).loyal.map((o) => ({ ...o, currency: 'NGN' })), { now });
  const f = d.detectLapsingBuyers({ scope: scopeA, observedAt, evidence: lapsing });
  assert.match(f.description, /₦/);
  assert.match(f.description, /past spend, not a forecast/);
});

test('retention analysis counts only matured buyers and ignores future orders', () => {
  const orders = [
    { customer_id: 'a', ordered_at: new Date(now - 200 * DAY) },
    { customer_id: 'b', ordered_at: new Date(now - 30 * DAY) }, // not matured
    { customer_id: 'c', ordered_at: new Date(now - 500 * DAY) }, // before the cohort
    { customer_id: 'a', ordered_at: new Date(now.getTime() + 5 * DAY) }, // after as-of
  ];
  const e = d.analyzeOneAndDone(orders, { now });
  assert.deepEqual([e.maturedBuyersCount, e.oneOrderBuyersCount], [1, 1]);
  assert.equal(d.analyzeLapsingBuyers(orders, { now }).repeatBuyersCount, 0);
});

test('content analysis matches visited articles to their product links, including localized paths', () => {
  const rows = waveBFunnelRows().map((r) => (r.dimension === 'landing_page_path' && r.dimension_value.startsWith('/blogs/') ? { ...r, dimension_value: '/fr/blogs/blog/reading-list' } : r));
  const linked = [{ handle: 'blog', articles: { nodes: [{ handle: 'reading-list', productLinks: [{ handle: 'book-1', host: null }] }] } }];
  const e = d.analyzeContentCommerce(rows, linked, { activeHandles: new Set(['book-1']) });
  assert.equal(e.articlesWithoutProductLinkCount, 0);
  assert.equal(e.topArticleLinksProduct, true);
  const offsite = [{ handle: 'blog', articles: { nodes: [{ handle: 'reading-list', productLinks: [{ handle: 'book-1', host: 'other.example' }] }] } }];
  assert.equal(d.analyzeContentCommerce(rows, offsite, { activeHandles: new Set(['book-1']), storeHosts: ['shop.example'] }).articlesWithoutProductLinkCount, 1);
});
