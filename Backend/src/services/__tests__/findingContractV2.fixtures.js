'use strict';

// Real detector outputs for every finding type (finding contract v2). Used by
// findingContractV2.test.js and to write findingContractV2.samples.json, which
// python/tests/test_finding_contract.py validates with the Python mirror
// (Node builds -> Python validates and aggregates the same contracts).
//
// Regenerate the samples after a deliberate contract change:
//   UPDATE_CONTRACT_SAMPLES=1 node --test src/services/__tests__/findingContractV2.test.js

const engine = require('../intelligenceFindingsEngine');
const funnel = require('../funnelLeakDetectors');
const waveA = require('../leakWaveADetectors');
const waveB = require('../leakWaveBDetectors');
const pixelDetectors = require('../pixelCheckoutDetectors');
const { buildPixelEvidence, buildProductEvidence } = require('../funnelEvidenceService');
const { classifyTrafficSegments } = require('../leakProgram/trafficQuality');
const { compareProportions } = require('../funnelStats');

const STORE_A = '22222222-2222-4222-8222-222222222222';
const STORE_B = '33333333-3333-4333-8333-333333333333';
const ORG = '11111111-1111-4111-8111-111111111111';
const scopeA = { organizationId: ORG, storeId: STORE_A };
const scopeB = { organizationId: ORG, storeId: STORE_B };
const observedAt = '2026-12-04T19:53:46.876Z';
const windows = {
  currentStart: '2026-11-27T00:00:00.000Z', currentEnd: '2026-12-04T00:00:00.000Z',
  previousStart: '2026-11-20T00:00:00.000Z', previousEnd: '2026-11-27T00:00:00.000Z',
};
const funnelWindow = { currentStart: '2026-11-06', currentEnd: '2026-12-04', windowDays: 28,
  baselineStart: '2026-10-02', baselineEnd: '2026-11-06', baselineDays: 35, changeSince: '2026-11-06T00:00:00.000Z' };
const aov = { value: 50, currency: 'USD', ordersCount: 120 };
const base = { verified: true, complete: true };

