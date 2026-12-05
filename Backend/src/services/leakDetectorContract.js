'use strict';

// Contract for the revenue-leak program detector wave A (Phase 3): certification,
// bounded evidence keys, observations, limitations and recommendations for the
// deterministic "broken things" detectors. Dependency-free so the merchant
// context, priority projection, repository and replay can all import it.
// Mirrors funnelFindingContract.js.

const LEAK_TYPES = Object.freeze({
  CHECKOUT_RECOVERY_GAP: 'abandoned_checkout_recovery_gap',
  PAYMENT_DECLINES: 'payment_decline_pattern',
  DISCOUNT_DEPENDENCE: 'discount_dependence',
  DISCOUNT_CODE_SPIKE: 'discount_code_volume_spike',
  POLICY_CATALOGUE_MISMATCH: 'policy_catalogue_mismatch',
  POLICIES_MISSING: 'store_policies_missing',
  TRAFFIC_TO_UNAVAILABLE: 'traffic_to_unavailable_products',
  BROKEN_LINKS: 'broken_internal_links',
  LATE_FULFILLMENT: 'late_fulfillment_against_promise',
  HIGH_RISK_FULFILLED: 'high_risk_orders_fulfilled',
  PRODUCT_REFUNDS: 'refunds_concentrated_by_product',
  DEMAND_STOCKOUTS: 'demand_weighted_stockouts',
  THEME_CHANGE_DROP: 'theme_change_conversion_drop',
});
const waveB = require('./leakWaveBContract');

// Wave A (Phase 3) and wave B (Phase 4, leakWaveBContract.js) share this
// contract surface, so every consumer sees both waves.
const WAVE_A_FINDING_TYPES = Object.freeze(Object.values(LEAK_TYPES));
const LEAK_FINDING_TYPES = Object.freeze([...WAVE_A_FINDING_TYPES, ...waveB.WAVE_B_FINDING_TYPES]);
const LEAK_TYPE_SET = new Set(LEAK_FINDING_TYPES);
// Statistical leak types: a 95% interval and a minimum sample, never a cause.
const LEAK_STATISTICAL_TYPES = Object.freeze(['theme_change_conversion_drop', ...waveB.WAVE_B_STATISTICAL_TYPES]);

// Wave A detectors that cannot run on the data Revluma reads today. They are
// reported as cannot_assess by the detector data contracts (never as "nothing
// found") and never emit findings.
const UNASSESSABLE_TYPES = Object.freeze({
  SHIPPING_ZONE_GAP: 'shipping_zone_gap',
  PAYMENT_DISPUTES: 'payment_disputes',
  RECORDED_SHIPPING_COST_SHOCK: 'recorded_shipping_cost_shock',
  // Wave B: needs product-level views and cart adds (Web Pixel, Phase 5).
  ...waveB.WAVE_B_PIXEL_TYPES,
});

// Thresholds. The ground-truth probes (leakProgram/groundTruthProbes.js) use
// the same numbers; leakDetectorContract.test.js pins them.
const RULES = Object.freeze({
  recovery: { windowDays: 90, settleDays: 3, conversionDays: 14, minKnownCustomer: 10, maxConvertedShare: 0.05 },
  payment: { windowDays: 60, minAttempts: 10, minFailed: 2, minShare: 0.05, spikeMinFailures: 3, spikeMinShare: 0.5 },
  discount: { windowDays: 60, minOrders: 10, minShare: 0.6 },
  discountSpike: { windowDays: 7, priorWeeks: 8, minUses: 5, minRatio: 3 },
  policy: { minVariants: 20, minDigitalShare: 0.2 },
  landing: { windowDays: 28, minDaysCovered: 21, minSessions: 10 },
  links: { minBroken: 3, maxHops: 5 },
  fulfillment: { windowDays: 60, minFulfilled: 5, minLate: 2, minLateShare: 0.1 },
  risk: { windowDays: 60 },
  productRefunds: { windowDays: 90, minRefundedUnits: 3, minRate: 0.2 },
  stockDemand: { windowDays: 60, minUnits: 2 },
  theme: { beforeDays: 14, maxAfterDays: 14, minAfterDays: 7, minSessions: 300, minZ: 2.58, minRelativeDrop: 0.2 },
});

