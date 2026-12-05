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
  // Phase 5: checkout "why" detectors and pixel health (Revluma Web Pixel).
  CHECKOUT_STEP_DROPOFF: 'checkout_step_dropoff',
  PRODUCT_VIEW_TO_CART_GAP: 'product_view_to_cart_gap',
  CART_REMOVALS: 'cart_removal_concentration',
  CHECKOUT_DEVICE_FRICTION: 'checkout_device_friction',
  PAYMENT_METHOD_DEVICE_GAP: 'payment_method_device_gap',
  DISCOUNT_CODE_REJECTED: 'discount_code_rejected',
  CHECKOUT_ERROR_RECURRING: 'checkout_error_recurring',
  PIXEL_TRACKING_GAP: 'pixel_tracking_gap',
});
const FUNNEL_FINDING_TYPES = Object.freeze(Object.values(FUNNEL_TYPES));
const FUNNEL_TYPE_SET = new Set(FUNNEL_FINDING_TYPES);
// Record checks: counted facts, no comparison and no interval. Everything else
// in the funnel family is statistical.
const RECORDED_FUNNEL_TYPES = Object.freeze([FUNNEL_TYPES.OUT_OF_STOCK_ITEMS, FUNNEL_TYPES.DISCOUNT_CODE_REJECTED,
  FUNNEL_TYPES.CHECKOUT_ERROR_RECURRING, FUNNEL_TYPES.PIXEL_TRACKING_GAP]);
