'use strict';

// Loads store-scoped funnel evidence and runs the funnel leak detectors.
//
// Sources, each used only when verified fresh:
//   - funnel_daily_snapshots (ShopifyQL sessions, synced by funnelSnapshotService)
//   - events where source = 'web_pixel' (the Revluma Web Pixel, consented shoppers)
//   - order_transactions (payment attempts), abandoned carts + inventory (records)
//   - orders (average order value for the labelled estimates)
//   - commerce_resource_records 'themes' (live theme edits, linked in time only)
//
// Everything here is read-only. Detectors receive aggregates only.

const {
  FUNNEL_TYPES,
  STATISTICAL_FUNNEL_TYPES,
  detectSegmentConversionGaps,
  detectStageRateDrops,
  detectMobileEngagementGap,
  detectShippingCostShock,
  detectCheckoutErrors,
  detectPaymentFailures,
  detectOutOfStockInAbandonedCheckouts,
  detectZeroResultSearches,
} = require('./funnelLeakDetectors');
const { PIXEL_SOURCE } = require('./pixelEventNormalizer');
const {
  STORE_SIDE_ALERT_TYPES,
  EXTENSION_ERROR_TYPE,
  buildPixelHealth,
  detectCheckoutStepDropoff,
  detectProductViewToCartGap,
  detectCartRemovals,
  detectCheckoutDeviceFriction,
  detectPaymentMethodDeviceGap,
  detectDiscountCodeRejected,
  detectRecurringCheckoutErrors,
  detectPixelTrackingGap,
} = require('./pixelCheckoutDetectors');
const trafficQuality = require('./leakProgram/trafficQuality');
const { buildFunnelBaselines } = require('./leakProgram/funnelBaselines');
const { compareCurrentPeriod } = require('./leakProgram/periodNormalisation');

const DAY = 86400000;
const CURRENT_DAYS = 28;
const BASELINE_DAYS = 35;
const SNAPSHOT_MAX_AGE_DAYS = 4;
const SNAPSHOT_SYNC_MAX_AGE_MS = 48 * 3600000;
const PIXEL_MAX_SILENCE_MS = 3 * DAY;
const PIXEL_ROW_CAP = 200000;
const CHECKOUT_SETTLE_MS = 6 * 3600000;
const PURCHASE_FOLLOW_MS = DAY;
const HEALTH_DAYS = 14;
const MIN_AOV_ORDERS = 10;
const SPLIT_TOLERANCE = 0.03;
const EXCLUDED_ORDER_STATUSES = new Set(['cancelled', 'canceled', 'voided', 'test']);
// Snapshot dimensions that are not a split of the session total: the store
// total itself, the ShopifyQL qualified-sessions reference and product traffic.
const NON_SPLIT_DIMENSIONS = new Set(['total', trafficQuality.QUALIFIED_DIMENSION, 'product_id']);

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (value) => {
  const date = value instanceof Date ? value : new Date(value);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
};
const num = (value) => (value === null || value === undefined ? NaN : Number(value));
const modelReady = (prisma, model) => Boolean(prisma?.[model] && typeof prisma[model].findMany === 'function');

function emptyTotals() {
  return { sessions: 0, cart: 0, checkout: 0, completed: 0, bounces: 0, bouncesKnown: true, secondsWeighted: 0, secondsKnown: true };
}

function addRow(totals, row) {
  totals.sessions += row.sessions || 0;
  totals.cart += row.cart_sessions || 0;
  totals.checkout += row.checkout_sessions || 0;
  totals.completed += row.completed_sessions || 0;
  if (row.bounces === null || row.bounces === undefined) totals.bouncesKnown = false;
  else totals.bounces += row.bounces;
  if (!Number.isFinite(row.avg_session_seconds)) totals.secondsKnown = false;
  else totals.secondsWeighted += row.avg_session_seconds * (row.sessions || 0);
}

// ---------------------------------------------------------------------------
// ShopifyQL snapshot evidence
// ---------------------------------------------------------------------------

/**
 * Pure: turns snapshot rows into detector inputs. `rows` are funnel_daily_snapshots.
 * Returns { status, ... } where status is ok | no_data | stale | insufficient_history.
 *
 * Traffic quality (optional): `exclusions` are non-buying countries removed from
 * the stage denominators (qualified sessions); `nonBuying` holds
 * `${dimension}\u0000${value}` keys of non-buying segments, which are not
 * offered to the segment detector - their gap is explained by traffic quality,
 * not by a leak the merchant can fix in the funnel.
 */
