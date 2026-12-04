'use strict';

/**
 * Funnel leak and abandonment-reason detectors. Pure and side-effect free:
 * every input is a pre-computed, store-scoped aggregate (see
 * funnelEvidenceService). Each detector
 *   - needs a minimum sample and a statistically clear gap (95% interval that
 *     excludes zero plus a z threshold) before it emits anything,
 *   - compares the store only with itself (other segments, its own baseline),
 *   - attaches a labelled estimate with its formula when an average order
 *     value is known:
 *       affected count x (comparison rate - affected rate, 95% lower bound) x AOV
 *     The lower bound keeps the figure conservative. It is an estimate, never a
 *     recorded amount, and never a statement of cause.
 */

const { buildFinding } = require('./intelligenceFindingsEngine');
const { compareProportions, rate, round, pct } = require('./funnelStats');

const { FUNNEL_TYPES, FUNNEL_FINDING_TYPES, ESTIMATE_METHOD } = require('./funnelFindingContract');

// Statistical detectors can be switched off by measured precision. Record
// checks (out-of-stock items in open checkouts) are counted but never switched off.
const STATISTICAL_FUNNEL_TYPES = Object.freeze(FUNNEL_FINDING_TYPES.filter((type) => type !== FUNNEL_TYPES.OUT_OF_STOCK_ITEMS));


const RULES = Object.freeze({
  segment: { minSessions: 300, minReferenceConversions: 10, minExpectedConversions: 8, minZ: 3.0, minRelativeGap: 0.25,
    maxPerDimension: 2, maxPerStore: 4, minWeeklySessions: 50, recurringWeeks: 3 },
  stage: { minZ: 2.58, minRelativeDrop: 0.2,
    add_to_cart: { minCurrent: 300, minBaselineSuccess: 30 },
    reach_checkout: { minCurrent: 40, minBaselineSuccess: 20 },
    complete_checkout: { minCurrent: 30, minBaselineSuccess: 15 } },
  mobile: { minSessions: 300, minZ: 3.0, minRelativeGap: 0.2 },
  shipping: { minGroup: 15, minZ: 2.58, minRelativeGap: 0.2 },
  checkoutErrors: { minWithAlert: 15, minWithoutAlert: 15, minZ: 2.58 },
  payment: { minOrders: 20, minFailedOrders: 5, failureShare: 0.08, minPixelSubmitted: 15, minZ: 2.58 },
  outOfStock: { minCheckouts: 3 },
  search: { minSearches: 20, minZeroResult: 5, minShare: 0.1, minVisitors: 15, minZ: 2.58 },
});

const DIMENSION_LABELS = {
  referrer_source: (value) => `Visitors from ${value} referrals`,
  session_device_type: (value) => `${capitalise(value)} visitors`,
  session_device_browser: (value) => `${value} browser visitors`,
  session_device_os: (value) => `${value} visitors`,
  session_country: (value) => `Visitors from ${value}`,
  landing_page_path: (value) => `Visitors landing on ${value}`,
};

const SESSION_PHRASES = {
  referrer_source: (value) => `sessions from ${value} referrals`,
  session_device_type: (value) => `sessions on ${String(value).toLowerCase()} devices`,
  session_device_browser: (value) => `sessions in the ${value} browser`,
  session_device_os: (value) => `sessions on ${value}`,
  session_country: (value) => `sessions from ${value}`,
  landing_page_path: (value) => `sessions that landed on ${value}`,
};

const DIMENSION_GUIDANCE = {
  session_device_type: 'Place a test order on that device type. Check page load, pop-ups covering the page, the add-to-cart button position, and which express payment options appear.',
  session_device_browser: 'Open your product pages, cart and checkout in that browser and complete a test order. Check for layout problems, blocked scripts and missing payment buttons.',
  session_device_os: 'Complete a test order on that operating system. Check that wallet payments (Apple Pay, Google Pay, Shop Pay) appear and that forms accept autofill.',
  referrer_source: 'Compare what this channel promises (ad copy, post, email) with the page visitors land on: price, availability, offer and a clear path to add to cart.',
  session_country: 'Check what visitors from that country see: currency, shipping rates and delivery times, duties, language and available payment methods.',
  landing_page_path: 'Review that landing page: price, stock, images, delivery information and a visible add-to-cart path. Confirm the page still matches the links pointing to it.',
};

function capitalise(value) {
  const text = String(value || '');
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

const fmtInt = (value) => (Number.isFinite(value) ? Math.round(value).toLocaleString('en-US') : '0');
const fmtPct = (value) => `${pct(value, value < 0.1 ? 2 : 1)}%`;

function formatMoney(value, currency) {
  if (!Number.isFinite(value)) return null;
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(value);
  } catch {
    return `${currency} ${Math.round(value).toLocaleString('en-US')}`;
  }
}

/**
 * Conservative estimate. comparison = what the affected group would convert at
 * if it behaved like the comparison group. Returns flat scalar keys so the
 * figure survives every bounded-evidence filter downstream.
 */
