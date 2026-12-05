'use strict';

/**
 * Phase 5: checkout "why" detectors and pixel health (revenue-leak program).
 *
 * Pure and side-effect free. Inputs are aggregates built from Revluma Web
 * Pixel events (see funnelEvidenceService.buildPixelEvidence and
 * buildProductEvidence); nothing here reads the database.
 *
 * Statistical detectors (95% interval that excludes zero, z >= 2.58, minimum
 * sample per arm, the store compared only with itself):
 *   checkout_step_dropoff       a checkout step against the store's previous 28 days
 *   product_view_to_cart_gap    a product's view-to-cart rate against the rest of the store
 *   cart_removal_concentration  a product's cart-removal rate against the rest of the store
 *   checkout_device_friction    checkout completion, mobile against desktop
 *   payment_method_device_gap   a payment method's share of orders by device
 * Record checks (counted facts, no inference):
 *   discount_code_rejected      one of the store's own codes refused in several checkouts
 *   checkout_error_recurring    the same store-side checkout error in several checkouts
 *   pixel_tracking_gap          the pixel is silent or sees far fewer sessions than Shopify
 *
 * None of these states an amount of money: they report rates and counts.
 */

const { buildFinding } = require('./intelligenceFindingsEngine');
const { compareProportions, round, pct } = require('./funnelStats');
const { FUNNEL_TYPES } = require('./funnelFindingContract');

const DAY = 86400000;
const HOUR = 3600000;

const PIXEL_RULES = Object.freeze({
  stepDropoff: { minPerArm: 30, minZ: 2.58, minRelativeDrop: 0.2 },
  productView: { minProductViewers: 50, minRestViewers: 200, minZ: 2.58, minRelativeGap: 0.5, maxListed: 5 },
  cartRemoval: { minProductAdds: 20, minRestAdds: 50, minZ: 2.58, minRelativeGap: 0.3, maxListed: 5 },
  deviceFriction: { minPerArm: 30, minZ: 2.58, minRelativeGap: 0.2 },
  paymentMethod: { minPerArm: 20, minZ: 2.58, minShareGap: 0.15 },
  discountRejected: { minCheckouts: 3, maxListed: 5 },
  recurringError: { minCheckouts: 3, maxListed: 5 },
  health: { coverageLine: 0.6, minShopifyqlSessions: 200, minCoverageDays: 7, noEventsAfterHours: 48, silentAfterDays: 3 },
});

// Checkout steps in order. A checkout that reaches a later step has passed the
// earlier ones (one-page and express checkouts skip the step events).
const CHECKOUT_STEPS = Object.freeze(['started', 'contact', 'address', 'shipping', 'payment', 'completed']);
const STEP_LABELS = Object.freeze({
  started: 'checkout opened', contact: 'contact details', address: 'delivery address', shipping: 'shipping method', payment: 'payment', completed: 'order placed',
});
// Alert types the store can act on. Input mistakes by the shopper
// (INPUT_INVALID, INPUT_REQUIRED, CONTACT_ERROR) and card declines
// (PAYMENT_ERROR, see abandonment_payment_failures) are left out; discount
// errors have their own detector.
const STORE_SIDE_ALERT_TYPES = Object.freeze(['CHECKOUT_ERROR', 'DELIVERY_ERROR', 'INVENTORY_ERROR', 'MERCHANDISE_ERROR']);
const EXTENSION_ERROR_TYPE = 'EXTENSION_ERROR';

const fmtInt = (value) => (Number.isFinite(value) ? Math.round(value).toLocaleString('en-US') : '0');
const fmtPct = (value) => `${pct(value, value < 0.1 ? 2 : 1)}%`;
const clip = (value, max) => String(value ?? '').slice(0, max);
const quoted = (value, max = 80) => `"${clip(value, max)}"`;

const windowEvidence = (window) => ({ currentStart: window.currentStart, currentEnd: window.currentEnd, windowDays: window.windowDays });

function withKey(item, type, storeId) {
  if (item) item.dedupe_key = `${type}:${storeId}:current`;
  return item;
}

const PIXEL_NOTE = 'The pixel only sees shoppers who allowed analytics.';
const pixelBase = (scope, observedAt, window) => ({
  verified: true, complete: true, source: 'web_pixel', storeId: scope.storeId, observed_at: observedAt, ...windowEvidence(window),
});
const validScope = (scope) => Boolean(scope?.organizationId && scope?.storeId);

// ---------------------------------------------------------------------------
// 1. Checkout step drop-off (current 28 days against the previous 28)
// ---------------------------------------------------------------------------