function buildSnapshotEvidence(rows, now, { exclusions = [], nonBuying = new Set() } = {}) {
  const totalRows = rows.filter((row) => row.dimension === 'total');
  if (!totalRows.length) return { status: 'no_data' };
  const latest = Math.max(...totalRows.map((row) => dayMs(row.day)));
  if (now.getTime() - latest > (SNAPSHOT_MAX_AGE_DAYS + 1) * DAY) return { status: 'stale', latestDay: isoDay(latest) };

  const currentStart = latest - (CURRENT_DAYS - 1) * DAY;
  const baselineEnd = currentStart - DAY;
  const baselineStart = currentStart - BASELINE_DAYS * DAY;
  const inCurrent = (row) => { const d = dayMs(row.day); return d >= currentStart && d <= latest; };
  const inBaseline = (row) => { const d = dayMs(row.day); return d >= baselineStart && d <= baselineEnd; };
  const weekOf = (row) => Math.floor((dayMs(row.day) - currentStart) / (7 * DAY));

  const currentTotalRows = totalRows.filter(inCurrent);
  const currentDays = new Set(currentTotalRows.map((row) => dayMs(row.day))).size;
  if (currentDays < CURRENT_DAYS - 2) return { status: 'insufficient_history', latestDay: isoDay(latest), currentDays };

  const current = emptyTotals();
  currentTotalRows.forEach((row) => addRow(current, row));
  const excludedSet = new Set(exclusions.map(String));
  const excludedRows = excludedSet.size
    ? rows.filter((row) => row.dimension === trafficQuality.EXCLUSION_DIMENSION && excludedSet.has(String(row.dimension_value)))
    : [];
  const excludedCurrent = emptyTotals();
  excludedRows.filter(inCurrent).forEach((row) => addRow(excludedCurrent, row));
  const weeklyTotal = [0, 1, 2, 3].map(() => emptyTotals());
  currentTotalRows.forEach((row) => { const w = weekOf(row); if (weeklyTotal[w]) addRow(weeklyTotal[w], row); });

  const baselineRows = totalRows.filter(inBaseline);
  const baselineDays = new Set(baselineRows.map((row) => dayMs(row.day))).size;
  let baseline = null;
  const excludedBaseline = emptyTotals();
  if (baselineDays >= BASELINE_DAYS - 2) {
    baseline = emptyTotals();
    baselineRows.forEach((row) => addRow(baseline, row));
    excludedRows.filter(inBaseline).forEach((row) => addRow(excludedBaseline, row));
  }
  const qualify = (totals, excluded) => ({
    sessions: Math.max(0, totals.sessions - excluded.sessions),
    cart: Math.max(0, totals.cart - excluded.cart),
    checkout: Math.max(0, totals.checkout - excluded.checkout),
    completed: Math.max(0, totals.completed - excluded.completed),
    rawSessions: totals.sessions,
    excludedSessions: excluded.sessions,
  });

  // Splits. A dimension is used only when its values add up to the total for
  // the same window; otherwise part of it is missing and the split is unsafe.
  const byDimension = new Map();
  for (const row of rows) {
    if (NON_SPLIT_DIMENSIONS.has(row.dimension) || !inCurrent(row)) continue;
    if (!byDimension.has(row.dimension)) byDimension.set(row.dimension, new Map());
    const values = byDimension.get(row.dimension);
    if (!values.has(row.dimension_value)) values.set(row.dimension_value, { totals: emptyTotals(), weekly: [0, 1, 2, 3].map(() => emptyTotals()) });
    const entry = values.get(row.dimension_value);
    addRow(entry.totals, row);
    const w = weekOf(row);
    if (entry.weekly[w]) addRow(entry.weekly[w], row);
  }
  const segments = [];
  const inconsistentDimensions = [];
  const devices = {};
  for (const [dimension, values] of byDimension) {
    const sum = [...values.values()].reduce((acc, entry) => acc + entry.totals.sessions, 0);
    if (!current.sessions || Math.abs(sum - current.sessions) / current.sessions > SPLIT_TOLERANCE) {
      inconsistentDimensions.push(dimension);
      continue;
    }
    for (const [value, entry] of values) {
      if (nonBuying.has(`${dimension}\u0000${value}`)) continue;
      segments.push({
        dimension,
        value,
        sessions: entry.totals.sessions,
        completed: entry.totals.completed,
        weekly: entry.weekly.map((week, i) => ({
          sessions: week.sessions,
          completed: week.completed,
          restSessions: weeklyTotal[i].sessions - week.sessions,
          restCompleted: weeklyTotal[i].completed - week.completed,
        })),
      });
      if (dimension === 'session_device_type') {
        const key = String(value).toLowerCase();
        if (key === 'mobile' || key === 'desktop') {
          devices[key] = {
            sessions: entry.totals.sessions,
            completed: entry.totals.completed,
            bounces: entry.totals.bouncesKnown ? entry.totals.bounces : null,
            avgSeconds: entry.totals.secondsKnown && entry.totals.sessions ? entry.totals.secondsWeighted / entry.totals.sessions : null,
          };
        }
      }
    }
  }

  // Where a stage drop is concentrated: device and referrer splits, both windows.
  const stageSplits = {};
  if (baseline) {
    for (const dimension of ['session_device_type', 'referrer_source']) {
      if (inconsistentDimensions.includes(dimension)) continue;
      const split = new Map();
      for (const row of rows) {
        if (row.dimension !== dimension) continue;
        const bucket = inCurrent(row) ? 'current' : inBaseline(row) ? 'baseline' : null;
        if (!bucket) continue;
        if (!split.has(row.dimension_value)) split.set(row.dimension_value, { current: emptyTotals(), baseline: emptyTotals() });
        addRow(split.get(row.dimension_value)[bucket], row);
      }
      stageSplits[dimension] = split;
    }
  }

  return {
    status: 'ok',
    window: {
      currentStart: isoDay(currentStart), currentEnd: isoDay(latest + DAY), windowDays: CURRENT_DAYS,
      baselineStart: isoDay(baselineStart), baselineEnd: isoDay(currentStart), baselineDays: BASELINE_DAYS,
      changeSince: new Date(currentStart).toISOString(),
    },
    total: { sessions: current.sessions, completed: current.completed },
    // Stage inputs use qualified sessions (raw minus non-buying countries).
    current: qualify(current, excludedCurrent),
    baseline: baseline ? qualify(baseline, excludedBaseline) : null,
    denominator: excludedSet.size ? 'qualified_sessions' : 'sessions',
    excludedSegments: [...excludedSet],
    segments,
    devices,
    stageSplits,
    inconsistentDimensions,
  };
}

const STAGE_FIELDS = { add_to_cart: ['sessions', 'cart'], reach_checkout: ['cart', 'checkout'], complete_checkout: ['checkout', 'completed'] };

/** Pure: where a stage drop is concentrated (largest share of the shortfall). */
function concentrationFor(stageKey, stageSplits) {
  const [fromKey, toKey] = STAGE_FIELDS[stageKey] || [];
  if (!fromKey) return null;
  const map = { sessions: 'sessions', cart: 'cart', checkout: 'checkout', completed: 'completed' };
  let best = null;
  let shortfall = 0;
  for (const [dimension, split] of Object.entries(stageSplits || {})) {
    let dimensionShortfall = 0;
    const parts = [];
    for (const [value, { current, baseline }] of split) {
      const curFrom = current[map[fromKey]]; const curTo = current[map[toKey]];
      const baseFrom = baseline[map[fromKey]]; const baseTo = baseline[map[toKey]];
      if (curFrom < 100 || baseFrom < 100 || curTo > curFrom || baseTo > baseFrom) continue;
      const contribution = curFrom * (baseTo / baseFrom - curTo / curFrom);
      dimensionShortfall += Math.max(0, contribution);
      parts.push({ dimension, value, contribution, currentRate: curTo / curFrom, baselineRate: baseTo / baseFrom, currentDenominator: curFrom });
    }
    for (const part of parts) {
      if (part.contribution <= 0 || dimensionShortfall <= 0) continue;
      const share = part.contribution / dimensionShortfall;
      if (share >= 0.5 && (!best || share > best.share)) { best = { ...part, share }; shortfall = dimensionShortfall; }
    }
  }
  return best && shortfall > 0 ? best : null;
}

async function loadSnapshotRows(prisma, storeId, now) {
  if (!modelReady(prisma, 'funnel_daily_snapshots')) return null;
  return prisma.funnel_daily_snapshots.findMany({
    where: { store_id: storeId, day: { gte: new Date(dayMs(now) - (CURRENT_DAYS + BASELINE_DAYS + SNAPSHOT_MAX_AGE_DAYS + 2) * DAY) } },
    select: { day: true, dimension: true, dimension_value: true, sessions: true, cart_sessions: true,
      checkout_sessions: true, completed_sessions: true, bounces: true, avg_session_seconds: true },
  });
}

