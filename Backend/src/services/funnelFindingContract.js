'use strict';

// Contract for the funnel leak finding types: certification, bounded evidence
// keys, observations, limitations and recommendations. Dependency-free so the
// merchant context, priority projection and repository can all import it.

const FUNNEL_TYPES = Object.freeze({
  SEGMENT_CONVERSION_GAP: 'funnel_segment_conversion_gap',
  STAGE_RATE_DROP: 'funnel_stage_rate_drop',
  MOBILE_ENGAGEMENT_GAP: 'mobile_engagement_gap',
  SHIPPING_COST_SHOCK: 'abandonment_shipping_cost_shock',
  CHECKOUT_ERRORS: 'abandonment_checkout_errors',
  PAYMENT_FAILURES: 'abandonment_payment_failures',
  OUT_OF_STOCK_ITEMS: 'abandonment_out_of_stock_items',
  ZERO_RESULT_SEARCHES: 'search_zero_results',
});
const FUNNEL_FINDING_TYPES = Object.freeze(Object.values(FUNNEL_TYPES));
const FUNNEL_TYPE_SET = new Set(FUNNEL_FINDING_TYPES);
const ESTIMATE_METHOD = 'affected_x_rate_gap_lower_bound_x_aov_v1';

const SOURCES = {
  [FUNNEL_TYPES.SEGMENT_CONVERSION_GAP]: ['shopifyql_sessions'],
  [FUNNEL_TYPES.STAGE_RATE_DROP]: ['shopifyql_sessions'],
  [FUNNEL_TYPES.MOBILE_ENGAGEMENT_GAP]: ['shopifyql_sessions'],
  [FUNNEL_TYPES.SHIPPING_COST_SHOCK]: ['web_pixel'],
  [FUNNEL_TYPES.CHECKOUT_ERRORS]: ['web_pixel'],
  [FUNNEL_TYPES.PAYMENT_FAILURES]: ['order_transactions', 'order_transactions+web_pixel', 'web_pixel'],
  [FUNNEL_TYPES.OUT_OF_STOCK_ITEMS]: ['abandoned_carts'],
  [FUNNEL_TYPES.ZERO_RESULT_SEARCHES]: ['web_pixel'],
};

const CATEGORY = {
  [FUNNEL_TYPES.SEGMENT_CONVERSION_GAP]: 'conversion_purchasing',
  [FUNNEL_TYPES.STAGE_RATE_DROP]: 'conversion_purchasing',
  [FUNNEL_TYPES.MOBILE_ENGAGEMENT_GAP]: 'traffic_acquisition',
  [FUNNEL_TYPES.SHIPPING_COST_SHOCK]: 'conversion_purchasing',
  [FUNNEL_TYPES.CHECKOUT_ERRORS]: 'conversion_purchasing',
  [FUNNEL_TYPES.PAYMENT_FAILURES]: 'conversion_purchasing',
  [FUNNEL_TYPES.OUT_OF_STOCK_ITEMS]: 'product_inventory',
  [FUNNEL_TYPES.ZERO_RESULT_SEARCHES]: 'conversion_purchasing',
};

// Placed after the existing urgency ranks (0-14).
const URGENCY = {
  [FUNNEL_TYPES.CHECKOUT_ERRORS]: 15,
  [FUNNEL_TYPES.PAYMENT_FAILURES]: 16,
  [FUNNEL_TYPES.STAGE_RATE_DROP]: 17,
  [FUNNEL_TYPES.SHIPPING_COST_SHOCK]: 18,
  [FUNNEL_TYPES.OUT_OF_STOCK_ITEMS]: 19,
  [FUNNEL_TYPES.SEGMENT_CONVERSION_GAP]: 20,
  [FUNNEL_TYPES.ZERO_RESULT_SEARCHES]: 21,
  [FUNNEL_TYPES.MOBILE_ENGAGEMENT_GAP]: 22,
};

