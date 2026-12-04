'use strict';

// Per-detector data contracts (revenue-leak program, Phase 1, exit gate 1.5).
//
// A detector that emits nothing has only proved something when it had the data
// to look. Each contract declares what a detector needs before its silence may
// be read as "nothing found":
//   resources - sync domains that must have succeeded recently (maxAgeHours)
//   requires  - named preconditions the evaluation establishes (facts)
//   minSample - minimum counts (samples) below which no conclusion is possible
// assessDetectors() turns a store's facts, samples and ledger rows into one of:
//   detected       - the detector reported a finding
//   not_detected   - the contract was met and nothing was found
//   cannot_assess  - the contract was not met (or the detector has no contract);
//                    the reasons say what is missing. Never shown as all-clear.
// A detector without a contract is always cannot_assess (no_data_contract).
//
// Pure. Thresholds come from the detectors themselves where they exist, so a
// contract cannot drift from the rule it protects.

const { TYPES } = require('../intelligenceFindingsEngine');
const { FUNNEL_TYPES } = require('../funnelFindingContract');

const STATES = Object.freeze({ DETECTED: 'detected', NOT_DETECTED: 'not_detected', CANNOT_ASSESS: 'cannot_assess' });
const HOUR = 3600000;

// Mirrors of detector thresholds (intelligenceFindingsEngine defaults and
// funnelLeakDetectors.RULES). detectorContracts.test.js pins them to the source.
const ENGINE_MINIMUMS = Object.freeze({ orders: 10, customers: 20, refunds: 1 });
const FUNNEL_MINIMUMS = Object.freeze({
  segmentSessions: 300,
  stageSessions: 300,
  mobileSessions: 300,
  pixelCheckouts: 30, // shipping shock and checkout errors each need two groups of 15
  paymentOrders: 20,
  searches: 20,
});

const res = (domain, maxAgeHours) => ({ domain, maxAgeHours });
const min = (key, value, label) => ({ key, min: value, label });