function buildEstimate({ affectedCount, affectedUnit, comparison, downstreamRate = 1, aov, windowDays }) {
  if (!comparison || !Number.isFinite(comparison.diff_low) || comparison.diff_low <= 0) return null;
  const ordersLow = affectedCount * comparison.diff_low * downstreamRate;
  const ordersPoint = affectedCount * comparison.diff * downstreamRate;
  // Upper end of the same 95% interval (contract v2 money.high). A gap can
  // never exceed the comparison rate itself.
  const gapHigh = Number.isFinite(comparison.diff_high)
    ? Math.min(Math.max(comparison.diff_high, comparison.diff), comparison.reference_rate)
    : comparison.diff;
  const ordersHigh = affectedCount * Math.max(gapHigh, comparison.diff) * downstreamRate;
  const estimate = {
    estimateLabel: 'estimate',
    estimateMethod: ESTIMATE_METHOD,
    estimateFormula: downstreamRate === 1
      ? `${affectedUnit} x (comparison rate - affected rate, 95% lower bound) x average order value`
      : `${affectedUnit} x (baseline rate - current rate, 95% lower bound) x later-stage rate x AOV`,
    estimateWindowDays: windowDays,
    affectedCount,
    affectedUnit,
    comparisonRate: round(comparison.reference_rate, 5),
    affectedRate: round(comparison.test_rate, 5),
    rateGapLow: round(comparison.diff_low, 5),
    rateGap: round(comparison.diff, 5),
    rateGapHigh: round(Math.max(gapHigh, comparison.diff), 5),
    downstreamRate: round(downstreamRate, 5),
    estimatedOrdersLow: round(ordersLow, 1),
    estimatedOrders: round(ordersPoint, 1),
    estimatedOrdersHigh: round(ordersHigh, 1),
  };
  if (aov && Number.isFinite(aov.value) && aov.value > 0 && typeof aov.currency === 'string') {
    estimate.averageOrderValue = round(aov.value, 2);
    estimate.currency = aov.currency;
    estimate.aovOrdersCount = aov.ordersCount;
    estimate.estimatedValueLow = round(ordersLow * aov.value, 2);
    estimate.estimatedValue = round(ordersPoint * aov.value, 2);
    estimate.estimatedValueHigh = round(ordersHigh * aov.value, 2);
  }
  return estimate;
}

function estimateSentence(estimate, subject) {
  if (!estimate) return '';
  const orders = estimate.estimatedOrdersLow;
  const ordersText = orders >= 1 ? `about ${fmtInt(orders)} ${orders >= 1.5 ? 'orders' : 'order'}` : 'less than one order';
  const value = estimate.currency ? formatMoney(estimate.estimatedValueLow, estimate.currency) : null;
  const aovText = estimate.currency ? ` x your average order value of ${formatMoney(estimate.averageOrderValue, estimate.currency)}` : '';
  return ` Estimate: ${ordersText}${value ? ` (${value})` : ''} over ${estimate.estimateWindowDays} days at the conservative end, calculated as ${subject}${aovText}. This is an estimate, not a recorded amount.`;
}

const windowEvidence = (window) => ({
  currentStart: window.currentStart, currentEnd: window.currentEnd,
  ...(window.previousStart ? { previousStart: window.previousStart, previousEnd: window.previousEnd } : {}),
  windowDays: window.windowDays,
});

function withKey(item, key) {
  if (item) item.dedupe_key = key;
  return item;
}