/** Continuation rate from each step to the next, for one window's step funnel. */
function stepRates(funnel) {
  if (!funnel) return [];
  const rows = [];
  for (let i = 0; i < CHECKOUT_STEPS.length - 1; i += 1) {
    const from = CHECKOUT_STEPS[i];
    const to = CHECKOUT_STEPS[i + 1];
    const reached = funnel[from] || 0;
    const continued = Math.min(funnel[to] || 0, reached);
    rows.push({ from, to, reached, continued, ratePct: reached ? pct(continued / reached) : null });
  }
  return rows;
}

function detectCheckoutStepDropoff({ scope, current, previous, window, previousWindow, observedAt }) {
  if (!validScope(scope) || !current || !previous || !previousWindow) return null;
  const rules = PIXEL_RULES.stepDropoff;
  const now = stepRates(current);
  const before = stepRates(previous);
  let best = null;
  now.forEach((row, index) => {
    const prior = before[index];
    if (row.reached < rules.minPerArm || prior.reached < rules.minPerArm) return;
    const comparison = compareProportions(prior.continued, prior.reached, row.continued, row.reached);
    if (!comparison || comparison.z < rules.minZ || comparison.diff_low <= 0) return;
    if (!(comparison.relative_gap >= rules.minRelativeDrop)) return;
    if (!best || comparison.z > best.comparison.z) best = { row, prior, comparison };
  });
  if (!best) return null;
  const { row, prior, comparison } = best;
  const label = `${STEP_LABELS[row.from]} to ${STEP_LABELS[row.to]}`;
  const severity = comparison.relative_gap >= 0.4 && row.reached >= 100 ? 'high' : 'medium';
  return withKey(buildFinding(FUNNEL_TYPES.CHECKOUT_STEP_DROPOFF, { ...scope, segment: `checkout_step_${row.from}` }, severity,
    `Fewer checkouts get past the ${STEP_LABELS[row.from]} step than before`,
    `Over the last ${window.windowDays} days ${fmtPct(comparison.test_rate)} of ${fmtInt(row.reached)} checkouts that reached ${STEP_LABELS[row.from]} went on to ${STEP_LABELS[row.to]}, against ${fmtPct(comparison.reference_rate)} of ${fmtInt(prior.reached)} in the previous ${previousWindow.windowDays} days. ${PIXEL_NOTE} The comparison does not show why fewer shoppers continued.`,
    {
      ...pixelBase(scope, observedAt, window), previousStart: previousWindow.currentStart, previousEnd: previousWindow.currentEnd,
      stepFrom: row.from, stepTo: row.to, currentReached: row.reached, currentContinued: row.continued,
      previousReached: prior.reached, previousContinued: prior.continued,
      currentRatePct: pct(comparison.test_rate), previousRatePct: pct(comparison.reference_rate),
      relativeDropPct: pct(comparison.relative_gap), zScore: round(comparison.z, 2),
      stepRates: now.map((item, index) => ({ ...item, previousRatePct: before[index].ratePct, previousReached: before[index].reached })),
    },
    { label: `Test the ${label} step`, route: '/dashboard/rev-intell',
      guidance: `Run a test checkout on mobile and desktop and stop at ${STEP_LABELS[row.from]}. Check required fields, address validation, the shipping options and prices shown, and anything changed in checkout settings or apps in the last ${window.windowDays} days.`,
      measurement: 'Compare the same step continuation rate over the next 28 days against the same baseline.' }),
  FUNNEL_TYPES.CHECKOUT_STEP_DROPOFF, scope.storeId);
}

// ---------------------------------------------------------------------------
// 2. Product viewed but not added / 3. Cart removals (per product)
// ---------------------------------------------------------------------------

/**
 * For each product, compare it with all other products of the store together.
 * `pick(product)` returns [successes, trials] where success is the good
 * outcome (added after viewing; kept in the cart).
 */
function flagProducts(products, pick, { minProduct, minRest, minZ, minRelativeGap }) {
  const totals = products.reduce((acc, product) => {
    const [k, n] = pick(product);
    return { k: acc.k + k, n: acc.n + n };
  }, { k: 0, n: 0 });
  const flagged = [];
  for (const product of products) {
    const [k, n] = pick(product);
    const restK = totals.k - k;
    const restN = totals.n - n;
    if (n < minProduct || restN < minRest) continue;
    const comparison = compareProportions(restK, restN, k, n);
    if (!comparison || comparison.z < minZ || comparison.diff_low <= 0) continue;
    if (!(comparison.relative_gap >= minRelativeGap)) continue;
    flagged.push({ product, k, n, restK, restN, comparison });
  }
  return flagged.sort((a, b) => b.comparison.z - a.comparison.z || b.n - a.n);
}