const CONTRACTS = Object.freeze({
  // ---- intelligenceFindingsEngine ----------------------------------------
  [TYPES.INTEGRATION_FAILURE]: {
    description: 'Store connection, sync recency and webhook registration state.',
    resources: [], requires: ['store_connected'], minSample: [],
  },
  [TYPES.REVENUE_CHANGE]: {
    description: 'Net revenue, last 7 days against the 7 before, from certified order history.',
    resources: [res('orders', 48)],
    requires: ['sync_verified', 'order_coverage_certified', 'single_currency_orders'],
    minSample: [min('orders_current', ENGINE_MINIMUMS.orders, 'orders in the last 7 days'), min('orders_previous', ENGINE_MINIMUMS.orders, 'orders in the 7 days before')],
  },
  [TYPES.ORDER_VOLUME_CHANGE]: {
    description: 'Order count, last 7 days against the 7 before, from certified order history.',
    resources: [res('orders', 48)],
    requires: ['sync_verified', 'order_coverage_certified', 'single_currency_orders'],
    minSample: [min('orders_current', ENGINE_MINIMUMS.orders, 'orders in the last 7 days'), min('orders_previous', ENGINE_MINIMUMS.orders, 'orders in the 7 days before')],
  },
  [TYPES.RETURNING_CUSTOMER_CHANGE]: {
    description: 'Share of returning buyers, last 7 days against the 7 before.',
    resources: [res('orders', 48), res('customers', 72)],
    requires: ['sync_verified', 'order_coverage_certified', 'single_currency_orders', 'customer_lifetime_verified'],
    minSample: [min('buyers_current', ENGINE_MINIMUMS.customers, 'buyers in the last 7 days'), min('buyers_previous', ENGINE_MINIMUMS.customers, 'buyers in the 7 days before')],
  },
  [TYPES.REFUND_INCREASE]: {
    description: 'Refund count and value, last 7 days against the 7 before.',
    resources: [res('refunds', 48)],
    requires: ['sync_verified', 'order_coverage_certified', 'refund_history_complete', 'single_currency_refunds'],
    minSample: [min('refunds_current', ENGINE_MINIMUMS.refunds, 'refunds in the last 7 days'), min('refunds_previous', ENGINE_MINIMUMS.refunds, 'refunds in the 7 days before')],
  },
  [TYPES.NO_RECENT_ORDERS]: {
    description: 'No orders in a certified 7-day window.',
    resources: [res('orders', 48)],
    requires: ['sync_verified', 'order_coverage_certified'],
    minSample: [],
  },
  [TYPES.STOREFRONT_DOMAIN_UNCONFIGURED]: {
    description: 'Primary domain still on myshopify.com.',
    resources: [res('store_domains', 72)],
    requires: ['sync_verified', 'store_profile_present'],
    minSample: [],
  },
  [TYPES.PRODUCTS_UNPUBLISHED_OR_UNAVAILABLE]: {
    description: 'Share of the catalog that is not active.',
    resources: [res('products', 48)],
    requires: ['sync_verified'],
    minSample: [min('products_total', 1, 'products')],
  },
  [TYPES.NO_RECORDED_TRAFFIC]: {
    description: 'Zero human sessions in a covered window (ShopifyQL).',
    resources: [res('analytics.reports', 48)],
    requires: ['sync_verified', 'traffic_evaluated'],
    minSample: [],
  },
  [TYPES.TRAFFIC_WITHOUT_ORDERS]: {
    description: 'Human sessions recorded alongside zero orders in a certified window.',
    resources: [res('analytics.reports', 48), res('orders', 48)],
    requires: ['sync_verified', 'traffic_evaluated', 'order_coverage_certified'],
    minSample: [],
  },
  [TYPES.ABANDONED_CHECKOUTS_OPEN]: {
    description: 'Open abandoned checkouts in the last 30 days.',
    resources: [res('abandoned_checkouts', 48)],
    requires: ['sync_verified'],
    minSample: [],
  },
  [TYPES.INVENTORY_STOCKOUTS]: {
    description: 'Tracked physical variants at or below zero available.',
    resources: [res('inventory', 48), res('products', 48)],
    requires: ['sync_verified'],
    minSample: [min('products_total', 1, 'products')],
  },
  [TYPES.UNFULFILLED_ORDERS_BACKLOG]: {
    description: 'Paid orders unfulfilled for more than 48 hours.',
    resources: [res('fulfillments', 48), res('orders', 48)],
    requires: ['sync_verified', 'order_coverage_certified'],
    minSample: [],
  },
  [TYPES.NO_STOREFRONT_EVENTS]: {
    description: 'No storefront events received. Not run by the findings pass.',
    resources: [], requires: ['storefront_events_evaluated'], minSample: [],
  },
  [TYPES.ACTIVE_PRODUCTS_ZERO_PRICE]: {
    description: 'Active products with a variant priced at zero.',
    resources: [res('products', 48)],
    requires: ['sync_verified'],
    minSample: [min('products_total', 1, 'products')],
  },

  // ---- funnelLeakDetectors -------------------------------------------------
  [FUNNEL_TYPES.SEGMENT_CONVERSION_GAP]: {
    description: 'A traffic segment converting clearly below the rest of the store (28 days).',
    resources: [res('analytics.reports', 48)],
    requires: ['sync_verified', 'funnel_snapshots_ok'],
    minSample: [min('qualified_sessions_28d', FUNNEL_MINIMUMS.segmentSessions, 'qualified sessions in 28 days')],
  },
  [FUNNEL_TYPES.STAGE_RATE_DROP]: {
    description: 'A funnel stage rate below the store\'s own 35-day baseline.',
    resources: [res('analytics.reports', 48)],
    requires: ['sync_verified', 'funnel_snapshots_ok', 'funnel_baseline_available'],
    minSample: [min('qualified_sessions_28d', FUNNEL_MINIMUMS.stageSessions, 'qualified sessions in 28 days')],
  },
  [FUNNEL_TYPES.MOBILE_ENGAGEMENT_GAP]: {
    description: 'Mobile bounce rate clearly above desktop.',
    resources: [res('analytics.reports', 48)],
    requires: ['sync_verified', 'funnel_snapshots_ok', 'device_split_available'],
    minSample: [min('mobile_sessions_28d', FUNNEL_MINIMUMS.mobileSessions, 'mobile sessions in 28 days'), min('desktop_sessions_28d', FUNNEL_MINIMUMS.mobileSessions, 'desktop sessions in 28 days')],
  },
  [FUNNEL_TYPES.SHIPPING_COST_SHOCK]: {
    description: 'Checkouts abandoned after the shipping rate appears (Revluma Web Pixel).',
    resources: [],
    requires: ['sync_verified', 'pixel_live'],
    minSample: [min('pixel_checkouts', FUNNEL_MINIMUMS.pixelCheckouts, 'checkouts observed by the pixel')],
  },
  [FUNNEL_TYPES.CHECKOUT_ERRORS]: {
    description: 'Checkout alerts or extension errors followed by abandonment (Revluma Web Pixel).',
    resources: [],
    requires: ['sync_verified', 'pixel_live'],
    minSample: [min('pixel_checkouts', FUNNEL_MINIMUMS.pixelCheckouts, 'checkouts observed by the pixel')],
  },
  [FUNNEL_TYPES.PAYMENT_FAILURES]: {
    description: 'Failed payment attempts (order transactions, plus the pixel payment step when live).',
    resources: [res('transactions', 48)],
    requires: ['sync_verified'],
    minSample: [min('orders_with_payment_attempt', FUNNEL_MINIMUMS.paymentOrders, 'orders with a payment attempt in 28 days')],
  },
  [FUNNEL_TYPES.OUT_OF_STOCK_ITEMS]: {
    description: 'Open abandoned checkouts containing out-of-stock variants.',
    resources: [res('abandoned_checkouts', 48), res('inventory', 48)],
    requires: ['sync_verified', 'stock_state_known'],
    minSample: [],
  },
  [FUNNEL_TYPES.ZERO_RESULT_SEARCHES]: {
    description: 'Storefront searches returning no results (Revluma Web Pixel).',
    resources: [],
    requires: ['sync_verified', 'pixel_live'],
    minSample: [min('pixel_searches', FUNNEL_MINIMUMS.searches, 'searches observed by the pixel')],
  },
});

