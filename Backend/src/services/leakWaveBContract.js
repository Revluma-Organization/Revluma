'use strict';

// Contract for the revenue-leak program detector wave B (Phase 4): traffic,
// content, product and retention. Certification, bounded evidence keys,
// observations, limitations and recommendations. Dependency-free; merged into
// leakDetectorContract.js so every consumer of the leak contract (merchant
// context, priority projection, repository, replay) sees wave B too.

const WAVE_B_TYPES = Object.freeze({
  NON_BUYING_TRAFFIC: 'non_buying_traffic',
  TRAFFIC_DECLINE: 'traffic_decline',
  DEAD_END_SOURCE: 'dead_end_traffic_source',
  DEVICE_GAP: 'device_conversion_gap',
  CART_TO_CHECKOUT: 'cart_to_checkout_drop',
  STORE_CONVERSION_LOW: 'store_conversion_low',
  CONTENT_GAP: 'content_to_commerce_gap',
  PRODUCT_CONTENT_GAP: 'product_page_content_gap',
  PRICE_ANOMALY: 'price_anomaly',
  ONE_AND_DONE: 'one_and_done_rate',
  LAPSING_BUYERS: 'repeat_buyers_lapsing',
  COHORT_DECLINE: 'cohort_repeat_decline',
});
const WAVE_B_FINDING_TYPES = Object.freeze(Object.values(WAVE_B_TYPES));
const WAVE_B_TYPE_SET = new Set(WAVE_B_FINDING_TYPES);

// Statistical wave B detectors: each finding carries a 95% interval and is
// emitted only above its minimum sample (exit gate 4.1).
const WAVE_B_STATISTICAL_TYPES = Object.freeze([
  WAVE_B_TYPES.TRAFFIC_DECLINE, WAVE_B_TYPES.DEAD_END_SOURCE, WAVE_B_TYPES.DEVICE_GAP,
  WAVE_B_TYPES.CART_TO_CHECKOUT, WAVE_B_TYPES.STORE_CONVERSION_LOW,
  WAVE_B_TYPES.ONE_AND_DONE, WAVE_B_TYPES.COHORT_DECLINE,
]);
const WAVE_B_STATISTICAL_SET = new Set(WAVE_B_STATISTICAL_TYPES);

// Plan rows that need product-level views and cart adds, which ShopifyQL does
// not provide (Phase 1: `products` dataset rejected). product_view_to_cart_gap
// waited here until Phase 5 and is now a funnel type fed by the Web Pixel
// (funnelFindingContract, pixelCheckoutDetectors). Nothing is left waiting.
const WAVE_B_PIXEL_TYPES = Object.freeze({});

// Thresholds. The ground-truth probes (leakProgram/groundTruthProbes.js) use
// the same numbers; leakWaveBDetectors.test.js pins them.
const RULES = Object.freeze({
  window: { days: 28, minDaysCovered: 21 },
  nonBuying: { minSessions: 300, minShare: 0.1 },
  decline: { maxRatio: 0.75, minPreviousSessions: 1000, minDays: 21 },
  deadEnd: { minSessions: 500, minRestCarts: 20, maxRelativeRate: 0.25, minZ: 2.58, maxFindings: 3 },
  device: { minMobileSessions: 500, minDesktopCarts: 20, maxRelativeRate: 0.5, minZ: 2.58 },
  cartToCheckout: { minCarts: 50, reviewLine: 0.3 },
  storeConversion: { minSessions: 1000, reviewLine: 0.005 },
  content: { minSessions: 300, maxCartRate: 0.005, minArticleSessions: 10 },
  productContent: { minChars: 80, minProducts: 20, minShare: 0.2 },
  price: { outlierRatio: 10, minTypeVariants: 10 },
  oneAndDone: { matureDays: 90, cohortDays: 365, minBuyers: 50, reviewLine: 0.85 },
  lapsing: { minGapDays: 90, gapMultiple: 2, maxDays: 365, minLapsing: 10, minShare: 0.2 },
  cohort: { repeatDays: 90, cohortDays: 90, priorCohorts: 2, minBuyers: 50, minZ: 2.58, minRelativeDrop: 0.2 },
});

const T = WAVE_B_TYPES;