function sampleFindings() {
  const out = [];
  const add = (name, item) => { if (!item) throw new Error(`fixture ${name} produced no finding`); out.push({ name, finding: item }); };

  add('integration_failure', engine.detectIntegrationFailure({ scope: scopeA,
    store: { id: STORE_A, status: 'disconnected', last_synced_at: '2026-11-09T15:27:02.481Z' }, now: new Date(observedAt) }));
  add('revenue_change', engine.detectRevenueChange({ scope: scopeA, evidence: { ...base, ...windows, currency: 'USD',
    currentCount: 12, previousCount: 20, currentRevenue: 600, previousRevenue: 1000 } }));
  add('order_volume_change', engine.detectOrderVolumeChange({ scope: scopeA, evidence: { ...base, ...windows, currency: 'USD',
    currentCount: 10, previousCount: 30 } }));
  add('returning_customer_change', engine.detectReturningCustomerChange({ scope: scopeA, evidence: { ...base, ...windows, currency: 'USD',
    currentCount: 40, previousCount: 40, currentReturning: 4, previousReturning: 16 } }));
  add('refund_increase', engine.detectRefundIncrease({ scope: scopeA, evidence: { ...base, ...windows, currency: 'USD',
    source: 'order_transactions', refund_coverage_complete: true, currentCount: 3, previousCount: 2,
    currentRefundTotal: 300.4, previousRefundTotal: 100.15 } }));
  add('no_recent_orders', engine.detectNoRecentOrders({ scope: scopeA, evidence: { ...base, ...windows, currency: 'USD',
    currentCount: 0, previousCount: 5, periodDays: 7, observed_at: observedAt } }));
  add('storefront_domain_unconfigured', engine.detectStorefrontDomainUnconfigured({ scope: scopeA, evidence: { ...base,
    primaryDomainHost: 'example-store.myshopify.com', customDomainCount: 0, observed_at: observedAt } }));
  add('products_unpublished_or_unavailable', engine.detectProductsUnpublishedOrUnavailable({ scope: scopeA, evidence: { ...base,
    totalProductsCount: 3, activeProductsCount: 0, inactiveProductsCount: 3, observed_at: observedAt } }));
  add('no_recorded_traffic', engine.detectNoRecordedTraffic({ scope: scopeA, evidence: { ...base, analyticsAccessVerified: true,
    verifiedSessions: 0, currentStart: windows.currentStart, currentEnd: windows.currentEnd, windowDays: 7, observed_at: observedAt } }));
  add('traffic_without_orders', engine.detectTrafficWithoutOrders({ scope: scopeA, evidence: { ...base, analyticsAccessVerified: true,
    verifiedSessions: 120, currentOrdersCount: 0, openAbandonedCount: 2, currentStart: windows.currentStart, currentEnd: windows.currentEnd,
    windowDays: 7, observed_at: observedAt } }));
  add('abandoned_checkouts_open', engine.detectOpenAbandonedCheckouts({ scope: scopeA, evidence: { ...base, openAbandonedCount: 2,
    openAbandonedValue: 20.13, completedAfterCheckoutCount: 0, currency: 'USD', windowDays: 30, observed_at: observedAt } }));
  add('inventory_stockouts', engine.detectInventoryStockouts({ scope: scopeA, evidence: { ...base, methodology: engine.INVENTORY_STOCKOUT_METHOD,
    outOfStockVariantsCount: 7, trackedPhysicalVariantsCount: 132, affectedProductsCount: 4, zeroStockCount: 14, totalLevelsCount: 139,
    observed_at: observedAt } }));
  add('unfulfilled_orders_backlog', engine.detectUnfulfilledOrdersBacklog({ scope: scopeA, evidence: { ...base, unfulfilledOrdersCount: 2,
    ageThresholdHours: 48, lookbackDays: 60, unfulfilledOrdersValue: 667.47, currency: 'USD', observed_at: observedAt } }));
  add('unfulfilled_orders_backlog_mixed_currency', engine.detectUnfulfilledOrdersBacklog({ scope: scopeB, evidence: { ...base,
    unfulfilledOrdersCount: 3, ageThresholdHours: 48, lookbackDays: 60, observed_at: observedAt } }));
  add('no_storefront_events', engine.detectNoStorefrontEvents({ scope: scopeA, evidence: { ...base, recordedEventsCount: 0,
    windowDays: 30, observed_at: observedAt } }));
  add('active_products_zero_price', engine.detectActiveProductsZeroPrice({ scope: scopeA, evidence: { ...base, zeroPriceProductsCount: 1,
    zeroPriceVariantsCount: 1, purchasableZeroPriceVariantsCount: 1, physicalPurchasableZeroPriceVariantsCount: 1,
    zeroPriceProducts: [{ name: 'Sample', variants: 1 }], observed_at: observedAt } }));

  const [segment] = funnel.detectSegmentConversionGaps({ scope: scopeA, total: { sessions: 6000, completed: 150 },
    segments: [{ dimension: 'session_device_type', value: 'Mobile', sessions: 3000, completed: 45,
      weekly: [1, 2, 3, 4].map(() => ({ sessions: 750, completed: 11, restSessions: 750, restCompleted: 26 })) }],
    window: funnelWindow, aov, observedAt });
  add('funnel_segment_conversion_gap', segment);
  const stages = funnel.detectStageRateDrops({ scope: scopeA, current: { sessions: 4000, cart: 160, checkout: 90, completed: 60 },
    baseline: { sessions: 5000, cart: 400, checkout: 220, completed: 150 }, window: funnelWindow, aov, observedAt });
  add('funnel_stage_rate_drop', stages.find((item) => item.evidence.stage === 'add_to_cart'));
  add('mobile_engagement_gap', funnel.detectMobileEngagementGap({ scope: scopeA,
    mobile: { sessions: 3000, bounces: 1800, completed: 45, avgSeconds: 40 }, desktop: { sessions: 2000, bounces: 800, completed: 60, avgSeconds: 90 },
    window: funnelWindow, aov, observedAt }));
  add('abandonment_shipping_cost_shock', funnel.detectShippingCostShock({ scope: scopeA, high: { completed: 8, abandoned: 32 },
    low: { completed: 70, abandoned: 50 }, thresholdShare: 0.22, window: funnelWindow, aov, observedAt }));
  add('abandonment_checkout_errors', funnel.detectCheckoutErrors({ scope: scopeA,
    checkouts: { withAlert: 40, withAlertCompleted: 6, withoutAlert: 200, withoutAlertCompleted: 110 },
    topAlerts: [{ label: 'Shipping not available', count: 20 }], window: funnelWindow, aov, observedAt }));
  add('abandonment_payment_failures_transactions_only', funnel.detectPaymentFailures({ scope: scopeA,
    transactions: { ordersWithPaymentAttempt: 80, ordersWithFailure: 12, failedAttempts: 19, topErrorCodes: [] }, window: funnelWindow, aov, observedAt }));
  add('abandonment_payment_failures_pixel', funnel.detectPaymentFailures({ scope: scopeA,
    pixel: { withPaymentAlert: 40, withPaymentAlertCompleted: 6, withoutPaymentAlert: 200, withoutPaymentAlertCompleted: 110 },
    window: funnelWindow, aov, observedAt }));
  add('abandonment_out_of_stock_items', funnel.detectOutOfStockInAbandonedCheckouts({ scope: scopeA, checkouts: 4,
    products: [{ name: 'Mug', checkouts: 3 }], value: 210, currency: 'USD', window: funnelWindow, observedAt }));
  add('search_zero_results_with_comparison', funnel.detectZeroResultSearches({ scope: scopeA, searches: { total: 120, zeroResult: 30 },
    visitors: { zeroResult: 60, zeroResultPurchased: 1, withResults: 200, withResultsPurchased: 30 },
    topQueries: [{ query: 'linen', count: 9 }], window: funnelWindow, aov, observedAt }));
  add('funnel_segment_conversion_gap_no_aov', funnel.detectSegmentConversionGaps({ scope: scopeB, total: { sessions: 6000, completed: 150 },
    segments: [{ dimension: 'session_country', value: 'Canada', sessions: 3000, completed: 45 }], window: funnelWindow, aov: null, observedAt })[0]);

  // Phase 3 detector wave A.
  const win = (days) => ({ currentStart: new Date(Date.parse(observedAt) - days * 86400000).toISOString(), currentEnd: observedAt, windowDays: days });
  add('abandoned_checkout_recovery_gap', waveA.detectCheckoutRecoveryGap({ scope: scopeA, observedAt, evidence: { ...win(90),
    conversionWindowDays: 14, abandonedCheckoutsCount: 45, knownCustomerCheckoutsCount: 45, convertedCheckoutsCount: 0, convertedSharePct: 0,
    unconvertedContactableValue: 642.3, currency: 'USD' } }));
  add('payment_decline_pattern', waveA.detectPaymentDeclines({ scope: scopeA, observedAt, evidence: { ...win(60),
    paymentAttemptsCount: 31, failedAttemptsCount: 2, ordersWithAttemptCount: 29, ordersWithFailedAttemptCount: 1, failureSharePct: 6.45,
    topErrorCode: 'DO_NOT_HONOR', topErrorCodeCount: 2, topGateway: 'shopify_payments', topGatewayFailures: 2, spikeDay: null } }));
  add('discount_dependence', waveA.detectDiscountDependence({ scope: scopeA, observedAt, evidence: { ...win(60),
    ordersCount: 29, discountedOrdersCount: 23, discountedSharePct: 79.31, averageDiscountDepthPct: 24.5, topCode: 'SWALLOWS40', topCodeOrders: 9,
    automaticDiscountOrders: 12, singleUseCodesCount: 1, discountTotal: 319.79, revenueTotal: 1068.68, currency: 'USD' } }));
  add('discount_code_volume_spike', waveA.detectDiscountCodeSpike({ scope: scopeA, observedAt, evidence: { ...win(7), priorWeeks: 8,
    spikeCode: 'SUMMER20', spikeCodeUses: 12, spikeCodePriorWeeklyAverage: 1.5, spikeCodeDiscount: 96.4, currency: 'USD' } }));
  add('policy_catalogue_mismatch', waveA.detectPolicyCatalogueMismatch({ scope: scopeA, observedAt, evidence: { policyType: 'REFUND_POLICY',
    policyLength: 5427, policyMentionsDigital: false, activeVariantsWithShippingFlag: 1200, digitalVariantsCount: 735, digitalSharePct: 61.25 } }));
  add('store_policies_missing', waveA.detectPoliciesMissing({ scope: scopeA, observedAt, evidence: { missingPolicies: 'refund policy, shipping policy',
    missingPoliciesCount: 2, physicalVariantsCount: 40 } }));
  add('traffic_to_unavailable_products', waveA.detectTrafficToUnavailable({ scope: scopeA, observedAt, evidence: { ...win(28),
    landingDaysCovered: 28, unavailableHandlesCount: 8, unavailableSessions: 20, missingHandlesCount: 0, topHandle: 'xingu', topHandleSessions: 6, topHandleStatus: 'draft' } }));
  add('broken_internal_links', waveA.detectBrokenInternalLinks({ scope: scopeA, observedAt, evidence: { redirectsCount: 5240, redirectsToUnavailableCount: 368,
    redirectLoopsCount: 0, redirectChainsCount: 342, brokenTargetsCount: 93, topBrokenTarget: 'xingu-ebook', topBrokenTargetRedirects: 4, topBrokenTargetStatus: 'draft',
    contentLinksCheckedCount: 12, contentLinksToUnavailableCount: 1 } }));
  add('late_fulfillment_against_promise', waveA.detectLateFulfillment({ scope: scopeA, observedAt, evidence: { ...win(60), promisedBusinessDays: 5,
    fulfilledOrdersCount: 20, lateOrdersCount: 7, lateSharePct: 35, medianFulfillmentBusinessDays: 4, slowestFulfillmentBusinessDays: 19 } }));
  add('high_risk_orders_fulfilled', waveA.detectHighRiskFulfilled({ scope: scopeA, observedAt, evidence: { ...win(60), ordersAssessedCount: 29,
    highRiskOrdersCount: 2, highRiskFulfilledCount: 1, highRiskFulfilledValue: 84.5, currency: 'USD' } }));
  add('refunds_concentrated_by_product', waveA.detectProductRefunds({ scope: scopeA, observedAt, evidence: { ...win(90), productsFlaggedCount: 1,
    topProductName: 'Linen Apron', topProductRefundedUnits: 4, topProductSoldUnits: 10, topProductRefundRatePct: 40, flaggedRefundedUnits: 4,
    flaggedRefundAmount: 120, currency: 'USD' } }));
  add('demand_weighted_stockouts', waveA.detectDemandStockouts({ scope: scopeA, observedAt, evidence: { ...win(60), variantsWithSalesCount: 2,
    unitsSold: 9, topVariantName: 'Mug - Blue', topVariantUnits: 6, salesValue: 180, currency: 'USD' } }));
  const themeEvidence = { themeChangedAt: '2026-11-10T12:00:00.000Z', themeName: 'Dawn', beforeStart: '2026-10-27T00:00:00.000Z',
    afterEnd: '2026-11-25T00:00:00.000Z', afterDays: 14, beforeDays: 14, beforeSessions: 4000, beforeCompleted: 80, afterSessions: 4200, afterCompleted: 42 };
  add('theme_change_conversion_drop', waveA.detectThemeChangeDrop({ scope: scopeA, observedAt, evidence: themeEvidence,
    comparison: compareProportions(80, 4000, 42, 4200) }));
  // ---- Phase 4 detector wave B: real analysis on fixed synthetic rows ------
  const rows = waveBFunnelRows();
  const classification = classifyTrafficSegments(rows);
  const exclusions = new Set(classification.exclusions);
  add('non_buying_traffic', waveB.detectNonBuyingTraffic({ scope: scopeA, observedAt, evidence: waveB.analyzeNonBuyingTraffic(rows, classification) }));
  add('traffic_decline', waveB.detectTrafficDecline({ scope: scopeA, observedAt, evidence: waveB.analyzeTrafficDecline(rows, { exclusions }) }));
  add('dead_end_traffic_source', waveB.detectDeadEndSources({ scope: scopeA, observedAt, analysis: waveB.analyzeDeadEndSources(rows) })[0]);
  add('device_conversion_gap', waveB.detectDeviceGap({ scope: scopeA, observedAt, analysis: waveB.analyzeDeviceGap(rows) }));
  const waveBStages = waveB.analyzeStageRates(rows, { exclusions });
  add('cart_to_checkout_drop', waveB.detectCartToCheckoutDrop({ scope: scopeA, observedAt, analysis: waveBStages }));
  add('store_conversion_low', waveB.detectStoreConversionLow({ scope: scopeA, observedAt, analysis: waveBStages }));
  const blogs = [{ handle: 'blog', articles: { nodes: [{ handle: 'reading-list', productLinks: [] }] } }];
  add('content_to_commerce_gap', waveB.detectContentCommerceGap({ scope: scopeA, observedAt,
    evidence: waveB.analyzeContentCommerce(rows, blogs, { activeHandles: new Set(['book-1']) }) }));
  const products = Array.from({ length: 60 }, (_, i) => ({ external_id: String(1000 + i), slug: `book-${i}`, status: 'ACTIVE', name: `Book ${i}`,
    type: 'Books', parent_external_id: null, description: i < 20 ? '' : 'A clothbound edition with notes and an introduction. '.repeat(3) }));
  add('product_page_content_gap', waveB.detectProductContentGap({ scope: scopeA, observedAt, evidence: waveB.analyzeProductContent(products, [], []) }));
  const variants = products.map((p, i) => ({ product_external_id: p.external_id, title: 'Hardcover', price: 16.99, compare_at_price: i < 2 ? 9.99 : null }));
  add('price_anomaly', waveB.detectPriceAnomalies({ scope: scopeA, observedAt, evidence: waveB.analyzePrices(variants, products), currency: 'USD' }));
  const now = new Date(observedAt);
  const { loyal, cohorts } = waveBOrders(now);
  add('one_and_done_rate', waveB.detectOneAndDone({ scope: scopeA, observedAt, evidence: waveB.analyzeOneAndDone(loyal, { now }) }));
  add('repeat_buyers_lapsing', waveB.detectLapsingBuyers({ scope: scopeA, observedAt, evidence: waveB.analyzeLapsingBuyers(loyal, { now }) }));
  add('cohort_repeat_decline', waveB.detectCohortRepeatDecline({ scope: scopeA, observedAt, analysis: waveB.analyzeCohortRepeat(cohorts, { now }) }));
  // ---- Phase 5 pixel checkout detectors: real aggregation of synthetic events
  const px = pixelFixture(now);
  const current = buildPixelEvidence(px.checkoutEvents, now, { from: px.since.getTime() });
  const previous = buildPixelEvidence(px.checkoutEvents, now, { from: px.previousSince.getTime(), to: px.since.getTime() });
  const products2 = buildProductEvidence(px.productEvents);
  add('checkout_step_dropoff', pixelDetectors.detectCheckoutStepDropoff({ scope: scopeA, current: current.stepFunnel, previous: previous.stepFunnel,
    window: px.window, previousWindow: px.previousWindow, observedAt }));
  add('product_view_to_cart_gap', pixelDetectors.detectProductViewToCartGap({ scope: scopeA, products: products2, window: px.window, observedAt }));
  add('cart_removal_concentration', pixelDetectors.detectCartRemovals({ scope: scopeA, products: products2, window: px.window, observedAt }));
  add('checkout_device_friction', pixelDetectors.detectCheckoutDeviceFriction({ scope: scopeA, byDevice: current.stepFunnelByDevice, window: px.window, observedAt }));
  add('payment_method_device_gap', pixelDetectors.detectPaymentMethodDeviceGap({ scope: scopeA, methods: current.paymentMethodsByDevice, window: px.window, observedAt }));
  add('discount_code_rejected', pixelDetectors.detectDiscountCodeRejected({ scope: scopeA, rejections: current.discountRejections,
    codeStatus: new Map([['SUMMER10', { status: 'EXPIRED', title: 'Summer sale' }]]), window: px.window, observedAt }));
  add('checkout_error_recurring', pixelDetectors.detectRecurringCheckoutErrors({ scope: scopeA, storeErrors: current.storeErrors, window: px.window, observedAt }));
  add('pixel_tracking_gap', pixelDetectors.detectPixelTrackingGap({ scope: scopeA, observedAt, health: pixelDetectors.buildPixelHealth({ now,
    connection: { status: 'active', enabled_at: new Date(now.getTime() - 30 * DAY), last_event_at: new Date(now.getTime() - 3600000) },
    pixelDays: px.coverageDays.map((day) => ({ day, sessions: 20, marketingSessions: 12, consentKnownSessions: 20 })),
    shopifyDays: new Map(px.coverageDays.map((day) => [day, 100])) }) }));
  return out;
}