function detectProductViewToCartGap({ scope, products, window, observedAt }) {
  if (!validScope(scope) || !Array.isArray(products) || !products.length) return null;
  const rules = PIXEL_RULES.productView;
  const flagged = flagProducts(products, (p) => [p.adders, p.viewers],
    { minProduct: rules.minProductViewers, minRest: rules.minRestViewers, minZ: rules.minZ, minRelativeGap: rules.minRelativeGap });
  if (!flagged.length) return null;
  const top = flagged[0];
  const name = top.product.title || `Product ${top.product.productId}`;
  const others = flagged.slice(1, rules.maxListed).map((item) => `${quoted(item.product.title || item.product.productId, 60)} (${fmtPct(item.comparison.test_rate)} of ${fmtInt(item.n)})`);
  return withKey(buildFinding(FUNNEL_TYPES.PRODUCT_VIEW_TO_CART_GAP, { ...scope, segment: 'product_view_to_cart' }, top.n >= 200 ? 'medium' : 'low',
    flagged.length > 1 ? `${flagged.length} products are viewed often but rarely added to the cart` : `${clip(name, 80)} is viewed often but rarely added to the cart`,
    `Over the last ${window.windowDays} days ${fmtInt(top.n)} visitors viewed ${quoted(name)}; ${fmtPct(top.comparison.test_rate)} of them added it to the cart, against ${fmtPct(top.comparison.reference_rate)} for the store's other products.${others.length ? ` Also below the store rate: ${others.join(', ')}.` : ''} ${PIXEL_NOTE} The comparison does not show what made visitors leave the page.`,
    {
      ...pixelBase(scope, observedAt, window), productId: clip(top.product.productId, 40), productTitle: clip(name, 160),
      productViewers: top.n, productAdders: top.k, restViewers: top.restN, restAdders: top.restK,
      productAddRatePct: pct(top.comparison.test_rate), restAddRatePct: pct(top.comparison.reference_rate),
      relativeGapPct: pct(top.comparison.relative_gap), zScore: round(top.comparison.z, 2), flaggedProductsCount: flagged.length,
      flaggedProducts: flagged.slice(0, rules.maxListed).map((item) => ({ productId: clip(item.product.productId, 40), title: clip(item.product.title, 120),
        viewers: item.n, adders: item.k, addRatePct: pct(item.comparison.test_rate) })),
    },
    { label: 'Review the product pages', route: '/dashboard/rev-intell',
      guidance: 'Open each listed product page on a phone as a shopper. Check the price against similar products, stock for every variant, images, delivery cost and time, reviews, and that the add-to-cart button is visible without scrolling.',
      measurement: 'Compare the product view-to-cart rate over the next 28 days.' }),
  FUNNEL_TYPES.PRODUCT_VIEW_TO_CART_GAP, scope.storeId);
}

function detectCartRemovals({ scope, products, window, observedAt }) {
  if (!validScope(scope) || !Array.isArray(products) || !products.length) return null;
  const rules = PIXEL_RULES.cartRemoval;
  const flagged = flagProducts(products, (p) => [Math.max(0, p.adds - p.removals), p.adds],
    { minProduct: rules.minProductAdds, minRest: rules.minRestAdds, minZ: rules.minZ, minRelativeGap: 0 });
  // Relative gap on the removal rate (the readable figure), not the keep rate.
  const relevant = flagged.filter((item) => {
    const productRemoval = 1 - item.comparison.test_rate;
    const restRemoval = 1 - item.comparison.reference_rate;
    return restRemoval >= 0 && productRemoval - restRemoval >= rules.minRelativeGap * Math.max(restRemoval, 0.05);
  });
  if (!relevant.length) return null;
  const top = relevant[0];
  const name = top.product.title || `Product ${top.product.productId}`;
  const removals = top.n - top.k;
  const restRemovals = top.restN - top.restK;
  return withKey(buildFinding(FUNNEL_TYPES.CART_REMOVALS, { ...scope, segment: 'cart_removals' }, top.n >= 100 ? 'medium' : 'low',
    `Shoppers often take ${clip(name, 80)} back out of the cart`,
    `Over the last ${window.windowDays} days ${quoted(name)} was added to a cart ${fmtInt(top.n)} times and removed again in the same visit ${fmtInt(removals)} times (${fmtPct(removals / top.n)}), against ${fmtPct(top.restN ? restRemovals / top.restN : 0)} for the store's other products.${relevant.length > 1 ? ` ${relevant.length - 1} more products are also above the store rate.` : ''} ${PIXEL_NOTE} Shoppers also remove items to change size or quantity.`,
    {
      ...pixelBase(scope, observedAt, window), productId: clip(top.product.productId, 40), productTitle: clip(name, 160),
      productAdds: top.n, productRemovals: removals, restAdds: top.restN, restRemovals,
      productRemovalRatePct: pct(removals / top.n), restRemovalRatePct: pct(top.restN ? restRemovals / top.restN : 0),
      zScore: round(top.comparison.z, 2), flaggedProductsCount: relevant.length,
      flaggedProducts: relevant.slice(0, rules.maxListed).map((item) => ({ productId: clip(item.product.productId, 40), title: clip(item.product.title, 120),
        adds: item.n, removals: item.n - item.k })),
    },
    { label: 'Check what happens after add to cart', route: '/dashboard/rev-intell',
      guidance: 'Add the listed product to a cart and look at what changes: the shipping estimate, the total with options, delivery dates, minimum quantities and any upsell or bundle that alters the cart.',
      measurement: 'Compare the product removal rate over the next 28 days.' }),
  FUNNEL_TYPES.CART_REMOVALS, scope.storeId);
}