const RESOURCE = {
  [FUNNEL_TYPES.SEGMENT_CONVERSION_GAP]: 'analytics.reports',
  [FUNNEL_TYPES.STAGE_RATE_DROP]: 'analytics.reports',
  [FUNNEL_TYPES.MOBILE_ENGAGEMENT_GAP]: 'analytics.reports',
  [FUNNEL_TYPES.OUT_OF_STOCK_ITEMS]: 'abandoned-checkouts',
  // Pixel and transaction findings carry their own freshness gates.
  [FUNNEL_TYPES.SHIPPING_COST_SHOCK]: null,
  [FUNNEL_TYPES.CHECKOUT_ERRORS]: null,
  [FUNNEL_TYPES.PAYMENT_FAILURES]: null,
  [FUNNEL_TYPES.ZERO_RESULT_SEARCHES]: null,
};

const EVIDENCE_KEYS = Object.freeze([
  'source', 'storeId', 'dimension', 'dimensionValue', 'segmentSessions', 'segmentCompleted', 'referenceSessions', 'referenceCompleted',
  'relativeGapPct', 'zScore', 'weeksEvaluated', 'weeksBelow', 'recurring',
  'stage', 'currentDenominator', 'currentSuccesses', 'baselineDenominator', 'baselineSuccesses', 'relativeDropPct',
  'baselineStart', 'baselineEnd', 'baselineDays', 'coincidingChangesCount',
  'mobileSessions', 'mobileBounces', 'desktopSessions', 'desktopBounces', 'mobileBounceRatePct', 'desktopBounceRatePct',
  'shippingShareThresholdPct', 'highShippingCompleted', 'highShippingAbandoned', 'lowShippingCompleted', 'lowShippingAbandoned',
  'checkoutsWithAlert', 'checkoutsWithAlertCompleted', 'checkoutsWithoutAlert', 'checkoutsWithoutAlertCompleted',
  'ordersWithPaymentAttempt', 'ordersWithFailedPayment', 'failedPaymentAttempts', 'checkoutsWithPaymentAlert', 'checkoutsWithPaymentAlertCompleted',
  'outOfStockCheckoutsCount', 'outOfStockCheckoutsValue',
  'searchesCount', 'zeroResultSearchesCount', 'zeroResultSharePct',
  'estimateLabel', 'estimateMethod', 'estimateFormula', 'estimateWindowDays', 'affectedCount', 'affectedUnit',
  'comparisonRate', 'affectedRate', 'rateGapLow', 'rateGap', 'downstreamRate', 'estimatedOrdersLow', 'estimatedOrders',
  'averageOrderValue', 'aovOrdersCount', 'estimatedValueLow', 'estimatedValue',
  // Finding contract v2 (upper end of the same 95% interval).
  'rateGapHigh', 'estimatedOrdersHigh', 'estimatedValueHigh',
  'checkoutsWithoutPaymentAlert', 'checkoutsWithoutPaymentAlertCompleted',
  'visitorsWithResults', 'visitorsWithResultsPurchased', 'visitorsZeroResult', 'visitorsZeroResultPurchased',
]);

const validDate = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const int = (value, min = 0) => Number.isInteger(value) && value >= min;
const finite = (value) => typeof value === 'number' && Number.isFinite(value);

function estimateValid(evidence) {
  if (evidence.estimateLabel === undefined && evidence.estimateMethod === undefined) return true;
  if (evidence.estimateLabel !== 'estimate' || evidence.estimateMethod !== ESTIMATE_METHOD) return false;
  if (!finite(evidence.estimatedOrdersLow) || evidence.estimatedOrdersLow < 0) return false;
  if (!finite(evidence.rateGapLow) || evidence.rateGapLow <= 0) return false;
  if (evidence.estimatedValueLow !== undefined) {
    if (!finite(evidence.estimatedValueLow) || evidence.estimatedValueLow < 0) return false;
    if (typeof evidence.currency !== 'string' || !/^[A-Z]{3}$/.test(evidence.currency)) return false;
    if (!finite(evidence.averageOrderValue) || evidence.averageOrderValue <= 0) return false;
    if (evidence.estimatedValueHigh !== undefined &&
        (!finite(evidence.estimatedValueHigh) || evidence.estimatedValueHigh < evidence.estimatedValueLow)) return false;
  }
  return true;
}