/**
 * Synthetic Web Pixel events (normalized rows) for the Phase 5 detectors.
 * Current 28 days: 200 checkouts (100 mobile, 100 desktop) with a weak
 * shipping-to-payment step, mobile completing less often, no wallet payments
 * on mobile, a refused store code and a repeated delivery error. Previous 28
 * days: 200 checkouts with a healthy payment step. Products: A viewed often and
 * rarely added, C often removed from the cart.
 */
function pixelFixture(now) {
  const nowMs = now.getTime();
  const since = new Date(nowMs - 28 * DAY);
  const previousSince = new Date(nowMs - 56 * DAY);
  const checkoutEvents = [];
  let n = 0;
  const STAGES = ['contact', 'address', 'shipping'];
  const checkout = ({ startMs, device, stage, method = null, extra = [] }) => {
    n += 1;
    const hash = `fixture-checkout-${String(n).padStart(4, '0')}`;
    const anonymous = `fixture-visitor-${n}`;
    const at = (offsetMin) => new Date(startMs + offsetMin * 60000);
    const ev = (event_type, payload, offset) => checkoutEvents.push({ anonymous_id: anonymous, event_type, created_at: at(offset),
      payload: { checkout_token_hash: hash, device, ...payload } });
    ev('CHECKOUT_STARTED', {}, 0);
    for (let i = 1; i <= Math.min(stage, 3); i += 1) ev('CHECKOUT_STEP', { step: STAGES[i - 1] }, i);
    if (stage >= 4) ev('PAYMENT_INFO_SUBMITTED', {}, 5);
    extra.forEach((payload, index) => ev(payload.event_type || 'CHECKOUT_ALERT', payload, 4 + index * 0.1));
    if (stage >= 5) ev('PURCHASE_COMPLETED', method ? { payment_method_type: method } : {}, 6);
  };
  // Stage counts per device, current window: [started-only, contact, address, shipping, payment, completed].
  const plan = (startBase, device, counts, methods = {}) => {
    let k = 0;
    counts.forEach((count, stage) => {
      for (let i = 0; i < count; i += 1) {
        k += 1;
        const startMs = startBase + (k % 25) * DAY + k * 60000;
        let method = null;
        if (stage === 5) {
          const done = k - counts.slice(0, 5).reduce((a, b) => a + b, 0);
          method = done <= (methods.wallet || 0) ? 'wallet' : 'creditCard';
        }
        checkout({ startMs, device, stage, method });
      }
    });
  };
  plan(since.getTime() + DAY, 'desktop', [0, 5, 5, 30, 10, 50], { wallet: 20 });
  plan(since.getTime() + DAY, 'mobile', [10, 10, 10, 50, 0, 20], { wallet: 0 });
  plan(previousSince.getTime() + DAY, 'desktop', [20, 10, 10, 20, 20, 120], { wallet: 40 });
  const recent = since.getTime() + 20 * DAY;
  for (let i = 0; i < 4; i += 1) {
    checkout({ startMs: recent + i * 3600000, device: 'desktop', stage: 3,
      extra: [{ alert_type: 'DISCOUNT_ERROR', alert_target: 'cart.discountCodes', alert_message: 'Enter a valid discount code', discount_code: 'SUMMER10', discount_code_known: true }] });
  }
  for (let i = 0; i < 2; i += 1) {
    checkout({ startMs: recent + (10 + i) * 3600000, device: 'mobile', stage: 3,
      extra: [{ alert_type: 'DISCOUNT_ERROR', alert_message: 'Enter a valid discount code', discount_code_known: false }] });
  }
  for (let i = 0; i < 5; i += 1) {
    checkout({ startMs: recent + (20 + i) * 3600000, device: i % 2 ? 'mobile' : 'desktop', stage: 3,
      extra: [{ alert_type: 'DELIVERY_ERROR', alert_target: 'deliveryAddress', alert_message: 'No shipping rates are available for this address' }] });
  }
  const productEvents = [];
  let v = 0;
  const visitor = ({ productId, title, add = false, remove = false }) => {
    v += 1;
    const id = `fixture-shopper-${v}`;
    const startMs = since.getTime() + (v % 27) * DAY + v * 1000;
    const base = { anonymous_id: id, session_id: id };
    productEvents.push({ ...base, event_type: 'PRODUCT_VIEW', created_at: new Date(startMs), payload: { product_id: productId, product_title: title } });
    if (add) productEvents.push({ ...base, event_type: 'ADD_TO_CART', created_at: new Date(startMs + 30000), payload: { product_id: productId, product_title: title } });
    if (remove) productEvents.push({ ...base, event_type: 'REMOVE_FROM_CART', created_at: new Date(startMs + 90000), payload: { product_id: productId, product_title: title } });
  };
  for (let i = 0; i < 100; i += 1) visitor({ productId: '9001', title: 'Linen Shirt', add: i < 5 });
  for (let i = 0; i < 300; i += 1) visitor({ productId: '9002', title: 'Cotton Tee', add: i < 90, remove: i < 9 });
  for (let i = 0; i < 60; i += 1) visitor({ productId: '9003', title: 'Wool Coat', add: i < 40, remove: i < 25 });
  const coverageDays = Array.from({ length: 10 }, (_, i) => new Date(nowMs - (i + 1) * DAY).toISOString().slice(0, 10));
  return {
    since, previousSince, checkoutEvents, productEvents, coverageDays,
    window: { currentStart: since.toISOString(), currentEnd: now.toISOString(), windowDays: 28 },
    previousWindow: { currentStart: previousSince.toISOString(), currentEnd: since.toISOString(), windowDays: 28 },
  };
}