// ---------------------------------------------------------------------------
// 4. Mobile and desktop checkout friction / 5. Payment method by device
// ---------------------------------------------------------------------------

function detectCheckoutDeviceFriction({ scope, byDevice, window, observedAt }) {
  if (!validScope(scope) || !byDevice?.mobile || !byDevice?.desktop) return null;
  const rules = PIXEL_RULES.deviceFriction;
  const arms = ['mobile', 'desktop'].map((device) => ({ device, checkouts: byDevice[device].started || 0, completed: Math.min(byDevice[device].completed || 0, byDevice[device].started || 0) }));
  if (arms.some((arm) => arm.checkouts < rules.minPerArm)) return null;
  const [mobile, desktop] = arms;
  const mobileLower = mobile.completed / mobile.checkouts <= desktop.completed / desktop.checkouts;
  const test = mobileLower ? mobile : desktop;
  const reference = mobileLower ? desktop : mobile;
  const comparison = compareProportions(reference.completed, reference.checkouts, test.completed, test.checkouts);
  if (!comparison || comparison.z < rules.minZ || comparison.diff_low <= 0 || !(comparison.relative_gap >= rules.minRelativeGap)) return null;
  const testRates = stepRates(byDevice[test.device]);
  const referenceRates = stepRates(byDevice[reference.device]);
  let widest = null;
  testRates.forEach((row, index) => {
    const other = referenceRates[index];
    if (row.ratePct === null || other.ratePct === null || row.reached < 10) return;
    const gap = other.ratePct - row.ratePct;
    if (!widest || gap > widest.gap) widest = { gap, row, other };
  });
  const stepText = widest && widest.gap > 0
    ? ` The widest difference is at ${STEP_LABELS[widest.row.from]}: ${widest.row.ratePct}% of ${test.device} checkouts continue, against ${widest.other.ratePct}% on ${reference.device}.`
    : '';
  const severity = comparison.relative_gap >= 0.4 && test.checkouts >= 100 ? 'high' : 'medium';
  return withKey(buildFinding(FUNNEL_TYPES.CHECKOUT_DEVICE_FRICTION, { ...scope, segment: `checkout_device_${test.device}` }, severity,
    `${test.device === 'mobile' ? 'Mobile' : 'Desktop'} checkouts complete less often than ${reference.device} checkouts`,
    `Over the last ${window.windowDays} days ${fmtPct(comparison.test_rate)} of ${fmtInt(test.checkouts)} ${test.device} checkouts were completed, against ${fmtPct(comparison.reference_rate)} of ${fmtInt(reference.checkouts)} ${reference.device} checkouts.${stepText} ${PIXEL_NOTE} Shoppers on different devices also differ in intent.`,
    {
      ...pixelBase(scope, observedAt, window), testDevice: test.device, referenceDevice: reference.device,
      testCheckouts: test.checkouts, testCompleted: test.completed, referenceCheckouts: reference.checkouts, referenceCompleted: reference.completed,
      testRatePct: pct(comparison.test_rate), referenceRatePct: pct(comparison.reference_rate), relativeGapPct: pct(comparison.relative_gap),
      zScore: round(comparison.z, 2), widestGapStep: widest && widest.gap > 0 ? widest.row.from : null,
      stepRatesByDevice: testRates.map((row, index) => ({ from: row.from, to: row.to, [`${test.device}RatePct`]: row.ratePct, [`${reference.device}RatePct`]: referenceRates[index].ratePct })),
    },
    { label: `Test checkout on ${test.device}`, route: '/dashboard/rev-intell',
      guidance: `Complete a test order on a ${test.device === 'mobile' ? 'phone' : 'computer'}. Check address autofill, keyboard types on number fields, pop-ups covering buttons, which express wallets appear, and the step named above.`,
      measurement: 'Compare checkout completion by device over the next 28 days.' }),
  FUNNEL_TYPES.CHECKOUT_DEVICE_FRICTION, scope.storeId);
}