const STATISTICAL_FUNNEL_TYPES = Object.freeze(FUNNEL_FINDING_TYPES.filter((type) => !RECORDED_FUNNEL_TYPES.includes(type)));
// Phase 5 types: rates and counts only, never an estimated amount.
const PIXEL_PHASE5_TYPES = Object.freeze([FUNNEL_TYPES.CHECKOUT_STEP_DROPOFF, FUNNEL_TYPES.PRODUCT_VIEW_TO_CART_GAP, FUNNEL_TYPES.CART_REMOVALS,
  FUNNEL_TYPES.CHECKOUT_DEVICE_FRICTION, FUNNEL_TYPES.PAYMENT_METHOD_DEVICE_GAP, FUNNEL_TYPES.DISCOUNT_CODE_REJECTED,
  FUNNEL_TYPES.CHECKOUT_ERROR_RECURRING, FUNNEL_TYPES.PIXEL_TRACKING_GAP]);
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
  [FUNNEL_TYPES.CHECKOUT_STEP_DROPOFF]: ['web_pixel'],
  [FUNNEL_TYPES.PRODUCT_VIEW_TO_CART_GAP]: ['web_pixel'],
  [FUNNEL_TYPES.CART_REMOVALS]: ['web_pixel'],
  [FUNNEL_TYPES.CHECKOUT_DEVICE_FRICTION]: ['web_pixel'],
  [FUNNEL_TYPES.PAYMENT_METHOD_DEVICE_GAP]: ['web_pixel'],
  [FUNNEL_TYPES.DISCOUNT_CODE_REJECTED]: ['web_pixel'],
  [FUNNEL_TYPES.CHECKOUT_ERROR_RECURRING]: ['web_pixel'],
  [FUNNEL_TYPES.PIXEL_TRACKING_GAP]: ['web_pixel', 'web_pixel+shopifyql_sessions'],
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
  [FUNNEL_TYPES.CHECKOUT_STEP_DROPOFF]: 'conversion_purchasing',
  [FUNNEL_TYPES.PRODUCT_VIEW_TO_CART_GAP]: 'conversion_purchasing',
  [FUNNEL_TYPES.CART_REMOVALS]: 'conversion_purchasing',
  [FUNNEL_TYPES.CHECKOUT_DEVICE_FRICTION]: 'conversion_purchasing',
  [FUNNEL_TYPES.PAYMENT_METHOD_DEVICE_GAP]: 'conversion_purchasing',
  [FUNNEL_TYPES.DISCOUNT_CODE_REJECTED]: 'conversion_purchasing',
  [FUNNEL_TYPES.CHECKOUT_ERROR_RECURRING]: 'conversion_purchasing',
  [FUNNEL_TYPES.PIXEL_TRACKING_GAP]: 'storefront_readiness',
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
  // Phase 5, after the wave B ranks (up to 47).
  [FUNNEL_TYPES.PIXEL_TRACKING_GAP]: 48,
  [FUNNEL_TYPES.CHECKOUT_ERROR_RECURRING]: 49,
  [FUNNEL_TYPES.DISCOUNT_CODE_REJECTED]: 50,
  [FUNNEL_TYPES.CHECKOUT_STEP_DROPOFF]: 51,
  [FUNNEL_TYPES.CHECKOUT_DEVICE_FRICTION]: 52,
  [FUNNEL_TYPES.PAYMENT_METHOD_DEVICE_GAP]: 53,
  [FUNNEL_TYPES.PRODUCT_VIEW_TO_CART_GAP]: 54,
  [FUNNEL_TYPES.CART_REMOVALS]: 55,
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
  [FUNNEL_TYPES.CHECKOUT_STEP_DROPOFF]: null,
  [FUNNEL_TYPES.PRODUCT_VIEW_TO_CART_GAP]: null,
  [FUNNEL_TYPES.CART_REMOVALS]: null,
  [FUNNEL_TYPES.CHECKOUT_DEVICE_FRICTION]: null,
  [FUNNEL_TYPES.PAYMENT_METHOD_DEVICE_GAP]: null,
  [FUNNEL_TYPES.DISCOUNT_CODE_REJECTED]: null,
  [FUNNEL_TYPES.CHECKOUT_ERROR_RECURRING]: null,
  [FUNNEL_TYPES.PIXEL_TRACKING_GAP]: null,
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
  // Phase 5 (checkout "why" detectors and pixel health).
  'stepFrom', 'stepTo', 'currentReached', 'currentContinued', 'previousReached', 'previousContinued', 'currentRatePct', 'previousRatePct',
  'productId', 'productTitle', 'productViewers', 'productAdders', 'restViewers', 'restAdders', 'productAddRatePct', 'restAddRatePct',
  'productAdds', 'productRemovals', 'restAdds', 'restRemovals', 'productRemovalRatePct', 'restRemovalRatePct', 'flaggedProductsCount',
  'testDevice', 'referenceDevice', 'testCheckouts', 'testCompleted', 'referenceCheckouts', 'referenceCompleted', 'testRatePct', 'referenceRatePct',
  'widestGapStep', 'paymentMethodType', 'testDeviceOrders', 'testDeviceWithMethod', 'referenceDeviceOrders', 'referenceDeviceWithMethod',
  'testSharePct', 'referenceSharePct',
  'discountRejectedCheckouts', 'rejectedCodesCount', 'topRejectedCode', 'topRejectedCodeCheckouts', 'topRejectedCodeCompleted',
  'topRejectedCodeStatus', 'unknownCodeCheckouts',
  'errorCheckoutsCount', 'recurringErrorsCount', 'topAlertType', 'topAlertMessage', 'topAlertCheckouts', 'topAlertCompleted',
  'trackingIssue', 'enabledAt', 'lastEventAt', 'hoursSinceLastEvent', 'coverageRatioPct', 'pixelSessions', 'shopifyqlSessions',
  'coverageDays', 'marketingConsentSharePct',
]);