// ---------------------------------------------------------------------------
// Web Pixel evidence (pure aggregation over normalized event rows)
// ---------------------------------------------------------------------------

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function topCounts(map, limit, key = 'label') {
  return [...map.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
    .slice(0, limit).map(([label, count]) => ({ [key]: label, count }));
}

const STAGE_INDEX = Object.freeze({ contact: 1, address: 2, shipping: 3 });
const emptyFunnel = () => ({ started: 0, contact: 0, address: 0, shipping: 0, payment: 0, completed: 0 });
const STAGE_KEYS = ['started', 'contact', 'address', 'shipping', 'payment', 'completed'];
const STORE_SIDE_ALERTS = new Set(STORE_SIDE_ALERT_TYPES);

/**
 * Pure: builds checkout, shipping, payment and search evidence from pixel
 * events. Checkouts younger than CHECKOUT_SETTLE_MS are left out so an
 * in-progress checkout is never counted as abandoned.
 *
 * `from`/`to` (ms) restrict the window by each checkout's first event, so a
 * checkout that crosses the boundary is counted once. Record checks (rejected
 * store codes, repeated store-side errors, payment methods of completed
 * orders) use every checkout in the window: their outcome is already known.
 */
function buildPixelEvidence(events, now, { from = -Infinity, to = Infinity } = {}) {
  const checkouts = new Map();
  const searchesByVisitor = new Map();
  const purchasesByVisitor = new Map();
  const zeroQueries = new Map();
  let searchesTotal = 0;
  let searchesZero = 0;
  const sessionCheckout = new Map();
  const checkout = (hash) => {
    if (!checkouts.has(hash)) checkouts.set(hash, { first: Infinity, completed: false, alert: false, paymentAlert: false,
      reachedShipping: false, paymentSubmitted: false, shipping: null, subtotal: null, steps: new Set(), alerts: [], extensionErrors: [],
      device: null, stage: 0, discountCodes: new Set(), discountAlert: false, unknownDiscount: false, storeErrors: new Map(), paymentMethodType: null });
    return checkouts.get(hash);
  };
  for (const event of events) {
    const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
    const at = new Date(event.created_at).getTime();
    if (event.event_type === 'SEARCH_SUBMITTED') {
      if (!Number.isInteger(payload.search_results) || at < from || at >= to) continue;
      searchesTotal += 1;
      const zero = payload.search_results === 0;
      if (zero) {
        searchesZero += 1;
        if (payload.search_query) zeroQueries.set(payload.search_query, (zeroQueries.get(payload.search_query) || 0) + 1);
      }
      if (event.anonymous_id) {
        const visitor = searchesByVisitor.get(event.anonymous_id) || { first: Infinity, anyResults: false };
        visitor.first = Math.min(visitor.first, at);
        if (!zero) visitor.anyResults = true;
        searchesByVisitor.set(event.anonymous_id, visitor);
      }
      continue;
    }
    if (event.event_type === 'PURCHASE_COMPLETED' && event.anonymous_id && at >= from) {
      const list = purchasesByVisitor.get(event.anonymous_id) || [];
      list.push(at);
      purchasesByVisitor.set(event.anonymous_id, list);
    }
    let hash = payload.checkout_token_hash;
    // Shopify sends alerts and extension errors without the checkout. Older
    // pixel builds could not attach it, so join them to the latest checkout
    // seen in the same pixel session.
    if (hash && event.session_id) sessionCheckout.set(event.session_id, hash);
    if (!hash && (event.event_type === 'CHECKOUT_ALERT' || event.event_type === 'CHECKOUT_EXTENSION_ERROR') && event.session_id) {
      hash = sessionCheckout.get(event.session_id);
    }
    if (!hash) continue;
    const record = checkout(hash);
    record.first = Math.min(record.first, at);
    if (!record.device && (payload.device === 'mobile' || payload.device === 'desktop' || payload.device === 'tablet')) record.device = payload.device;
    if (Number.isFinite(payload.shipping)) record.shipping = payload.shipping;
    if (Number.isFinite(payload.subtotal) && payload.subtotal > 0) record.subtotal = payload.subtotal;
    switch (event.event_type) {
      case 'PURCHASE_COMPLETED':
        record.completed = true;
        record.stage = 5;
        if (typeof payload.payment_method_type === 'string') record.paymentMethodType = payload.payment_method_type;
        break;
      case 'CHECKOUT_STEP':
        if (payload.step) record.steps.add(payload.step);
        if (payload.step === 'shipping') record.reachedShipping = true;
        if (STAGE_INDEX[payload.step]) record.stage = Math.max(record.stage, STAGE_INDEX[payload.step]);
        break;
      case 'PAYMENT_INFO_SUBMITTED': record.paymentSubmitted = true; record.reachedShipping = true; record.stage = Math.max(record.stage, 4); break;
      case 'CHECKOUT_ALERT': {
        record.alert = true;
        const label = payload.alert_message || payload.alert_type || 'Unlabelled alert';
        record.alerts.push(label);
        if (/payment/i.test(`${payload.alert_type || ''} ${payload.alert_target || ''}`)) record.paymentAlert = true;
        const alertType = String(payload.alert_type || '').toUpperCase();
        if (alertType === 'DISCOUNT_ERROR') {
          record.discountAlert = true;
          if (payload.discount_code) record.discountCodes.add(payload.discount_code);
          else if (payload.discount_code_known === false) record.unknownDiscount = true;
        } else if (STORE_SIDE_ALERTS.has(alertType)) {
          const message = payload.alert_message || null;
          record.storeErrors.set(`${alertType}\u0000${message || ''}`, { type: alertType, message, target: payload.alert_target || null });
        }
        break;
      }
      case 'CHECKOUT_EXTENSION_ERROR': {
        record.alert = true;
        const extension = payload.extension_app || payload.extension_name || 'Unknown extension';
        record.extensionErrors.push(extension);
        const name = [payload.extension_app, payload.extension_name].filter(Boolean).join(' - ') || extension;
        record.storeErrors.set(`${EXTENSION_ERROR_TYPE}\u0000${name}`, { type: EXTENSION_ERROR_TYPE, message: name, target: payload.extension_target || null });
        break;
      }
      default: break;
    }
  }

  const inWindow = [...checkouts.values()].filter((record) => Number.isFinite(record.first) && record.first >= from && record.first < to);
  const settled = inWindow.filter((record) => now.getTime() - record.first >= CHECKOUT_SETTLE_MS);
  const alertCounts = new Map();
  const extensionCounts = new Map();
  const result = {
    checkoutsObserved: settled.length,
    checkouts: { withAlert: 0, withAlertCompleted: 0, withoutAlert: 0, withoutAlertCompleted: 0 },
    payment: { withPaymentAlert: 0, withPaymentAlertCompleted: 0, withoutPaymentAlert: 0, withoutPaymentAlertCompleted: 0 },
    steps: { started: settled.length, contact: 0, address: 0, shipping: 0, payment: 0, completed: 0 },
  };
  const shippingShares = [];
  for (const record of settled) {
    if (record.alert) {
      result.checkouts.withAlert += 1;
      if (record.completed) result.checkouts.withAlertCompleted += 1;
      new Set(record.alerts).forEach((label) => alertCounts.set(label, (alertCounts.get(label) || 0) + 1));
      new Set(record.extensionErrors).forEach((label) => extensionCounts.set(label, (extensionCounts.get(label) || 0) + 1));
    } else {
      result.checkouts.withoutAlert += 1;
      if (record.completed) result.checkouts.withoutAlertCompleted += 1;
    }
    if (record.paymentSubmitted || record.completed) {
      if (record.paymentAlert) {
        result.payment.withPaymentAlert += 1;
        if (record.completed) result.payment.withPaymentAlertCompleted += 1;
      } else {
        result.payment.withoutPaymentAlert += 1;
        if (record.completed) result.payment.withoutPaymentAlertCompleted += 1;
      }
    }
    ['contact', 'address', 'shipping'].forEach((step) => { if (record.steps.has(step) || record.paymentSubmitted || record.completed) result.steps[step] += 1; });
    if (record.paymentSubmitted || record.completed) result.steps.payment += 1;
    if (record.completed) result.steps.completed += 1;
    if ((record.reachedShipping || record.completed) && Number.isFinite(record.shipping) && Number.isFinite(record.subtotal) && record.subtotal > 0) {
      shippingShares.push({ share: record.shipping / record.subtotal, completed: record.completed });
    }
  }
  result.topAlerts = topCounts(alertCounts, 5);
  result.topExtensionErrors = topCounts(extensionCounts, 5);

  // Monotone step funnel: a checkout that reached a later step passed the earlier ones.
  const stepFunnel = emptyFunnel();
  const stepFunnelByDevice = { mobile: emptyFunnel(), desktop: emptyFunnel() };
  for (const record of settled) {
    const stage = record.completed ? 5 : record.stage;
    for (let i = 0; i <= stage; i += 1) {
      stepFunnel[STAGE_KEYS[i]] += 1;
      if (stepFunnelByDevice[record.device]) stepFunnelByDevice[record.device][STAGE_KEYS[i]] += 1;
    }
  }
  result.stepFunnel = stepFunnel;
  result.stepFunnelByDevice = stepFunnelByDevice;

  const paymentMethodsByDevice = { mobile: { orders: 0, byType: {} }, desktop: { orders: 0, byType: {} } };
  const codes = new Map();
  const errorGroups = new Map();
  const discount = { checkouts: 0, unknownCodeCheckouts: 0 };
  let errorCheckouts = 0;
  for (const record of inWindow) {
    const methods = paymentMethodsByDevice[record.device];
    if (record.completed && record.paymentMethodType && methods) {
      methods.orders += 1;
      methods.byType[record.paymentMethodType] = (methods.byType[record.paymentMethodType] || 0) + 1;
    }
    if (record.discountAlert) {
      discount.checkouts += 1;
      if (record.unknownDiscount && !record.discountCodes.size) discount.unknownCodeCheckouts += 1;
      for (const code of record.discountCodes) {
        const entry = codes.get(code) || { code, checkouts: 0, completed: 0 };
        entry.checkouts += 1;
        if (record.completed) entry.completed += 1;
        codes.set(code, entry);
      }
    }
    if (record.storeErrors.size) {
      errorCheckouts += 1;
      for (const [key, item] of record.storeErrors) {
        const entry = errorGroups.get(key) || { ...item, checkouts: 0, completed: 0 };
        entry.checkouts += 1;
        if (record.completed) entry.completed += 1;
        errorGroups.set(key, entry);
      }
    }
  }
  result.paymentMethodsByDevice = paymentMethodsByDevice;
  result.discountRejections = { ...discount, codes: [...codes.values()].sort((a, b) => b.checkouts - a.checkouts).slice(0, 50) };
  result.storeErrors = { checkouts: errorCheckouts, groups: [...errorGroups.values()].sort((a, b) => b.checkouts - a.checkouts).slice(0, 50) };

  const sortedShares = shippingShares.map((item) => item.share).sort((a, b) => a - b);
  const p75 = quantile(sortedShares, 0.75);
  if (p75 !== null) {
    const threshold = p75 > 0 ? p75 : 0;
    const high = { completed: 0, abandoned: 0 };
    const low = { completed: 0, abandoned: 0 };
    for (const item of shippingShares) {
      const group = item.share > threshold ? high : low;
      if (item.completed) group.completed += 1; else group.abandoned += 1;
    }
    result.shipping = { thresholdShare: threshold, high, low, checkoutsWithShipping: shippingShares.length };
  }

  result.searches = { total: searchesTotal, zeroResult: searchesZero };
  result.topZeroResultQueries = topCounts(new Map([...zeroQueries].filter(([, count]) => count >= 2)), 10, 'query');
  const visitors = { zeroResult: 0, zeroResultPurchased: 0, withResults: 0, withResultsPurchased: 0 };
  for (const [visitorId, visitor] of searchesByVisitor) {
    if (now.getTime() - visitor.first < PURCHASE_FOLLOW_MS) continue;
    const purchased = (purchasesByVisitor.get(visitorId) || []).some((at) => at >= visitor.first && at - visitor.first <= PURCHASE_FOLLOW_MS);
    if (visitor.anyResults) { visitors.withResults += 1; if (purchased) visitors.withResultsPurchased += 1; }
    else { visitors.zeroResult += 1; if (purchased) visitors.zeroResultPurchased += 1; }
  }
  result.visitors = visitors;
  return result;
}

/**
 * Pure: per-product view, add and removal counts from pixel events.
 *   viewers  - distinct visitors who viewed the product
 *   adders   - of those viewers, how many added the product to a cart
 *   adds     - (session, product) pairs with an add to cart
 *   removals - of those pairs, how many removed the product later in the session
 * Visitors are the pixel's anonymous client id (the session when absent).
 */
function buildProductEvidence(events) {
  const products = new Map();
  const product = (id) => {
    if (!products.has(id)) products.set(id, { productId: id, title: null, viewers: new Map(), adders: new Set(), addPairs: new Map(), removedPairs: new Set() });
    return products.get(id);
  };
  for (const event of events) {
    const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
    const id = payload.product_id;
    if (!id) continue;
    const at = new Date(event.created_at).getTime();
    const visitor = event.anonymous_id || event.session_id;
    const session = event.session_id || event.anonymous_id;
    if (!visitor || !Number.isFinite(at)) continue;
    const entry = product(String(id));
    if (payload.product_title) entry.title = payload.product_title;
    if (event.event_type === 'PRODUCT_VIEW') {
      if (!entry.viewers.has(visitor) || entry.viewers.get(visitor) > at) entry.viewers.set(visitor, at);
    } else if (event.event_type === 'ADD_TO_CART') {
      entry.adders.add(visitor);
      if (!entry.addPairs.has(session) || entry.addPairs.get(session) > at) entry.addPairs.set(session, at);
    } else if (event.event_type === 'REMOVE_FROM_CART') {
      const added = entry.addPairs.get(session);
      if (added !== undefined && added <= at) entry.removedPairs.add(session);
    }
  }
  return [...products.values()].map((entry) => ({
    productId: entry.productId,
    title: entry.title,
    viewers: entry.viewers.size,
    adders: [...entry.viewers.keys()].filter((visitor) => entry.adders.has(visitor)).length,
    adds: entry.addPairs.size,
    removals: entry.removedPairs.size,
  })).filter((entry) => entry.viewers > 0 || entry.adds > 0);
}

const PIXEL_EVENT_TYPES_FOR_FUNNEL = ['CHECKOUT_STARTED', 'CHECKOUT_STEP', 'PAYMENT_INFO_SUBMITTED', 'PURCHASE_COMPLETED',
  'CHECKOUT_ALERT', 'CHECKOUT_EXTENSION_ERROR', 'SEARCH_SUBMITTED'];
const PIXEL_PRODUCT_EVENT_TYPES = ['PRODUCT_VIEW', 'ADD_TO_CART', 'REMOVE_FROM_CART'];
const PRODUCT_ROW_CAP = 300000;

async function loadPixelEvidence(prisma, storeId, now) {
  if (!modelReady(prisma, 'store_pixel_connections') || !modelReady(prisma, 'events')) return { status: 'unavailable', connection: null };
  const connection = await prisma.store_pixel_connections.findUnique({
    where: { store_id: storeId }, select: { status: true, last_event_at: true, enabled_at: true },
  }).catch(() => null);
  if (!connection || !connection.last_event_at) return { status: 'not_installed', connection };
  if (now.getTime() - new Date(connection.last_event_at).getTime() > PIXEL_MAX_SILENCE_MS) return { status: 'silent', connection };
  const since = new Date(now.getTime() - CURRENT_DAYS * DAY);
  const previousSince = new Date(since.getTime() - CURRENT_DAYS * DAY);
  const enabledAt = connection.enabled_at ? new Date(connection.enabled_at).getTime() : null;
  // The step comparison needs the pixel live for the whole previous window.
  const baselineCovered = enabledAt !== null && enabledAt <= previousSince.getTime();
  const events = await prisma.events.findMany({
    where: { store_id: storeId, source: PIXEL_SOURCE, created_at: { gte: baselineCovered ? previousSince : since }, event_type: { in: PIXEL_EVENT_TYPES_FOR_FUNNEL } },
    select: { anonymous_id: true, session_id: true, event_type: true, payload: true, created_at: true },
    orderBy: { created_at: 'asc' },
    take: PIXEL_ROW_CAP + 1,
  });
  if (events.length > PIXEL_ROW_CAP) return { status: 'too_many_events', connection };
  const windowDays = enabledAt && enabledAt > since.getTime()
    ? Math.max(1, Math.round((now.getTime() - enabledAt) / DAY)) : CURRENT_DAYS;
  const current = buildPixelEvidence(events, now, { from: since.getTime() });
  const previous = baselineCovered ? buildPixelEvidence(events, now, { from: previousSince.getTime(), to: since.getTime() }) : null;
  return {
    status: 'ok',
    connection,
    window: { currentStart: (enabledAt && enabledAt > since.getTime() ? new Date(enabledAt) : since).toISOString(), currentEnd: now.toISOString(), windowDays },
    previousWindow: previous ? { currentStart: previousSince.toISOString(), currentEnd: since.toISOString(), windowDays: CURRENT_DAYS } : null,
    previousStepFunnel: previous ? previous.stepFunnel : null,
    ...current,
  };
}

/** Product views, cart adds and removals (last 28 days). Own row cap so a busy catalogue never blocks the checkout detectors. */
async function loadProductEvidence(prisma, storeId, now) {
  if (!modelReady(prisma, 'events')) return { status: 'unavailable' };
  const events = await prisma.events.findMany({
    where: { store_id: storeId, source: PIXEL_SOURCE, created_at: { gte: new Date(now.getTime() - CURRENT_DAYS * DAY) }, event_type: { in: PIXEL_PRODUCT_EVENT_TYPES } },
    select: { anonymous_id: true, session_id: true, event_type: true, payload: true, created_at: true },
    orderBy: { created_at: 'asc' },
    take: PRODUCT_ROW_CAP + 1,
  });
  if (events.length > PRODUCT_ROW_CAP) return { status: 'too_many_events' };
  const products = buildProductEvidence(events);
  return {
    status: 'ok',
    products,
    viewEvents: events.filter((event) => event.event_type === 'PRODUCT_VIEW').length,
    cartAdds: products.reduce((sum, item) => sum + item.adds, 0),
  };
}

/**
 * Distinct pixel sessions with a page view per UTC day, and how many of them
 * carried a marketing consent state. Aggregated in SQL so no event rows load.
 */
async function loadPixelSessionDays(prisma, storeId, since) {
  if (typeof prisma?.$queryRaw !== 'function') return null;
  try {
    const rows = await prisma.$queryRaw`SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
      COUNT(DISTINCT session_id)::int AS sessions,
      COUNT(DISTINCT session_id) FILTER (WHERE payload->'consent'->>'marketing' = 'true')::int AS marketing_sessions,
      COUNT(DISTINCT session_id) FILTER (WHERE (payload->'consent'->>'marketing') IS NOT NULL)::int AS consent_known_sessions
      FROM "events"
      WHERE "store_id" = ${storeId}::uuid AND "source" = ${PIXEL_SOURCE} AND "event_type" = 'PAGE_VIEW' AND "created_at" >= ${since}
      GROUP BY 1 ORDER BY 1`;
    return (rows || []).map((row) => ({ day: String(row.day), sessions: Number(row.sessions) || 0,
      marketingSessions: Number(row.marketing_sessions) || 0, consentKnownSessions: Number(row.consent_known_sessions) || 0 }));
  } catch {
    return null;
  }
}

/** ShopifyQL sessions per day (store total) from snapshot rows. */
function shopifySessionsByDay(rows) {
  if (!Array.isArray(rows)) return null;
  const map = new Map();
  for (const row of rows) {
    if (row.dimension !== 'total') continue;
    const day = isoDay(new Date(row.day).getTime());
    map.set(day, (map.get(day) || 0) + (Number(row.sessions) || 0));
  }
  return map;
}

/** Pixel health for the status card and the pixel_tracking_gap detector. */
async function loadPixelHealth(prisma, store, now = new Date(), { connection = undefined, snapshotRows = undefined } = {}) {
  let row = connection;
  if (row === undefined) {
    row = modelReady(prisma, 'store_pixel_connections')
      ? await prisma.store_pixel_connections.findUnique({ where: { store_id: store.id }, select: { status: true, last_event_at: true, enabled_at: true } }).catch(() => null)
      : null;
  }
  if (!row || !row.last_event_at) return buildPixelHealth({ connection: row, now });
  const since = new Date(dayMs(now) - HEALTH_DAYS * DAY);
  const rows = snapshotRows !== undefined ? snapshotRows : await loadSnapshotRows(prisma, store.id, now).catch(() => null);
  const pixelDays = await loadPixelSessionDays(prisma, store.id, since);
  const shopifyDays = shopifySessionsByDay(rows);
  if (shopifyDays) for (const day of [...shopifyDays.keys()]) if (day < isoDay(since.getTime())) shopifyDays.delete(day);
  return buildPixelHealth({ connection: row, now, pixelDays, shopifyDays });
}

/** Status and title of the store's own discount codes (synced discount nodes), keyed by upper-cased code. */
async function loadDiscountCodeStatus(prisma, storeId) {
  const map = new Map();
  if (!modelReady(prisma, 'commerce_resource_records')) return map;
  const rows = await prisma.commerce_resource_records.findMany({
    where: { store_id: storeId, resource_id: 'discount-nodes', active: true }, select: { payload: true }, take: 5000,
  }).catch(() => []);
  for (const row of rows) {
    const discount = row?.payload?.discount;
    const nodes = discount?.codes?.nodes;
    if (!Array.isArray(nodes)) continue;
    for (const node of nodes) {
      if (typeof node?.code === 'string' && node.code) {
        map.set(node.code.toUpperCase(), { status: typeof discount.status === 'string' ? discount.status : null, title: typeof discount.title === 'string' ? discount.title.slice(0, 120) : null });
      }
    }
  }
  return map;
}

// ---------------------------------------------------------------------------
// Admin record evidence
// ---------------------------------------------------------------------------

async function loadAverageOrderValue(prisma, storeId, now) {
  if (!modelReady(prisma, 'orders')) return null;
  const orders = await prisma.orders.findMany({
    where: { store_id: storeId, ordered_at: { gte: new Date(now.getTime() - CURRENT_DAYS * DAY), lt: now } },
    select: { total: true, refunded_total: true, currency: true, recovery_status: true, test_flag: true, cancel_reason: true },
  });
  const live = orders.filter((order) => order.test_flag !== true && !order.cancel_reason &&
    !EXCLUDED_ORDER_STATUSES.has(String(order.recovery_status || '').toLowerCase()) && Number.isFinite(num(order.total)));
  const currencies = [...new Set(live.map((order) => order.currency).filter(Boolean))];
  if (live.length < MIN_AOV_ORDERS || currencies.length !== 1) return null;
  const sum = live.reduce((acc, order) => acc + Math.max(0, num(order.total) - (Number.isFinite(num(order.refunded_total)) ? num(order.refunded_total) : 0)), 0);
  return { value: sum / live.length, currency: currencies[0], ordersCount: live.length };
}

async function loadPaymentEvidence(prisma, storeId, now) {
  if (!modelReady(prisma, 'order_transactions')) return null;
  const rows = await prisma.order_transactions.findMany({
    where: { store_id: storeId, kind: { in: ['SALE', 'AUTHORIZATION'] }, processed_at: { gte: new Date(now.getTime() - CURRENT_DAYS * DAY) } },
    select: { external_order_id: true, status: true, gateway: true, error_code: true },
  });
  if (!rows.length) return null;
  const byOrder = new Map();
  const gateways = new Map();
  const codes = new Map();
  let failedAttempts = 0;
  for (const row of rows) {
    const state = byOrder.get(row.external_order_id) || { success: false, failure: false };
    const status = String(row.status || '').toUpperCase();
    if (status === 'SUCCESS') state.success = true;
    if (status === 'FAILURE' || status === 'ERROR') {
      state.failure = true;
      failedAttempts += 1;
      const gateway = row.gateway || 'unknown gateway';
      gateways.set(gateway, (gateways.get(gateway) || 0) + 1);
      if (row.error_code) codes.set(row.error_code, (codes.get(row.error_code) || 0) + 1);
    }
    byOrder.set(row.external_order_id, state);
  }
  const attempted = [...byOrder.values()];
  return {
    ordersWithPaymentAttempt: attempted.length,
    ordersWithFailure: attempted.filter((state) => state.failure).length,
    failedAttempts,
    topGateways: topCounts(gateways, 5),
    topErrorCodes: topCounts(codes, 5),
  };
}

async function loadOutOfStockCheckouts(prisma, storeId, now, outOfStockVariantIds) {
  if (!outOfStockVariantIds || !outOfStockVariantIds.size || !modelReady(prisma, 'abandoned_carts') || !modelReady(prisma, 'abandoned_cart_items')) return null;
  const carts = await prisma.abandoned_carts.findMany({
    where: { store_id: storeId, abandoned_at: { gte: new Date(now.getTime() - 30 * DAY) }, source_resource: 'abandonedCheckouts',
      source_state: 'available', recovered_at: null, completed_at: null },
    select: { id: true, cart_value: true, currency: true },
  });
  if (!carts.length) return null;
  const items = [];
  for (let i = 0; i < carts.length; i += 5000) {
    items.push(...await prisma.abandoned_cart_items.findMany({
      where: { abandoned_cart_id: { in: carts.slice(i, i + 5000).map((cart) => cart.id) } },
      select: { abandoned_cart_id: true, external_variant_id: true, product_name: true },
    }));
  }
  const affectedCarts = new Set();
  const productCounts = new Map();
  for (const item of items) {
    if (!item.external_variant_id || !outOfStockVariantIds.has(String(item.external_variant_id))) continue;
    affectedCarts.add(item.abandoned_cart_id);
    const key = `${item.abandoned_cart_id}|${item.product_name}`;
    if (!productCounts.has(key)) productCounts.set(key, item.product_name);
  }
  const perProduct = new Map();
  for (const name of productCounts.values()) perProduct.set(name, (perProduct.get(name) || 0) + 1);
  const cartRows = carts.filter((cart) => affectedCarts.has(cart.id));
  const currencies = [...new Set(cartRows.map((cart) => cart.currency).filter(Boolean))];
  const value = currencies.length === 1 ? cartRows.reduce((acc, cart) => acc + Math.max(0, num(cart.cart_value) || 0), 0) : null;
  return {
    checkouts: affectedCarts.size,
    value,
    currency: currencies.length === 1 ? currencies[0] : null,
    products: [...perProduct.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, checkouts]) => ({ name: String(name).slice(0, 120), checkouts })),
  };
}