const METHOD_LABELS = Object.freeze({
  wallet: 'Wallet payments (Apple Pay, Google Pay, Shop Pay and similar)', creditCard: 'Card payments', offsite: 'Off-site payments (redirect providers)',
  deferred: 'Pay-later payments', local: 'Local payment methods', redeemable: 'Gift cards and store credit', paymentOnDelivery: 'Payment on delivery',
  manualPayment: 'Manual payments', customOnSite: 'On-site payment apps', other: 'Other payment methods',
});

function detectPaymentMethodDeviceGap({ scope, methods, window, observedAt }) {
  if (!validScope(scope) || !methods?.mobile || !methods?.desktop) return null;
  const rules = PIXEL_RULES.paymentMethod;
  const mobile = methods.mobile;
  const desktop = methods.desktop;
  if (mobile.orders < rules.minPerArm || desktop.orders < rules.minPerArm) return null;
  const types = [...new Set([...Object.keys(mobile.byType || {}), ...Object.keys(desktop.byType || {})])];
  let best = null;
  for (const type of types) {
    const m = mobile.byType[type] || 0;
    const d = desktop.byType[type] || 0;
    const mobileLower = m / mobile.orders <= d / desktop.orders;
    const test = mobileLower ? { device: 'mobile', k: m, n: mobile.orders } : { device: 'desktop', k: d, n: desktop.orders };
    const reference = mobileLower ? { device: 'desktop', k: d, n: desktop.orders } : { device: 'mobile', k: m, n: mobile.orders };
    const comparison = compareProportions(reference.k, reference.n, test.k, test.n);
    if (!comparison || comparison.z < rules.minZ || comparison.diff_low <= 0 || comparison.diff < rules.minShareGap) continue;
    // Prefer the method most absent on one device (lowest share ratio); with
    // two methods the shares mirror each other and z alone cannot choose.
    const ratio = comparison.reference_rate > 0 ? comparison.test_rate / comparison.reference_rate : 1;
    if (!best || ratio < best.ratio - 1e-9 || (Math.abs(ratio - best.ratio) <= 1e-9 && comparison.z > best.comparison.z)) best = { type, test, reference, comparison, ratio };
  }
  if (!best) return null;
  const { type, test, reference, comparison } = best;
  const label = METHOD_LABELS[type] || `Payment method "${clip(type, 30)}"`;
  return withKey(buildFinding(FUNNEL_TYPES.PAYMENT_METHOD_DEVICE_GAP, { ...scope, segment: `payment_method_${type}` }, comparison.reference_rate >= 0.3 ? 'medium' : 'low',
    `${label} are rarely used on ${test.device}`,
    `${label} paid for ${fmtPct(comparison.test_rate)} of ${fmtInt(test.n)} ${test.device} orders over the last ${window.windowDays} days, against ${fmtPct(comparison.reference_rate)} of ${fmtInt(reference.n)} ${reference.device} orders. The pixel records which method completed orders used, not which methods checkout offered, so check that this method appears on ${test.device}.`,
    {
      ...pixelBase(scope, observedAt, window), paymentMethodType: clip(type, 30), testDevice: test.device, referenceDevice: reference.device,
      testDeviceOrders: test.n, testDeviceWithMethod: test.k, referenceDeviceOrders: reference.n, referenceDeviceWithMethod: reference.k,
      testSharePct: pct(comparison.test_rate), referenceSharePct: pct(comparison.reference_rate), zScore: round(comparison.z, 2),
      methodMix: types.slice(0, 10).map((item) => ({ type: clip(item, 30), mobile: mobile.byType[item] || 0, desktop: desktop.byType[item] || 0 })),
    },
    { label: `Check payment options on ${test.device}`, route: '/dashboard/rev-intell',
      guidance: `Open checkout on a ${test.device === 'mobile' ? 'phone' : 'computer'} and confirm the method appears. In Shopify Admin > Settings > Payments check wallet settings and any device or browser rules of payment apps.`,
      measurement: 'Compare the method share of orders by device over the next 28 days.' }),
  FUNNEL_TYPES.PAYMENT_METHOD_DEVICE_GAP, scope.storeId);
}

// ---------------------------------------------------------------------------
// 6. Discount code rejected (record check)
// ---------------------------------------------------------------------------

/**
 * `rejections`: { checkouts, unknownCodeCheckouts, codes: [{ code, checkouts, completed }] }
 * `codeStatus`: Map of upper-cased code -> { status, title } from synced discounts.
 */