const DIGITAL_POLICY_WORDS = /(digital|e-?books?|download|electronic|pdf|epub|audiobook)/i;

const SOURCES = {
  [LEAK_TYPES.CHECKOUT_RECOVERY_GAP]: ['abandoned_carts'],
  [LEAK_TYPES.PAYMENT_DECLINES]: ['order_transactions'],
  [LEAK_TYPES.DISCOUNT_DEPENDENCE]: ['orders'],
  [LEAK_TYPES.DISCOUNT_CODE_SPIKE]: ['orders'],
  [LEAK_TYPES.POLICY_CATALOGUE_MISMATCH]: ['shop.policies'],
  [LEAK_TYPES.POLICIES_MISSING]: ['shop.policies'],
  [LEAK_TYPES.TRAFFIC_TO_UNAVAILABLE]: ['shopifyql_sessions'],
  [LEAK_TYPES.BROKEN_LINKS]: ['content.redirects'],
  [LEAK_TYPES.LATE_FULFILLMENT]: ['order_fulfillments'],
  [LEAK_TYPES.HIGH_RISK_FULFILLED]: ['order.risk'],
  [LEAK_TYPES.PRODUCT_REFUNDS]: ['order_refunds'],
  [LEAK_TYPES.DEMAND_STOCKOUTS]: ['inventory_levels'],
  [LEAK_TYPES.THEME_CHANGE_DROP]: ['shopifyql_sessions'],
};

const CATEGORY = {
  [LEAK_TYPES.CHECKOUT_RECOVERY_GAP]: 'conversion_purchasing',
  [LEAK_TYPES.PAYMENT_DECLINES]: 'conversion_purchasing',
  [LEAK_TYPES.DISCOUNT_DEPENDENCE]: 'sales_revenue',
  [LEAK_TYPES.DISCOUNT_CODE_SPIKE]: 'sales_revenue',
  [LEAK_TYPES.POLICY_CATALOGUE_MISMATCH]: 'storefront_readiness',
  [LEAK_TYPES.POLICIES_MISSING]: 'storefront_readiness',
  [LEAK_TYPES.TRAFFIC_TO_UNAVAILABLE]: 'storefront_readiness',
  [LEAK_TYPES.BROKEN_LINKS]: 'storefront_readiness',
  [LEAK_TYPES.LATE_FULFILLMENT]: 'customer_fulfillment',
  [LEAK_TYPES.HIGH_RISK_FULFILLED]: 'customer_fulfillment',
  [LEAK_TYPES.PRODUCT_REFUNDS]: 'customer_fulfillment',
  [LEAK_TYPES.DEMAND_STOCKOUTS]: 'product_inventory',
  [LEAK_TYPES.THEME_CHANGE_DROP]: 'conversion_purchasing',
};

// Placed after the existing urgency ranks (0-22).
const URGENCY = {
  [LEAK_TYPES.HIGH_RISK_FULFILLED]: 23,
  [LEAK_TYPES.PAYMENT_DECLINES]: 24,
  [LEAK_TYPES.TRAFFIC_TO_UNAVAILABLE]: 25,
  [LEAK_TYPES.DEMAND_STOCKOUTS]: 26,
  [LEAK_TYPES.LATE_FULFILLMENT]: 27,
  [LEAK_TYPES.CHECKOUT_RECOVERY_GAP]: 28,
  [LEAK_TYPES.THEME_CHANGE_DROP]: 29,
  [LEAK_TYPES.DISCOUNT_CODE_SPIKE]: 30,
  [LEAK_TYPES.DISCOUNT_DEPENDENCE]: 31,
  [LEAK_TYPES.PRODUCT_REFUNDS]: 32,
  [LEAK_TYPES.BROKEN_LINKS]: 33,
  [LEAK_TYPES.POLICY_CATALOGUE_MISMATCH]: 34,
  [LEAK_TYPES.POLICIES_MISSING]: 35,
};

