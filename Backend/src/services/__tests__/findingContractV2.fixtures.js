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
  return out;
}

module.exports = { STORE_A, STORE_B, ORG, scopeA, scopeB, observedAt, sampleFindings };
