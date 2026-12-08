'use strict';
const {
  TYPES,
  EVALUATION_STATES,
  SIGNAL_CATEGORIES,
  detectIntegrationFailure,
  detectRevenueChange,
  detectOrderVolumeChange,
  detectReturningCustomerChange,
  detectRefundIncrease,
  detectNoRecentOrders,
  detectStorefrontDomainUnconfigured,
  detectProductsUnpublishedOrUnavailable,
  detectNoRecordedTraffic,
  detectTrafficWithoutOrders,
  detectOpenAbandonedCheckouts,
  detectInventoryStockouts,
  detectActiveProductsZeroPrice,
  detectUnfulfilledOrdersBacklog,
  prioritizeFindings,
  INVENTORY_STOCKOUT_METHOD,
} = require('./intelligenceFindingsEngine');
const { QUALIFIED_DIMENSION } = require('./leakProgram/trafficQuality');

/**
 * Qualified sessions for the evaluated days: ShopifyQL's own count without the
 * non-buying segments (stored by the funnel sync under one exclusion signature).
 * Null unless the newest signature covers every evaluated day, so a partial
 * reference is never mixed with raw days.
 */
function qualifiedSessionsFor(rows, coveredDays, rawSessions) {
  const qualified = rows.filter(row => row.dimension === QUALIFIED_DIMENSION && row.dimension_value);
  if (!qualified.length) return null;
  const latest = qualified.reduce((a, b) => (new Date(b.day) > new Date(a.day) ? b : a)).dimension_value;
  const bySignature = qualified.filter(row => row.dimension_value === latest);
  const days = new Set(bySignature.map(row => new Date(row.day).getTime()));
  if (!coveredDays.every(day => days.has(day))) return null;
  const qualifiedSessions = bySignature.filter(row => coveredDays.includes(new Date(row.day).getTime()))
    .reduce((sum, row) => sum + (Number.isInteger(row.sessions) ? row.sessions : 0), 0);
  return {
    qualifiedSessions,
    excludedSessions: Math.max(0, rawSessions - qualifiedSessions),
    excludedSegments: String(latest).startsWith('excl:') ? String(latest).slice(5).split('|').filter(Boolean) : [],
  };
}
const { assessDetectors, summarizeAssessments } = require('./leakProgram/detectorContracts');
const { FUNNEL_FINDING_TYPES } = require('./funnelFindingContract');
const { LEAK_FINDING_TYPES, UNASSESSABLE_TYPES } = require('./leakDetectorContract');
const { evaluateWaveAFindings } = require('./leakWaveAService');
const { evaluateWaveBFindings } = require('./leakWaveBService');
const { attachContracts } = require('./findingContractV2');

const { TRUSTED_SOURCE } = require('./intelligenceOrderCoverage');

const DAY = 86400000;
const { evaluateFunnelFindings, loadDisabledTypes } = require('./funnelEvidenceService');
const STALE_THRESHOLD_MS = 48 * 3600_000;
const UNFULFILLED_AGE_HOURS = 48;
const UNFULFILLED_LOOKBACK_DAYS = 60;
const EXCLUDED_RECOVERY_STATUSES = new Set(['cancelled', 'canceled', 'voided', 'deleted']);
const UNFULFILLED_STATUSES = new Set(['UNFULFILLED', 'PARTIALLY_FULFILLED', 'IN_PROGRESS', 'ON_HOLD']);

const windowIso = ms => new Date(ms).toISOString();
const sameCurrency = rows => [...new Set(rows.map(row => row.currency))];
const safeNumber = value => Number(value);
const verifiedSync = store => ['active', 'connected'].includes(store.status) && Boolean(store.last_synced_at);
// Positive freshness: the domain's sync row exists, succeeded, and is recent.
// A missing row lets a detector run but never lets it clear a finding.
const positivelyFresh = sync => Boolean(sync) && sync.state === 'fresh';