async function loadStoreChanges(prisma, storeId, since) {
  if (!modelReady(prisma, 'commerce_resource_records')) return [];
  const themes = await prisma.commerce_resource_records.findMany({
    where: { store_id: storeId, resource_id: 'themes', active: true },
    select: { payload: true },
    take: 50,
  }).catch(() => []);
  const changes = [];
  for (const { payload } of themes) {
    if (!payload || String(payload.role || '').toUpperCase() !== 'MAIN') continue;
    const updated = Date.parse(payload.updatedAt);
    if (Number.isFinite(updated) && updated >= Date.parse(since)) {
      changes.push({ kind: 'theme', label: `Live theme "${String(payload.name || 'theme').slice(0, 60)}" was edited or published`, at: new Date(updated).toISOString() });
    }
  }
  return changes;
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

async function loadDisabledTypes(prisma) {
  if (!modelReady(prisma, 'detector_accuracy')) return new Set();
  const rows = await prisma.detector_accuracy.findMany({ where: { status: 'auto_disabled' }, select: { finding_type: true } }).catch(() => []);
  return new Set(rows.map((row) => row.finding_type).filter((type) => STATISTICAL_FUNNEL_TYPES.includes(type)));
}

function isFresh(row, now, maxAgeMs) {
  if (!row || row.status !== 'ok' || !row.last_succeeded_at) return false;
  return now.getTime() - new Date(row.last_succeeded_at).getTime() <= maxAgeMs;
}

/**
 * Evaluate all funnel detectors for one store.
 * @returns {{ findings: object[], diagnostics: object[], evidence: object }}
 */
async function evaluateFunnelFindings(prisma, { store, scope, now = new Date(), domainByKey = new Map(), outOfStockVariantIds = null, disabledTypes = null }) {
  const findings = [];
  const diagnostics = [];
  const observedAt = now.toISOString();
  const disabled = disabledTypes || await loadDisabledTypes(prisma);
  const push = (items) => {
    for (const item of [].concat(items || [])) {
      if (!item) continue;
      if (disabled.has(item.type)) { diagnostics.push({ storeId: store.id, status: 'detector_auto_disabled', finding_type: item.type }); continue; }
      findings.push(item);
    }
  };
  const ordersFresh = isFresh(domainByKey.get('orders'), now, SNAPSHOT_SYNC_MAX_AGE_MS);
  const aov = ordersFresh ? await loadAverageOrderValue(prisma, store.id, now) : null;
  const evidence = { aov, snapshots: null, pixel: null, trafficQuality: null, baselines: null, weeklyTrend: null };
  // Inputs for the per-detector data contracts (leakProgram/detectorContracts).
  const facts = { funnel_snapshots_ok: false, funnel_baseline_available: false, device_split_available: false, pixel_live: false,
    stock_state_known: Boolean(outOfStockVariantIds), pixel_installed: false, pixel_baseline_available: false, product_view_events_available: false };
  const samples = {};
  const cleared = [];
  let snapshotRows;

  // ShopifyQL sessions
  if (isFresh(domainByKey.get('analytics.reports'), now, SNAPSHOT_SYNC_MAX_AGE_MS)) {
    const rows = await loadSnapshotRows(prisma, store.id, now);
    snapshotRows = rows;
    const quality = rows ? buildTrafficQualityEvidence(rows) : null;
    const snap = rows ? buildSnapshotEvidence(rows, now, { exclusions: quality?.exclusions || [], nonBuying: quality?.nonBuying || new Set() }) : { status: 'unavailable' };
    evidence.snapshots = { status: snap.status, window: snap.window || null, current: snap.current || null, baseline: snap.baseline || null,
      denominator: snap.denominator || null, excludedSegments: snap.excludedSegments || [] };
    if (quality) {
      evidence.trafficQuality = quality.summary;
      evidence.baselines = quality.baselines;
      evidence.weeklyTrend = quality.weeklyTrend;
    }
    if (snap.status === 'ok') {
      facts.funnel_snapshots_ok = true;
      facts.funnel_baseline_available = Boolean(snap.baseline);
      facts.device_split_available = Boolean(snap.devices.mobile && snap.devices.desktop && snap.devices.mobile.bounces !== null && snap.devices.desktop.bounces !== null);
      samples.qualified_sessions_28d = snap.current.sessions;
      samples.mobile_sessions_28d = snap.devices.mobile ? snap.devices.mobile.sessions : 0;
      samples.desktop_sessions_28d = snap.devices.desktop ? snap.devices.desktop.sessions : 0;
      push(detectSegmentConversionGaps({ scope, total: snap.total, segments: snap.segments, window: snap.window, aov, observedAt }));
      const changes = snap.baseline ? await loadStoreChanges(prisma, store.id, snap.window.changeSince) : [];
      const drops = snap.baseline ? detectStageRateDrops({ scope, current: snap.current, baseline: snap.baseline, window: snap.window, aov, changes, observedAt }) : [];
      for (const drop of drops) {
        if (snap.denominator === 'qualified_sessions') {
          drop.evidence.denominator = 'qualified_sessions';
          drop.evidence.excludedSegments = snap.excludedSegments.slice(0, 10).map((value) => String(value).slice(0, 80));
          if (drop.evidence.stage === 'add_to_cart') {
            drop.description += ` Sessions from countries that never buy (${snap.excludedSegments.slice(0, 3).join(', ')}) are left out of both periods.`;
          }
        }
        const concentration = concentrationFor(drop.evidence.stage, snap.stageSplits);
        if (concentration) {
          drop.evidence.concentratedIn = { dimension: concentration.dimension, value: String(concentration.value).slice(0, 100),
            sharePct: Math.round(concentration.share * 100), currentRatePct: Number((concentration.currentRate * 100).toFixed(2)),
            baselineRatePct: Number((concentration.baselineRate * 100).toFixed(2)) };
          drop.description += ` Most of the change (${Math.round(concentration.share * 100)}%) is in ${concentration.dimension === 'session_device_type' ? `${String(concentration.value).toLowerCase()} sessions` : `sessions from ${concentration.value}`}: ${(concentration.currentRate * 100).toFixed(1)}% now against ${(concentration.baselineRate * 100).toFixed(1)}% before.`;
        }
      }
      push(drops);
      if (snap.devices.mobile && snap.devices.desktop && snap.devices.mobile.bounces !== null && snap.devices.desktop.bounces !== null) {
        push(detectMobileEngagementGap({ scope, mobile: snap.devices.mobile, desktop: snap.devices.desktop, window: snap.window, aov, observedAt }));
      }
      if (snap.inconsistentDimensions.length) diagnostics.push({ storeId: store.id, status: 'funnel_split_incomplete', dimensions: snap.inconsistentDimensions });
    } else diagnostics.push({ storeId: store.id, status: `funnel_snapshots_${snap.status}` });
  }

  // Web Pixel
  const pixel = await loadPixelEvidence(prisma, store.id, now);
  evidence.pixel = { status: pixel.status, window: pixel.window || null, checkoutsObserved: pixel.checkoutsObserved ?? null, steps: pixel.steps || null,
    stepFunnel: pixel.stepFunnel || null, previousStepFunnel: pixel.previousStepFunnel || null, health: null };
  // Pixel health (Phase 5): coverage against Shopify sessions, consent, silence.
  if (pixel.status !== 'unavailable') {
    try {
      // Reuses the snapshot rows when the ShopifyQL block read them; otherwise reads the day totals itself.
      const health = await loadPixelHealth(prisma, store, now, { connection: pixel.connection, snapshotRows });
      evidence.pixel.health = health;
      facts.pixel_installed = !['not_installed', 'failed'].includes(health.status);
      const gap = detectPixelTrackingGap({ scope, health, observedAt });
      if (gap) push(gap);
      else if (['healthy', 'healthy_coverage_unmeasured'].includes(health.status)) cleared.push(FUNNEL_TYPES.PIXEL_TRACKING_GAP);
    } catch (error) {
      diagnostics.push({ storeId: store.id, status: 'pixel_health_failed', error_code: String(error?.code || error?.name || 'error').slice(0, 60) });
    }
  }
  if (pixel.status === 'ok') {
    facts.pixel_live = true;
    facts.pixel_baseline_available = Boolean(pixel.previousStepFunnel);
    samples.pixel_checkouts = Number.isFinite(pixel.checkoutsObserved) ? pixel.checkoutsObserved : 0;
    samples.pixel_searches = Number.isFinite(pixel.searches?.total) ? pixel.searches.total : 0;
    samples.pixel_checkouts_previous = pixel.previousStepFunnel ? pixel.previousStepFunnel.started : 0;
    samples.pixel_mobile_checkouts = pixel.stepFunnelByDevice?.mobile.started ?? 0;
    samples.pixel_desktop_checkouts = pixel.stepFunnelByDevice?.desktop.started ?? 0;
    samples.pixel_mobile_orders_with_method = pixel.paymentMethodsByDevice?.mobile.orders ?? 0;
    samples.pixel_desktop_orders_with_method = pixel.paymentMethodsByDevice?.desktop.orders ?? 0;
    if (pixel.shipping) push(detectShippingCostShock({ scope, ...pixel.shipping, window: pixel.window, aov, observedAt }));
    push(detectCheckoutErrors({ scope, checkouts: pixel.checkouts, topAlerts: pixel.topAlerts, topExtensionErrors: pixel.topExtensionErrors, window: pixel.window, aov, observedAt }));
    push(detectZeroResultSearches({ scope, searches: pixel.searches, visitors: pixel.visitors, topQueries: pixel.topZeroResultQueries, window: pixel.window, aov, observedAt }));
    // Phase 5 checkout "why" detectors.
    if (pixel.previousStepFunnel) {
      push(detectCheckoutStepDropoff({ scope, current: pixel.stepFunnel, previous: pixel.previousStepFunnel, window: pixel.window, previousWindow: pixel.previousWindow, observedAt }));
    }
    push(detectCheckoutDeviceFriction({ scope, byDevice: pixel.stepFunnelByDevice, window: pixel.window, observedAt }));
    push(detectPaymentMethodDeviceGap({ scope, methods: pixel.paymentMethodsByDevice, window: pixel.window, observedAt }));
    push(detectRecurringCheckoutErrors({ scope, storeErrors: pixel.storeErrors, window: pixel.window, observedAt }));
    if (pixel.discountRejections?.codes?.length) {
      const codeStatus = await loadDiscountCodeStatus(prisma, store.id);
      push(detectDiscountCodeRejected({ scope, rejections: pixel.discountRejections, codeStatus, window: pixel.window, observedAt }));
    }
    const products = await loadProductEvidence(prisma, store.id, now).catch(() => ({ status: 'failed' }));
    if (products.status === 'ok') {
      facts.product_view_events_available = products.viewEvents > 0;
      samples.pixel_product_view_events = products.viewEvents;
      samples.pixel_cart_adds = products.cartAdds;
      push(detectProductViewToCartGap({ scope, products: products.products, window: pixel.window, observedAt }));
      push(detectCartRemovals({ scope, products: products.products, window: pixel.window, observedAt }));
    } else diagnostics.push({ storeId: store.id, status: `pixel_products_${products.status}` });
  } else if (['silent', 'too_many_events'].includes(pixel.status)) diagnostics.push({ storeId: store.id, status: `pixel_${pixel.status}` });

  // Payment attempts (Admin) plus the pixel payment step when available
  const transactionsFresh = isFresh(domainByKey.get('transactions'), now, SNAPSHOT_SYNC_MAX_AGE_MS);
  const payments = transactionsFresh ? await loadPaymentEvidence(prisma, store.id, now) : null;
  if (transactionsFresh) samples.orders_with_payment_attempt = payments ? payments.ordersWithPaymentAttempt : 0;
  if (payments || pixel.status === 'ok') {
    push(detectPaymentFailures({ scope, transactions: payments, pixel: pixel.status === 'ok' ? pixel.payment : null,
      window: { currentStart: isoDay(now.getTime() - CURRENT_DAYS * DAY), currentEnd: isoDay(now.getTime()), windowDays: CURRENT_DAYS }, aov, observedAt }));
  }

  // Out-of-stock items inside open abandoned checkouts
  if (outOfStockVariantIds && outOfStockVariantIds.size) {
    const oos = await loadOutOfStockCheckouts(prisma, store.id, now, outOfStockVariantIds);
    if (oos) {
      push(detectOutOfStockInAbandonedCheckouts({ scope, ...oos,
        window: { currentStart: isoDay(now.getTime() - 30 * DAY), currentEnd: isoDay(now.getTime()), windowDays: 30 }, observedAt }));
    }
  }

  return { findings, diagnostics, evidence, cleared, contract: { facts, samples } };
}

/**
 * Pure: traffic quality, rolling baselines and the partial-week trend from the
 * same snapshot rows. Never throws; a failure leaves the detectors on raw
 * sessions exactly as before.
 */
function buildTrafficQualityEvidence(rows) {
  try {
    const classification = trafficQuality.classifyTrafficSegments(rows);
    if (classification.status !== 'ok') return { exclusions: [], nonBuying: new Set(), summary: { status: classification.status } };
    const nonBuying = new Set(classification.segments.filter((segment) => segment.nonBuying).map((segment) => `${segment.dimension}\u0000${segment.value}`));
    const reconciliation = trafficQuality.reconcileQualified(rows, classification);
    const flagged = classification.segments.filter((segment) => segment.class !== 'qualified');
    const daily = trafficQuality.qualifiedDaily(rows, classification.exclusions);
    return {
      exclusions: classification.exclusions,
      nonBuying,
      summary: {
        status: 'ok',
        window: classification.window,
        rawSessions: classification.store.sessions,
        qualifiedSessions: classification.store.sessions - classification.segments.filter((segment) => segment.excluded).reduce((sum, segment) => sum + segment.sessions, 0),
        exclusions: classification.exclusions,
        signature: classification.signature,
        segments: flagged.slice(0, 20),
        reconciliation,
      },
      baselines: buildFunnelBaselines(rows, { exclusions: classification.exclusions, nonBuying }),
      weeklyTrend: compareCurrentPeriod(daily, { comparisonWeeks: 4 }),
    };
  } catch (error) {
    return { exclusions: [], nonBuying: new Set(), summary: { status: 'failed', error_code: String(error?.code || error?.name || 'error').slice(0, 60) } };
  }
}

module.exports = {
  CURRENT_DAYS,
  BASELINE_DAYS,
  buildSnapshotEvidence,
  buildTrafficQualityEvidence,
  buildPixelEvidence,
  concentrationFor,
  loadPixelEvidence,
  buildProductEvidence,
  loadProductEvidence,
  loadPixelSessionDays,
  loadPixelHealth,
  loadDiscountCodeStatus,
  shopifySessionsByDay,
  loadAverageOrderValue,
  loadPaymentEvidence,
  loadOutOfStockCheckouts,
  loadDisabledTypes,
  evaluateFunnelFindings,
  FUNNEL_TYPES,
};