const SOURCES = {
  [T.NON_BUYING_TRAFFIC]: ['shopifyql_sessions'],
  [T.TRAFFIC_DECLINE]: ['shopifyql_sessions'],
  [T.DEAD_END_SOURCE]: ['shopifyql_sessions'],
  [T.DEVICE_GAP]: ['shopifyql_sessions'],
  [T.CART_TO_CHECKOUT]: ['shopifyql_sessions'],
  [T.STORE_CONVERSION_LOW]: ['shopifyql_sessions'],
  [T.CONTENT_GAP]: ['shopifyql_sessions'],
  [T.PRODUCT_CONTENT_GAP]: ['products'],
  [T.PRICE_ANOMALY]: ['product_variants'],
  [T.ONE_AND_DONE]: ['orders'],
  [T.LAPSING_BUYERS]: ['orders'],
  [T.COHORT_DECLINE]: ['orders'],
};

const CATEGORY = {
  [T.NON_BUYING_TRAFFIC]: 'conversion_purchasing',
  [T.TRAFFIC_DECLINE]: 'sales_revenue',
  [T.DEAD_END_SOURCE]: 'conversion_purchasing',
  [T.DEVICE_GAP]: 'conversion_purchasing',
  [T.CART_TO_CHECKOUT]: 'conversion_purchasing',
  [T.STORE_CONVERSION_LOW]: 'conversion_purchasing',
  [T.CONTENT_GAP]: 'storefront_readiness',
  [T.PRODUCT_CONTENT_GAP]: 'product_inventory',
  [T.PRICE_ANOMALY]: 'product_inventory',
  [T.ONE_AND_DONE]: 'customer_fulfillment',
  [T.LAPSING_BUYERS]: 'customer_fulfillment',
  [T.COHORT_DECLINE]: 'customer_fulfillment',
};

// Placed after the wave A urgency ranks (23-35).
const URGENCY = {
  [T.PRICE_ANOMALY]: 36,
  [T.TRAFFIC_DECLINE]: 37,
  [T.CART_TO_CHECKOUT]: 38,
  [T.DEVICE_GAP]: 39,
  [T.DEAD_END_SOURCE]: 40,
  [T.STORE_CONVERSION_LOW]: 41,
  [T.COHORT_DECLINE]: 42,
  [T.LAPSING_BUYERS]: 43,
  [T.PRODUCT_CONTENT_GAP]: 44,
  [T.CONTENT_GAP]: 45,
  [T.ONE_AND_DONE]: 46,
  [T.NON_BUYING_TRAFFIC]: 47,
};

const RESOURCE = {
  [T.NON_BUYING_TRAFFIC]: 'analytics.reports',
  [T.TRAFFIC_DECLINE]: 'analytics.reports',
  [T.DEAD_END_SOURCE]: 'analytics.reports',
  [T.DEVICE_GAP]: 'analytics.reports',
  [T.CART_TO_CHECKOUT]: 'analytics.reports',
  [T.STORE_CONVERSION_LOW]: 'analytics.reports',
  [T.CONTENT_GAP]: 'content.blogs',
  [T.PRODUCT_CONTENT_GAP]: 'products',
  [T.PRICE_ANOMALY]: 'products',
  [T.ONE_AND_DONE]: 'orders',
  [T.LAPSING_BUYERS]: 'orders',
  [T.COHORT_DECLINE]: 'orders',
};
const SYNC_DOMAIN = {
  [T.NON_BUYING_TRAFFIC]: 'analytics.reports',
  [T.TRAFFIC_DECLINE]: 'analytics.reports',
  [T.DEAD_END_SOURCE]: 'analytics.reports',
  [T.DEVICE_GAP]: 'analytics.reports',
  [T.CART_TO_CHECKOUT]: 'analytics.reports',
  [T.STORE_CONVERSION_LOW]: 'analytics.reports',
  [T.CONTENT_GAP]: 'content.blogs',
  [T.PRODUCT_CONTENT_GAP]: 'products',
  [T.PRICE_ANOMALY]: 'variants',
  [T.ONE_AND_DONE]: 'orders',
  [T.LAPSING_BUYERS]: 'orders',
  [T.COHORT_DECLINE]: 'orders',
};

