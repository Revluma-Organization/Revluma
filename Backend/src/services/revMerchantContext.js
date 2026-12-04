'use strict';

// Builds a bounded read-only context from organization-scoped, verified records.
const { TRUSTED_SOURCE } = require('./intelligenceOrderCoverage');
const { normalizeCurrency } = require('./financialIntegrity');
const funnelContract = require('./funnelFindingContract');
const leakContract = require('./leakDetectorContract');

function validIanaTimezone(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const candidate = value.trim().slice(0, 64);
  try { new Intl.DateTimeFormat('en', { timeZone: candidate }); return candidate; }
  catch { return null; }
}
const FINANCIAL_FINDING_TYPES = new Set(['revenue_change', 'order_volume_change', 'returning_customer_change', 'refund_increase', 'no_recent_orders']);
const STORE_SIGNAL_FINDING_TYPES = new Set([
  'storefront_domain_unconfigured',
  'products_unpublished_or_unavailable',
  'no_recorded_traffic',
  'traffic_without_orders',
  'abandoned_checkouts_open',
  'inventory_stockouts',
  'active_products_zero_price',
  'unfulfilled_orders_backlog',
  'no_storefront_events',
]);
const validDate = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
function certifiedFinding(finding) {
  const evidence = finding?.evidence;
  if (!evidence || evidence.verified !== true) return false;
  if (finding.type === 'integration_failure') return evidence.source === 'stores' && evidence.storeId === finding.store_id;
  if (funnelContract.FUNNEL_TYPE_SET.has(finding.type)) return funnelContract.certifiedFunnelFinding(finding);
  if (leakContract.LEAK_TYPE_SET.has(finding.type)) return leakContract.certifiedLeakFinding(finding);
  if (STORE_SIGNAL_FINDING_TYPES.has(finding.type)) {
    if (evidence.complete !== true || evidence.storeId !== finding.store_id || !validDate(evidence.observed_at)) return false;
    if (finding.type === 'storefront_domain_unconfigured') {
      return evidence.source === 'store_profiles' &&
        typeof evidence.primaryDomainHost === 'string' &&
        /\.myshopify\.com$/i.test(evidence.primaryDomainHost.trim()) &&
        evidence.customDomainCount === 0;
    }
    if (finding.type === 'products_unpublished_or_unavailable') {
      return evidence.source === 'products' &&
        Number.isInteger(evidence.totalProductsCount) && evidence.totalProductsCount >= 1 &&
        Number.isInteger(evidence.activeProductsCount) && evidence.activeProductsCount >= 0 &&
        Number.isInteger(evidence.inactiveProductsCount) && evidence.inactiveProductsCount >= 1;
    }
    if (finding.type === 'no_recorded_traffic') {
      return evidence.analyticsAccessVerified === true &&
        evidence.verifiedSessions === 0 &&
        Number.isInteger(evidence.windowDays) && evidence.windowDays >= 1;
    }
    if (finding.type === 'traffic_without_orders') {
      return evidence.analyticsAccessVerified === true &&
        Number.isInteger(evidence.verifiedSessions) && evidence.verifiedSessions >= 1 &&
        evidence.currentOrdersCount === 0 &&
        evidence.coverage_source === TRUSTED_SOURCE &&
        typeof evidence.coverage_run_id === 'string' && Boolean(evidence.coverage_run_id.trim());
    }
    if (finding.type === 'abandoned_checkouts_open') {
      return evidence.source === 'abandoned_carts' &&
        Number.isInteger(evidence.openAbandonedCount) && evidence.openAbandonedCount >= 1 &&
        typeof evidence.openAbandonedValue === 'number' && Number.isFinite(evidence.openAbandonedValue) && evidence.openAbandonedValue >= 0;
    }
    if (finding.type === 'inventory_stockouts') {
      // Methodology v2 only: earlier records counted untracked and digital levels.
      return evidence.source === 'inventory_levels' &&
        evidence.methodology === 'tracked_physical_active_v2' &&
        Number.isInteger(evidence.outOfStockVariantsCount) && evidence.outOfStockVariantsCount >= 1 &&
        Number.isInteger(evidence.trackedPhysicalVariantsCount) && evidence.trackedPhysicalVariantsCount >= evidence.outOfStockVariantsCount &&
        Number.isInteger(evidence.zeroStockCount) && evidence.zeroStockCount >= 1 &&
        Number.isInteger(evidence.totalLevelsCount) && evidence.totalLevelsCount >= evidence.zeroStockCount;
    }
    if (finding.type === 'active_products_zero_price') {
      return evidence.source === 'product_variants' &&
        Number.isInteger(evidence.zeroPriceProductsCount) && evidence.zeroPriceProductsCount >= 1 &&
        Number.isInteger(evidence.zeroPriceVariantsCount) && evidence.zeroPriceVariantsCount >= evidence.zeroPriceProductsCount &&
        Number.isInteger(evidence.purchasableZeroPriceVariantsCount) && evidence.purchasableZeroPriceVariantsCount >= 0 &&
        evidence.purchasableZeroPriceVariantsCount <= evidence.zeroPriceVariantsCount;
    }
    if (finding.type === 'unfulfilled_orders_backlog') {
      return evidence.source === 'orders' &&
        Number.isInteger(evidence.unfulfilledOrdersCount) && evidence.unfulfilledOrdersCount >= 1;
    }
    if (finding.type === 'no_storefront_events') {
      return evidence.source === 'events' && evidence.recordedEventsCount === 0;
    }
    return false;
  }
  if (!FINANCIAL_FINDING_TYPES.has(finding.type)) return false; // Fail closed for unknown finding contracts.
  if (evidence.complete !== true || evidence.coverage_source !== TRUSTED_SOURCE ||
      typeof evidence.coverage_run_id !== 'string' || !evidence.coverage_run_id.trim()) return false;
  const { previousStart, previousEnd, currentStart, currentEnd } = evidence;
  if (![previousStart, previousEnd, currentStart, currentEnd].every(validDate)) return false;
  const ps = Date.parse(previousStart), pe = Date.parse(previousEnd);
  const cs = Date.parse(currentStart), ce = Date.parse(currentEnd);
  if (!(ps < pe && pe <= cs && cs < ce && pe - ps === ce - cs)) return false;
  if (typeof evidence.currency !== 'string' || !/^[A-Z]{3}$/.test(evidence.currency)) return false;
  if (![evidence.currentCount, evidence.previousCount].every(n => Number.isInteger(n) && n >= 0)) return false;
  if (finding.type === 'no_recent_orders' && evidence.currentCount !== 0) return false;
  if (finding.type === 'revenue_change' &&
      ![evidence.currentRevenue, evidence.previousRevenue].every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0)) return false;
  if (finding.type === 'returning_customer_change' &&
      ![evidence.currentReturning, evidence.previousReturning].every(n => Number.isInteger(n) && n >= 0)) return false;
  if (finding.type === 'refund_increase' &&
      (![evidence.currentRefundTotal, evidence.previousRefundTotal].every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0) ||
       evidence.source !== 'order_transactions' || evidence.refund_coverage_complete !== true)) return false;
  return true;
}
const EVIDENCE_KEYS = new Set([
  'verified', 'complete', 'currency', 'currentCount', 'previousCount',
  'currentRevenue', 'previousRevenue', 'currentRefundTotal', 'previousRefundTotal',
  'refund_coverage_complete', 'refund_sync_run_id', 'currentStart', 'currentEnd',
  'previousStart', 'previousEnd', 'failed_webhook_registrations',
  'coverage_source', 'coverage_run_id',
  'primaryDomainHost', 'customDomainCount', 'totalDomainsCount',
  'totalProductsCount', 'inactiveProductsCount',
  'analyticsAccessVerified', 'verifiedSessions', 'currentOrdersCount', 'trafficEvaluated',
  'openAbandonedCount', 'openAbandonedValue', 'completedAfterCheckoutCount', 'windowDays',
  'zeroStockCount', 'totalLevelsCount', 'inStockCount',
  'methodology', 'outOfStockVariantsCount', 'trackedPhysicalVariantsCount', 'affectedProductsCount',
  'allLevelsCount', 'excludedUntrackedLevelsCount', 'excludedNonShippingLevelsCount', 'excludedInactiveLevelsCount',
  'zeroPriceProductsCount', 'zeroPriceVariantsCount', 'purchasableZeroPriceVariantsCount', 'physicalPurchasableZeroPriceVariantsCount',
  'unfulfilledOrdersCount', 'ageThresholdHours',
  'recordedEventsCount', 'activeProductsCount', 'lastOrderAt', 'observed_at',
  ...funnelContract.EVIDENCE_KEYS,
  ...leakContract.EVIDENCE_KEYS,
]);
function boundedEvidence(evidence) {
  return Object.fromEntries(Object.entries(evidence).filter(([key, value]) =>
    EVIDENCE_KEYS.has(key) && (
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value)) ||
      (typeof value === 'string' && value.length <= 100)
    )
  ));
}
function safeTimestamp(value) {
  if (value == null) return 'never_synced';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : 'unknown_sync_time';
}
function compactEvidence(evidence) {
  const result = {};
  for (const [key, value] of Object.entries(boundedEvidence(evidence))) {
    const next = JSON.stringify({ ...result, [key]: value });
    if (next.length <= 560) result[key] = value;
  }
  return JSON.stringify(result);
}
const MERCHANT_CONTEXT_BUDGET_BYTES = 7680;