function detectDiscountCodeRejected({ scope, rejections, codeStatus = new Map(), window, observedAt }) {
  if (!validScope(scope) || !rejections || !Array.isArray(rejections.codes)) return null;
  const rules = PIXEL_RULES.discountRejected;
  const flagged = rejections.codes.filter((item) => item.checkouts >= rules.minCheckouts)
    .sort((a, b) => b.checkouts - a.checkouts || String(a.code).localeCompare(String(b.code)));
  if (!flagged.length) return null;
  const statusOf = (code) => codeStatus.get(String(code).toUpperCase())?.status || null;
  const top = flagged[0];
  const topStatus = statusOf(top.code);
  const statusText = topStatus ? ` Shopify lists this code as ${String(topStatus).toLowerCase()}.` : '';
  const others = flagged.slice(1, rules.maxListed).map((item) => `${quoted(item.code, 40)} (${item.checkouts})`);
  const live = topStatus && String(topStatus).toUpperCase() === 'ACTIVE';
  const severity = live || top.completed < top.checkouts / 2 ? 'medium' : 'low';
  return withKey(buildFinding(FUNNEL_TYPES.DISCOUNT_CODE_REJECTED, { ...scope, segment: 'discount_rejected' }, severity,
    `Checkout refused your discount code ${clip(top.code, 40)} in ${top.checkouts} checkouts`,
    `Over the last ${window.windowDays} days shoppers entered ${quoted(top.code, 40)}, one of your own codes, and checkout showed a discount error in ${fmtInt(top.checkouts)} separate checkouts; ${fmtInt(top.completed)} of those still placed an order.${statusText}${others.length ? ` Other store codes refused repeatedly: ${others.join(', ')}.` : ''}${rejections.unknownCodeCheckouts ? ` ${fmtInt(rejections.unknownCodeCheckouts)} more checkouts were refused a code that is not one of yours (not stored).` : ''} ${PIXEL_NOTE} Some refusals are correct, for example when a minimum spend is not met.`,
    {
      ...pixelBase(scope, observedAt, window), discountRejectedCheckouts: rejections.checkouts, rejectedCodesCount: flagged.length,
      topRejectedCode: clip(top.code, 64), topRejectedCodeCheckouts: top.checkouts, topRejectedCodeCompleted: top.completed,
      topRejectedCodeStatus: topStatus ? clip(topStatus, 30) : null, unknownCodeCheckouts: rejections.unknownCodeCheckouts || 0,
      rejectedCodes: flagged.slice(0, rules.maxListed).map((item) => ({ code: clip(item.code, 64), checkouts: item.checkouts, completed: item.completed, status: statusOf(item.code) })),
    },
    { label: 'Check the refused discount codes', route: '/dashboard/rev-intell',
      guidance: 'In Shopify Admin > Discounts open each listed code and check its status, end date, usage limit, minimum purchase and eligible products or customers. Then update any banner, email or partner page that still promotes a code that should no longer work.',
      measurement: 'Count checkouts that refuse a store code over the next 28 days.' }),
  FUNNEL_TYPES.DISCOUNT_CODE_REJECTED, scope.storeId);
}

// ---------------------------------------------------------------------------
// 7. Recurring checkout error (record check)
// ---------------------------------------------------------------------------

/** `storeErrors`: { checkouts, groups: [{ type, message, target, checkouts, completed }] } */
function detectRecurringCheckoutErrors({ scope, storeErrors, window, observedAt }) {
  if (!validScope(scope) || !storeErrors || !Array.isArray(storeErrors.groups)) return null;
  const rules = PIXEL_RULES.recurringError;
  const flagged = storeErrors.groups.filter((item) => item.checkouts >= rules.minCheckouts)
    .sort((a, b) => b.checkouts - a.checkouts || String(a.message).localeCompare(String(b.message)));
  if (!flagged.length) return null;
  const top = flagged[0];
  const what = top.type === EXTENSION_ERROR_TYPE ? `the checkout extension ${quoted(top.message, 60)} failed` : `checkout showed ${quoted(top.message || top.type, 100)}`;
  const others = flagged.slice(1, rules.maxListed).map((item) => `${quoted(item.message || item.type, 60)} (${item.checkouts})`);
  const severity = top.checkouts >= 10 && top.completed < top.checkouts / 2 ? 'high' : 'medium';
  return withKey(buildFinding(FUNNEL_TYPES.CHECKOUT_ERROR_RECURRING, { ...scope, segment: 'checkout_error_recurring' }, severity,
    `The same checkout error appeared in ${top.checkouts} checkouts`,
    `Over the last ${window.windowDays} days ${what} in ${fmtInt(top.checkouts)} separate checkouts (${clip(top.type, 40).toLowerCase().replace(/_/g, ' ')}); ${fmtInt(top.completed)} of them still placed an order.${others.length ? ` Other repeated errors: ${others.join(', ')}.` : ''} ${PIXEL_NOTE} Messages are recorded as Shopify showed them, with email addresses and long numbers removed.`,
    {
      ...pixelBase(scope, observedAt, window), errorCheckoutsCount: storeErrors.checkouts, recurringErrorsCount: flagged.length,
      topAlertType: clip(top.type, 60), topAlertMessage: top.message ? clip(top.message, 160) : null, topAlertCheckouts: top.checkouts, topAlertCompleted: top.completed,
      recurringErrors: flagged.slice(0, rules.maxListed).map((item) => ({ type: clip(item.type, 60), message: item.message ? clip(item.message, 160) : null,
        target: item.target ? clip(item.target, 120) : null, checkouts: item.checkouts, completed: item.completed })),
    },
    { label: 'Reproduce the checkout error', route: '/dashboard/rev-intell',
      guidance: 'Start a test checkout with a product and address like your customers use and look for the listed message. Delivery errors usually point to shipping zones or rate conditions, inventory errors to stock settings, and extension errors to the app that owns the extension.',
      measurement: 'Count checkouts that show the same error over the next 28 days.' }),
  FUNNEL_TYPES.CHECKOUT_ERROR_RECURRING, scope.storeId);
}