const EVIDENCE_KEYS = Object.freeze([
  'daysCovered', 'sessionBasis', 'significant', 'reviewLinePct', 'rateLowPct', 'rateHighPct',
  // non-buying traffic
  'totalSessions', 'nonBuyingSessions', 'nonBuyingSharePct', 'nonBuyingSegmentsCount', 'nonBuyingSegments',
  'topSegment', 'topSegmentSessions', 'topSegmentBounceRatePct', 'botSuspected', 'qualifiedSessions',
  // traffic decline
  'currentSessions', 'previousSessions', 'currentDays', 'previousDays', 'currentDailySessions', 'previousDailySessions',
  'dailyChangePct', 'declineLowPct', 'declineHighPct', 'rawCurrentSessions', 'rawPreviousSessions',
  'currentCartSessions', 'previousCartSessions', 'topDecliningSource', 'topDecliningSourceCurrent',
  'topDecliningSourcePrevious', 'topDecliningSourceSharePct',
  // dead-end source / device gap
  'segmentCartSessions', 'segmentOrders', 'restSessions', 'restCartSessions', 'segmentCartRatePct', 'restCartRatePct',
  'rateGapLowPct', 'rateGapHighPct', 'mobileCartSessions', 'mobileOrders', 'desktopCartSessions', 'desktopOrders',
  'mobileCartRatePct', 'desktopCartRatePct',
  // stage below review line
  'cartSessions', 'checkoutSessions', 'cartToCheckoutRatePct', 'previousRatePct', 'previousDenominator', 'previousSuccesses',
  'completedSessions', 'conversionRatePct', 'rawSessions',
  // content
  'contentSessions', 'contentCartSessions', 'contentOrders', 'contentPathsCount', 'contentSharePct',
  'articlesWithTrafficCount', 'articlesWithoutProductLinkCount', 'sessionsWithoutProductLink',
  'topArticlePath', 'topArticleSessions', 'topArticleLinksProduct',
  // product page content
  'activeProductsCount', 'thinDescriptionCount', 'emptyDescriptionCount', 'noMediaCount', 'mediaKnown', 'thinSharePct',
  'thinPageLandingSessions', 'productLandingSessions', 'topThinProduct', 'topThinProductSessions', 'minDescriptionChars',
  // price
  'variantsCheckedCount', 'compareAtBelowPriceCount', 'compareAtBelowPriceProductsCount', 'priceOutliersCount',
  'topAnomalyProduct', 'topAnomalyVariant', 'topAnomalyPrice', 'topAnomalyCompareAt', 'topAnomalyKind', 'outlierRatio',
  // retention
  'maturedBuyersCount', 'oneOrderBuyersCount', 'oneAndDoneRatePct', 'matureDays', 'cohortStart', 'cohortEnd',
  'repeatBuyersCount', 'lapsingBuyersCount', 'lapsingSharePct', 'lapsingRecordedSpend', 'medianGapDays', 'longestLapseDays',
  'latestCohortStart', 'latestCohortEnd', 'latestCohortBuyers', 'latestCohortRepeaters', 'priorCohortStart',
  'priorCohortBuyers', 'priorCohortRepeaters', 'latestRepeatRatePct', 'priorRepeatRatePct', 'repeatWindowDays',
]);

const validDate = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const int = (value, min = 0) => Number.isInteger(value) && value >= min;
const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const currencyOk = (value) => typeof value === 'string' && /^[A-Z]{3}$/.test(value);
const money = (value, currency) => value === undefined || value === null || (finite(value) && value >= 0 && currencyOk(currency));