// Authorized resource each type reads (priority projection), and the sync
// domain whose freshness supports a current claim (finding detail endpoint).
const RESOURCE = {
  [LEAK_TYPES.CHECKOUT_RECOVERY_GAP]: 'abandoned-checkouts',
  [LEAK_TYPES.PAYMENT_DECLINES]: 'orders',
  [LEAK_TYPES.DISCOUNT_DEPENDENCE]: 'orders',
  [LEAK_TYPES.DISCOUNT_CODE_SPIKE]: 'orders',
  [LEAK_TYPES.POLICY_CATALOGUE_MISMATCH]: 'shop.policies',
  [LEAK_TYPES.POLICIES_MISSING]: 'shop.policies',
  [LEAK_TYPES.TRAFFIC_TO_UNAVAILABLE]: 'analytics.reports',
  [LEAK_TYPES.BROKEN_LINKS]: 'content.redirects',
  [LEAK_TYPES.LATE_FULFILLMENT]: 'orders',
  [LEAK_TYPES.HIGH_RISK_FULFILLED]: 'order.risk',
  [LEAK_TYPES.PRODUCT_REFUNDS]: 'order.refunds',
  [LEAK_TYPES.DEMAND_STOCKOUTS]: 'inventory.levels',
  [LEAK_TYPES.THEME_CHANGE_DROP]: 'analytics.reports',
};
const SYNC_DOMAIN = {
  [LEAK_TYPES.CHECKOUT_RECOVERY_GAP]: 'abandoned_checkouts',
  [LEAK_TYPES.PAYMENT_DECLINES]: 'transactions',
  [LEAK_TYPES.DISCOUNT_DEPENDENCE]: 'orders',
  [LEAK_TYPES.DISCOUNT_CODE_SPIKE]: 'orders',
  [LEAK_TYPES.POLICY_CATALOGUE_MISMATCH]: 'shop.policies',
  [LEAK_TYPES.POLICIES_MISSING]: 'shop.policies',
  [LEAK_TYPES.TRAFFIC_TO_UNAVAILABLE]: 'analytics.reports',
  [LEAK_TYPES.BROKEN_LINKS]: 'content.redirects',
  [LEAK_TYPES.LATE_FULFILLMENT]: 'fulfillments',
  [LEAK_TYPES.HIGH_RISK_FULFILLED]: 'order.risk',
  [LEAK_TYPES.PRODUCT_REFUNDS]: 'refunds',
  [LEAK_TYPES.DEMAND_STOCKOUTS]: 'inventory',
  [LEAK_TYPES.THEME_CHANGE_DROP]: 'analytics.reports',
};

const EVIDENCE_KEYS = Object.freeze([
  'conversionWindowDays', 'abandonedCheckoutsCount', 'knownCustomerCheckoutsCount', 'convertedCheckoutsCount',
  'convertedSharePct', 'unconvertedContactableValue',
  'paymentAttemptsCount', 'failedAttemptsCount', 'ordersWithAttemptCount', 'ordersWithFailedAttemptCount', 'failureSharePct',
  'topErrorCode', 'topErrorCodeCount', 'topGateway', 'topGatewayFailures', 'spikeDay', 'spikeDayFailures', 'spikeDayAttempts',
  'ordersCount', 'discountedOrdersCount', 'discountedSharePct', 'discountTotal', 'revenueTotal', 'averageDiscountDepthPct',
  'topCode', 'topCodeOrders', 'automaticDiscountOrders', 'singleUseCodesCount',
  'spikeCode', 'spikeCodeUses', 'spikeCodePriorWeeklyAverage', 'spikeCodeDiscount', 'priorWeeks',
  'policyType', 'policyLength', 'policyMentionsDigital', 'activeVariantsWithShippingFlag', 'digitalVariantsCount', 'digitalSharePct',
  'missingPolicies', 'missingPoliciesCount', 'physicalVariantsCount',
  'landingDaysCovered', 'unavailableHandlesCount', 'unavailableSessions', 'missingHandlesCount',
  'topHandle', 'topHandleSessions', 'topHandleStatus',
  'redirectsCount', 'redirectsToUnavailableCount', 'redirectLoopsCount', 'redirectChainsCount',
  'contentLinksCheckedCount', 'contentLinksToUnavailableCount', 'brokenTargetsCount', 'topBrokenTarget', 'topBrokenTargetRedirects', 'topBrokenTargetStatus',
  'promisedBusinessDays', 'fulfilledOrdersCount', 'lateOrdersCount', 'lateSharePct',
  'medianFulfillmentBusinessDays', 'slowestFulfillmentBusinessDays',
  'ordersAssessedCount', 'highRiskOrdersCount', 'highRiskFulfilledCount', 'highRiskFulfilledValue',
  'productsFlaggedCount', 'topProductName', 'topProductRefundedUnits', 'topProductSoldUnits', 'topProductRefundRatePct',
  'flaggedRefundedUnits', 'flaggedRefundAmount',
  'variantsWithSalesCount', 'unitsSold', 'salesValue', 'topVariantName', 'topVariantUnits',
  'themeChangedAt', 'themeName', 'beforeStart', 'afterEnd', 'afterDays', 'beforeDays',
  'beforeSessions', 'beforeCompleted', 'afterSessions', 'afterCompleted', 'beforeRatePct', 'afterRatePct', 'relativeDropPct', 'zScore',
  ...waveB.EVIDENCE_KEYS,
]);