// ---------------------------------------------------------------------------
// 8. Pixel health: coverage against ShopifyQL sessions, consent, silence
// ---------------------------------------------------------------------------

/**
 * Pure. `connection`: store_pixel_connections row (status, enabled_at,
 * last_event_at). `pixelDays`: [{ day, sessions, marketingSessions,
 * consentKnownSessions }] from page_viewed events. `shopifyDays`: Map day ->
 * ShopifyQL sessions. Coverage uses full days that both sources report, after
 * the pixel was enabled and before today.
 */
function buildPixelHealth({ connection, now = new Date(), pixelDays = null, shopifyDays = null }) {
  const rules = PIXEL_RULES.health;
  const enabledAt = connection?.enabled_at ? new Date(connection.enabled_at) : null;
  const lastEventAt = connection?.last_event_at ? new Date(connection.last_event_at) : null;
  const base = {
    enabledAt: enabledAt ? enabledAt.toISOString() : null,
    lastEventAt: lastEventAt ? lastEventAt.toISOString() : null,
    hoursSinceLastEvent: lastEventAt ? round((now.getTime() - lastEventAt.getTime()) / HOUR, 1) : null,
    coverage: null,
    consent: null,
    coverageLinePct: pct(rules.coverageLine),
  };
  if (!connection || !connection.status || connection.status === 'not_installed' || connection.status === 'disconnected') return { ...base, status: 'not_installed' };
  if (connection.status === 'failed') return { ...base, status: 'failed' };
  if (!lastEventAt) {
    const waited = enabledAt ? (now.getTime() - enabledAt.getTime()) / HOUR : 0;
    return { ...base, status: waited >= rules.noEventsAfterHours ? 'no_events_after_install' : 'awaiting_events' };
  }
  if (now.getTime() - lastEventAt.getTime() > rules.silentAfterDays * DAY) return { ...base, status: 'silent' };

  let coverage = null;
  let consent = null;
  if (Array.isArray(pixelDays)) {
    const today = now.toISOString().slice(0, 10);
    const firstFullDay = enabledAt ? new Date(Date.UTC(enabledAt.getUTCFullYear(), enabledAt.getUTCMonth(), enabledAt.getUTCDate()) + DAY).toISOString().slice(0, 10) : null;
    const byDay = new Map(pixelDays.map((row) => [row.day, row]));
    let pixelSessions = 0;
    let marketing = 0;
    let consentKnown = 0;
    let shopifySessions = 0;
    let days = 0;
    if (shopifyDays instanceof Map) {
      for (const [day, sessions] of shopifyDays) {
        if (day >= today || (firstFullDay && day < firstFullDay) || !Number.isFinite(sessions)) continue;
        const row = byDay.get(day);
        days += 1;
        shopifySessions += sessions;
        pixelSessions += row ? row.sessions : 0;
      }
      if (days > 0) {
        const ratio = shopifySessions > 0 ? pixelSessions / shopifySessions : null;
        coverage = { days, pixelSessions, shopifySessions, ratioPct: ratio === null ? null : pct(ratio),
          measured: days >= rules.minCoverageDays && shopifySessions >= rules.minShopifyqlSessions };
      }
    }
    for (const row of pixelDays) {
      if (row.day >= today) continue;
      marketing += row.marketingSessions || 0;
      consentKnown += row.consentKnownSessions || 0;
    }
    if (consentKnown > 0) consent = { sessionsWithConsentState: consentKnown, marketingSharePct: pct(marketing / consentKnown) };
  }
  const low = coverage && coverage.measured && coverage.ratioPct !== null && coverage.ratioPct < pct(rules.coverageLine);
  return { ...base, coverage, consent, status: low ? 'low_coverage' : coverage && coverage.measured ? 'healthy' : 'healthy_coverage_unmeasured' };
}