async function buildMerchantContext(prisma, organizationId) {
  if (!organizationId) throw new TypeError('organizationId is required');
  const stores = await prisma.stores.findMany({
    where: { organization_id: organizationId },
    orderBy: [{ id: 'asc' }],
    select: { id: true, platform: true, status: true, last_synced_at: true },
    take: 8,
  });
  const findings = await prisma.intelligence_findings.findMany({
    where: { organization_id: organizationId, status: 'open', store_id: { in: stores.map(s => s.id) } },
    orderBy: [{ detected_at: 'desc' }],
    take: 10,
    select: { id: true, store_id: true, type: true, severity: true, title: true,
      description: true, evidence: true, detected_at: true },
  });
  const allowedStores = new Set(stores.map(s => s.id));
  let resourceCounts = [];
  let resourceRecords = [];
  if (allowedStores.size && prisma.commerce_resource_records) {
    [resourceCounts, resourceRecords] = await Promise.all([
      prisma.commerce_resource_records.groupBy({
        by: ['resource_id'], where: { store_id: { in: [...allowedStores] }, active: true },
        _count: { _all: true }, _max: { synced_at: true }, orderBy: { resource_id: 'asc' }, take: 32,
      }),
      prisma.commerce_resource_records.findMany({
        where: { store_id: { in: [...allowedStores] }, active: true }, orderBy: [{ synced_at: 'desc' }], take: 100,
        select: { resource_id: true, source_id: true, payload: true, synced_at: true },
      }),
    ]);
  }
  const seenSamples = new Set();
  const samples = [];
  for (const row of resourceRecords) {
    if (seenSamples.has(row.resource_id)) continue;
    seenSamples.add(row.resource_id);
    samples.push([String(row.resource_id).slice(0, 64), String(row.source_id).slice(0, 160), safeTimestamp(row.synced_at), JSON.stringify(row.payload).slice(0, 360)].join(' | ').slice(0, 620));
    if (samples.length >= 8) break;
  }
  let evidence = [];
  let evidenceErrors = [];
  let evidenceComplete = false;
  // The canonical contract is additive to the legacy bounded fields during
  // migration. Python validates and consumes these typed items directly.
  if (allowedStores.size && prisma.store_sync_domain_states && prisma.commerce_resource_records) {
    try {
      const retrieved = await require('./revEvidenceService').retrieveEvidence({
        organizationId, limit: 2,
      }, { db: prisma });
      evidence = retrieved.items;
      evidenceErrors = retrieved.errors;
      evidenceComplete = retrieved.complete;
    } catch (error) {
      evidenceErrors = [{ code: error.code || 'EVIDENCE_STORAGE_FAILURE' }];
      evidenceComplete = false;
    }
  }
  // Shared data-health evaluation (dataHealth.js): the same source of truth
  // Integrations renders. Rev uses it to know what exists, is fresh, is
  // authorized, is syncing or is unsupported — and discloses only what is
  // material to the question. Failure to evaluate is itself disclosed.
  let healthEvaluations = null;
  if (allowedStores.size && prisma.store_sync_domain_states) {
    try {
      healthEvaluations = await require('./dataHealth').loadDataHealth({ db: prisma, storeIds: [...allowedStores], organizationId });
    } catch (error) {
      healthEvaluations = null;
    }
  }
  const dataHealthAvailable = Array.isArray(healthEvaluations);
  const limitations = [
    ...(allowedStores.size && !dataHealthAvailable ? ['Data health could not be evaluated for this request; data freshness and completeness are unverified.'] : []),
    'Connection does not prove complete order coverage.',
    'No verified checkout abandonment rate is available in this context.',
    'No findings does not prove the store has no issues.',
    'Authorized resource samples are bounded; use the resource API for complete paginated records and the capability report for exclusions.',
  ];
  // Task 198 — merchant reporting timezone + configured currencies.
  // Priority mirrors the Python intelligence layer: the synced Shopify
  // profile timezone, then UTC. Stores that configure DIFFERENT timezones
  // are never silently collapsed: the context says UTC and says why, so
  // periods resolve on an asserted calendar.
  let reportingTimezone = 'UTC';
  let reportingTimezoneSource = 'unverified_missing';
  let reportingTimezoneVerified = false;
  const configuredCurrencies = new Set();
  const perStoreTimezones = [];
  if (allowedStores.size) {
    let profiles = [];
    if (prisma.store_profiles) {
      profiles = await prisma.store_profiles.findMany({
        where: { store_id: { in: [...allowedStores] } },
        select: { store_id: true, iana_timezone: true, currency_code: true },
      });
    }
    let settingsRows = [];
    if (prisma.store_settings) {
      settingsRows = await prisma.store_settings.findMany({
        where: { store_id: { in: [...allowedStores] } },
        select: { store_id: true, settings: true },
      });
    }
    const settingsByStore = new Map(settingsRows.map(row => [row.store_id, row.settings]));
    const profileByStore = new Map(profiles.map(profile => [profile.store_id, profile]));
    for (const storeId of allowedStores) {
      const profile = profileByStore.get(storeId) || {};
      const settings = (settingsByStore.get(storeId) && typeof settingsByStore.get(storeId) === 'object')
        ? settingsByStore.get(storeId) : {};
      const settingsTimezone = validIanaTimezone(settings.timezone || settings.store_timezone);
      const profileTimezone = validIanaTimezone(profile.iana_timezone);
      const settingsCurrency = normalizeCurrency(settings.currency || settings.store_currency);
      const profileCurrency = normalizeCurrency(profile.currency_code);
      if (settingsCurrency) configuredCurrencies.add(settingsCurrency);
      else if (profileCurrency) configuredCurrencies.add(profileCurrency);
      perStoreTimezones.push(settingsTimezone || profileTimezone);
    }
    const distinct = [...new Set(perStoreTimezones.filter(Boolean))];
    if (distinct.length === 1 && perStoreTimezones.every(Boolean)) {
      reportingTimezone = distinct[0];
      reportingTimezoneSource = 'store_settings_or_profile';
      reportingTimezoneVerified = true;
    } else if (distinct.length > 1) {
      reportingTimezoneSource = 'utc_conflicting_stores';
      limitations.push(`Connected stores use different configured timezones (${distinct.join(', ')}); reporting uses an explicit UTC fallback.`);
    } else {
      limitations.push('A verified merchant IANA timezone is unavailable; reporting uses an explicit UTC fallback.');
    }
  }

  const context = {
    schema_version: 'rev-merchant-context-v3',
    evidence_schema_version: require('./revEvidenceContract').EVIDENCE_SCHEMA_VERSION,
    organization_id: organizationId,
    store_ids: [...allowedStores],
    reporting_timezone: reportingTimezone,
    reporting_timezone_source: reportingTimezoneSource,
    reporting_timezone_verified: reportingTimezoneVerified,
    configured_currencies: [...configuredCurrencies].sort(),
    evidence,
    evidence_errors: evidenceErrors,
    evidence_complete: evidenceComplete,
    observed_at: new Date().toISOString(),
    // Python's normalizer permits only three nested levels; array entries
    // must be primitive strings rather than nested objects.
    stores: stores.slice(0, 8).map(s =>
      ['store', String(s.id || '').slice(0, 36),
        String(s.platform || '').slice(0, 24),
        String(s.status || '').slice(0, 24),
        safeTimestamp(s.last_synced_at)].join(' | ')),
    verified_findings: findings.filter(f =>
      allowedStores.has(f.store_id) && certifiedFinding(f))
      .slice(0, 5).map(f =>
        ['finding', String(f.id || '').slice(0, 36),
          String(f.type || '').slice(0, 40),
          String(f.severity || '').slice(0, 16),
          compactEvidence(f.evidence)].join(' | ').slice(0, 620)),
    authorized_resources: resourceCounts.map(row => [String(row.resource_id).slice(0, 64), `persisted_records=${Number(row._count?._all || 0)}`, `last_synced=${safeTimestamp(row._max?.synced_at)}`].join(' | ')),
    authorized_resource_samples: samples,
    data_health: [],
    limitations,
  };
  // The whole Python request is capped at 16 KiB and conversation context may
  // use up to 8 KiB, so the health summary takes only the room left under a
  // 7.5 KiB merchant-context budget (always at least the per-store headers).
  if (dataHealthAvailable) {
    const { compactForAgent } = require('./dataHealth');
    const used = Buffer.byteLength(JSON.stringify(context), 'utf8');
    const budget = Math.max(512, Math.min(3072, MERCHANT_CONTEXT_BUDGET_BYTES - used));
    context.data_health = compactForAgent(healthEvaluations, { maxBytes: budget });
  }
  return context;
}
module.exports = { buildMerchantContext, boundedEvidence, certifiedFinding };