// ---------------------------------------------------------------------------
// 1. Segment conversion gap (ShopifyQL sessions by dimension)
// ---------------------------------------------------------------------------
function detectSegmentConversionGaps({ scope, total, segments, window, aov, observedAt, source = 'shopifyql_sessions' }) {
  if (!scope?.organizationId || !scope?.storeId || !total || !Array.isArray(segments)) return [];
  const rules = RULES.segment;
  const candidates = [];
  for (const segment of segments) {
    if (!segment || !DIMENSION_LABELS[segment.dimension]) continue;
    if (!segment.value || segment.value === '(not set)' || /^(unknown|other)$/i.test(segment.value)) continue;
    const restSessions = total.sessions - segment.sessions;
    const restCompleted = total.completed - segment.completed;
    if (segment.sessions < rules.minSessions || restSessions < rules.minSessions) continue;
    if (restCompleted < rules.minReferenceConversions || restCompleted > restSessions) continue;
    const comparison = compareProportions(restCompleted, restSessions, segment.completed, segment.sessions);
    if (!comparison) continue;
    if (segment.sessions * comparison.reference_rate < rules.minExpectedConversions) continue;
    if (comparison.z < rules.minZ || comparison.diff_low <= 0 || (comparison.relative_gap ?? 0) < rules.minRelativeGap) continue;

    const weeks = Array.isArray(segment.weekly) ? segment.weekly : [];
    const evaluatedWeeks = weeks.filter((week) => week.sessions >= rules.minWeeklySessions && week.restSessions >= rules.minWeeklySessions);
    const weeksBelow = evaluatedWeeks.filter((week) => (rate(week.completed, week.sessions) ?? 0) < (rate(week.restCompleted, week.restSessions) ?? 0)).length;
    const recurring = evaluatedWeeks.length >= rules.recurringWeeks && weeksBelow >= rules.recurringWeeks;
    candidates.push({ segment, comparison, evaluatedWeeks: evaluatedWeeks.length, weeksBelow, recurring,
      estimate: buildEstimate({ affectedCount: segment.sessions, affectedUnit: 'sessions', comparison, aov, windowDays: window.windowDays }) });
  }
  candidates.sort((a, b) => (b.estimate?.estimatedOrdersLow ?? 0) - (a.estimate?.estimatedOrdersLow ?? 0) || b.comparison.z - a.comparison.z);
  const perDimension = new Map();
  const picked = [];
  for (const candidate of candidates) {
    const used = perDimension.get(candidate.segment.dimension) || 0;
    if (used >= rules.maxPerDimension || picked.length >= rules.maxPerStore) continue;
    perDimension.set(candidate.segment.dimension, used + 1);
    picked.push(candidate);
  }
  return picked.map(({ segment, comparison, evaluatedWeeks, weeksBelow, recurring, estimate }) => {
    const label = DIMENSION_LABELS[segment.dimension](segment.value);
    const gapPct = Math.round((comparison.relative_gap || 0) * 100);
    const orders = estimate?.estimatedOrdersLow ?? 0;
    const severity = recurring && comparison.relative_gap >= 0.4 && orders >= 5 ? 'high' : orders < 2 ? 'low' : 'medium';
    const pattern = evaluatedWeeks
      ? ` The gap appeared in ${weeksBelow} of ${evaluatedWeeks} weeks with enough sessions${recurring ? ', so it is a repeated pattern rather than a one-off' : ''}.`
      : '';
    const description = `Over the last ${window.windowDays} days, ${fmtInt(segment.sessions)} human ${SESSION_PHRASES[segment.dimension](segment.value)} completed checkout at ${fmtPct(comparison.test_rate)}, against ${fmtPct(comparison.reference_rate)} for all other sessions (Shopify session analytics).${pattern}${estimateSentence(estimate, 'affected sessions x (the other sessions\' conversion rate - this group\'s rate, 95% lower bound)')} The difference does not establish why these visitors convert less.`;
    return withKey(buildFinding(FUNNEL_TYPES.SEGMENT_CONVERSION_GAP, { ...scope, segment: `${segment.dimension}:${segment.value}` }, severity,
      `${label} complete checkout ${gapPct}% less often than the rest of your store`,
      description,
      {
        verified: true, complete: true, source, storeId: scope.storeId, observed_at: observedAt,
        ...windowEvidence(window),
        dimension: segment.dimension, dimensionValue: String(segment.value).slice(0, 100),
        segmentSessions: segment.sessions, segmentCompleted: segment.completed,
        referenceSessions: total.sessions - segment.sessions, referenceCompleted: total.completed - segment.completed,
        relativeGapPct: pct(comparison.relative_gap), zScore: round(comparison.z, 2),
        weeksEvaluated: evaluatedWeeks, weeksBelow, recurring,
        ...(estimate || {}),
      },
      { label: 'Review this segment', route: '/dashboard/rev-intell',
        guidance: DIMENSION_GUIDANCE[segment.dimension],
        measurement: 'Compare this segment\'s checkout completion rate with the rest of the store over the next 28 days.' }),
    `${FUNNEL_TYPES.SEGMENT_CONVERSION_GAP}:${scope.storeId}:${segment.dimension}:${String(segment.value).slice(0, 120)}`);
  });
}

// ---------------------------------------------------------------------------
// 2. Funnel stage drop against the store's own baseline
// ---------------------------------------------------------------------------
const STAGES = [
  { key: 'add_to_cart', label: 'Add-to-cart rate', from: 'sessions', to: 'cart', unit: 'sessions',
    verb: 'added a product to the cart' },
  { key: 'reach_checkout', label: 'Cart-to-checkout rate', from: 'cart', to: 'checkout', unit: 'cart sessions',
    verb: 'reached checkout' },
  { key: 'complete_checkout', label: 'Checkout completion rate', from: 'checkout', to: 'completed', unit: 'checkout sessions',
    verb: 'completed an order' },
];

function describeChanges(changes) {
  if (!Array.isArray(changes) || !changes.length) return '';
  const parts = changes.slice(0, 3).map((change) => `${change.label} (${String(change.at).slice(0, 10)})`);
  return ` Store changes recorded in the same period: ${parts.join('; ')}. These coincide in time with the drop; Revluma has not established that any of them explains it.`;
}