const validDate = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const int = (value, min = 0) => Number.isInteger(value) && value >= min;
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const currencyOk = (value) => typeof value === 'string' && /^[A-Z]{3}$/.test(value);
const money = (value, currency) => value === undefined || (finite(value) && value >= 0 && currencyOk(currency));

/** Fail-closed certification for persisted wave-A findings. */
function certifiedLeakFinding(finding) {
  const e = finding?.evidence;
  if (!e || !LEAK_TYPE_SET.has(finding.type)) return false;
  if (e.verified !== true || e.complete !== true || e.storeId !== finding.store_id) return false;
  if (!validDate(e.observed_at) || !(SOURCES[finding.type] || []).includes(e.source)) return false;
  const windowed = () => validDate(e.currentStart) && validDate(e.currentEnd) && int(e.windowDays, 1);
  if (waveB.WAVE_B_TYPE_SET.has(finding.type)) return waveB.certifyWaveB(finding);
  const r = RULES;
  switch (finding.type) {
    case LEAK_TYPES.CHECKOUT_RECOVERY_GAP:
      return windowed() && int(e.knownCustomerCheckoutsCount, r.recovery.minKnownCustomer) && int(e.abandonedCheckoutsCount, 1) &&
        int(e.convertedCheckoutsCount) && e.convertedCheckoutsCount / e.abandonedCheckoutsCount < r.recovery.maxConvertedShare &&
        money(e.unconvertedContactableValue, e.currency);
    case LEAK_TYPES.PAYMENT_DECLINES:
      return windowed() && int(e.paymentAttemptsCount, r.payment.minAttempts) && int(e.failedAttemptsCount, r.payment.minFailed) &&
        e.failedAttemptsCount / e.paymentAttemptsCount >= r.payment.minShare;
    case LEAK_TYPES.DISCOUNT_DEPENDENCE:
      return windowed() && int(e.ordersCount, r.discount.minOrders) && int(e.discountedOrdersCount) &&
        e.discountedOrdersCount / e.ordersCount >= r.discount.minShare && money(e.discountTotal, e.currency);
    case LEAK_TYPES.DISCOUNT_CODE_SPIKE:
      return windowed() && typeof e.spikeCode === 'string' && int(e.spikeCodeUses, r.discountSpike.minUses) &&
        finite(e.spikeCodePriorWeeklyAverage) && e.spikeCodeUses >= r.discountSpike.minRatio * Math.max(e.spikeCodePriorWeeklyAverage, 1) &&
        money(e.spikeCodeDiscount, e.currency);
    case LEAK_TYPES.POLICY_CATALOGUE_MISMATCH:
      return e.policyType === 'REFUND_POLICY' && e.policyMentionsDigital === false && int(e.policyLength, 1) &&
        int(e.activeVariantsWithShippingFlag, r.policy.minVariants) && int(e.digitalVariantsCount) &&
        e.digitalVariantsCount / e.activeVariantsWithShippingFlag >= r.policy.minDigitalShare;
    case LEAK_TYPES.POLICIES_MISSING:
      return int(e.missingPoliciesCount, 1) && typeof e.missingPolicies === 'string' && e.missingPolicies.length > 0;
    case LEAK_TYPES.TRAFFIC_TO_UNAVAILABLE:
      return windowed() && int(e.landingDaysCovered, r.landing.minDaysCovered) && int(e.unavailableSessions, r.landing.minSessions) &&
        int(e.unavailableHandlesCount, 1);
    case LEAK_TYPES.BROKEN_LINKS:
      return int(e.redirectsToUnavailableCount) && int(e.redirectLoopsCount) && int(e.contentLinksToUnavailableCount) &&
        e.redirectsToUnavailableCount + e.redirectLoopsCount + e.contentLinksToUnavailableCount >= r.links.minBroken;
    case LEAK_TYPES.LATE_FULFILLMENT:
      return windowed() && int(e.promisedBusinessDays, 1) && int(e.fulfilledOrdersCount, r.fulfillment.minFulfilled) &&
        int(e.lateOrdersCount, r.fulfillment.minLate) && e.lateOrdersCount / e.fulfilledOrdersCount >= r.fulfillment.minLateShare;
    case LEAK_TYPES.HIGH_RISK_FULFILLED:
      return windowed() && int(e.highRiskFulfilledCount, 1) && money(e.highRiskFulfilledValue, e.currency);
    case LEAK_TYPES.PRODUCT_REFUNDS:
      return windowed() && int(e.productsFlaggedCount, 1) && int(e.topProductRefundedUnits, r.productRefunds.minRefundedUnits) &&
        int(e.topProductSoldUnits, 1) && e.topProductRefundedUnits / e.topProductSoldUnits >= r.productRefunds.minRate &&
        money(e.flaggedRefundAmount, e.currency);
    case LEAK_TYPES.DEMAND_STOCKOUTS:
      return windowed() && int(e.variantsWithSalesCount, 1) && int(e.unitsSold, r.stockDemand.minUnits) && money(e.salesValue, e.currency);
    case LEAK_TYPES.THEME_CHANGE_DROP:
      return validDate(e.themeChangedAt) && int(e.afterDays, r.theme.minAfterDays) &&
        int(e.beforeSessions, r.theme.minSessions) && int(e.afterSessions, r.theme.minSessions) &&
        int(e.beforeCompleted) && int(e.afterCompleted) && finite(e.zScore) && e.zScore >= r.theme.minZ;
    default:
      return false;
  }
}