/** Fail-closed certification for persisted wave-B findings (caller checked the common fields). */
function certifyWaveB(finding) {
  const e = finding.evidence;
  const windowed = () => validDate(e.currentStart) && validDate(e.currentEnd) && int(e.windowDays, 1);
  const r = RULES;
  switch (finding.type) {
    case T.NON_BUYING_TRAFFIC:
      return windowed() && int(e.daysCovered, r.window.minDaysCovered) && int(e.totalSessions, 1) &&
        int(e.nonBuyingSessions, r.nonBuying.minSessions) && e.nonBuyingSessions / e.totalSessions >= r.nonBuying.minShare &&
        int(e.nonBuyingSegmentsCount, 1);
    case T.TRAFFIC_DECLINE:
      return windowed() && validDate(e.previousStart) && validDate(e.previousEnd) && int(e.currentDays, r.decline.minDays) &&
        int(e.previousDays, r.decline.minDays) && int(e.previousSessions, r.decline.minPreviousSessions) && int(e.currentSessions) &&
        (e.currentSessions / e.currentDays) <= r.decline.maxRatio * (e.previousSessions / e.previousDays) && typeof e.significant === 'boolean';
    case T.DEAD_END_SOURCE:
      return windowed() && typeof e.dimension === 'string' && typeof e.dimensionValue === 'string' &&
        int(e.segmentSessions, r.deadEnd.minSessions) && int(e.segmentCartSessions) && int(e.restSessions, 1) &&
        int(e.restCartSessions, r.deadEnd.minRestCarts) &&
        e.segmentCartSessions / e.segmentSessions < r.deadEnd.maxRelativeRate * (e.restCartSessions / e.restSessions) &&
        finite(e.zScore) && e.zScore >= r.deadEnd.minZ;
    case T.DEVICE_GAP:
      return windowed() && int(e.mobileSessions, r.device.minMobileSessions) && int(e.mobileCartSessions) && int(e.desktopSessions, 1) &&
        int(e.desktopCartSessions, r.device.minDesktopCarts) &&
        e.mobileCartSessions / e.mobileSessions < r.device.maxRelativeRate * (e.desktopCartSessions / e.desktopSessions) &&
        finite(e.zScore) && e.zScore >= r.device.minZ;
    case T.CART_TO_CHECKOUT:
      return windowed() && int(e.daysCovered, r.window.minDaysCovered) && int(e.cartSessions, r.cartToCheckout.minCarts) &&
        int(e.checkoutSessions) && e.checkoutSessions / e.cartSessions < r.cartToCheckout.reviewLine && typeof e.significant === 'boolean';
    case T.STORE_CONVERSION_LOW:
      return windowed() && int(e.daysCovered, r.window.minDaysCovered) && int(e.qualifiedSessions, r.storeConversion.minSessions) &&
        int(e.completedSessions) && e.completedSessions / e.qualifiedSessions < r.storeConversion.reviewLine && typeof e.significant === 'boolean';
    case T.CONTENT_GAP:
      return windowed() && int(e.daysCovered, r.window.minDaysCovered) && int(e.contentSessions, r.content.minSessions) &&
        int(e.contentCartSessions) && e.contentCartSessions / e.contentSessions < r.content.maxCartRate && int(e.contentPathsCount, 1);
    case T.PRODUCT_CONTENT_GAP:
      return int(e.activeProductsCount, r.productContent.minProducts) && int(e.thinDescriptionCount) && int(e.noMediaCount) &&
        ((e.thinDescriptionCount >= r.productContent.minProducts && e.thinDescriptionCount / e.activeProductsCount >= r.productContent.minShare) ||
          (e.noMediaCount >= r.productContent.minProducts && e.noMediaCount / e.activeProductsCount >= r.productContent.minShare));
    case T.PRICE_ANOMALY:
      return int(e.variantsCheckedCount, 1) && int(e.compareAtBelowPriceCount) && int(e.priceOutliersCount) &&
        e.compareAtBelowPriceCount + e.priceOutliersCount >= 1;
    case T.ONE_AND_DONE:
      return validDate(e.cohortStart) && validDate(e.cohortEnd) && int(e.maturedBuyersCount, r.oneAndDone.minBuyers) &&
        int(e.oneOrderBuyersCount) && e.oneOrderBuyersCount / e.maturedBuyersCount >= r.oneAndDone.reviewLine && typeof e.significant === 'boolean';
    case T.LAPSING_BUYERS:
      return int(e.repeatBuyersCount, 1) && int(e.lapsingBuyersCount, r.lapsing.minLapsing) &&
        e.lapsingBuyersCount / e.repeatBuyersCount >= r.lapsing.minShare && money(e.lapsingRecordedSpend, e.currency);
    case T.COHORT_DECLINE:
      return validDate(e.latestCohortStart) && validDate(e.latestCohortEnd) && int(e.latestCohortBuyers, r.cohort.minBuyers) &&
        int(e.priorCohortBuyers, r.cohort.minBuyers) && int(e.latestCohortRepeaters) && int(e.priorCohortRepeaters) &&
        finite(e.zScore) && e.zScore >= r.cohort.minZ;
    default:
      return false;
  }
}