function detectStageRateDrops({ scope, current, baseline, window, aov, changes = [], observedAt, source = 'shopifyql_sessions' }) {
  if (!scope?.organizationId || !scope?.storeId || !current || !baseline) return [];
  const rules = RULES.stage;
  const findings = [];
  for (const stage of STAGES) {
    const limits = rules[stage.key];
    const curFrom = current[stage.from]; const curTo = current[stage.to];
    const baseFrom = baseline[stage.from]; const baseTo = baseline[stage.to];
    if (![curFrom, curTo, baseFrom, baseTo].every((value) => Number.isInteger(value) && value >= 0)) continue;
    if (curFrom < limits.minCurrent || baseTo < limits.minBaselineSuccess || curTo > curFrom || baseTo > baseFrom) continue;
    const comparison = compareProportions(baseTo, baseFrom, curTo, curFrom);
    if (!comparison || comparison.z < rules.minZ || comparison.diff_low <= 0 || (comparison.relative_gap ?? 0) < rules.minRelativeDrop) continue;
    const downstream = stage.key === 'add_to_cart' ? rate(baseline.completed, baseline.cart)
      : stage.key === 'reach_checkout' ? rate(baseline.completed, baseline.checkout) : 1;
    if (downstream === null) continue;
    const estimate = buildEstimate({ affectedCount: curFrom, affectedUnit: stage.unit, comparison, downstreamRate: downstream, aov, windowDays: window.windowDays });
    const dropPct = Math.round(comparison.relative_gap * 100);
    const orders = estimate?.estimatedOrdersLow ?? 0;
    const severity = comparison.relative_gap >= 0.35 && orders >= 5 ? 'high' : orders < 1 ? 'low' : 'medium';
    const inWindow = (changes || []).filter((change) => change && change.at >= window.changeSince && change.at < window.currentEnd);
    findings.push(withKey(buildFinding(FUNNEL_TYPES.STAGE_RATE_DROP, { ...scope, segment: stage.key }, severity,
      `${stage.label} fell ${dropPct}% against your store's own baseline`,
      `In the last ${window.windowDays} days, ${fmtPct(comparison.test_rate)} of ${fmtInt(curFrom)} ${stage.unit} ${stage.verb}, against ${fmtPct(comparison.reference_rate)} over the previous ${window.baselineDays} days (Shopify session analytics, human sessions only).${estimateSentence(estimate, `${stage.unit} x (baseline rate - current rate, 95% lower bound) x the share that went on to order`)}${describeChanges(inWindow)} The drop does not establish its cause.`,
      {
        verified: true, complete: true, source, storeId: scope.storeId, observed_at: observedAt,
        ...windowEvidence(window), previousStart: window.baselineStart, previousEnd: window.baselineEnd,
        baselineStart: window.baselineStart, baselineEnd: window.baselineEnd, baselineDays: window.baselineDays,
        stage: stage.key, currentDenominator: curFrom, currentSuccesses: curTo,
        baselineDenominator: baseFrom, baselineSuccesses: baseTo,
        relativeDropPct: pct(comparison.relative_gap), zScore: round(comparison.z, 2),
        coincidingChangesCount: inWindow.length,
        coincidingChanges: inWindow.slice(0, 5).map((change) => ({ kind: change.kind, label: String(change.label).slice(0, 160), at: change.at })),
        ...(estimate || {}),
      },
      { label: 'Walk through this step', route: '/dashboard/rev-intell',
        guidance: stage.key === 'add_to_cart'
          ? 'Open your best-selling product pages as a shopper on mobile and desktop. Check price, stock, variant pickers, delivery information and the add-to-cart button. Review any store change listed in the same period first.'
          : stage.key === 'reach_checkout'
            ? 'Add a product to the cart and go to checkout. Check the cart page, cart drawer, discount field, shipping estimate and checkout button. Review any store change listed in the same period first.'
            : 'Complete a test checkout with a real card and with an express wallet. Check shipping rates, required fields, payment methods and any checkout app. Review any store change listed in the same period first.',
        measurement: `Compare the ${stage.label.toLowerCase()} over the next ${window.windowDays} days with the same baseline.` }),
    `${FUNNEL_TYPES.STAGE_RATE_DROP}:${scope.storeId}:${stage.key}:current`));
  }
  return findings;
}