const HEALTH_ISSUES = new Set(['no_events_after_install', 'silent', 'low_coverage']);

function detectPixelTrackingGap({ scope, health, observedAt }) {
  if (!validScope(scope) || !health || !HEALTH_ISSUES.has(health.status)) return null;
  const now = new Date(observedAt);
  const enabled = health.enabledAt ? new Date(health.enabledAt) : null;
  let window;
  let title;
  let body;
  const evidence = { trackingIssue: health.status, enabledAt: health.enabledAt, lastEventAt: health.lastEventAt, hoursSinceLastEvent: health.hoursSinceLastEvent };
  if (health.status === 'low_coverage') {
    const { coverage } = health;
    window = { currentStart: new Date(now.getTime() - coverage.days * DAY).toISOString(), currentEnd: now.toISOString(), windowDays: coverage.days };
    title = 'The Revluma pixel sees far fewer sessions than Shopify';
    body = `Over the last ${coverage.days} full days the Revluma pixel recorded ${fmtInt(coverage.pixelSessions)} browsing sessions while Shopify reported ${fmtInt(coverage.shopifySessions)} (${coverage.ratioPct}%, below the ${health.coverageLinePct}% review line). Shoppers who decline analytics are not seen by the pixel, so part of the gap can be consent; a large gap can also mean the pixel is not loading on some pages. Checkout findings from the pixel cover only the sessions it sees.`;
    Object.assign(evidence, { source: 'web_pixel+shopifyql_sessions', coverageRatioPct: coverage.ratioPct, pixelSessions: coverage.pixelSessions,
      shopifyqlSessions: coverage.shopifySessions, coverageDays: coverage.days,
      marketingConsentSharePct: health.consent ? health.consent.marketingSharePct : null });
  } else {
    const start = enabled && enabled < now ? enabled : new Date(now.getTime() - DAY);
    window = { currentStart: start.toISOString(), currentEnd: now.toISOString(), windowDays: Math.max(1, Math.round((now.getTime() - start.getTime()) / DAY)) };
    if (health.status === 'silent') {
      title = 'The Revluma pixel has stopped reporting';
      body = `The last event from the Revluma pixel arrived ${fmtInt(health.hoursSinceLastEvent / 24)} days ago. Checkout, cart and search findings from the pixel are paused until events arrive again. Common reasons: the pixel was disconnected in Shopify customer events, the app was reinstalled, or the store has had no consenting visitors.`;
    } else {
      title = 'The Revluma pixel was installed but has sent no events';
      body = `The Revluma pixel was connected ${fmtInt((now.getTime() - (enabled ? enabled.getTime() : now.getTime())) / HOUR)} hours ago and no events have arrived. The app version that contains the pixel may not be released, or the pixel settings may point to the wrong address. Checkout findings from the pixel cannot run until events arrive.`;
    }
  }
  return withKey(buildFinding(FUNNEL_TYPES.PIXEL_TRACKING_GAP, { ...scope, segment: 'pixel_health' }, health.status === 'low_coverage' ? 'medium' : 'high',
    title, body,
    { verified: true, complete: true, source: 'web_pixel', storeId: scope.storeId, observed_at: observedAt, ...windowEvidence(window), ...evidence },
    { label: 'Check the store pixel', route: '/dashboard/integrations',
      guidance: 'Open Revluma > Integrations > Store pixel. If it is not active, reconnect it there. In Shopify Admin > Settings > Customer events, confirm the Revluma pixel shows as connected, then browse your store once with analytics cookies allowed.',
      measurement: 'Pixel sessions reach at least 60% of Shopify sessions, or the gap is explained by declined consent.' }),
  FUNNEL_TYPES.PIXEL_TRACKING_GAP, scope.storeId);
}

module.exports = {
  PIXEL_RULES,
  CHECKOUT_STEPS,
  STORE_SIDE_ALERT_TYPES,
  EXTENSION_ERROR_TYPE,
  stepRates,
  buildPixelHealth,
  detectCheckoutStepDropoff,
  detectProductViewToCartGap,
  detectCartRemovals,
  detectCheckoutDeviceFriction,
  detectPaymentMethodDeviceGap,
  detectDiscountCodeRejected,
  detectRecurringCheckoutErrors,
  detectPixelTrackingGap,
};