const LIMITATIONS = {
  [LEAK_TYPES.CHECKOUT_RECOVERY_GAP]: ['An abandoned checkout counts as converted when it was completed, an order carries its checkout token or id, or the same customer ordered within 14 days. Revluma cannot see whether reminder emails are sent or opened.',
    'The money figure is the recorded cart value of these checkouts: an upper bound of what was left in carts, not an amount that would have been paid.'],
  [LEAK_TYPES.PAYMENT_DECLINES]: ['Card declines are often legitimate decisions by the card issuer.',
    'Shoppers who gave up after a decline leave no order, so recorded attempts understate declines.'],
  [LEAK_TYPES.DISCOUNT_DEPENDENCE]: ['The money figure is the recorded discount given on these orders, not an estimate of sales that would have happened at full price.',
    'Codes used once are grouped and never named, so per-customer codes are not exposed.'],
  [LEAK_TYPES.DISCOUNT_CODE_SPIKE]: ['A planned promotion also produces a spike; the comparison only shows that use rose sharply against the code\'s own recent weeks.'],
  [LEAK_TYPES.POLICY_CATALOGUE_MISMATCH]: ['Digital items are identified by Shopify\'s "requires shipping" setting; the policy is checked for digital, e-book, download or electronic wording only.'],
  [LEAK_TYPES.POLICIES_MISSING]: ['Only policies set in Shopify Admin (Settings > Policies) are read; a policy published as a normal page is not seen.'],
  [LEAK_TYPES.TRAFFIC_TO_UNAVAILABLE]: ['Product status is the current synchronized status, so a product archived after the window is counted against the whole window.',
    'Landing sessions come from Shopify session analytics (human sessions only).'],
  [LEAK_TYPES.BROKEN_LINKS]: ['Only URL redirects and links inside store pages and blog articles are checked; theme menus and links from other websites are not.'],
  [LEAK_TYPES.LATE_FULFILLMENT]: ['The promise is read from the shipping policy text; business days exclude weekends but not public holidays.',
    'Fulfilment time runs from order placement to the last recorded fulfilment; carrier transit time is not included.'],
  [LEAK_TYPES.HIGH_RISK_FULFILLED]: ['Shopify\'s risk assessment is a recommendation; a high-risk order can be legitimate. Disputes and chargebacks are not synchronized yet.'],
  [LEAK_TYPES.PRODUCT_REFUNDS]: ['Refund lines are matched to products through the order line item; refunds without line items (order-level adjustments) are left out of the product counts.'],
  [LEAK_TYPES.DEMAND_STOCKOUTS]: ['The money figure is what these variants sold over the last 60 days, a measure of their recent pace, not a forecast or a loss estimate.',
    'The current stock snapshot does not show how long each variant has been out of stock.'],
  [LEAK_TYPES.THEME_CHANGE_DROP]: ['The comparison is with the 14 days before the theme was last edited or published; seasonality, promotions and traffic mix are not removed.',
    'The timing coincides with the theme change; it does not establish that the change explains the drop.'],
};