// ---------------------------------------------------------------------------
// 3. Mobile engagement gap (bounce rate mobile vs desktop)
// ---------------------------------------------------------------------------
function detectMobileEngagementGap({ scope, mobile, desktop, window, aov, observedAt, source = 'shopifyql_sessions' }) {
  if (!scope?.organizationId || !scope?.storeId || !mobile || !desktop) return null;
  const rules = RULES.mobile;
  if (![mobile.sessions, mobile.bounces, desktop.sessions, desktop.bounces].every((value) => Number.isInteger(value) && value >= 0)) return null;
  if (mobile.sessions < rules.minSessions || desktop.sessions < rules.minSessions) return null;
  if (mobile.bounces > mobile.sessions || desktop.bounces > desktop.sessions) return null;
  // Reference = desktop staying rate; test = mobile staying rate.
  const comparison = compareProportions(desktop.sessions - desktop.bounces, desktop.sessions, mobile.sessions - mobile.bounces, mobile.sessions);
  if (!comparison || comparison.z < rules.minZ || comparison.diff_low <= 0) return null;
  const mobileBounce = mobile.bounces / mobile.sessions;
  const desktopBounce = desktop.bounces / desktop.sessions;
  if (desktopBounce <= 0 || (mobileBounce - desktopBounce) / desktopBounce < rules.minRelativeGap) return null;
  const engaged = mobile.sessions - mobile.bounces;
  const engagedRate = rate(mobile.completed, engaged);
  const estimate = engagedRate ? buildEstimate({ affectedCount: mobile.sessions, affectedUnit: 'mobile sessions', comparison, downstreamRate: engagedRate, aov, windowDays: window.windowDays }) : null;
  const duration = Number.isFinite(mobile.avgSeconds) && Number.isFinite(desktop.avgSeconds)
    ? ` Average session length was ${Math.round(mobile.avgSeconds)} seconds on mobile and ${Math.round(desktop.avgSeconds)} seconds on desktop.` : '';
  const orders = estimate?.estimatedOrdersLow ?? 0;
  return withKey(buildFinding(FUNNEL_TYPES.MOBILE_ENGAGEMENT_GAP, { ...scope, segment: 'mobile' }, orders >= 5 ? 'medium' : 'low',
    `Mobile visitors leave after one page more often than desktop visitors`,
    `Over the last ${window.windowDays} days, ${fmtPct(mobileBounce)} of ${fmtInt(mobile.sessions)} mobile sessions ended after a single page, against ${fmtPct(desktopBounce)} on desktop (Shopify session analytics, human sessions only).${duration}${estimateSentence(estimate, 'mobile sessions x (desktop staying rate - mobile staying rate, 95% lower bound) x the conversion rate of mobile sessions that stayed')} Revluma does not measure page speed directly, so slow loading is one thing to check, not a finding.`,
    {
      verified: true, complete: true, source, storeId: scope.storeId, observed_at: observedAt, ...windowEvidence(window),
      mobileSessions: mobile.sessions, mobileBounces: mobile.bounces, desktopSessions: desktop.sessions, desktopBounces: desktop.bounces,
      mobileBounceRatePct: pct(mobileBounce), desktopBounceRatePct: pct(desktopBounce), zScore: round(comparison.z, 2),
      ...(estimate || {}),
    },
    { label: 'Test the mobile landing pages', route: '/dashboard/rev-intell',
      guidance: 'Open your top landing pages on a phone over mobile data. Check load time (Shopify Admin, Online Store > Themes > speed report), pop-ups that cover the page on arrival, text size and whether the first screen shows the product and price.',
      measurement: 'Compare the mobile and desktop single-page session rates over the next 28 days.' }),
  `${FUNNEL_TYPES.MOBILE_ENGAGEMENT_GAP}:${scope.storeId}:current`);
}

// ---------------------------------------------------------------------------
// 4. Shipping cost shock (Admin: abandoned checkouts vs completed orders)
// ---------------------------------------------------------------------------
function detectShippingCostShock({ scope, high, low, thresholdShare, window, aov, observedAt }) {
  if (!scope?.organizationId || !scope?.storeId || !high || !low || !Number.isFinite(thresholdShare)) return null;
  const rules = RULES.shipping;
  const highTotal = high.completed + high.abandoned;
  const lowTotal = low.completed + low.abandoned;
  if (highTotal < rules.minGroup || lowTotal < rules.minGroup) return null;
  const comparison = compareProportions(low.completed, lowTotal, high.completed, highTotal);
  if (!comparison || comparison.z < rules.minZ || comparison.diff_low <= 0 || (comparison.relative_gap ?? 0) < rules.minRelativeGap) return null;
  const estimate = buildEstimate({ affectedCount: highTotal, affectedUnit: 'checkouts', comparison, aov, windowDays: window.windowDays });
  const orders = estimate?.estimatedOrdersLow ?? 0;
  return withKey(buildFinding(FUNNEL_TYPES.SHIPPING_COST_SHOCK, { ...scope, segment: 'shipping' }, orders >= 5 ? 'high' : 'medium',
    'Checkouts with higher shipping charges complete less often',
    `Over the last ${window.windowDays} days, checkouts where shipping was more than ${pct(thresholdShare, 0)}% of the order subtotal completed ${fmtPct(comparison.test_rate)} of the time (${fmtInt(high.completed)} of ${fmtInt(highTotal)}), against ${fmtPct(comparison.reference_rate)} for checkouts with lower shipping (${fmtInt(low.completed)} of ${fmtInt(lowTotal)}). Only checkouts where the shopper reached the shipping step are counted; the split point is the top quarter of shipping shares among them.${estimateSentence(estimate, 'higher-shipping checkouts x (lower-shipping completion rate - higher-shipping completion rate, 95% lower bound)')} The Revluma pixel only sees shoppers who allowed analytics, and the comparison does not establish that shipping cost is the reason.`,
    {
      verified: true, complete: true, source: 'web_pixel', storeId: scope.storeId, observed_at: observedAt, ...windowEvidence(window),
      shippingShareThresholdPct: pct(thresholdShare), highShippingCompleted: high.completed, highShippingAbandoned: high.abandoned,
      lowShippingCompleted: low.completed, lowShippingAbandoned: low.abandoned, zScore: round(comparison.z, 2),
      ...(estimate || {}),
    },
    { label: 'Review shipping rates', route: '/dashboard/rev-intell',
      guidance: 'Open Shopify Admin (Settings > Shipping and delivery) and compare your rates with your typical order value. Consider showing shipping cost on the product page or cart, a free-shipping threshold, or cheaper slower options, then compare checkout completion again.',
      measurement: 'Compare checkout completion for higher- and lower-shipping checkouts over the next 28 days.' }),
  `${FUNNEL_TYPES.SHIPPING_COST_SHOCK}:${scope.storeId}:current`);
}