const DAY = 86400000;
// 56 reported days to 2026-12-03 shaped like the pilot store: a non-buying
// country, falling search and mobile traffic, carts that rarely reach checkout
// and a blog article that draws visits but no carts.
function waveBFunnelRows() {
  const end = Date.UTC(2026, 11, 3);
  const rows = [];
  const push = (day, dimension, value, sessions, carts, checkouts, orders, bounces) => rows.push({ day: new Date(day), dimension, dimension_value: value,
    sessions, cart_sessions: carts, checkout_sessions: checkouts, completed_sessions: orders, bounces: bounces ?? Math.round(sessions * 0.6), avg_session_seconds: 30 });
  for (let i = 0; i < 56; i += 1) {
    const day = end - i * DAY;
    const cur = i < 28;
    const country = cur ? 56 + (i % 5) : 12 + (i % 3);
    const other = cur ? 120 + (i % 11) : 240 + (i % 13);
    const carts = cur ? (i % 4 === 0 ? 3 : 4) : (i % 3 === 0 ? 3 : 2);
    const checkouts = cur ? [2, 1, 0, 0][i % 4] : 1;
    const orders = cur && i % 6 === 0 ? 1 : 0;
    const total = country + other;
    push(day, 'total', 'all', total, carts, checkouts, orders);
    push(day, 'session_country', 'China', country, 0, 0, 0, country - 1);
    push(day, 'session_country', 'United States', other, carts, checkouts, orders);
    const search = cur ? 59 : 100;
    const searchCart = i % 14 === 0 ? 1 : 0;
    push(day, 'referrer_source', 'search', search, searchCart, 0, 0);
    push(day, 'referrer_source', 'direct', total - search, carts - searchCart, checkouts, orders);
    const mobile = cur ? 54 : 139;
    const mobileCart = i % 2 === 0 ? 1 : 0;
    push(day, 'session_device_type', 'mobile', mobile, mobileCart, 0, 0);
    push(day, 'session_device_type', 'desktop', total - mobile, carts - mobileCart, checkouts, orders);
    push(day, 'landing_page_path', '/blogs/blog/reading-list', 80, 0, 0, 0);
    push(day, 'landing_page_path', '/', total - 80, carts, checkouts, orders);
  }
  return rows;
}