/** Fail-closed certification for persisted funnel findings. */
function certifiedFunnelFinding(finding) {
  const evidence = finding?.evidence;
  if (!evidence || !FUNNEL_TYPE_SET.has(finding.type)) return false;
  if (evidence.verified !== true || evidence.complete !== true || evidence.storeId !== finding.store_id) return false;
  if (!validDate(evidence.observed_at) || !validDate(evidence.currentStart) || !validDate(evidence.currentEnd)) return false;
  if (!int(evidence.windowDays, 1) || !(SOURCES[finding.type] || []).includes(evidence.source)) return false;
  if (!estimateValid(evidence)) return false;
  switch (finding.type) {
    case FUNNEL_TYPES.SEGMENT_CONVERSION_GAP:
      return typeof evidence.dimension === 'string' && typeof evidence.dimensionValue === 'string' &&
        int(evidence.segmentSessions, 300) && int(evidence.referenceSessions, 300) &&
        int(evidence.segmentCompleted) && int(evidence.referenceCompleted, 10) && finite(evidence.zScore) && evidence.zScore >= 3;
    case FUNNEL_TYPES.STAGE_RATE_DROP:
      return ['add_to_cart', 'reach_checkout', 'complete_checkout'].includes(evidence.stage) &&
        int(evidence.currentDenominator, 30) && int(evidence.baselineDenominator, 30) &&
        int(evidence.currentSuccesses) && int(evidence.baselineSuccesses, 15) && finite(evidence.zScore) && evidence.zScore >= 2.58;
    case FUNNEL_TYPES.MOBILE_ENGAGEMENT_GAP:
      return int(evidence.mobileSessions, 300) && int(evidence.desktopSessions, 300) &&
        int(evidence.mobileBounces) && int(evidence.desktopBounces) && finite(evidence.zScore) && evidence.zScore >= 3;
    case FUNNEL_TYPES.SHIPPING_COST_SHOCK:
      return [evidence.highShippingCompleted, evidence.highShippingAbandoned, evidence.lowShippingCompleted, evidence.lowShippingAbandoned].every((v) => int(v)) &&
        evidence.highShippingCompleted + evidence.highShippingAbandoned >= 15 && evidence.lowShippingCompleted + evidence.lowShippingAbandoned >= 15;
    case FUNNEL_TYPES.CHECKOUT_ERRORS:
      return int(evidence.checkoutsWithAlert, 15) && int(evidence.checkoutsWithoutAlert, 15) &&
        int(evidence.checkoutsWithAlertCompleted) && int(evidence.checkoutsWithoutAlertCompleted);
    case FUNNEL_TYPES.PAYMENT_FAILURES:
      return (int(evidence.ordersWithFailedPayment, 5) && int(evidence.ordersWithPaymentAttempt, 20)) || int(evidence.checkoutsWithPaymentAlert, 15);
    case FUNNEL_TYPES.OUT_OF_STOCK_ITEMS:
      return int(evidence.outOfStockCheckoutsCount, 3);
    case FUNNEL_TYPES.ZERO_RESULT_SEARCHES:
      return int(evidence.searchesCount, 20) && int(evidence.zeroResultSearchesCount, 5);
    default:
      return false;
  }
}

const LIMITATIONS = {
  [FUNNEL_TYPES.SEGMENT_CONVERSION_GAP]: ['A lower conversion rate for one group of visitors does not establish why they buy less; intent and audience differ between channels, devices and countries.',
    'Shopify session analytics counts human sessions only; bot-filtered and consent-limited counts can differ from other tools.'],
  [FUNNEL_TYPES.STAGE_RATE_DROP]: ['The comparison is with the store\'s own previous 35 days; seasonality, promotions and traffic mix changes are not removed.',
    'Store changes listed in the same period coincide in time only; they are not shown to explain the drop.'],
  [FUNNEL_TYPES.MOBILE_ENGAGEMENT_GAP]: ['Revluma does not measure page load speed; single-page sessions also depend on traffic source and intent.'],
  [FUNNEL_TYPES.SHIPPING_COST_SHOCK]: ['Only shoppers who allowed analytics are observed by the Revluma pixel.',
    'Orders with higher shipping can differ in size, destination and urgency; the comparison does not isolate shipping cost.'],
  [FUNNEL_TYPES.CHECKOUT_ERRORS]: ['Only shoppers who allowed analytics are observed by the Revluma pixel.',
    'Some alerts are correct (an invalid address or a declined card); the comparison does not show which alerts were avoidable.'],
  [FUNNEL_TYPES.PAYMENT_FAILURES]: ['Shoppers who gave up after a failed payment create no order, so order-based counts understate failures.',
    'Card declines are often legitimate decisions by the card issuer.'],
  [FUNNEL_TYPES.OUT_OF_STOCK_ITEMS]: ['The current stock snapshot does not show whether the item was unavailable when the shopper left the checkout.'],
  [FUNNEL_TYPES.ZERO_RESULT_SEARCHES]: ['Only shoppers who allowed analytics are observed; result counts reflect the first page Shopify reports.'],
};
const ESTIMATE_LIMITATION = 'The money figure is an estimate (affected count x conservative rate gap x average order value), not a recorded or guaranteed amount.';