// ---------------------------------------------------------------------------
// 5. Checkout errors and alerts (Web Pixel: alert_displayed, ui_extension_errored)
// ---------------------------------------------------------------------------
function detectCheckoutErrors({ scope, checkouts, topAlerts = [], topExtensionErrors = [], window, aov, observedAt }) {
  if (!scope?.organizationId || !scope?.storeId || !checkouts) return null;
  const rules = RULES.checkoutErrors;
  const { withAlert, withAlertCompleted, withoutAlert, withoutAlertCompleted } = checkouts;
  if (withAlert < rules.minWithAlert || withoutAlert < rules.minWithoutAlert) return null;
  const comparison = compareProportions(withoutAlertCompleted, withoutAlert, withAlertCompleted, withAlert);
  if (!comparison || comparison.z < rules.minZ || comparison.diff_low <= 0) return null;
  const estimate = buildEstimate({ affectedCount: withAlert, affectedUnit: 'checkouts', comparison, aov, windowDays: window.windowDays });
  const alertText = topAlerts.length
    ? ` Most frequent messages: ${topAlerts.slice(0, 3).map((alert) => `"${String(alert.label).slice(0, 80)}" (${alert.count})`).join(', ')}.`
    : '';
  const extensionText = topExtensionErrors.length
    ? ` Checkout extension errors were recorded from ${topExtensionErrors.slice(0, 2).map((item) => `${String(item.label).slice(0, 60)} (${item.count})`).join(', ')}.`
    : '';
  const orders = estimate?.estimatedOrdersLow ?? 0;
  return withKey(buildFinding(FUNNEL_TYPES.CHECKOUT_ERRORS, { ...scope, segment: 'checkout_errors' }, orders >= 5 ? 'high' : 'medium',
    'Shoppers who see a checkout error or warning complete checkout less often',
    `Over the last ${window.windowDays} days the Revluma pixel saw ${fmtInt(withAlert)} checkouts that displayed an error, warning or failed extension. ${fmtPct(comparison.test_rate)} of them completed, against ${fmtPct(comparison.reference_rate)} of ${fmtInt(withoutAlert)} checkouts without one.${alertText}${extensionText}${estimateSentence(estimate, 'checkouts with an alert x (completion rate without alerts - with alerts, 95% lower bound)')} The pixel only sees shoppers who allowed analytics, and the comparison does not establish that the alert is the reason they left.`,
    {
      verified: true, complete: true, source: 'web_pixel', storeId: scope.storeId, observed_at: observedAt, ...windowEvidence(window),
      checkoutsWithAlert: withAlert, checkoutsWithAlertCompleted: withAlertCompleted,
      checkoutsWithoutAlert: withoutAlert, checkoutsWithoutAlertCompleted: withoutAlertCompleted,
      zScore: round(comparison.z, 2), topAlerts: topAlerts.slice(0, 5), topExtensionErrors: topExtensionErrors.slice(0, 5),
      ...(estimate || {}),
    },
    { label: 'Reproduce the checkout messages', route: '/dashboard/rev-intell',
      guidance: 'Run a test checkout that triggers each listed message (address validation, discount code, delivery, payment). Fix wording or rules that block valid shoppers, and contact the developer of any checkout extension that errors.',
      measurement: 'Compare completion for checkouts with and without alerts over the next 28 days.' }),
  `${FUNNEL_TYPES.CHECKOUT_ERRORS}:${scope.storeId}:current`);
}