const RECOMMENDATIONS = {
  [LEAK_TYPES.CHECKOUT_RECOVERY_GAP]: ['Open Shopify Admin (Marketing > Automations) and confirm the abandoned checkout email is switched on, sends within a few hours and links back to the checkout. Send yourself a test by abandoning a checkout.',
    'Shoppers who entered their contact details and left almost never came back to buy within 14 days.',
    'Check the share of abandoned checkouts with a known customer that become orders within 14 days over the next 90 days.'],
  [LEAK_TYPES.PAYMENT_DECLINES]: ['Open the listed payment gateway\'s dashboard and review the decline codes, 3-D Secure and fraud rules; confirm express wallets (Shop Pay, Apple Pay, Google Pay) are switched on.',
    'A meaningful share of recorded card payment attempts failed.',
    'Compare the failed share of payment attempts over the next 60 days.'],
  [LEAK_TYPES.DISCOUNT_DEPENDENCE]: ['Review which discounts are always on (automatic discounts, codes shared on coupon sites) in Shopify Admin (Discounts) and test a period with fewer or smaller discounts on a part of the catalogue.',
    'Most recent orders carried a discount, so full-price sales are rare.',
    'Compare the share of discounted orders and the discount given over the next 60 days.'],
  [LEAK_TYPES.DISCOUNT_CODE_SPIKE]: ['Check whether the listed code was planned for this week. If not, search for it on coupon sites, then set a usage limit, an end date or replace it in Shopify Admin (Discounts).',
    'One discount code was used far more this week than in its recent weeks.',
    'Compare weekly uses of the code over the next weeks.'],
  [LEAK_TYPES.POLICY_CATALOGUE_MISMATCH]: ['Edit the refund policy in Shopify Admin (Settings > Policies) to say how refunds work for digital items (downloads, e-books), for example whether they are refundable once accessed.',
    'Much of the catalogue is digital, but the refund policy only describes physical goods.',
    'Confirm the refund policy mentions digital items after the next policy sync.'],
  [LEAK_TYPES.POLICIES_MISSING]: ['Add the listed policies in Shopify Admin (Settings > Policies); Shopify offers templates you can adapt.',
    'Shoppers and payment providers expect refund, privacy, terms and shipping policies to be published.',
    'Confirm the listed policies are present after the next policy sync.'],
  [LEAK_TYPES.TRAFFIC_TO_UNAVAILABLE]: ['For each listed product page, either republish the product or add a URL redirect (Shopify Admin > Online Store > Navigation > URL Redirects) to the closest product or collection that is for sale.',
    'Visitors keep arriving on product pages that are not for sale and have no redirect, so they reach a dead end.',
    'Count landing sessions on product pages that are not for sale over the next 28 days.'],
  [LEAK_TYPES.BROKEN_LINKS]: ['In Shopify Admin (Online Store > Navigation > URL Redirects), point the listed redirects at products that are for sale, remove loops, and update store pages or articles that link to removed products.',
    'Redirects and store content send visitors to product pages that are not for sale.',
    'Confirm no redirect or content link ends on a product that is not for sale after the next content sync.'],
  [LEAK_TYPES.LATE_FULFILLMENT]: ['Compare your fulfilment times with the promise in your shipping policy: either speed up dispatch (stock, supplier or print partner lead times) or update the policy to a promise you can keep.',
    'Many recent orders shipped later than the shipping policy tells shoppers.',
    'Compare the share of orders fulfilled later than the policy promise over the next 60 days.'],
  [LEAK_TYPES.HIGH_RISK_FULFILLED]: ['Review the listed orders in Shopify Admin (Orders > Fraud analysis) and add a rule to hold high-risk orders for review before fulfilment.',
    'Orders that Shopify assessed as high risk were fulfilled, which exposes the store to chargebacks.',
    'Confirm no high-risk order is fulfilled without review over the next 60 days.'],
  [LEAK_TYPES.PRODUCT_REFUNDS]: ['Read the refund notes and customer messages for the listed product and check its description, images, format and quality against what buyers received.',
    'One product is refunded far more often than it should be for a healthy listing.',
    'Compare the product\'s refund rate over the next 90 days.'],
  [LEAK_TYPES.DEMAND_STOCKOUTS]: ['Restock the listed variants first, allow overselling if you can fulfil later, or offer a back-in-stock signup.',
    'Variants that were selling recently are now out of stock.',
    'Confirm these variants are back in stock after the next inventory sync.'],
  [LEAK_TYPES.THEME_CHANGE_DROP]: ['Review what changed in the live theme on the listed date (Online Store > Themes > theme history) and place a test order on mobile and desktop.',
    'The share of sessions that become orders fell after the live theme was edited or published.',
    'Compare the session-to-order rate over the next 14 days with the 14 days before the change.'],
};