const RECOMMENDATIONS = {
  [FUNNEL_TYPES.SEGMENT_CONVERSION_GAP]: ['Open your store the way this group of visitors does (same device, browser, country or landing page) and complete a test order, noting anything that differs from your usual path.',
    'This group of visitors completes checkout measurably less often than the rest of your store over the same days.',
    'Compare this group\'s checkout completion rate with the rest of the store over the next 28 days.'],
  [FUNNEL_TYPES.STAGE_RATE_DROP]: ['Walk through the affected step as a shopper on mobile and desktop, starting with any store change listed in the same period.',
    'One step of your funnel converts measurably less often than in your store\'s own recent baseline.',
    'Compare the same step rate over the next 28 days against the same baseline.'],
  [FUNNEL_TYPES.MOBILE_ENGAGEMENT_GAP]: ['Open your top landing pages on a phone over mobile data; check load time, pop-ups on arrival and whether the first screen shows product and price.',
    'Mobile visitors end their visit after one page measurably more often than desktop visitors.',
    'Compare mobile and desktop single-page session rates over the next 28 days.'],
  [FUNNEL_TYPES.SHIPPING_COST_SHOCK]: ['Review shipping rates against typical order value; consider showing shipping cost before checkout, a free-shipping threshold or a cheaper option.',
    'Checkouts with higher shipping relative to the order complete measurably less often.',
    'Compare completion for higher- and lower-shipping checkouts over the next 28 days.'],
  [FUNNEL_TYPES.CHECKOUT_ERRORS]: ['Reproduce each listed checkout message in a test checkout and fix rules or extensions that block valid shoppers.',
    'Checkouts that showed an error, warning or failed extension complete measurably less often.',
    'Compare completion for checkouts with and without alerts over the next 28 days.'],
  [FUNNEL_TYPES.PAYMENT_FAILURES]: ['Review the listed gateway\'s decline reasons, 3-D Secure and fraud settings, and confirm express wallets are switched on.',
    'A meaningful share of orders needed more than one payment attempt.',
    'Compare the share of orders with failed payment attempts over the next 28 days.'],
  [FUNNEL_TYPES.OUT_OF_STOCK_ITEMS]: ['Restock the listed variants, allow overselling if you can fulfil later, or hide them and offer a back-in-stock signup.',
    'Open abandoned checkouts contain items you cannot currently ship.',
    'Count open abandoned checkouts containing out-of-stock items after the next inventory sync.'],
  [FUNNEL_TYPES.ZERO_RESULT_SEARCHES]: ['Add synonyms, spelling variants, tags or redirects in Shopify Search & Discovery for the listed searches.',
    'A meaningful share of storefront searches return no products.',
    'Compare the share of searches with no results over the next 28 days.'],
};