// ---------------------------------------------------------------------------
// 6. Payment failures (Admin transactions, optionally Web Pixel payment step)
// ---------------------------------------------------------------------------
function detectPaymentFailures({ scope, transactions, pixel, window, aov, observedAt }) {
  if (!scope?.organizationId || !scope?.storeId) return null;
  const rules = RULES.payment;
  const tx = transactions && transactions.ordersWithPaymentAttempt >= rules.minOrders &&
    transactions.ordersWithFailure >= rules.minFailedOrders &&
    transactions.ordersWithFailure / transactions.ordersWithPaymentAttempt >= rules.failureShare ? transactions : null;
  let comparison = null;
  let estimate = null;
  if (pixel && pixel.withPaymentAlert >= rules.minPixelSubmitted && pixel.withoutPaymentAlert >= rules.minPixelSubmitted) {
    const candidate = compareProportions(pixel.withoutPaymentAlertCompleted, pixel.withoutPaymentAlert, pixel.withPaymentAlertCompleted, pixel.withPaymentAlert);
    if (candidate && candidate.z >= rules.minZ && candidate.diff_low > 0) {
      comparison = candidate;
      estimate = buildEstimate({ affectedCount: pixel.withPaymentAlert, affectedUnit: 'checkouts', comparison, aov, windowDays: window.windowDays });
    }
  }
  if (!tx && !comparison) return null;
  const gateways = tx?.topGateways || [];
  const txText = tx
    ? ` ${fmtInt(tx.ordersWithFailure)} of ${fmtInt(tx.ordersWithPaymentAttempt)} orders (${fmtPct(tx.ordersWithFailure / tx.ordersWithPaymentAttempt)}) needed more than one payment attempt, with ${fmtInt(tx.failedAttempts)} failed attempts recorded${gateways.length ? `, mostly on ${gateways.slice(0, 2).map((g) => `${g.label} (${g.count})`).join(' and ')}` : ''}. Shoppers who gave up after a failed payment do not create an order, so this count understates the problem.`
    : '';
  const pixelText = comparison
    ? ` The Revluma pixel saw ${fmtInt(pixel.withPaymentAlert)} checkouts with a payment warning after payment details were entered; ${fmtPct(comparison.test_rate)} completed, against ${fmtPct(comparison.reference_rate)} without one.`
    : '';
  const orders = estimate?.estimatedOrdersLow ?? 0;
  return withKey(buildFinding(FUNNEL_TYPES.PAYMENT_FAILURES, { ...scope, segment: 'payment' }, orders >= 5 || (tx && tx.ordersWithFailure / tx.ordersWithPaymentAttempt >= 0.15) ? 'high' : 'medium',
    'Shoppers are running into failed payments at checkout',
    `Over the last ${window.windowDays} days:${txText}${pixelText}${estimateSentence(estimate, 'checkouts with a payment warning x (completion rate without - with a payment warning, 95% lower bound)')} Card declines are often legitimate, so this does not establish a fault in your payment setup.`,
    {
      verified: true, complete: true, source: tx && comparison ? 'order_transactions+web_pixel' : tx ? 'order_transactions' : 'web_pixel', storeId: scope.storeId,
      observed_at: observedAt, ...windowEvidence(window),
      ordersWithPaymentAttempt: tx?.ordersWithPaymentAttempt ?? null, ordersWithFailedPayment: tx?.ordersWithFailure ?? null,
      failedPaymentAttempts: tx?.failedAttempts ?? null, topGateways: gateways.slice(0, 5), topErrorCodes: (tx?.topErrorCodes || []).slice(0, 5),
      checkoutsWithPaymentAlert: pixel?.withPaymentAlert ?? null, checkoutsWithPaymentAlertCompleted: pixel?.withPaymentAlertCompleted ?? null,
      // Comparison arm and test statistic so contract v2 recomputes the interval.
      ...(comparison ? { checkoutsWithoutPaymentAlert: pixel.withoutPaymentAlert, checkoutsWithoutPaymentAlertCompleted: pixel.withoutPaymentAlertCompleted,
        zScore: round(comparison.z, 2) } : {}),
      ...(estimate || {}),
    },
    { label: 'Review payment settings', route: '/dashboard/rev-intell',
      guidance: 'Open Shopify Admin (Settings > Payments). Check the listed gateway\'s decline reasons, 3-D Secure settings and fraud filters, and confirm express wallets (Shop Pay, Apple Pay, Google Pay, PayPal) are switched on.',
      measurement: 'Compare the share of orders with failed payment attempts over the next 28 days.' }),
  `${FUNNEL_TYPES.PAYMENT_FAILURES}:${scope.storeId}:current`);
}

// ---------------------------------------------------------------------------
// 7. Out-of-stock items in open abandoned checkouts (Admin record check)
// ---------------------------------------------------------------------------
function detectOutOfStockInAbandonedCheckouts({ scope, checkouts, products = [], value, currency, window, observedAt }) {
  if (!scope?.organizationId || !scope?.storeId || !Number.isInteger(checkouts) || checkouts < RULES.outOfStock.minCheckouts) return null;
  const valueText = Number.isFinite(value) && currency ? ` Those checkouts hold ${formatMoney(value, currency)} of recorded cart value.` : '';
  const named = products.length ? ` Products involved: ${products.slice(0, 3).map((p) => `${String(p.name).slice(0, 80)} (${p.checkouts})`).join(', ')}.` : '';
  return withKey(buildFinding(FUNNEL_TYPES.OUT_OF_STOCK_ITEMS, { ...scope, segment: 'oos_checkouts' }, checkouts >= 10 ? 'high' : 'medium',
    `${checkouts} open abandoned checkouts contain items that are now out of stock`,
    `Synchronized records show ${checkouts} abandoned checkouts from the last ${window.windowDays} days that include a tracked, shippable variant with no available stock at any active location today.${named}${valueText} The current stock snapshot does not show whether the item was already unavailable when the shopper left.`,
    {
      verified: true, complete: true, source: 'abandoned_carts', storeId: scope.storeId, observed_at: observedAt, ...windowEvidence(window),
      outOfStockCheckoutsCount: checkouts, outOfStockCheckoutsValue: Number.isFinite(value) ? round(value, 2) : null,
      currency: currency || null, products: products.slice(0, 5),
    },
    { label: 'Restock or update these items', route: '/dashboard/rev-intell',
      guidance: 'Restock the listed variants or mark them "continue selling when out of stock" if you can fulfil later. If not, hide them or show a back-in-stock signup so shoppers do not reach checkout with an item you cannot send.',
      measurement: 'Count open abandoned checkouts containing out-of-stock items after the next inventory sync.' }),
  `${FUNNEL_TYPES.OUT_OF_STOCK_ITEMS}:${scope.storeId}:current`);
}