const LIMITATIONS = {
  [T.NON_BUYING_TRAFFIC]: ['A country counts as non-buying when it added nothing to a cart in every week it appeared over 8 weeks, although its volume would have produced carts at the rest of the store\'s rate. It may be bot traffic or visitors the store cannot serve.',
    'Revluma has no ad spend data, so the share of spend reaching this traffic is not measured.'],
  [T.TRAFFIC_DECLINE]: ['Sessions are averaged per reported day, so a shorter window does not read as a drop. Non-buying countries are left out of both windows when they are known.',
    'Seasonality and campaigns are not removed; the comparison is with the store\'s own previous 28 days only.'],
  [T.DEAD_END_SOURCE]: ['Shopify reports sessions by one dimension at a time, so traffic from non-buying countries cannot be separated from this source and may be part of it.',
    'A source can be valuable for awareness even when it rarely adds to cart; the comparison only shows how it behaves against the rest of the store.'],
  [T.DEVICE_GAP]: ['Shopify reports sessions by one dimension at a time, so traffic from non-buying countries cannot be separated from the device split.',
    'The gap shows where buying breaks on phones, not why; page speed is not measured directly.'],
  [T.CART_TO_CHECKOUT]: ['The 30% line is a review threshold, not an industry benchmark. Shopify counts sessions, so a shopper who returns later to check out counts as a new session.'],
  [T.STORE_CONVERSION_LOW]: ['The 0.5% line is a review threshold, not an industry benchmark. Sessions from countries classified as non-buying are left out when they are known.'],
  [T.CONTENT_GAP]: ['Landing sessions count where a visit started, not every page it saw. Product links are read from the full article body at sync time; links added by the theme are not seen.'],
  [T.PRODUCT_CONTENT_GAP]: ['The description is measured as plain text after removing formatting; images, metafields and app blocks shown by the theme are not counted as description.',
    'Product-level views and add-to-cart rates are not available from Shopify session analytics; they arrive with the Web Pixel.'],
  [T.PRICE_ANOMALY]: ['A compare-at price below the price is never a valid sale price; whether the price or the compare-at price is the mistake needs a person to decide.',
    'Price outliers are flagged only at 10 times above or below the median of the same product type; gift cards are left out.'],
  [T.ONE_AND_DONE]: ['Buyers are matched by the customer on the order; guest orders without a customer are left out. Only first orders 90 days to 12 months ago are counted, so every buyer had time to return.'],
  [T.LAPSING_BUYERS]: ['A repeat buyer counts as lapsing when the time since the last order is more than twice the usual gap between their orders and at least 90 days. Orders in other sales channels are not seen.'],
  [T.COHORT_DECLINE]: ['Each cohort is the buyers whose first order fell in that 90-day period; a repeat order is any later order within 90 days of the first. Seasonality is not removed.'],
};