function waveBOrders(now) {
  const at = (days) => new Date(now.getTime() - days * DAY);
  const loyal = [];
  for (let c = 0; c < 200; c += 1) {
    const first = 100 + (c % 300);
    loyal.push({ customer_id: `c${c}`, ordered_at: at(first), total: 20, currency: 'USD' });
    if (c % 10 === 0) loyal.push({ customer_id: `c${c}`, ordered_at: at(first - 30), total: 20, currency: 'USD' });
  }
  // Latest matured cohort (first order 90-180 days ago): 4 of 80 returned
  // within 90 days; the two cohorts before it: 48 of 160.
  const cohorts = [];
  for (let c = 0; c < 240; c += 1) {
    const latest = c < 80;
    const first = latest ? 95 + (c % 80) : 185 + (c % 170);
    cohorts.push({ customer_id: `k${c}`, ordered_at: at(first), total: 30, currency: 'USD' });
    if (latest ? c < 4 : c % 10 < 3) cohorts.push({ customer_id: `k${c}`, ordered_at: at(first - 40), total: 30, currency: 'USD' });
  }
  return { loyal, cohorts };
}

module.exports = { STORE_A, STORE_B, ORG, scopeA, scopeB, observedAt, sampleFindings, waveBFunnelRows, waveBOrders, pixelFixture };