// ---------------------------------------------------------------------------
// 8. Zero-result searches (Web Pixel search_submitted)
// ---------------------------------------------------------------------------
function detectZeroResultSearches({ scope, searches, visitors, topQueries = [], window, aov, observedAt }) {
  if (!scope?.organizationId || !scope?.storeId || !searches) return null;
  const rules = RULES.search;
  if (searches.total < rules.minSearches || searches.zeroResult < rules.minZeroResult) return null;
  const share = searches.zeroResult / searches.total;
  if (share < rules.minShare) return null;
  let comparison = null;
  let estimate = null;
  if (visitors && visitors.zeroResult >= rules.minVisitors && visitors.withResults >= rules.minVisitors) {
    const candidate = compareProportions(visitors.withResultsPurchased, visitors.withResults, visitors.zeroResultPurchased, visitors.zeroResult);
    if (candidate && candidate.z >= rules.minZ && candidate.diff_low > 0) {
      comparison = candidate;
      estimate = buildEstimate({ affectedCount: visitors.zeroResult, affectedUnit: 'visitors', comparison, aov, windowDays: window.windowDays });
    }
  }
  const queries = topQueries.length ? ` Most repeated searches with no results: ${topQueries.slice(0, 5).map((q) => `"${String(q.query).slice(0, 40)}" (${q.count})`).join(', ')}.` : '';
  const conversion = comparison
    ? ` Visitors whose search found nothing went on to order ${fmtPct(comparison.test_rate)} of the time within 24 hours, against ${fmtPct(comparison.reference_rate)} for visitors whose search found products.`
    : '';
  const orders = estimate?.estimatedOrdersLow ?? 0;
  return withKey(buildFinding(FUNNEL_TYPES.ZERO_RESULT_SEARCHES, { ...scope, segment: 'search' }, orders >= 3 || share >= 0.25 ? 'medium' : 'low',
    `${pct(share, 0)}% of storefront searches return no products`,
    `Over the last ${window.windowDays} days the Revluma pixel saw ${fmtInt(searches.total)} storefront searches; ${fmtInt(searches.zeroResult)} returned no products.${queries}${conversion}${estimateSentence(estimate, 'visitors with an empty search x (order rate after a successful search - after an empty one, 95% lower bound)')} The pixel only sees shoppers who allowed analytics.`,
    {
      verified: true, complete: true, source: 'web_pixel', storeId: scope.storeId, observed_at: observedAt, ...windowEvidence(window),
      searchesCount: searches.total, zeroResultSearchesCount: searches.zeroResult, zeroResultSharePct: pct(share),
      topZeroResultQueries: topQueries.slice(0, 10),
      // Comparison arms and test statistic so contract v2 recomputes the interval.
      ...(comparison ? { visitorsWithResults: visitors.withResults, visitorsWithResultsPurchased: visitors.withResultsPurchased,
        visitorsZeroResult: visitors.zeroResult, visitorsZeroResultPurchased: visitors.zeroResultPurchased, zScore: round(comparison.z, 2) } : {}),
      ...(estimate || {}),
    },
    { label: 'Fix searches that find nothing', route: '/dashboard/rev-intell',
      guidance: 'In Shopify Admin (Apps > Search & Discovery), add synonyms for the listed terms, check spelling variants, and add product tags or redirects so these searches lead to the right products.',
      measurement: 'Compare the share of searches with no results over the next 28 days.' }),
  `${FUNNEL_TYPES.ZERO_RESULT_SEARCHES}:${scope.storeId}:current`);
}

module.exports = {
  FUNNEL_TYPES,
  FUNNEL_FINDING_TYPES,
  STATISTICAL_FUNNEL_TYPES,
  ESTIMATE_METHOD,
  RULES,
  buildEstimate,
  formatMoney,
  detectSegmentConversionGaps,
  detectStageRateDrops,
  detectMobileEngagementGap,
  detectShippingCostShock,
  detectCheckoutErrors,
  detectPaymentFailures,
  detectOutOfStockInAbandonedCheckouts,
  detectZeroResultSearches,
};