const RECOMMENDATIONS = {
  [T.NON_BUYING_TRAFFIC]: ['Check the listed countries in Shopify Analytics (Sessions by location). If you do not sell there, block or exclude that traffic in ads and bot settings, and read your conversion rate on the remaining sessions.',
    'A large share of sessions comes from countries that never add to cart, which makes the store\'s conversion rate look lower than it is.',
    'Compare the non-buying share of sessions over the next 28 days.'],
  [T.TRAFFIC_DECLINE]: ['Open Shopify Analytics (Sessions by referrer) for the listed source and check what changed there: search rankings, social posts, ads or referral links.',
    'Average daily sessions fell sharply against the store\'s own previous 28 days.',
    'Compare average daily sessions over the next 28 days with the same previous window.'],
  [T.DEAD_END_SOURCE]: ['Open the pages this source sends visitors to and check that each one shows a product, a price and an add-to-cart path. For search traffic, check which pages rank and add product links to them.',
    'Visitors from this source almost never add to cart compared with the rest of the store.',
    'Compare this source\'s add-to-cart rate with the rest of the store over the next 28 days.'],
  [T.DEVICE_GAP]: ['Place a test order on a phone: check the product page layout, the add-to-cart button position, pop-ups that cover the page and which express payment options appear.',
    'Mobile visitors add to cart far less often than desktop visitors.',
    'Compare the mobile and desktop add-to-cart rates over the next 28 days.'],
  [T.CART_TO_CHECKOUT]: ['Add a product to the cart on mobile and desktop and go to checkout: check the cart page or drawer, the shipping estimate, the discount field and the checkout button.',
    'Most cart sessions never reach checkout.',
    'Compare the share of cart sessions that reach checkout over the next 28 days.'],
  [T.STORE_CONVERSION_LOW]: ['Start with the other findings on traffic quality, landing pages and the cart step; they show where sessions stop. Then place a test order end to end.',
    'Very few qualified sessions become orders.',
    'Compare the session-to-order rate on qualified sessions over the next 28 days.'],
  [T.CONTENT_GAP]: ['Add links to the products each article discusses (inline links or a product block) in the most visited articles first, so readers can reach something to buy.',
    'Blog articles draw a large share of visits, but those visits almost never reach a cart.',
    'Compare the add-to-cart rate of sessions that land on articles over the next 28 days.'],
  [T.PRODUCT_CONTENT_GAP]: ['Write a short description (what it is, format, who it is for) for the listed products, starting with those that receive the most landing visits, and add images where missing.',
    'Many active products have no real description, so shoppers have little to decide on.',
    'Confirm the number of active products with under 80 characters of description falls after the next catalogue sync.'],
  [T.PRICE_ANOMALY]: ['Open the listed variants in Shopify Admin (Products) and correct the price or the compare-at price; a compare-at price should be higher than the price or empty.',
    'Some variants have a compare-at price below their price, or a price far outside their product type.',
    'Confirm no active variant has a compare-at price below its price after the next catalogue sync.'],
  [T.ONE_AND_DONE]: ['Set up a post-purchase flow (thank-you email, a related product, a reason to come back) and review what first-time buyers receive after their order.',
    'Almost all buyers from the last year ordered only once.',
    'Compare the share of buyers with a second order over the next cohort.'],
  [T.LAPSING_BUYERS]: ['Reach out to the listed repeat buyers with something relevant to what they bought before, and check whether anything changed for them (stock, price, shipping).',
    'Customers who used to order regularly have not ordered for much longer than usual.',
    'Count repeat buyers past twice their usual gap over the next 90 days.'],
  [T.COHORT_DECLINE]: ['Compare what recent first-time buyers experienced with earlier ones: products bought, delivery times, discounts and follow-up emails.',
    'Recent first-time buyers come back less often than earlier ones did.',
    'Compare the 90-day repeat rate of the next cohort with the earlier cohorts.'],
};