const validDate = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const CHECKOUT_STEPS = ['started', 'contact', 'address', 'shipping', 'payment', 'completed'];
const DEVICES = ['mobile', 'desktop'];
const TRACKING_ISSUES = ['no_events_after_install', 'silent', 'low_coverage'];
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
    case FUNNEL_TYPES.CHECKOUT_STEP_DROPOFF:
      return CHECKOUT_STEPS.includes(evidence.stepFrom) && CHECKOUT_STEPS.indexOf(evidence.stepTo) === CHECKOUT_STEPS.indexOf(evidence.stepFrom) + 1 &&
        int(evidence.currentReached, 30) && int(evidence.previousReached, 30) && int(evidence.currentContinued) && int(evidence.previousContinued) &&
        evidence.currentContinued <= evidence.currentReached && evidence.previousContinued <= evidence.previousReached &&
        finite(evidence.zScore) && evidence.zScore >= 2.58 && validDate(evidence.previousStart) && validDate(evidence.previousEnd);
    case FUNNEL_TYPES.PRODUCT_VIEW_TO_CART_GAP:
      return typeof evidence.productId === 'string' && int(evidence.productViewers, 50) && int(evidence.restViewers, 50) &&
        int(evidence.productAdders) && int(evidence.restAdders) && evidence.productAdders <= evidence.productViewers &&
        finite(evidence.zScore) && evidence.zScore >= 2.58;
    case FUNNEL_TYPES.CART_REMOVALS:
      return typeof evidence.productId === 'string' && int(evidence.productAdds, 20) && int(evidence.restAdds, 20) &&
        int(evidence.productRemovals) && int(evidence.restRemovals) && evidence.productRemovals <= evidence.productAdds &&
        finite(evidence.zScore) && evidence.zScore >= 2.58;
    case FUNNEL_TYPES.CHECKOUT_DEVICE_FRICTION:
      return DEVICES.includes(evidence.testDevice) && DEVICES.includes(evidence.referenceDevice) && evidence.testDevice !== evidence.referenceDevice &&
        int(evidence.testCheckouts, 30) && int(evidence.referenceCheckouts, 30) && int(evidence.testCompleted) && int(evidence.referenceCompleted) &&
        finite(evidence.zScore) && evidence.zScore >= 2.58;
    case FUNNEL_TYPES.PAYMENT_METHOD_DEVICE_GAP:
      return typeof evidence.paymentMethodType === 'string' && DEVICES.includes(evidence.testDevice) && DEVICES.includes(evidence.referenceDevice) &&
        evidence.testDevice !== evidence.referenceDevice && int(evidence.testDeviceOrders, 20) && int(evidence.referenceDeviceOrders, 20) &&
        int(evidence.testDeviceWithMethod) && int(evidence.referenceDeviceWithMethod) && finite(evidence.zScore) && evidence.zScore >= 2.58;
    case FUNNEL_TYPES.DISCOUNT_CODE_REJECTED:
      return typeof evidence.topRejectedCode === 'string' && int(evidence.topRejectedCodeCheckouts, 3) && int(evidence.discountRejectedCheckouts, 3);
    case FUNNEL_TYPES.CHECKOUT_ERROR_RECURRING:
      return typeof evidence.topAlertType === 'string' && int(evidence.topAlertCheckouts, 3) && int(evidence.errorCheckoutsCount, 3);
    case FUNNEL_TYPES.PIXEL_TRACKING_GAP:
      if (!TRACKING_ISSUES.includes(evidence.trackingIssue)) return false;
      if (evidence.trackingIssue === 'low_coverage') {
        return int(evidence.shopifyqlSessions, 200) && int(evidence.pixelSessions) && int(evidence.coverageDays, 7) &&
          finite(evidence.coverageRatioPct) && evidence.coverageRatioPct < 60;
      }
      return validDate(evidence.enabledAt);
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
  [FUNNEL_TYPES.CHECKOUT_STEP_DROPOFF]: ['Only shoppers who allowed analytics are observed by the Revluma pixel.',
    'The comparison is with the store\'s own previous 28 days; promotions, seasonality and traffic mix changes are not removed.',
    'A checkout that skips a step (for example express checkout) is counted as having passed the earlier steps.'],
  [FUNNEL_TYPES.PRODUCT_VIEW_TO_CART_GAP]: ['Only shoppers who allowed analytics are observed by the Revluma pixel.',
    'Visitors who view one product often compare several; a low add rate does not show what put them off.',
    'Products that were out of stock while they were viewed will also show few adds.'],
  [FUNNEL_TYPES.CART_REMOVALS]: ['Only shoppers who allowed analytics are observed; removals are counted within the same browsing session.',
    'Shoppers also remove items to change size or quantity; the count does not separate these.'],
  [FUNNEL_TYPES.CHECKOUT_DEVICE_FRICTION]: ['Only shoppers who allowed analytics are observed by the Revluma pixel.',
    'Mobile and desktop shoppers differ in intent; the comparison does not isolate the checkout itself.'],
  [FUNNEL_TYPES.PAYMENT_METHOD_DEVICE_GAP]: ['The pixel records which payment method completed orders used, not which methods were offered.',
    'Shoppers choose methods differently on phones and computers even when every method is available on both.'],
  [FUNNEL_TYPES.DISCOUNT_CODE_REJECTED]: ['Only shoppers who allowed analytics are observed by the Revluma pixel.',
    'Some rejections are correct (minimum spend not met, a code used up as intended); the count does not separate these.',
    'Codes that are not one of the store\'s own codes are counted but never stored.'],
  [FUNNEL_TYPES.CHECKOUT_ERROR_RECURRING]: ['Only shoppers who allowed analytics are observed by the Revluma pixel.',
    'Messages are recorded as Shopify displayed them, with email addresses and long numbers removed.'],
  [FUNNEL_TYPES.PIXEL_TRACKING_GAP]: ['The pixel only runs for shoppers who allowed analytics, so part of any gap can be shoppers who declined.',
    'Shopify session analytics and the pixel count days in different time zones; short windows can differ by a day.'],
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
  [FUNNEL_TYPES.CHECKOUT_STEP_DROPOFF]: ['Run a test checkout and stop at the listed step: check required fields, address validation, shipping options shown and anything changed recently.',
    'Fewer checkouts move past one checkout step than in the store\'s previous 28 days.',
    'Compare the same step\'s continuation rate over the next 28 days against the same baseline.'],
  [FUNNEL_TYPES.PRODUCT_VIEW_TO_CART_GAP]: ['Open the listed product pages as a shopper: check price, stock per variant, images, delivery information and that the add-to-cart button works on mobile.',
    'Visitors who view these products add them to the cart measurably less often than other products in the store.',
    'Compare the product\'s view-to-cart rate over the next 28 days.'],
  [FUNNEL_TYPES.CART_REMOVALS]: ['Check what shoppers see after adding the listed product: shipping estimate, final price with options, delivery time and any upsell that changes the cart.',
    'Shoppers remove this product from the cart measurably more often than other products.',
    'Compare the product\'s removal rate over the next 28 days.'],
  [FUNNEL_TYPES.CHECKOUT_DEVICE_FRICTION]: ['Complete a test checkout on the weaker device type: check autofill, keyboard types, express wallets, pop-ups and the listed step.',
    'Checkouts on one device type complete measurably less often than on the other.',
    'Compare checkout completion by device over the next 28 days.'],
  [FUNNEL_TYPES.PAYMENT_METHOD_DEVICE_GAP]: ['Open checkout on the listed device and confirm the payment method appears; check wallet settings (Apple Pay, Google Pay, Shop Pay) and payment app device rules.',
    'A payment method is used for a measurably smaller share of orders on one device type.',
    'Compare the method\'s share of orders by device over the next 28 days.'],
  [FUNNEL_TYPES.DISCOUNT_CODE_REJECTED]: ['Open the listed codes in Shopify Admin > Discounts: check status, end date, usage limits, minimum requirements and eligible products, and update any page or email that still promotes them.',
    'Shoppers repeatedly entered one of the store\'s own discount codes and checkout refused it.',
    'Count checkouts that reject a store code over the next 28 days.'],
  [FUNNEL_TYPES.CHECKOUT_ERROR_RECURRING]: ['Reproduce the listed message in a test checkout and fix the rule, shipping zone, stock setting or checkout extension behind it.',
    'The same checkout error was shown in several separate checkouts.',
    'Count checkouts that show the same error over the next 28 days.'],
  [FUNNEL_TYPES.PIXEL_TRACKING_GAP]: ['Open Revluma > Integrations > Store pixel and check its state; in Shopify Admin > Settings > Customer events confirm the Revluma pixel is connected, then reconnect it from Revluma if needed.',
    'The Revluma pixel is not reporting, or reports far fewer sessions than Shopify, so checkout findings may be missing.',
    'Pixel sessions reach at least 60% of Shopify sessions, or the gap is explained by declined consent.'],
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
    case FUNNEL_TYPES.CHECKOUT_STEP_DROPOFF:
      items.push(statusObs(`${e.stepFrom} to ${e.stepTo}`, 'Checkout step'), pctObs(e.currentRatePct, 'Continued past the step'),
        pctObs(e.previousRatePct, 'Continued in the previous 28 days', 'comparison'), count(e.currentReached, 'Checkouts that reached the step'),
        count(e.previousReached, 'Checkouts that reached it before', 'comparison'));
      break;
    case FUNNEL_TYPES.PRODUCT_VIEW_TO_CART_GAP:
      items.push(statusObs(e.productTitle || e.productId, 'Product'), pctObs(e.productAddRatePct, 'Viewers who added it to the cart'),
        pctObs(e.restAddRatePct, 'Same rate for other products', 'comparison'), count(e.productViewers, 'Visitors who viewed it'));
      break;
    case FUNNEL_TYPES.CART_REMOVALS:
      items.push(statusObs(e.productTitle || e.productId, 'Product'), pctObs(e.productRemovalRatePct, 'Cart adds later removed'),
        pctObs(e.restRemovalRatePct, 'Same rate for other products', 'comparison'), count(e.productAdds, 'Times added to a cart'));
      break;
    case FUNNEL_TYPES.CHECKOUT_DEVICE_FRICTION:
      items.push(pctObs(e.testRatePct, `${e.testDevice} checkouts completed`), pctObs(e.referenceRatePct, `${e.referenceDevice} checkouts completed`, 'comparison'),
        count(e.testCheckouts, `${e.testDevice} checkouts`), count(e.referenceCheckouts, `${e.referenceDevice} checkouts`, 'comparison'));
      break;
    case FUNNEL_TYPES.PAYMENT_METHOD_DEVICE_GAP:
      items.push(statusObs(e.paymentMethodType, 'Payment method type'), pctObs(e.testSharePct, `Share of ${e.testDevice} orders`),
        pctObs(e.referenceSharePct, `Share of ${e.referenceDevice} orders`, 'comparison'), count(e.testDeviceOrders, `${e.testDevice} orders`));
      break;
    case FUNNEL_TYPES.DISCOUNT_CODE_REJECTED:
      items.push(statusObs(e.topRejectedCode, 'Most rejected store code'), count(e.topRejectedCodeCheckouts, 'Checkouts that rejected it', 'observation'),
        count(e.discountRejectedCheckouts, 'Checkouts with a rejected code', 'observation'));
      break;
    case FUNNEL_TYPES.CHECKOUT_ERROR_RECURRING:
      items.push(statusObs(e.topAlertMessage || e.topAlertType, 'Most repeated error'), count(e.topAlertCheckouts, 'Checkouts that showed it', 'observation'),
        count(e.errorCheckoutsCount, 'Checkouts with a store-side error', 'observation'));
      break;
    case FUNNEL_TYPES.PIXEL_TRACKING_GAP:
      items.push(statusObs(e.trackingIssue, 'Pixel state'));
      if (finite(e.coverageRatioPct)) items.push(pctObs(e.coverageRatioPct, 'Pixel sessions as a share of Shopify sessions', 'observation'));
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
  RECORDED_FUNNEL_TYPES,
  STATISTICAL_FUNNEL_TYPES,
  PIXEL_PHASE5_TYPES,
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