function leakObservations(finding, { count, money: moneyObs, statusObs }) {
  if (waveB.WAVE_B_TYPE_SET.has(finding.type)) return waveB.waveBObservations(finding, { count, money: moneyObs, statusObs });
  const e = finding.evidence || {};
  const items = [];
  const pctObs = (value, label, period = 'current') => ({ label, value: finite(value) ? value : null, unit: 'percent', currency: null, period, availability: finite(value) ? 'available' : 'unknown' });
  switch (finding.type) {
    case LEAK_TYPES.CHECKOUT_RECOVERY_GAP:
      items.push(count(e.knownCustomerCheckoutsCount, 'Abandoned checkouts with a known customer'), count(e.convertedCheckoutsCount, 'Checkouts that became an order'),
        moneyObs(e.unconvertedContactableValue, 'Cart value of checkouts without an order (upper bound)', 'current'));
      break;
    case LEAK_TYPES.PAYMENT_DECLINES:
      items.push(count(e.failedAttemptsCount, 'Failed payment attempts'), count(e.paymentAttemptsCount, 'Payment attempts'), pctObs(e.failureSharePct, 'Failed share'));
      if (e.topErrorCode) items.push(statusObs(e.topErrorCode, 'Most frequent decline code'));
      if (e.topGateway) items.push(statusObs(e.topGateway, 'Gateway with most failures'));
      break;
    case LEAK_TYPES.DISCOUNT_DEPENDENCE:
      items.push(count(e.discountedOrdersCount, 'Orders with a discount'), count(e.ordersCount, 'Orders'), moneyObs(e.discountTotal, 'Discount given', 'current'),
        pctObs(e.averageDiscountDepthPct, 'Average discount depth'));
      if (e.topCode) items.push(statusObs(e.topCode, 'Most used code'));
      break;
    case LEAK_TYPES.DISCOUNT_CODE_SPIKE:
      items.push(statusObs(e.spikeCode, 'Code'), count(e.spikeCodeUses, 'Uses in the last 7 days'), count(e.spikeCodePriorWeeklyAverage, 'Average weekly uses before', 'comparison'),
        moneyObs(e.spikeCodeDiscount, 'Discount given with the code (7 days)', 'current'));
      break;
    case LEAK_TYPES.POLICY_CATALOGUE_MISMATCH:
      items.push(count(e.digitalVariantsCount, 'Active variants that need no shipping'), count(e.activeVariantsWithShippingFlag, 'Active variants'),
        statusObs(e.policyMentionsDigital ? 'yes' : 'no', 'Refund policy mentions digital items'));
      break;
    case LEAK_TYPES.POLICIES_MISSING:
      items.push(statusObs(e.missingPolicies, 'Missing policies'), count(e.missingPoliciesCount, 'Missing policies count'));
      break;
    case LEAK_TYPES.TRAFFIC_TO_UNAVAILABLE:
      items.push(count(e.unavailableSessions, 'Landing sessions on pages not for sale'), count(e.unavailableHandlesCount, 'Product pages not for sale'));
      if (e.topHandle) items.push(statusObs(`/products/${e.topHandle}`, 'Most visited page not for sale'));
      break;
    case LEAK_TYPES.BROKEN_LINKS:
      items.push(count(e.redirectsToUnavailableCount, 'Redirects ending on a product not for sale', 'observation'), count(e.redirectLoopsCount, 'Redirect loops', 'observation'),
        count(e.contentLinksToUnavailableCount, 'Content links to products not for sale', 'observation'), count(e.redirectChainsCount, 'Redirects needing more than one hop', 'observation'));
      break;
    case LEAK_TYPES.LATE_FULFILLMENT:
      items.push(count(e.promisedBusinessDays, 'Promised processing time (business days)', 'observation'), count(e.lateOrdersCount, 'Orders fulfilled later than promised'),
        count(e.fulfilledOrdersCount, 'Fulfilled orders'), count(e.medianFulfillmentBusinessDays, 'Median fulfilment time (business days)'));
      break;
    case LEAK_TYPES.HIGH_RISK_FULFILLED:
      items.push(count(e.highRiskFulfilledCount, 'High-risk orders fulfilled'), moneyObs(e.highRiskFulfilledValue, 'Value of those orders', 'current'));
      break;
    case LEAK_TYPES.PRODUCT_REFUNDS:
      if (e.topProductName) items.push(statusObs(e.topProductName, 'Product with most refunds'));
      items.push(count(e.topProductRefundedUnits, 'Units refunded'), count(e.topProductSoldUnits, 'Units sold'), moneyObs(e.flaggedRefundAmount, 'Refunded amount', 'current'));
      break;
    case LEAK_TYPES.DEMAND_STOCKOUTS:
      items.push(count(e.variantsWithSalesCount, 'Out-of-stock variants that sold recently', 'observation'), count(e.unitsSold, 'Units they sold (60 days)'),
        moneyObs(e.salesValue, 'What they sold (60 days)', 'current'));
      break;
    case LEAK_TYPES.THEME_CHANGE_DROP:
      items.push(statusObs(e.themeChangedAt, 'Live theme changed'), pctObs(e.beforeRatePct, 'Session-to-order rate before', 'comparison'), pctObs(e.afterRatePct, 'Session-to-order rate after'),
        count(e.afterSessions, 'Sessions after the change'));
      break;
    default: break;
  }
  return items;
}