const FACT_LABELS = Object.freeze({
  store_connected: 'the store is connected',
  sync_verified: 'a verified sync with all webhooks registered',
  order_coverage_certified: 'certified order history covering both windows',
  single_currency_orders: 'orders in a single currency',
  single_currency_refunds: 'refunds in a single currency',
  customer_lifetime_verified: 'verified customer purchase history',
  refund_history_complete: 'a complete refund sync',
  store_profile_present: 'the store profile',
  traffic_evaluated: 'covered ShopifyQL session days',
  funnel_snapshots_ok: 'fresh and complete ShopifyQL funnel snapshots',
  funnel_baseline_available: 'a complete 35-day funnel baseline',
  device_split_available: 'a complete device split with bounce data',
  pixel_live: 'the Revluma Web Pixel receiving events',
  stock_state_known: 'the current stock state of tracked variants',
  storefront_events_evaluated: 'this detector being run by the findings pass',
});

function domainState(row, maxAgeHours, now) {
  if (!row) return { ok: false, code: 'resource_not_synced' };
  if (row.status === 'blocked_by_auth_or_unsupported') return { ok: false, code: 'resource_unavailable' };
  if (!row.last_succeeded_at) return { ok: false, code: row.status === 'failed' ? 'resource_failed' : 'resource_not_synced' };
  const age = now.getTime() - new Date(row.last_succeeded_at).getTime();
  if (!Number.isFinite(age)) return { ok: false, code: 'resource_not_synced' };
  if (age > maxAgeHours * HOUR) return { ok: false, code: 'resource_stale', ageHours: Math.round(age / HOUR) };
  return { ok: true };
}

/**
 * Check one detector's contract.
 * @param {string} type finding type
 * @param {{ now?: Date, domainByKey?: Map, facts?: object, samples?: object }} context
 * @returns {{ met: boolean, reasons: Array<{ code, ... }> }}
 */
function checkContract(type, { now = new Date(), domainByKey = new Map(), facts = {}, samples = {} } = {}) {
  const contract = CONTRACTS[type];
  if (!contract) return { met: false, reasons: [{ code: 'no_data_contract', detail: 'This detector declares no data contract.' }] };
  const reasons = [];
  for (const { domain, maxAgeHours } of contract.resources) {
    const state = domainState(domainByKey.get(domain), maxAgeHours, now);
    if (!state.ok) reasons.push({ code: state.code, resource: domain, maxAgeHours, ...(state.ageHours ? { ageHours: state.ageHours } : {}) });
  }
  for (const fact of contract.requires) {
    if (facts[fact] === true) continue;
    reasons.push({ code: facts[fact] === false ? 'precondition_not_met' : 'precondition_unknown', precondition: fact, detail: `Needs ${FACT_LABELS[fact] || fact}.` });
  }
  for (const { key, min: minimum, label } of contract.minSample) {
    const value = samples[key];
    if (!Number.isFinite(value)) reasons.push({ code: 'sample_unknown', sample: key, minimum, detail: `Needs at least ${minimum} ${label}; the count is unknown.` });
    else if (value < minimum) reasons.push({ code: 'sample_below_minimum', sample: key, minimum, observed: value, detail: `Needs at least ${minimum} ${label}; ${value} available.` });
  }
  return { met: reasons.length === 0, reasons };
}

/**
 * Assess every detector type for one store.
 * @param {string[]} types detector types to report (normally every known type)
 * @param {{ findingTypes?: Iterable<string>, now, domainByKey, facts, samples, storeId? }} context
 */
function assessDetectors(types, context = {}) {
  const found = new Set(context.findingTypes || []);
  return [...new Set(types)].map((type) => {
    const { met, reasons } = checkContract(type, context);
    const state = found.has(type) ? STATES.DETECTED : met ? STATES.NOT_DETECTED : STATES.CANNOT_ASSESS;
    return {
      ...(context.storeId ? { storeId: context.storeId } : {}),
      type,
      state,
      contract: CONTRACTS[type] ? 'declared' : 'missing',
      contract_met: met,
      reasons: state === STATES.NOT_DETECTED ? [] : reasons.slice(0, 8),
    };
  });
}

/** Counts by state, for logs and the replay summary. */
function summarizeAssessments(assessments) {
  const summary = { detected: 0, not_detected: 0, cannot_assess: 0, missing_contracts: 0 };
  for (const item of assessments || []) {
    summary[item.state] = (summary[item.state] || 0) + 1;
    if (item.contract === 'missing') summary.missing_contracts += 1;
  }
  return summary;
}

module.exports = {
  STATES,
  CONTRACTS,
  ENGINE_MINIMUMS,
  FUNNEL_MINIMUMS,
  FACT_LABELS,
  checkContract,
  assessDetectors,
  summarizeAssessments,
};