function funnelObservations(finding, { count, money, statusObs }) {
  const e = finding.evidence || {};
  const items = [];
  const pctObs = (value, label, period = 'current') => ({ label, value: finite(value) ? value : null, unit: 'percent', currency: null, period, availability: finite(value) ? 'available' : 'unknown' });
  switch (finding.type) {
    case FUNNEL_TYPES.SEGMENT_CONVERSION_GAP:
      items.push(statusObs(`${e.dimension}: ${e.dimensionValue}`, 'Visitor group'),
        count(e.segmentSessions, 'Sessions in this group', 'current'), count(e.segmentCompleted, 'Completed checkouts in this group', 'current'),
        count(e.referenceSessions, 'Sessions in the rest of the store', 'comparison'), count(e.referenceCompleted, 'Completed checkouts in the rest of the store', 'comparison'));
      break;
    case FUNNEL_TYPES.STAGE_RATE_DROP:
      items.push(statusObs(e.stage, 'Funnel step'), count(e.currentSuccesses, 'Current successes', 'current'), count(e.currentDenominator, 'Current attempts', 'current'),
        count(e.baselineSuccesses, 'Baseline successes', 'comparison'), count(e.baselineDenominator, 'Baseline attempts', 'comparison'));
      break;
    case FUNNEL_TYPES.MOBILE_ENGAGEMENT_GAP:
      items.push(pctObs(e.mobileBounceRatePct, 'Mobile single-page sessions'), pctObs(e.desktopBounceRatePct, 'Desktop single-page sessions', 'comparison'),
        count(e.mobileSessions, 'Mobile sessions'), count(e.desktopSessions, 'Desktop sessions', 'comparison'));
      break;
    case FUNNEL_TYPES.SHIPPING_COST_SHOCK:
      items.push(pctObs(e.shippingShareThresholdPct, 'Shipping share split point', 'observation'),
        count(e.highShippingCompleted, 'Higher-shipping checkouts completed'), count(e.highShippingAbandoned, 'Higher-shipping checkouts not completed'),
        count(e.lowShippingCompleted, 'Lower-shipping checkouts completed', 'comparison'), count(e.lowShippingAbandoned, 'Lower-shipping checkouts not completed', 'comparison'));
      break;
    case FUNNEL_TYPES.CHECKOUT_ERRORS:
      items.push(count(e.checkoutsWithAlert, 'Checkouts with an alert'), count(e.checkoutsWithAlertCompleted, 'Of those, completed'),
        count(e.checkoutsWithoutAlert, 'Checkouts without an alert', 'comparison'), count(e.checkoutsWithoutAlertCompleted, 'Of those, completed', 'comparison'));
      break;
    case FUNNEL_TYPES.PAYMENT_FAILURES:
      if (e.ordersWithPaymentAttempt !== null && e.ordersWithPaymentAttempt !== undefined) {
        items.push(count(e.ordersWithFailedPayment, 'Orders with a failed payment attempt'), count(e.ordersWithPaymentAttempt, 'Orders with payment attempts'), count(e.failedPaymentAttempts, 'Failed payment attempts'));
      }
      if (e.checkoutsWithPaymentAlert !== null && e.checkoutsWithPaymentAlert !== undefined) items.push(count(e.checkoutsWithPaymentAlert, 'Checkouts with a payment warning'));
      break;
    case FUNNEL_TYPES.OUT_OF_STOCK_ITEMS:
      items.push(count(e.outOfStockCheckoutsCount, 'Open checkouts with out-of-stock items', 'observation'));
      if (finite(e.outOfStockCheckoutsValue)) items.push(money(e.outOfStockCheckoutsValue, 'Recorded cart value', 'observation'));
      break;
    case FUNNEL_TYPES.ZERO_RESULT_SEARCHES:
      items.push(count(e.zeroResultSearchesCount, 'Searches with no results'), count(e.searchesCount, 'Storefront searches'));
      break;
    default: break;
  }
  if (finite(e.estimatedValueLow)) items.push({ ...money(e.estimatedValueLow, 'Estimated revenue at stake (conservative estimate)', 'current'), estimate: true });
  if (finite(e.estimatedOrdersLow)) items.push({ ...count(e.estimatedOrdersLow, 'Estimated orders at stake (conservative estimate)', 'current'), estimate: true });
  return items;
}

function funnelLimitations(finding) {
  const list = [...(LIMITATIONS[finding.type] || [])];
  if (finding.evidence && finding.evidence.estimateLabel === 'estimate') list.push(ESTIMATE_LIMITATION);
  return list;
}

module.exports = {
  FUNNEL_TYPES,
  FUNNEL_FINDING_TYPES,
  FUNNEL_TYPE_SET,
  ESTIMATE_METHOD,
  CATEGORY: Object.freeze(CATEGORY),
  URGENCY: Object.freeze(URGENCY),
  RESOURCE: Object.freeze(RESOURCE),
  EVIDENCE_KEYS,
  RECOMMENDATIONS: Object.freeze(RECOMMENDATIONS),
  certifiedFunnelFinding,
  funnelObservations,
  funnelLimitations,
};