function isoOrNull(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function domainFreshness(row, now) {
  if (!row) return { state: EVALUATION_STATES.NOT_EVALUATED, syncedAt: null, errorCode: null };
  const status = String(row.status || '').toLowerCase();
  const capability = String(row.capability_state || '').toLowerCase();
  const syncedAt = isoOrNull(row.last_succeeded_at);
  if (status === 'failed' || status === 'error') {
    return {
      state: EVALUATION_STATES.EVALUATION_FAILED,
      syncedAt,
      errorCode: row.error_code || 'SYNC_FAILED',
    };
  }
  if (['unauthorized', 'missing_scope', 'unsupported', 'blocked_by_auth_or_unsupported'].includes(status) ||
      ['unauthorized', 'missing_scope', 'unsupported'].includes(capability)) {
    return {
      state: EVALUATION_STATES.NOT_EVALUATED,
      syncedAt,
      errorCode: row.error_code || capability || status,
    };
  }
  if (status === 'ok' || status === 'succeeded') {
    if (!syncedAt) return { state: EVALUATION_STATES.NOT_EVALUATED, syncedAt: null, errorCode: null };
    const ageMs = now.getTime() - Date.parse(syncedAt);
    if (ageMs > STALE_THRESHOLD_MS) {
      return { state: EVALUATION_STATES.STALE, syncedAt, errorCode: null };
    }
    return { state: 'fresh', syncedAt, errorCode: null };
  }
  return { state: EVALUATION_STATES.NOT_EVALUATED, syncedAt, errorCode: row.error_code || null };
}

function summarizeSignals(signals, { now, periodDays }) {
  const counts = {
    total_signals: signals.length,
    evaluated_count: 0,
    verified_findings_count: 0,
    not_detected_count: 0,
    not_evaluated_count: 0,
    failed_count: 0,
    stale_count: 0,
  };
  for (const sig of signals) {
    if (sig.state === EVALUATION_STATES.VERIFIED) {
      counts.evaluated_count += 1;
      counts.verified_findings_count += 1;
    } else if (sig.state === EVALUATION_STATES.NOT_DETECTED) {
      counts.evaluated_count += 1;
      counts.not_detected_count += 1;
    } else if (sig.state === EVALUATION_STATES.NOT_EVALUATED) {
      counts.not_evaluated_count += 1;
    } else if (sig.state === EVALUATION_STATES.EVALUATION_FAILED) {
      counts.failed_count += 1;
    } else if (sig.state === EVALUATION_STATES.STALE) {
      counts.stale_count += 1;
    }
  }
  const incomplete = counts.not_evaluated_count > 0 || counts.failed_count > 0 || counts.stale_count > 0;
  return {
    contract_version: 'signal-evaluation-coverage-v1',
    evaluated_at: now.toISOString(),
    period_days: periodDays,
    complete: !incomplete && counts.total_signals > 0,
    incomplete,
    summary: counts,
    signals,
  };
}

/**
 * Pure read-only signal evaluation coverage summary built from synchronized
 * domain states, coverage records, and active verified findings. Used by
 * Command Center so every read transparently distinguishes evaluated signals
 * from unevaluated, failed, or stale categories without performing writes.
 */
function buildSignalEvaluationSummary({
  store = null,
  domainRows = [],
  storeProfile = null,
  coverage = null,
  activeFindings = [],
  now = new Date(),
  periodDays = 7,
} = {}) {
  const byDomain = new Map((domainRows || []).map(row => [row.domain, row]));
  const findingTypes = new Set((activeFindings || []).map(item => item.type));
  const evaluatedAtIso = now.toISOString();

  if (!store) {
    const signals = [
      { id: 'storefront_readiness', label: 'Storefront readiness', category: SIGNAL_CATEGORIES.STOREFRONT_READINESS, state: EVALUATION_STATES.NOT_EVALUATED, finding_types: [], source: 'store_profiles, store_domains', last_evaluated_at: null, reason: 'No connected store is available to evaluate.' },
      { id: 'traffic_acquisition', label: 'Traffic & acquisition', category: SIGNAL_CATEGORIES.TRAFFIC_ACQUISITION, state: EVALUATION_STATES.NOT_EVALUATED, finding_types: [], source: 'analytics.reports', last_evaluated_at: null, reason: 'No connected store is available to evaluate.' },
      { id: 'sales_revenue', label: 'Sales & revenue', category: SIGNAL_CATEGORIES.SALES_REVENUE, state: EVALUATION_STATES.NOT_EVALUATED, finding_types: [], source: 'orders', last_evaluated_at: null, reason: 'No connected store is available to evaluate.' },
      { id: 'conversion_purchasing', label: 'Conversion & purchasing', category: SIGNAL_CATEGORIES.CONVERSION_PURCHASING, state: EVALUATION_STATES.NOT_EVALUATED, finding_types: [], source: 'abandoned_carts', last_evaluated_at: null, reason: 'No connected store is available to evaluate.' },
      { id: 'product_inventory', label: 'Product & inventory', category: SIGNAL_CATEGORIES.PRODUCT_INVENTORY, state: EVALUATION_STATES.NOT_EVALUATED, finding_types: [], source: 'products, inventory_levels', last_evaluated_at: null, reason: 'No connected store is available to evaluate.' },
      { id: 'customer_fulfillment', label: 'Customer & fulfillment', category: SIGNAL_CATEGORIES.CUSTOMER_FULFILLMENT, state: EVALUATION_STATES.NOT_EVALUATED, finding_types: [], source: 'orders, order_fulfillments, order_refunds', last_evaluated_at: null, reason: 'No connected store is available to evaluate.' },
    ];
    return summarizeSignals(signals, { now, periodDays });
  }

  const signals = [];

  // 1. Storefront readiness
  const domainCheck = domainFreshness(byDomain.get('store_domains'), now);
  const storefrontFindings = [TYPES.STOREFRONT_DOMAIN_UNCONFIGURED, TYPES.PRODUCTS_UNPUBLISHED_OR_UNAVAILABLE].filter(t => findingTypes.has(t));
  if (storefrontFindings.length > 0) {
    signals.push({
      id: 'storefront_readiness',
      label: 'Storefront readiness',
      category: SIGNAL_CATEGORIES.STOREFRONT_READINESS,
      state: EVALUATION_STATES.VERIFIED,
      finding_types: storefrontFindings,
      source: 'store_profiles, store_domains',
      last_evaluated_at: domainCheck.syncedAt || evaluatedAtIso,
      reason: 'Verified storefront readiness issue detected from synchronized domain and catalog records.',
    });
  } else if (domainCheck.state === EVALUATION_STATES.EVALUATION_FAILED) {
    signals.push({
      id: 'storefront_readiness',
      label: 'Storefront readiness',
      category: SIGNAL_CATEGORIES.STOREFRONT_READINESS,
      state: EVALUATION_STATES.EVALUATION_FAILED,
      finding_types: [],
      source: 'store_domains',
      last_evaluated_at: domainCheck.syncedAt,
      reason: `Store domain synchronization failed (${domainCheck.errorCode || 'sync error'}).`,
    });
  } else if (domainCheck.state === EVALUATION_STATES.STALE) {
    signals.push({
      id: 'storefront_readiness',
      label: 'Storefront readiness',
      category: SIGNAL_CATEGORIES.STOREFRONT_READINESS,
      state: EVALUATION_STATES.STALE,
      finding_types: [],
      source: 'store_domains',
      last_evaluated_at: domainCheck.syncedAt,
      reason: 'Store domain data is older than 48 hours and needs re-verification.',
    });
  } else if (domainCheck.state === 'fresh' || storeProfile) {
    signals.push({
      id: 'storefront_readiness',
      label: 'Storefront readiness',
      category: SIGNAL_CATEGORIES.STOREFRONT_READINESS,
      state: EVALUATION_STATES.NOT_DETECTED,
      finding_types: [],
      source: 'store_profiles, store_domains',
      last_evaluated_at: domainCheck.syncedAt || isoOrNull(storeProfile?.synced_at) || evaluatedAtIso,
      reason: 'Synchronized storefront domain and catalog readiness records evaluated with no open issues.',
    });
  } else {
    signals.push({
      id: 'storefront_readiness',
      label: 'Storefront readiness',
      category: SIGNAL_CATEGORIES.STOREFRONT_READINESS,
      state: EVALUATION_STATES.NOT_EVALUATED,
      finding_types: [],
      source: 'store_domains',
      last_evaluated_at: null,
      reason: 'Store domain and profile records have not yet been synchronized.',
    });
  }

  // 2. Traffic & acquisition
  const analyticsCheck = domainFreshness(byDomain.get('analytics.reports'), now);
  const trafficFindings = [TYPES.NO_RECORDED_TRAFFIC].filter(t => findingTypes.has(t));
  if (trafficFindings.length > 0) {
    signals.push({
      id: 'traffic_acquisition',
      label: 'Traffic & acquisition',
      category: SIGNAL_CATEGORIES.TRAFFIC_ACQUISITION,
      state: EVALUATION_STATES.VERIFIED,
      finding_types: trafficFindings,
      source: 'analytics.reports',
      last_evaluated_at: analyticsCheck.syncedAt || evaluatedAtIso,
      reason: 'Verified analytics telemetry recorded zero storefront sessions during the evaluated period.',
    });
  } else if (analyticsCheck.state === EVALUATION_STATES.EVALUATION_FAILED) {
    signals.push({
      id: 'traffic_acquisition',
      label: 'Traffic & acquisition',
      category: SIGNAL_CATEGORIES.TRAFFIC_ACQUISITION,
      state: EVALUATION_STATES.EVALUATION_FAILED,
      finding_types: [],
      source: 'analytics.reports',
      last_evaluated_at: analyticsCheck.syncedAt,
      reason: `Shopify Analytics retrieval failed (${analyticsCheck.errorCode || 'sync error'}); missing analytics access is never treated as zero traffic.`,
    });
  } else if (analyticsCheck.state === EVALUATION_STATES.STALE) {
    signals.push({
      id: 'traffic_acquisition',
      label: 'Traffic & acquisition',
      category: SIGNAL_CATEGORIES.TRAFFIC_ACQUISITION,
      state: EVALUATION_STATES.STALE,
      finding_types: [],
      source: 'analytics.reports',
      last_evaluated_at: analyticsCheck.syncedAt,
      reason: 'Storefront analytics evidence is older than 48 hours.',
    });
  } else if (analyticsCheck.state === 'fresh') {
    signals.push({
      id: 'traffic_acquisition',
      label: 'Traffic & acquisition',
      category: SIGNAL_CATEGORIES.TRAFFIC_ACQUISITION,
      state: EVALUATION_STATES.NOT_DETECTED,
      finding_types: [],
      source: 'analytics.reports',
      last_evaluated_at: analyticsCheck.syncedAt,
      reason: 'Verified storefront analytics evaluated with active session activity recorded.',
    });
  } else {
    signals.push({
      id: 'traffic_acquisition',
      label: 'Traffic & acquisition',
      category: SIGNAL_CATEGORIES.TRAFFIC_ACQUISITION,
      state: EVALUATION_STATES.NOT_EVALUATED,
      finding_types: [],
      source: 'analytics.reports',
      last_evaluated_at: null,
      reason: 'Shopify Analytics access or storefront session tracking is not available for this store plan or connection.',
    });
  }

  // 3. Sales & revenue
  const ordersCheck = domainFreshness(byDomain.get('orders'), now);
  const salesFindings = [TYPES.NO_RECENT_ORDERS, TYPES.REVENUE_CHANGE, TYPES.ORDER_VOLUME_CHANGE].filter(t => findingTypes.has(t));
  const hasCertifiedOrders = Boolean(coverage && coverage.source === TRUSTED_SOURCE && coverage.source_run_id);
  if (salesFindings.length > 0) {
    signals.push({
      id: 'sales_revenue',
      label: 'Sales & revenue',
      category: SIGNAL_CATEGORIES.SALES_REVENUE,
      state: EVALUATION_STATES.VERIFIED,
      finding_types: salesFindings,
      source: 'orders',
      last_evaluated_at: ordersCheck.syncedAt || evaluatedAtIso,
      reason: 'Verified order history surfaced an open sales or order volume signal.',
    });
  } else if (ordersCheck.state === EVALUATION_STATES.EVALUATION_FAILED) {
    signals.push({
      id: 'sales_revenue',
      label: 'Sales & revenue',
      category: SIGNAL_CATEGORIES.SALES_REVENUE,
      state: EVALUATION_STATES.EVALUATION_FAILED,
      finding_types: [],
      source: 'orders',
      last_evaluated_at: ordersCheck.syncedAt,
      reason: `Order synchronization failed (${ordersCheck.errorCode || 'sync error'}).`,
    });
  } else if (ordersCheck.state === EVALUATION_STATES.STALE) {
    signals.push({
      id: 'sales_revenue',
      label: 'Sales & revenue',
      category: SIGNAL_CATEGORIES.SALES_REVENUE,
      state: EVALUATION_STATES.STALE,
      finding_types: [],
      source: 'orders',
      last_evaluated_at: ordersCheck.syncedAt,
      reason: 'Order synchronization data is older than 48 hours.',
    });
  } else if (ordersCheck.state === 'fresh' && (hasCertifiedOrders || !coverage)) {
    signals.push({
      id: 'sales_revenue',
      label: 'Sales & revenue',
      category: SIGNAL_CATEGORIES.SALES_REVENUE,
      state: EVALUATION_STATES.NOT_DETECTED,
      finding_types: [],
      source: 'orders',
      last_evaluated_at: ordersCheck.syncedAt,
      reason: 'Certified order history evaluated with no threshold-crossing sales anomalies.',
    });
  } else {
    signals.push({
      id: 'sales_revenue',
      label: 'Sales & revenue',
      category: SIGNAL_CATEGORIES.SALES_REVENUE,
      state: EVALUATION_STATES.NOT_EVALUATED,
      finding_types: [],
      source: 'orders',
      last_evaluated_at: ordersCheck.syncedAt,
      reason: 'Certified historical order coverage is not yet complete for the evaluation window.',
    });
  }

  // 4. Conversion & purchasing
  const checkoutCheck = domainFreshness(byDomain.get('abandoned_checkouts'), now);
  const conversionFindings = [TYPES.TRAFFIC_WITHOUT_ORDERS, TYPES.ABANDONED_CHECKOUTS_OPEN].filter(t => findingTypes.has(t));
  if (conversionFindings.length > 0) {
    signals.push({
      id: 'conversion_purchasing',
      label: 'Conversion & purchasing',
      category: SIGNAL_CATEGORIES.CONVERSION_PURCHASING,
      state: EVALUATION_STATES.VERIFIED,
      finding_types: conversionFindings,
      source: 'abandoned_carts, orders',
      last_evaluated_at: checkoutCheck.syncedAt || ordersCheck.syncedAt || evaluatedAtIso,
      reason: 'Verified checkout or purchasing funnel signal detected.',
    });
  } else if (checkoutCheck.state === EVALUATION_STATES.EVALUATION_FAILED) {
    signals.push({
      id: 'conversion_purchasing',
      label: 'Conversion & purchasing',
      category: SIGNAL_CATEGORIES.CONVERSION_PURCHASING,
      state: EVALUATION_STATES.EVALUATION_FAILED,
      finding_types: [],
      source: 'abandoned_checkouts',
      last_evaluated_at: checkoutCheck.syncedAt,
      reason: `Abandoned checkout sync failed (${checkoutCheck.errorCode || 'sync error'}).`,
    });
  } else if (checkoutCheck.state === EVALUATION_STATES.STALE) {
    signals.push({
      id: 'conversion_purchasing',
      label: 'Conversion & purchasing',
      category: SIGNAL_CATEGORIES.CONVERSION_PURCHASING,
      state: EVALUATION_STATES.STALE,
      finding_types: [],
      source: 'abandoned_checkouts',
      last_evaluated_at: checkoutCheck.syncedAt,
      reason: 'Abandoned checkout records are older than 48 hours.',
    });
  } else if (checkoutCheck.state === 'fresh') {
    signals.push({
      id: 'conversion_purchasing',
      label: 'Conversion & purchasing',
      category: SIGNAL_CATEGORIES.CONVERSION_PURCHASING,
      state: EVALUATION_STATES.NOT_DETECTED,
      finding_types: [],
      source: 'abandoned_checkouts',
      last_evaluated_at: checkoutCheck.syncedAt,
      reason: 'Synchronized checkout records evaluated with no open abandonment signals.',
    });
  } else {
    signals.push({
      id: 'conversion_purchasing',
      label: 'Conversion & purchasing',
      category: SIGNAL_CATEGORIES.CONVERSION_PURCHASING,
      state: EVALUATION_STATES.NOT_EVALUATED,
      finding_types: [],
      source: 'abandoned_checkouts',
      last_evaluated_at: null,
      reason: 'Checkout abandonment records have not yet been synchronized.',
    });
  }

  // 5. Product & inventory
  const inventoryCheck = domainFreshness(byDomain.get('inventory'), now);
  const productsCheck = domainFreshness(byDomain.get('products'), now);
  const inventoryFindings = [TYPES.INVENTORY_STOCKOUTS, TYPES.ACTIVE_PRODUCTS_ZERO_PRICE, TYPES.PRODUCTS_UNPUBLISHED_OR_UNAVAILABLE].filter(t => findingTypes.has(t));
  if (inventoryFindings.length > 0) {
    signals.push({
      id: 'product_inventory',
      label: 'Product & inventory',
      category: SIGNAL_CATEGORIES.PRODUCT_INVENTORY,
      state: EVALUATION_STATES.VERIFIED,
      finding_types: inventoryFindings,
      source: 'products, inventory_levels',
      last_evaluated_at: inventoryCheck.syncedAt || productsCheck.syncedAt || evaluatedAtIso,
      reason: 'Verified inventory stockout, zero-price, or catalog availability issue detected.',
    });
  } else if (inventoryCheck.state === EVALUATION_STATES.EVALUATION_FAILED || productsCheck.state === EVALUATION_STATES.EVALUATION_FAILED) {
    signals.push({
      id: 'product_inventory',
      label: 'Product & inventory',
      category: SIGNAL_CATEGORIES.PRODUCT_INVENTORY,
      state: EVALUATION_STATES.EVALUATION_FAILED,
      finding_types: [],
      source: 'products, inventory',
      last_evaluated_at: inventoryCheck.syncedAt || productsCheck.syncedAt,
      reason: 'Product or inventory synchronization failed.',
    });
  } else if (inventoryCheck.state === EVALUATION_STATES.STALE || productsCheck.state === EVALUATION_STATES.STALE) {
    signals.push({
      id: 'product_inventory',
      label: 'Product & inventory',
      category: SIGNAL_CATEGORIES.PRODUCT_INVENTORY,
      state: EVALUATION_STATES.STALE,
      finding_types: [],
      source: 'products, inventory',
      last_evaluated_at: inventoryCheck.syncedAt || productsCheck.syncedAt,
      reason: 'Product or inventory snapshots are older than 48 hours.',
    });
  } else if (inventoryCheck.state === 'fresh' || productsCheck.state === 'fresh') {
    signals.push({
      id: 'product_inventory',
      label: 'Product & inventory',
      category: SIGNAL_CATEGORIES.PRODUCT_INVENTORY,
      state: EVALUATION_STATES.NOT_DETECTED,
      finding_types: [],
      source: 'products, inventory_levels',
      last_evaluated_at: inventoryCheck.syncedAt || productsCheck.syncedAt,
      reason: 'Product catalog, pricing, and tracked physical inventory evaluated with no alerts.',
    });
  } else {
    signals.push({
      id: 'product_inventory',
      label: 'Product & inventory',
      category: SIGNAL_CATEGORIES.PRODUCT_INVENTORY,
      state: EVALUATION_STATES.NOT_EVALUATED,
      finding_types: [],
      source: 'products, inventory',
      last_evaluated_at: null,
      reason: 'Product and inventory snapshots are not yet synchronized or authorized.',
    });
  }

  // 6. Customer & fulfillment
  const fulfillCheck = domainFreshness(byDomain.get('fulfillments'), now);
  const refundCheck = domainFreshness(byDomain.get('refunds'), now);
  const fulfillmentFindings = [
    TYPES.UNFULFILLED_ORDERS_BACKLOG,
    TYPES.REFUND_INCREASE,
    TYPES.RETURNING_CUSTOMER_CHANGE,
  ].filter(t => findingTypes.has(t));
  if (fulfillmentFindings.length > 0) {
    signals.push({
      id: 'customer_fulfillment',
      label: 'Customer & fulfillment',
      category: SIGNAL_CATEGORIES.CUSTOMER_FULFILLMENT,
      state: EVALUATION_STATES.VERIFIED,
      finding_types: fulfillmentFindings,
      source: 'orders, order_fulfillments, order_refunds',
      last_evaluated_at: fulfillCheck.syncedAt || refundCheck.syncedAt || evaluatedAtIso,
      reason: 'Verified fulfillment, refund, or customer purchasing signal detected.',
    });
  } else if (fulfillCheck.state === EVALUATION_STATES.EVALUATION_FAILED || refundCheck.state === EVALUATION_STATES.EVALUATION_FAILED) {
    signals.push({
      id: 'customer_fulfillment',
      label: 'Customer & fulfillment',
      category: SIGNAL_CATEGORIES.CUSTOMER_FULFILLMENT,
      state: EVALUATION_STATES.EVALUATION_FAILED,
      finding_types: [],
      source: 'fulfillments, refunds',
      last_evaluated_at: fulfillCheck.syncedAt || refundCheck.syncedAt,
      reason: 'Fulfillment or refund synchronization failed.',
    });
  } else if (fulfillCheck.state === EVALUATION_STATES.STALE || refundCheck.state === EVALUATION_STATES.STALE) {
    signals.push({
      id: 'customer_fulfillment',
      label: 'Customer & fulfillment',
      category: SIGNAL_CATEGORIES.CUSTOMER_FULFILLMENT,
      state: EVALUATION_STATES.STALE,
      finding_types: [],
      source: 'fulfillments, refunds',
      last_evaluated_at: fulfillCheck.syncedAt || refundCheck.syncedAt,
      reason: 'Fulfillment or refund records are older than 48 hours.',
    });
  } else if (fulfillCheck.state === 'fresh' || refundCheck.state === 'fresh') {
    signals.push({
      id: 'customer_fulfillment',
      label: 'Customer & fulfillment',
      category: SIGNAL_CATEGORIES.CUSTOMER_FULFILLMENT,
      state: EVALUATION_STATES.NOT_DETECTED,
      finding_types: [],
      source: 'fulfillments, refunds',
      last_evaluated_at: fulfillCheck.syncedAt || refundCheck.syncedAt,
      reason: 'Fulfillment and refund records evaluated with no backlog or spike detected.',
    });
  } else {
    signals.push({
      id: 'customer_fulfillment',
      label: 'Customer & fulfillment',
      category: SIGNAL_CATEGORIES.CUSTOMER_FULFILLMENT,
      state: EVALUATION_STATES.NOT_EVALUATED,
      finding_types: [],
      source: 'fulfillments, refunds',
      last_evaluated_at: null,
      reason: 'Fulfillment and refund domains are not yet synchronized.',
    });
  }

  return summarizeSignals(signals, { now, periodDays });
}

/**
 * Read-only candidate evaluation across all supported commerce signal
 * categories. Never fabricates zero traffic when analytics failed or is
 * unavailable, and never emits findings from stale or unverified records.
 */
const IN_CHUNK = 5000; // keep IN (...) lists well under the Postgres bind-parameter limit
const SAMPLE_PRODUCTS = 10;
const modelReady = (prisma, model) => Boolean(prisma?.[model] && typeof prisma[model].findMany === 'function');

async function findManyIn(prisma, model, field, values, args) {
  const rows = [];
  const unique = [...new Set(values.filter(v => typeof v === 'string' && v))];
  for (let i = 0; i < unique.length; i += IN_CHUNK) {
    const where = { ...args.where, [field]: { in: unique.slice(i, i + IN_CHUNK) } };
    rows.push(...await prisma[model].findMany({ ...args, where }));
  }
  return rows;
}

const productSample = (counts, names) => [...counts.entries()]
  .sort((a, b) => b[1] - a[1] || String(names.get(a[0]) || '').localeCompare(String(names.get(b[0]) || '')))
  .slice(0, SAMPLE_PRODUCTS)
  .map(([id, variants]) => ({ external_id: id, name: String(names.get(id) || '').slice(0, 200), variants }));

/**
 * Current stockouts among tracked, shippable inventory (methodology v2).
 * Joins inventory_levels -> inventory_items (tracked, requires_shipping),
 * -> locations (is_active), -> product_variants -> products (status active).
 * A variant counts as out of stock only when every active-location level with
 * a known quantity is at or below zero. Returns null when the join inputs are
 * unavailable so the signal fails closed instead of guessing.
 */
async function evaluateTrackedPhysicalStockouts(prisma, storeId) {
  if (!['inventory_levels', 'inventory_items', 'product_variants', 'products'].every(m => modelReady(prisma, m))) return null;
  const levels = await prisma.inventory_levels.findMany({
    where: { store_id: storeId },
    select: { inventory_item_external_id: true, location_external_id: true, quantities: true },
  });
  if (!levels.length) return null;
  const [items, locations] = await Promise.all([
    prisma.inventory_items.findMany({
      where: { store_id: storeId },
      select: { external_id: true, tracked: true, requires_shipping: true },
    }),
    modelReady(prisma, 'locations')
      ? prisma.locations.findMany({ where: { store_id: storeId }, select: { external_id: true, is_active: true } })
      : [],
  ]);
  const itemById = new Map(items.map(i => [i.external_id, i]));
  // Unknown or unsynced locations stay included; only explicitly deactivated ones are excluded.
  const inactiveLocations = new Set(locations.filter(l => l.is_active === false).map(l => l.external_id));

  const physicalItemIds = items.filter(i => i.tracked === true && i.requires_shipping === true).map(i => i.external_id);
  const variants = await findManyIn(prisma, 'product_variants', 'inventory_item_external_id', physicalItemIds, {
    where: { store_id: storeId },
    select: { external_id: true, inventory_item_external_id: true, product_external_id: true },
  });
  const activeProducts = await findManyIn(prisma, 'products', 'external_id', variants.map(v => v.product_external_id), {
    where: { store_id: storeId, status: 'active' },
    select: { external_id: true, name: true },
  });
  const activeProductNames = new Map(activeProducts.map(p => [p.external_id, p.name]));
  const productByItem = new Map();
  for (const v of variants) {
    if (activeProductNames.has(v.product_external_id)) productByItem.set(v.inventory_item_external_id, v.product_external_id);
  }

  const counts = {
    allLevelsCount: levels.length,
    excludedUntrackedLevelsCount: 0,
    excludedNonShippingLevelsCount: 0,
    excludedInactiveLevelsCount: 0,
    excludedUnclassifiedLevelsCount: 0,
    unknownQuantityLevelsCount: 0,
    zeroStockCount: 0,
    inStockCount: 0,
    totalLevelsCount: 0,
  };
  const perItem = new Map(); // itemId -> { known, positive }
  for (const row of levels) {
    const item = itemById.get(row.inventory_item_external_id);
    if (!item || item.tracked == null || item.requires_shipping == null) { counts.excludedUnclassifiedLevelsCount += 1; continue; }
    if (item.tracked !== true) { counts.excludedUntrackedLevelsCount += 1; continue; }
    if (item.requires_shipping !== true) { counts.excludedNonShippingLevelsCount += 1; continue; }
    if (inactiveLocations.has(row.location_external_id) || !productByItem.has(row.inventory_item_external_id)) {
      counts.excludedInactiveLevelsCount += 1; continue;
    }
    counts.totalLevelsCount += 1;
    const q = row?.quantities && typeof row.quantities === 'object' ? row.quantities : {};
    const avail = q.available === null || q.available === undefined || q.available === '' ? NaN : Number(q.available);
    const state = perItem.get(row.inventory_item_external_id) || { known: 0, positive: 0 };
    if (!Number.isFinite(avail)) counts.unknownQuantityLevelsCount += 1;
    else {
      state.known += 1;
      if (avail > 0) { state.positive += 1; counts.inStockCount += 1; } else counts.zeroStockCount += 1;
    }
    perItem.set(row.inventory_item_external_id, state);
  }

  let outOfStockVariantsCount = 0;
  const affected = new Map();
  const outOfStockItems = new Set();
  for (const [itemId, state] of perItem) {
    if (state.known > 0 && state.positive === 0) {
      outOfStockVariantsCount += 1;
      outOfStockItems.add(itemId);
      const productId = productByItem.get(itemId);
      affected.set(productId, (affected.get(productId) || 0) + 1);
    }
  }
  const result = {
    ...counts,
    methodology: INVENTORY_STOCKOUT_METHOD,
    trackedPhysicalVariantsCount: perItem.size,
    outOfStockVariantsCount,
    affectedProductsCount: affected.size,
    affectedProducts: productSample(affected, activeProductNames),
  };
  // Variant ids for the abandoned-checkout check. Non-enumerable so it never
  // travels into finding evidence when the result is spread.
  Object.defineProperty(result, 'outOfStockVariantIds', {
    value: new Set(variants.filter(v => outOfStockItems.has(v.inventory_item_external_id) && v.external_id).map(v => String(v.external_id))),
    enumerable: false,
  });
  return result;
}

/**
 * Active products whose variants carry a recorded price of exactly 0.
 * Variants with an unknown (null) price are not counted.
 */
async function evaluateActiveZeroPrice(prisma, storeId) {
  if (!modelReady(prisma, 'product_variants') || !modelReady(prisma, 'products')) return null;
  const zeroVariants = await prisma.product_variants.findMany({
    where: { store_id: storeId, price: 0 },
    select: { product_external_id: true, available_for_sale: true, requires_shipping: true, price: true },
  });
  const candidates = zeroVariants.filter(v => v.price !== null && v.price !== undefined && Number(v.price) === 0);
  if (!candidates.length) return { zeroPriceVariantsCount: 0 };
  const activeProducts = await findManyIn(prisma, 'products', 'external_id', candidates.map(v => v.product_external_id), {
    where: { store_id: storeId, status: 'active' },
    select: { external_id: true, name: true },
  });
  const names = new Map(activeProducts.map(p => [p.external_id, p.name]));
  const perProduct = new Map();
  let zeroPriceVariantsCount = 0;
  let purchasable = 0;
  let physical = 0;
  for (const v of candidates) {
    if (!names.has(v.product_external_id)) continue;
    zeroPriceVariantsCount += 1;
    perProduct.set(v.product_external_id, (perProduct.get(v.product_external_id) || 0) + 1);
    // Unknown availability is treated as purchasable so a possible free checkout is not understated.
    if (v.available_for_sale !== false) {
      purchasable += 1;
      if (v.requires_shipping === true) physical += 1;
    }
  }
  return {
    zeroPriceVariantsCount,
    zeroPriceProductsCount: perProduct.size,
    purchasableZeroPriceVariantsCount: purchasable,
    physicalPurchasableZeroPriceVariantsCount: physical,
    zeroPriceProducts: productSample(perProduct, names),
  };
}

const REFUND_TRANSACTION_KINDS = Object.freeze(['REFUND', 'refund']);
const REFUND_SUCCESS_STATUSES = Object.freeze(['SUCCESS', 'SUCCEEDED', 'success', 'succeeded']);

async function evaluateOrganizationFindings(prisma, organizationId, options = {}) {
  const now = options.now ? new Date(options.now) : new Date();
  const periodDays = options.periodDays || 7;
  const analyticsByStore = options.analyticsByStore || {};
  const currentEnd = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const currentStart = currentEnd - periodDays * DAY;
  const previousStart = currentStart - periodDays * DAY;
  const observedAtIso = now.toISOString();

  const stores = await prisma.stores.findMany({
    where: { organization_id: organizationId },
    select: { id: true, status: true, last_synced_at: true, platform: true, shop_domain: true },
  });

  const candidates = [];
  const diagnostics = [];
  // Conditions positively re-evaluated on fresh, complete data and no longer
  // present: { storeId, type, dedupe_key, observed_at }. The repository closes
  // matching open findings as `cleared` (see clearUnobservedFindings).
  const cleared = [];
  const markCleared = (storeId, type) => cleared.push({
    storeId, type, dedupe_key: `${type}:${storeId}:current`, observed_at: observedAtIso,
  });
  let primarySignalEvaluation = null;
  const funnelDisabledTypes = await loadDisabledTypes(prisma);
  const funnelDiagnostics = [];
  // Per-store inputs for the detector data contracts. Facts and samples are
  // filled in as the pass establishes them; anything never reached stays
  // unknown and the affected detectors report cannot_assess.
  const contractContexts = [];

  for (const store of stores) {
    const scope = { organizationId, storeId: store.id };
    const storeCandidates = [];
    const contractContext = { storeId: store.id, domainByKey: new Map(), facts: { store_connected: true }, samples: {} };
    contractContexts.push(contractContext);
    const registrationFailures = await prisma.webhook_registrations.count({
      where: { store_id: store.id, status: 'failed' },
    });
    const integration = detectIntegrationFailure({
      scope,
      store: {
        ...store,
        status: store.status === 'active' ? 'connected' : store.status,
        setup_status: registrationFailures > 0 ? 'failed' : null,
      },
      now,
      maxSyncAgeMinutes: Number.POSITIVE_INFINITY,
    });
    if (integration) {
      integration.evidence.failed_webhook_registrations = registrationFailures;
      storeCandidates.push(integration);
    } else if (verifiedSync(store) && registrationFailures === 0) {
      markCleared(store.id, TYPES.INTEGRATION_FAILURE);
    }

    const domainRows = prisma.store_sync_domain_states && typeof prisma.store_sync_domain_states.findMany === 'function'
      ? await prisma.store_sync_domain_states.findMany({
          where: { store_id: store.id },
          select: { domain: true, status: true, capability_state: true, last_succeeded_at: true, error_code: true, pagination_complete: true },
        }).catch(() => [])
      : [];
    const domainByKey = new Map((domainRows || []).map(row => [row.domain, row]));
    contractContext.domainByKey = domainByKey;
    contractContext.facts.sync_verified = Boolean(verifiedSync(store)) && registrationFailures === 0;

    if (!verifiedSync(store) || registrationFailures > 0) {
      diagnostics.push({ storeId: store.id, status: 'insufficient_sync_verification' });
      candidates.push(...storeCandidates);
      if (!primarySignalEvaluation) {
        primarySignalEvaluation = buildSignalEvaluationSummary({
          store,
          domainRows,
          activeFindings: storeCandidates,
          now,
          periodDays,
        });
      }
      continue;
    }

    // ------------------------------------------------------------------
    // A. Storefront readiness (primary domain + catalog publishing)
    // ------------------------------------------------------------------
    let storeProfile = null;
    if (prisma.store_profiles && typeof prisma.store_profiles.findFirst === 'function') {
      storeProfile = await prisma.store_profiles.findFirst({
        where: { store_id: store.id },
        select: { primary_domain_host: true, myshopify_domain: true, primary_domain_ssl: true, currency_code: true, synced_at: true },
      });
    }

    contractContext.facts.store_profile_present = Boolean(storeProfile);
    const domainSync = domainByKey.get('store_domains') ? domainFreshness(domainByKey.get('store_domains'), now) : null;
    const domainAllowed = !domainSync || domainSync.state === 'fresh';

    if (domainAllowed && storeProfile && typeof storeProfile.primary_domain_host === 'string') {
      const domains = prisma.store_domains && typeof prisma.store_domains.findMany === 'function'
        ? await prisma.store_domains.findMany({
            where: { store_id: store.id },
            select: { host: true, kind: true, ssl_enabled: true, synced_at: true },
          })
        : [];
      const customDomainCount = domains.filter(
        d => d && String(d.kind || '').toLowerCase() !== 'myshopify' && !/\.myshopify\.com$/i.test(String(d.host || '').trim())
      ).length;
      const totalDomainsCount = Math.max(domains.length, 1);
      const onShopifySubdomain = /\.myshopify\.com$/i.test(storeProfile.primary_domain_host.trim()) && customDomainCount === 0;
      if (!onShopifySubdomain && positivelyFresh(domainSync)) markCleared(store.id, TYPES.STOREFRONT_DOMAIN_UNCONFIGURED);
      if (onShopifySubdomain) {
        storeCandidates.push(detectStorefrontDomainUnconfigured({
          scope,
          evidence: {
            verified: true,
            complete: true,
            source: 'store_profiles',
            storeId: store.id,
            primaryDomainHost: storeProfile.primary_domain_host.trim(),
            sslEnabled: storeProfile.primary_domain_ssl ?? null,
            customDomainCount: 0,
            totalDomainsCount,
            observed_at: observedAtIso,
          },
        }));
      }
    }

    let activeProductsCount = null;
    let totalProductsCount = null;
    const productsSync = domainByKey.get('products') ? domainFreshness(domainByKey.get('products'), now) : null;
    const productsAllowed = !productsSync || productsSync.state === 'fresh';
    if (productsAllowed && prisma.products && typeof prisma.products.count === 'function') {
      activeProductsCount = await prisma.products.count({
        where: { store_id: store.id, status: 'active' },
      });
      totalProductsCount = await prisma.products.count({
        where: { store_id: store.id },
      }).catch(() => activeProductsCount);
      contractContext.samples.products_total = Number.isInteger(totalProductsCount) ? totalProductsCount : undefined;
      const inactiveProductsCount = Math.max(0, (totalProductsCount ?? 0) - (activeProductsCount ?? 0));
      if (totalProductsCount > 0 && (activeProductsCount === 0 || (inactiveProductsCount >= 3 && inactiveProductsCount / totalProductsCount >= 0.5))) {
        storeCandidates.push(detectProductsUnpublishedOrUnavailable({
          scope,
          evidence: {
            verified: true,
            complete: true,
            source: 'products',
            storeId: store.id,
            totalProductsCount,
            activeProductsCount,
            inactiveProductsCount,
            observed_at: observedAtIso,
          },
        }));
      } else if (totalProductsCount > 0 && positivelyFresh(productsSync)) {
        markCleared(store.id, TYPES.PRODUCTS_UNPUBLISHED_OR_UNAVAILABLE);
      }
    }

    // ------------------------------------------------------------------
    // A2. Active products with variants priced at zero
    // ------------------------------------------------------------------
    if (productsAllowed) {
      const zeroPrice = await evaluateActiveZeroPrice(prisma, store.id);
      if (zeroPrice && zeroPrice.zeroPriceVariantsCount === 0 && positivelyFresh(productsSync)) {
        markCleared(store.id, TYPES.ACTIVE_PRODUCTS_ZERO_PRICE);
      }
      if (zeroPrice && zeroPrice.zeroPriceVariantsCount > 0) {
        storeCandidates.push(detectActiveProductsZeroPrice({
          scope,
          evidence: {
            verified: true,
            complete: true,
            source: 'product_variants',
            storeId: store.id,
            ...zeroPrice,
            activeProductsCount,
            observed_at: observedAtIso,
          },
        }));
      }
    }

    // ------------------------------------------------------------------
    // B. Traffic & acquisition (STRICT: never fabricate zero traffic!)
    // ------------------------------------------------------------------
    const analyticsSyncRow = domainByKey.get('analytics.reports');
    const analyticsCheck = analyticsSyncRow ? domainFreshness(analyticsSyncRow, now) : { state: EVALUATION_STATES.NOT_EVALUATED, syncedAt: null, errorCode: null };
    const providedAnalytics = analyticsByStore[store.id] || null;
    let verifiedSessions = null;
    let trafficEvaluated = false;
    let trafficSource = 'analytics.reports';
    let trafficWindow = null;
    // Phase 1 traffic quality: sessions from non-buying segments, beside the raw count.
    let trafficQuality = null;

    if (providedAnalytics && providedAnalytics.status === 'ok' && Number.isInteger(providedAnalytics.sessions) && providedAnalytics.sessions >= 0) {
      trafficEvaluated = true;
      verifiedSessions = providedAnalytics.sessions;
      trafficSource = providedAnalytics.source || 'shopify_analytics';
    } else if (analyticsCheck.state === 'fresh' && modelReady(prisma, 'funnel_daily_snapshots')) {
      // ShopifyQL human sessions for the complete days inside the window. The
      // latest day or two may not be reported yet, so the window is narrowed
      // to the days actually covered, and too little coverage evaluates nothing.
      const windowRows = await prisma.funnel_daily_snapshots.findMany({
        where: { store_id: store.id, dimension: { in: ['total', QUALIFIED_DIMENSION] }, day: { gte: new Date(currentStart), lt: new Date(currentEnd) } },
        select: { day: true, dimension: true, dimension_value: true, sessions: true },
      });
      const days = windowRows.filter(row => (row.dimension || 'total') === 'total');
      const covered = [...new Set(days.map(row => new Date(row.day).getTime()))].sort((a, b) => a - b);
      if (covered.length >= Math.max(1, periodDays - 2)) {
        trafficEvaluated = true;
        verifiedSessions = days.reduce((sum, row) => sum + (Number.isInteger(row.sessions) ? row.sessions : 0), 0);
        trafficSource = 'shopifyql_sessions';
        trafficWindow = { start: covered[0], end: covered[covered.length - 1] + DAY, days: covered.length };
        trafficQuality = qualifiedSessionsFor(windowRows, covered, verifiedSessions);
      }
    } else if (analyticsCheck.state === 'fresh' && !prisma.funnel_daily_snapshots && prisma.events && typeof prisma.events.count === 'function') {
      // Legacy path for deployments without the funnel snapshot table.
      trafficEvaluated = true;
      verifiedSessions = await prisma.events.count({
        where: { store_id: store.id, created_at: { gte: new Date(currentStart), lt: new Date(currentEnd) } },
      });
      trafficSource = 'analytics.reports';
    }

    contractContext.facts.traffic_evaluated = trafficEvaluated;
    const deferredTrafficDiagnostic = !trafficEvaluated
      ? (analyticsCheck.state === EVALUATION_STATES.EVALUATION_FAILED
        ? { storeId: store.id, status: 'traffic_analytics_evaluation_failed', error_code: analyticsCheck.errorCode }
        : analyticsCheck.state === EVALUATION_STATES.STALE
          ? { storeId: store.id, status: 'traffic_analytics_stale' }
          : (analyticsSyncRow ? { storeId: store.id, status: 'traffic_analytics_not_evaluated' } : null))
      : null;

    if (trafficEvaluated && verifiedSessions === 0) {
      storeCandidates.push(detectNoRecordedTraffic({
        scope,
        evidence: {
          verified: true,
          complete: true,
          analyticsAccessVerified: true,
          source: trafficSource,
          storeId: store.id,
          verifiedSessions: 0,
          windowDays: trafficWindow ? trafficWindow.days : periodDays,
          currentStart: windowIso(trafficWindow ? trafficWindow.start : currentStart),
          currentEnd: windowIso(trafficWindow ? trafficWindow.end : currentEnd),
          observed_at: observedAtIso,
        },
      }));
    } else if (trafficEvaluated && verifiedSessions > 0 && (positivelyFresh(analyticsCheck) || providedAnalytics?.status === 'ok')) {
      markCleared(store.id, TYPES.NO_RECORDED_TRAFFIC);
    }

    // ------------------------------------------------------------------
    // D (part 1). Open abandoned checkouts (last 30 days)
    // ------------------------------------------------------------------
    let openAbandonedCount = 0;
    const checkoutSync = domainByKey.get('abandoned_checkouts') ? domainFreshness(domainByKey.get('abandoned_checkouts'), now) : null;
    const checkoutAllowed = !checkoutSync || checkoutSync.state === 'fresh';
    if (checkoutAllowed && prisma.abandoned_carts && typeof prisma.abandoned_carts.findMany === 'function') {
      const checkoutWindowDays = 30;
      const checkoutSince = new Date(now.getTime() - checkoutWindowDays * DAY);
      const recentCarts = await prisma.abandoned_carts.findMany({
        where: { store_id: store.id, abandoned_at: { gte: checkoutSince } },
        select: { status: true, cart_value: true, currency: true, abandoned_at: true, source_resource: true, source_state: true, recovered_at: true, completed_at: true },
      });
      // Canonical abandoned: source_resource='abandonedCheckouts' AND source_state='available'
      // AND NOT completed (no recovered_at, no completed_at). Aligns with
      // python/src/intelligence/checkout_evidence.py canonical classification.
      // Raw status='abandoned' alone is insufficient — many rows have unknown lifecycle.
      const openCarts = recentCarts.filter(c =>
        c.source_resource === 'abandonedCheckouts' &&
        c.source_state === 'available' &&
        !c.recovered_at &&
        !c.completed_at
      );
      const completedCarts = recentCarts.filter(c => c.recovered_at || c.completed_at);
      openAbandonedCount = openCarts.length;
      if (openCarts.length === 0 && positivelyFresh(checkoutSync)) markCleared(store.id, TYPES.ABANDONED_CHECKOUTS_OPEN);
      const openCurrencies = sameCurrency(openCarts.filter(c => c.currency));
      const cartCurrency = openCurrencies.length === 1
        ? openCurrencies[0]
        : (openCurrencies.length === 0 && storeProfile?.currency_code ? storeProfile.currency_code : null);
      if (openCarts.length > 0 && cartCurrency) {
        const openValue = openCarts.reduce((sum, c) => sum + (Number.isFinite(safeNumber(c.cart_value)) ? Math.max(0, safeNumber(c.cart_value)) : 0), 0);
        storeCandidates.push(detectOpenAbandonedCheckouts({
          scope,
          evidence: {
            verified: true,
            complete: true,
            source: 'abandoned_carts',
            storeId: store.id,
            openAbandonedCount: openCarts.length,
            openAbandonedValue: Number(openValue.toFixed(2)),
            completedAfterCheckoutCount: completedCarts.length,
            currency: cartCurrency,
            windowDays: checkoutWindowDays,
            observed_at: observedAtIso,
          },
        }));
      }
    }

    // ------------------------------------------------------------------
    // E. Out-of-stock tracked physical variants (current synchronized snapshot)
    // ------------------------------------------------------------------
    const inventorySync = domainByKey.get('inventory') ? domainFreshness(domainByKey.get('inventory'), now) : null;
    const inventoryAllowed = !inventorySync || inventorySync.state === 'fresh';
    let outOfStockVariantIds = null;
    if (inventoryAllowed && productsAllowed) {
      const stock = await evaluateTrackedPhysicalStockouts(prisma, store.id);
      if (stock?.outOfStockVariantIds) outOfStockVariantIds = stock.outOfStockVariantIds;
      if (stock && stock.outOfStockVariantsCount === 0 && positivelyFresh(inventorySync) && positivelyFresh(productsSync)) {
        markCleared(store.id, TYPES.INVENTORY_STOCKOUTS);
      }
      if (stock && stock.outOfStockVariantsCount > 0) {
        storeCandidates.push(detectInventoryStockouts({
          scope,
          evidence: {
            verified: true,
            complete: true,
            source: 'inventory_levels',
            storeId: store.id,
            ...stock,
            inventory_history_available: false,
            observed_at: observedAtIso,
          },
        }));
      }
    }

    // ------------------------------------------------------------------
    // G. Funnel leaks and abandonment patterns (ShopifyQL sessions, Revluma
    //    Web Pixel, payment attempts, checkouts with out-of-stock items)
    // ------------------------------------------------------------------
    try {
      const funnel = await evaluateFunnelFindings(prisma, {
        store, scope, now, domainByKey, outOfStockVariantIds,
        disabledTypes: funnelDisabledTypes,
      });
      storeCandidates.push(...funnel.findings);
      funnelDiagnostics.push(...funnel.diagnostics);
      for (const type of funnel.cleared || []) markCleared(store.id, type);
      if (funnel.contract) {
        Object.assign(contractContext.facts, funnel.contract.facts);
        Object.assign(contractContext.samples, funnel.contract.samples);
      }
    } catch (error) {
      // A funnel failure must never hide the other findings.
      funnelDiagnostics.push({ storeId: store.id, status: 'funnel_evaluation_failed', error_code: String(error?.code || error?.name || 'error').slice(0, 60) });
    }

    // Certified order history (read here so detector wave A can gate its
    // order-based detectors on it; sections C & F below use it too).
    const coverage = await prisma.intelligence_order_coverage.findFirst({
      where: {
        store_id: store.id,
        organization_id: organizationId,
        coverage_start: { lte: new Date(previousStart) },
        coverage_end: { gte: new Date(currentEnd) },
      },
      select: { source: true, source_run_id: true, certified_at: true, customer_lifetime_verified: true },
    });
    const orderHistoryCertified = Boolean(coverage && coverage.source === TRUSTED_SOURCE && coverage.source_run_id);

    // ------------------------------------------------------------------
    // H. Detector wave A (revenue-leak program Phase 3): checkout recovery,
    //    payment declines, discounts, policies, dead product pages and
    //    redirects, late fulfilment, high-risk orders, refunds by product,
    //    selling variants out of stock, theme change and conversion.
    // ------------------------------------------------------------------
    try {
      const waveA = await evaluateWaveAFindings(prisma, { store, scope, now, domainByKey, outOfStockVariantIds, storeProfile, orderHistoryCertified });
      storeCandidates.push(...waveA.findings);
      diagnostics.push(...waveA.diagnostics);
      for (const type of waveA.cleared) markCleared(store.id, type);
      Object.assign(contractContext.facts, waveA.contract.facts);
      Object.assign(contractContext.samples, waveA.contract.samples);
    } catch (error) {
      diagnostics.push({ storeId: store.id, status: 'wave_a_evaluation_failed', error_code: String(error?.code || error?.name || 'error').slice(0, 60) });
    }

    // ------------------------------------------------------------------
    // I. Detector wave B (revenue-leak program Phase 4): non-buying traffic,
    //    traffic decline, dead-end sources, device gap, stage rates on
    //    qualified sessions, content and product pages, prices, retention.
    // ------------------------------------------------------------------
    try {
      const waveB = await evaluateWaveBFindings(prisma, { store, scope, now, domainByKey, storeProfile, orderHistoryCertified });
      storeCandidates.push(...waveB.findings);
      diagnostics.push(...waveB.diagnostics);
      for (const type of waveB.cleared) markCleared(store.id, type);
      Object.assign(contractContext.facts, waveB.contract.facts);
      Object.assign(contractContext.samples, waveB.contract.samples);
    } catch (error) {
      diagnostics.push({ storeId: store.id, status: 'wave_b_evaluation_failed', error_code: String(error?.code || error?.name || 'error').slice(0, 60) });
    }

    // ------------------------------------------------------------------
    // C & F. Certified order history, sales, conversion, fulfillment & refunds
    // ------------------------------------------------------------------

    contractContext.facts.order_coverage_certified = Boolean(coverage && coverage.source === TRUSTED_SOURCE && coverage.source_run_id);
    if (!coverage || coverage.source !== TRUSTED_SOURCE || !coverage.source_run_id) {
      diagnostics.push({ storeId: store.id, status: 'order_history_completeness_unverified' });
      if (deferredTrafficDiagnostic) diagnostics.push(deferredTrafficDiagnostic);
      candidates.push(...storeCandidates);
      if (!primarySignalEvaluation) {
        primarySignalEvaluation = buildSignalEvaluationSummary({
          store,
          domainRows,
          storeProfile,
          coverage: null,
          activeFindings: storeCandidates,
          now,
          periodDays,
        });
      }
      continue;
    }

    diagnostics.push({
      storeId: store.id,
      status: 'checkout_funnel_coverage_unverified',
      available_source: 'abandoned_carts',
      missing_evidence: ['complete_checkout_starts', 'consistent_checkout_completions', 'checkout_event_coverage'],
    });
    if (deferredTrafficDiagnostic) diagnostics.push(deferredTrafficDiagnostic);

    if (prisma.order_transactions && prisma.store_sync_domain_states && typeof prisma.store_sync_domain_states.findFirst === 'function') {
      const refundSync = await prisma.store_sync_domain_states.findFirst({
        where: {
          store_id: store.id,
          domain: 'refunds',
          status: 'ok',
          pagination_complete: true,
          last_succeeded_at: { gte: new Date(currentEnd) },
        },
        select: { id: true, last_succeeded_at: true },
      });
      contractContext.facts.refund_history_complete = Boolean(refundSync);
      if (refundSync) {
        const transactions = await prisma.order_transactions.findMany({
          where: {
            store_id: store.id,
            // orderEnrichment stores Shopify's upper-case enums (REFUND /
            // SUCCESS); lower case is accepted for rows written before that.
            kind: { in: REFUND_TRANSACTION_KINDS },
            status: { in: REFUND_SUCCESS_STATUSES },
            processed_at: { gte: new Date(previousStart), lt: new Date(currentEnd) },
          },
          select: { external_id: true, external_order_id: true, amount: true, currency: true, processed_at: true },
        });
        const refundCurrencies = sameCurrency(transactions);
        contractContext.facts.single_currency_refunds = refundCurrencies.length <= 1;
        contractContext.samples.refunds_current = transactions.filter(row => row.processed_at.getTime() >= currentStart).length;
        contractContext.samples.refunds_previous = transactions.length - contractContext.samples.refunds_current;
        if (transactions.length && refundCurrencies.length === 1) {
          const currentRefunds = transactions.filter(row => row.processed_at.getTime() >= currentStart);
          const previousRefunds = transactions.filter(row => row.processed_at.getTime() < currentStart);
          const refundValue = rows => rows.reduce((sum, row) => sum + Math.abs(safeNumber(row.amount)), 0);
          storeCandidates.push(detectRefundIncrease({
            scope,
            evidence: {
              verified: true,
              complete: true,
              source: 'order_transactions',
              refund_coverage_complete: true,
              refund_sync_run_id: refundSync.id,
              coverage_source: coverage.source,
              coverage_run_id: coverage.source_run_id,
              currency: refundCurrencies[0],
              currentStart: windowIso(currentStart),
              currentEnd: windowIso(currentEnd),
              previousStart: windowIso(previousStart),
              previousEnd: windowIso(currentStart),
              currentCount: currentRefunds.length,
              previousCount: previousRefunds.length,
              currentRefundTotal: refundValue(currentRefunds),
              previousRefundTotal: refundValue(previousRefunds),
            },
          }));
        } else if (transactions.length) diagnostics.push({ storeId: store.id, status: 'refund_currency_not_comparable' });
      } else diagnostics.push({ storeId: store.id, status: 'refund_history_completeness_unverified' });
    }

    const orders = await prisma.orders.findMany({
      where: { store_id: store.id, ordered_at: { gte: new Date(previousStart), lt: new Date(currentEnd) } },
      select: { customer_id: true, total: true, currency: true, ordered_at: true, recovery_status: true, refunded_total: true, display_fulfillment_status: true },
    });

    const netValue = (o) => safeNumber(o.total) - safeNumber(o.refunded_total || 0);
    const liveOrders = orders.filter(o => !EXCLUDED_RECOVERY_STATUSES.has(String(o.recovery_status || '').toLowerCase()));
    const current = liveOrders.filter(o => o.ordered_at.getTime() >= currentStart);
    const previous = liveOrders.filter(o => o.ordered_at.getTime() < currentStart);
    contractContext.samples.orders_current = current.length;
    contractContext.samples.orders_previous = previous.length;
    contractContext.facts.single_currency_orders = sameCurrency(liveOrders).length <= 1;

    const ordersSync = domainByKey.get('orders') ? domainFreshness(domainByKey.get('orders'), now) : null;
    // Fulfillment backlog check: live orders from the last 60 days placed more
    // than 48h ago that are still unfulfilled. Contract v2 money is their
    // recorded order value (same definition as the ground-truth probe).
    const fulfillSync = domainByKey.get('fulfillments') ? domainFreshness(domainByKey.get('fulfillments'), now) : null;
    if (fulfillSync && fulfillSync.state === 'fresh') {
      const backlogCutoff = now.getTime() - UNFULFILLED_AGE_HOURS * 3600_000;
      const backlogSince = now.getTime() - UNFULFILLED_LOOKBACK_DAYS * DAY;
      const backlogRows = await prisma.orders.findMany({
        where: {
          store_id: store.id,
          ordered_at: { gte: new Date(backlogSince), lte: new Date(backlogCutoff) },
          // Shopify GraphQL stores the enum upper-case; REST webhooks lower-case.
          display_fulfillment_status: { in: [...UNFULFILLED_STATUSES].flatMap(v => [v, v.toLowerCase()]) },
        },
        select: { total: true, currency: true, ordered_at: true, recovery_status: true, display_fulfillment_status: true, test_flag: true, cancel_reason: true },
      }).catch(() => null);
      const agedUnfulfilled = (Array.isArray(backlogRows) ? backlogRows : liveOrders).filter(o =>
        o && o.ordered_at instanceof Date &&
        o.ordered_at.getTime() >= backlogSince && o.ordered_at.getTime() <= backlogCutoff &&
        UNFULFILLED_STATUSES.has(String(o.display_fulfillment_status || '').toUpperCase()) &&
        !EXCLUDED_RECOVERY_STATUSES.has(String(o.recovery_status || '').toLowerCase()) &&
        o.test_flag !== true && !o.cancel_reason
      );
      if (agedUnfulfilled.length === 0 && positivelyFresh(fulfillSync) && positivelyFresh(ordersSync)) {
        markCleared(store.id, TYPES.UNFULFILLED_ORDERS_BACKLOG);
      }
      if (agedUnfulfilled.length > 0) {
        const backlogCurrencies = sameCurrency(agedUnfulfilled);
        const backlogValue = agedUnfulfilled.reduce((sum, o) => sum + Math.max(0, safeNumber(o.total)), 0);
        storeCandidates.push(detectUnfulfilledOrdersBacklog({
          scope,
          evidence: {
            verified: true,
            complete: true,
            source: 'orders',
            storeId: store.id,
            unfulfilledOrdersCount: agedUnfulfilled.length,
            ageThresholdHours: UNFULFILLED_AGE_HOURS,
            lookbackDays: UNFULFILLED_LOOKBACK_DAYS,
            ...(backlogCurrencies.length === 1 && Number.isFinite(backlogValue)
              ? { unfulfilledOrdersValue: Number(backlogValue.toFixed(2)), currency: backlogCurrencies[0] }
              : {}),
            observed_at: observedAtIso,
          },
        }));
      }
    }

    // D (part 2). Traffic recorded alongside 0 completed orders (Scenario 5)
    if (current.length > 0 && positivelyFresh(ordersSync)) {
      markCleared(store.id, TYPES.TRAFFIC_WITHOUT_ORDERS);
    } else if (current.length === 0 && trafficEvaluated && verifiedSessions === 0 && positivelyFresh(analyticsCheck)) {
      markCleared(store.id, TYPES.TRAFFIC_WITHOUT_ORDERS);
    }
    if (current.length === 0 && trafficEvaluated && verifiedSessions > 0) {
      storeCandidates.push(detectTrafficWithoutOrders({
        scope,
        evidence: {
          verified: true,
          complete: true,
          analyticsAccessVerified: true,
          source: trafficSource,
          storeId: store.id,
          verifiedSessions,
          ...(trafficQuality ? { qualifiedSessions: trafficQuality.qualifiedSessions, excludedSessions: trafficQuality.excludedSessions, excludedSegments: trafficQuality.excludedSegments } : {}),
          currentOrdersCount: 0,
          openAbandonedCount,
          coverage_source: coverage.source,
          coverage_run_id: coverage.source_run_id,
          windowDays: periodDays,
          currentStart: windowIso(currentStart),
          currentEnd: windowIso(currentEnd),
          observed_at: observedAtIso,
        },
      }));
    }

    // C. Certified zero-order window detection (Scenario 4)
    if (current.length > 0 && orderHistoryCertified && positivelyFresh(ordersSync)) {
      markCleared(store.id, TYPES.NO_RECENT_ORDERS);
    }
    if (current.length === 0 && (activeProductsCount === null || activeProductsCount > 0 || storeProfile)) {
      let lastOrderAt = null;
      if (typeof prisma.orders.findFirst === 'function') {
        const latest = await prisma.orders.findFirst({
          where: { store_id: store.id, NOT: { recovery_status: { in: ['cancelled', 'canceled', 'voided', 'deleted'] } } },
          orderBy: { ordered_at: 'desc' },
          select: { ordered_at: true },
        }).catch(() => null);
        if (latest?.ordered_at) lastOrderAt = new Date(latest.ordered_at).toISOString();
      }
      // The store's default currency first (Shopify shop currency); this count-only
      // finding carries no money, so the last-resort label never reaches a figure.
      const orderCurrency = (storeProfile?.currency_code || liveOrders[0]?.currency || 'USD').toUpperCase();
      // Emit no_recent_orders when either active catalog exists OR storeProfile/explicit zero-order check applies
      if (activeProductsCount !== null || storeProfile !== null || trafficEvaluated) {
        storeCandidates.push(detectNoRecentOrders({
          scope,
          evidence: {
            verified: true,
            complete: true,
            currency: orderCurrency,
            coverage_source: coverage.source,
            coverage_run_id: coverage.source_run_id,
            currentStart: windowIso(currentStart),
            currentEnd: windowIso(currentEnd),
            previousStart: windowIso(previousStart),
            previousEnd: windowIso(currentStart),
            currentCount: 0,
            previousCount: previous.length,
            activeProductsCount: activeProductsCount ?? 0,
            trafficEvaluated,
            verifiedSessions,
            lastOrderAt,
            periodDays,
            observed_at: observedAtIso,
          },
        }));
      }
    }

    const currencies = sameCurrency(liveOrders);
    if (currencies.length !== 1 || !liveOrders.length) {
      diagnostics.push({ storeId: store.id, status: 'mixed_currency_or_no_orders' });
      candidates.push(...storeCandidates);
      if (!primarySignalEvaluation) {
        primarySignalEvaluation = buildSignalEvaluationSummary({
          store,
          domainRows,
          storeProfile,
          coverage,
          activeFindings: storeCandidates.filter(Boolean),
          now,
          periodDays,
        });
      }
      continue;
    }

    const evidence = {
      verified: true,
      complete: true,
      currency: currencies[0],
      coverage_source: coverage.source,
      coverage_run_id: coverage.source_run_id,
      currentStart: windowIso(currentStart),
      currentEnd: windowIso(currentEnd),
      previousStart: windowIso(previousStart),
      previousEnd: windowIso(currentStart),
      currentCount: current.length,
      previousCount: previous.length,
      currentRevenue: current.reduce((sum, o) => sum + netValue(o), 0),
      previousRevenue: previous.reduce((sum, o) => sum + netValue(o), 0),
    };
    storeCandidates.push(detectRevenueChange({ scope, evidence }));
    storeCandidates.push(detectOrderVolumeChange({ scope, evidence }));

    contractContext.facts.customer_lifetime_verified = Boolean(coverage.customer_lifetime_verified);
    if (!coverage.customer_lifetime_verified) {
      diagnostics.push({ storeId: store.id, status: 'customer_lifetime_history_unverified' });
      candidates.push(...storeCandidates);
      if (!primarySignalEvaluation) {
        primarySignalEvaluation = buildSignalEvaluationSummary({
          store,
          domainRows,
          storeProfile,
          coverage,
          activeFindings: storeCandidates.filter(Boolean),
          now,
          periodDays,
        });
      }
      continue;
    }

    const currentBuyers = [...new Set(current.map(o => o.customer_id))];
    const previousBuyers = [...new Set(previous.map(o => o.customer_id))];
    contractContext.samples.buyers_current = currentBuyers.length;
    contractContext.samples.buyers_previous = previousBuyers.length;
    const allBuyers = [...new Set([...currentBuyers, ...previousBuyers])];
    const earliest = await prisma.orders.groupBy({
      by: ['customer_id'],
      where: { store_id: store.id, customer_id: { in: allBuyers }, ordered_at: { lt: new Date(currentEnd) } },
      _min: { ordered_at: true },
    });
    const firstPurchase = new Map(earliest.map(x => [x.customer_id, x._min.ordered_at?.getTime()]));
    const returning = (buyers, start) => buyers.filter(id => firstPurchase.get(id) < start).length;
    storeCandidates.push(detectReturningCustomerChange({
      scope,
      evidence: {
        ...evidence,
        currentCount: currentBuyers.length,
        previousCount: previousBuyers.length,
        currentReturning: returning(currentBuyers, currentStart),
        previousReturning: returning(previousBuyers, currentStart),
      },
    }));

    candidates.push(...storeCandidates);
    if (!primarySignalEvaluation) {
      primarySignalEvaluation = buildSignalEvaluationSummary({
        store,
        domainRows,
        storeProfile,
        coverage,
        activeFindings: storeCandidates.filter(Boolean),
        now,
        periodDays,
      });
    }
  }

  // Finding contract v2 for the whole pass (cause links see every finding of
  // the same store).
  const findings = attachContracts(prioritizeFindings(candidates));
  // Never clear a condition that this same pass reported.
  const reported = new Set(findings.map(item => item?.dedupe_key).filter(Boolean));
  const detectorTypes = [...new Set([...Object.values(TYPES), ...FUNNEL_FINDING_TYPES, ...LEAK_FINDING_TYPES, ...Object.values(UNASSESSABLE_TYPES)])];
  const detectorAssessments = contractContexts.flatMap(context => assessDetectors(detectorTypes, {
    ...context,
    now,
    findingTypes: candidates.filter(item => item && item.scope?.storeId === context.storeId).map(item => item.type),
  }));
  // A detector that cannot assess has not seen the condition go away: its open
  // finding stays open (gate 1.5 - "can't assess" is never "nothing found").
  const cannotAssess = new Set(detectorAssessments.filter(item => item.state === 'cannot_assess').map(item => `${item.storeId}:${item.type}`));
  const clearDiagnostics = [];
  const clearable = cleared.filter(item => !reported.has(item.dedupe_key)).filter((item) => {
    if (!cannotAssess.has(`${item.storeId}:${item.type}`)) return true;
    clearDiagnostics.push({ storeId: item.storeId, status: 'clear_withheld_cannot_assess', type: item.type });
    return false;
  });
  return {
    findings,
    detector_assessments: detectorAssessments,
    detector_assessment_summary: summarizeAssessments(detectorAssessments),
    cleared: clearable,
    diagnostics: [...diagnostics, ...funnelDiagnostics, ...clearDiagnostics],
    signal_evaluation: primarySignalEvaluation || buildSignalEvaluationSummary({ store: null, now, periodDays }),
    evaluated_at: now.toISOString(),
    period_days: periodDays,
  };
}

module.exports = {
  evaluateOrganizationFindings,
  buildSignalEvaluationSummary,
};