function leakLimitations(finding) {
  return [...(LIMITATIONS[finding.type] || [])];
}

Object.assign(SOURCES, waveB.SOURCES);
Object.assign(CATEGORY, waveB.CATEGORY);
Object.assign(URGENCY, waveB.URGENCY);
Object.assign(RESOURCE, waveB.RESOURCE);
Object.assign(SYNC_DOMAIN, waveB.SYNC_DOMAIN);
Object.assign(LIMITATIONS, waveB.LIMITATIONS);
Object.assign(RECOMMENDATIONS, waveB.RECOMMENDATIONS);

module.exports = {
  LEAK_TYPES,
  WAVE_B_TYPES: waveB.WAVE_B_TYPES,
  WAVE_A_FINDING_TYPES,
  WAVE_B_FINDING_TYPES: waveB.WAVE_B_FINDING_TYPES,
  LEAK_FINDING_TYPES,
  LEAK_TYPE_SET,
  LEAK_STATISTICAL_TYPES,
  UNASSESSABLE_TYPES,
  RULES,
  WAVE_B_RULES: waveB.RULES,
  DIGITAL_POLICY_WORDS,
  SOURCES: Object.freeze(SOURCES),
  CATEGORY: Object.freeze(CATEGORY),
  URGENCY: Object.freeze(URGENCY),
  RESOURCE: Object.freeze(RESOURCE),
  SYNC_DOMAIN: Object.freeze(SYNC_DOMAIN),
  EVIDENCE_KEYS,
  LIMITATIONS: Object.freeze(LIMITATIONS),
  RECOMMENDATIONS: Object.freeze(RECOMMENDATIONS),
  certifiedLeakFinding,
  leakObservations,
  leakLimitations,
};