function waveBObservations(finding, { count, money: moneyObs, statusObs }) {
  const e = finding.evidence || {};
  const items = [];
  const pctObs = (value, label, period = 'current') => ({ label, value: finite(value) ? value : null, unit: 'percent', currency: null, period, availability: finite(value) ? 'available' : 'unknown' });
  switch (finding.type) {
    case T.NON_BUYING_TRAFFIC:
      items.push(count(e.nonBuyingSessions, 'Sessions from non-buying countries'), count(e.totalSessions, 'All sessions'), pctObs(e.nonBuyingSharePct, 'Share of sessions'));
      if (e.topSegment) items.push(statusObs(e.topSegment, 'Largest non-buying country'));
      break;
    case T.TRAFFIC_DECLINE:
      items.push(count(e.currentDailySessions, 'Average daily sessions'), count(e.previousDailySessions, 'Average daily sessions before', 'comparison'),
        pctObs(e.dailyChangePct, 'Change'));
      if (e.topDecliningSource) items.push(statusObs(e.topDecliningSource, 'Source with the largest fall'));
      break;
    case T.DEAD_END_SOURCE:
      items.push(statusObs(`${e.dimension === 'referrer_source' ? 'Referrer' : 'Landing page'}: ${e.dimensionValue}`, 'Traffic source'),
        count(e.segmentSessions, 'Sessions'), pctObs(e.segmentCartRatePct, 'Add-to-cart rate'), pctObs(e.restCartRatePct, 'Rest of the store', 'comparison'));
      break;
    case T.DEVICE_GAP:
      items.push(pctObs(e.mobileCartRatePct, 'Mobile add-to-cart rate'), pctObs(e.desktopCartRatePct, 'Desktop add-to-cart rate', 'comparison'),
        count(e.mobileSessions, 'Mobile sessions'));
      break;
    case T.CART_TO_CHECKOUT:
      items.push(count(e.checkoutSessions, 'Cart sessions that reached checkout'), count(e.cartSessions, 'Cart sessions'),
        pctObs(e.cartToCheckoutRatePct, 'Cart-to-checkout rate'), pctObs(e.previousRatePct, 'Previous 28 days', 'comparison'));
      break;
    case T.STORE_CONVERSION_LOW:
      items.push(count(e.completedSessions, 'Sessions that became orders'), count(e.qualifiedSessions, 'Qualified sessions'),
        pctObs(e.conversionRatePct, 'Session-to-order rate'));
      break;
    case T.CONTENT_GAP:
      items.push(count(e.contentSessions, 'Sessions landing on articles'), count(e.contentCartSessions, 'Of those, cart sessions'),
        pctObs(e.contentSharePct, 'Share of all sessions'), count(e.articlesWithoutProductLinkCount, 'Visited articles with no product link', 'observation'));
      break;
    case T.PRODUCT_CONTENT_GAP:
      items.push(count(e.thinDescriptionCount, 'Active products with under 80 characters of description', 'observation'),
        count(e.activeProductsCount, 'Active products', 'observation'), count(e.noMediaCount, 'Active products without images', 'observation'),
        count(e.thinPageLandingSessions, 'Landing sessions on those product pages'));
      break;
    case T.PRICE_ANOMALY:
      items.push(count(e.compareAtBelowPriceCount, 'Variants with a compare-at price below the price', 'observation'),
        count(e.priceOutliersCount, 'Variants priced far outside their product type', 'observation'));
      if (e.topAnomalyProduct) items.push(statusObs(e.topAnomalyProduct, 'Example product'));
      break;
    case T.ONE_AND_DONE:
      items.push(count(e.oneOrderBuyersCount, 'Buyers with one order'), count(e.maturedBuyersCount, 'Buyers whose first order was 90 days to 12 months ago'),
        pctObs(e.oneAndDoneRatePct, 'One-order share'));
      break;
    case T.LAPSING_BUYERS:
      items.push(count(e.lapsingBuyersCount, 'Repeat buyers past their usual gap'), count(e.repeatBuyersCount, 'Repeat buyers'),
        moneyObs(e.lapsingRecordedSpend, 'What they spent before (recorded)', 'comparison'));
      break;
    case T.COHORT_DECLINE:
      items.push(pctObs(e.latestRepeatRatePct, 'Latest cohort 90-day repeat rate'), pctObs(e.priorRepeatRatePct, 'Earlier cohorts', 'comparison'),
        count(e.latestCohortBuyers, 'Buyers in the latest cohort'));
      break;
    default: break;
  }
  return items;
}

module.exports = {
  WAVE_B_TYPES,
  WAVE_B_FINDING_TYPES,
  WAVE_B_TYPE_SET,
  WAVE_B_STATISTICAL_TYPES,
  WAVE_B_STATISTICAL_SET,
  WAVE_B_PIXEL_TYPES,
  RULES,
  SOURCES: Object.freeze(SOURCES),
  CATEGORY: Object.freeze(CATEGORY),
  URGENCY: Object.freeze(URGENCY),
  RESOURCE: Object.freeze(RESOURCE),
  SYNC_DOMAIN: Object.freeze(SYNC_DOMAIN),
  EVIDENCE_KEYS,
  LIMITATIONS: Object.freeze(LIMITATIONS),
  RECOMMENDATIONS: Object.freeze(RECOMMENDATIONS),
  certifyWaveB,
  waveBObservations,
};
