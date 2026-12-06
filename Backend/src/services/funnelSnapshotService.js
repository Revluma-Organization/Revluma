'use strict';

// Reads the store's sessions funnel from ShopifyQL and keeps daily snapshots
// in funnel_daily_snapshots. Read-only towards Shopify.
//
// Accuracy rules:
// - Human sessions only (human_or_bot_session = 'human').
// - Only complete days: the window ends on a day already over in every timezone.
// - A dimension whose answer hits the row limit is not stored at all, so a
//   truncated split can never look like a real one.
// - Each refresh replaces the stored rows for the days it re-read, so values
//   Shopify revises (late sessions) are corrected rather than duplicated.

const logger = require('../utils/logger');
const ledger = require('./syncDomainState');
const {
  SESSION_DIMENSIONS,
  MAX_ROWS,
  buildSessionsQuery,
  buildQualifiedSessionsQuery,
  buildProductTrafficQuery,
  runShopifyql,
  sessionRowsToSnapshots,
  productRowsToSnapshots,
} = require('./shopifyqlClient');
const trafficQuality = require('./leakProgram/trafficQuality');

const DOMAIN = 'analytics.reports';
const DAY = 86400000;
const INITIAL_DAYS = 63; // nine weeks: a 28-day window plus a 35-day baseline
const REFRESH_DAYS = 7; // Shopify can revise recent days
const LANDING_PAGE_DAYS = 28; // highest-cardinality split, shorter window
const MIN_REFRESH_INTERVAL_MS = 6 * 3600000;
const PRODUCT_TRAFFIC_DAYS = 28;
const PRODUCT_TRAFFIC_RETRY_MS = 7 * DAY; // an unsupported products dataset is re-probed weekly

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const utcMidnight = (date) => Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());

function hasScope(store, scope) {
  return String(store?.granted_scopes || '').split(',').map((item) => item.trim()).includes(scope);
}

async function latestStoredDay(prisma, storeId) {
  const row = await prisma.funnel_daily_snapshots.findFirst({
    where: { store_id: storeId, dimension: 'total' },
    orderBy: { day: 'desc' },
    select: { day: true },
  });
  return row?.day ? new Date(row.day).getTime() : null;
}

async function replaceDays(prisma, storeId, dimension, since, until, records, fetchedAt, source = 'shopifyql') {
  const sinceDate = new Date(`${since}T00:00:00Z`);
  const untilDate = new Date(`${until}T00:00:00Z`);
  const data = records.map((record) => ({
    store_id: storeId,
    day: new Date(`${record.day}T00:00:00Z`),
    dimension: record.dimension,
    dimension_value: record.dimension_value,
    sessions: record.sessions,
    visitors: record.visitors,
    cart_sessions: record.cart_sessions,
    checkout_sessions: record.checkout_sessions,
    completed_sessions: record.completed_sessions,
    bounces: record.bounces,
    pageviews: record.pageviews,
    avg_session_seconds: record.avg_session_seconds,
    source,
    fetched_at: fetchedAt,
  }));
  await prisma.$transaction(async (tx) => {
    await tx.funnel_daily_snapshots.deleteMany({
      where: { store_id: storeId, dimension, day: { gte: sinceDate, lte: untilDate } },
    });
    if (data.length) await tx.funnel_daily_snapshots.createMany({ data, skipDuplicates: true });
  });
  return data.length;
}

/**
 * Stamp a checkpoint with when the probe happened.
 *
 * `checked_at` decides when an unsupported products dataset is re-probed — the
 * weekly gate compares `now - checked_at` against seven days. It therefore has to
 * come from the same clock as `now`, not from the wall clock. Reading the wall
 * clock here made the gate depend on the time of day the job happened to run:
 * a probe stamped at 15:16 was still "6.9 days old" eight days later at 13:00,
 * so the re-probe that should have happened was skipped and product traffic
 * stayed unavailable until the following day.
 */
const checkpointOf = (result, now = new Date()) => (result
  ? { ...result, rows: undefined, checked_at: result.checked_at || now.toISOString() }
  : null);

async function runVariants(store, builders, graphql) {
  let lastError = null;
  for (const [variant, build] of builders) {
    try {
      return { variant, result: await runShopifyql(store, build(), { graphql }) };
    } catch (error) {
      if (error.code !== 'SHOPIFYQL_PARSE_ERROR') throw error;
      lastError = error;
    }
  }
  throw lastError;
}

/**
 * Traffic quality: classify segments from the stored split and, when some
 * countries are non-buying, read the same days back from ShopifyQL with those
 * countries removed. The result is the reference side of the qualified-sessions
 * reconciliation (exit gate 1.3). Never throws for Shopify outcomes.
 */
async function syncQualifiedReference(prisma, store, { until, untilMs, graphql, fetchedAt, summary }) {
  const windowStart = untilMs - (trafficQuality.RULES.weeks * 7 - 1) * DAY;
  let rows;
  try {
    rows = await prisma.funnel_daily_snapshots.findMany({
      where: { store_id: store.id, dimension: { in: ['total', ...trafficQuality.CLASSIFIED_DIMENSIONS] },
        day: { gte: new Date(windowStart), lte: new Date(untilMs) } },
      select: { day: true, dimension: true, dimension_value: true, sessions: true, cart_sessions: true,
        checkout_sessions: true, completed_sessions: true, bounces: true, avg_session_seconds: true },
    });
  } catch (error) {
    return { status: 'unavailable', reason: String(error.code || 'read_failed').slice(0, 60) };
  }
  const classification = trafficQuality.classifyTrafficSegments(rows, { latestDay: until });
  if (classification.status !== 'ok') return { status: classification.status };
  const exclusions = classification.exclusions.filter(trafficQuality.isQuotableValue);
  const base = { exclusions: classification.exclusions, signature: classification.signature,
    nonBuying: classification.segments.filter((segment) => segment.nonBuying).map((segment) => ({ dimension: segment.dimension, value: segment.value, sessions: segment.sessions })) };
  if (!classification.exclusions.length) return { status: 'no_exclusions', ...base };
  if (exclusions.length !== classification.exclusions.length) return { status: 'unquotable_exclusion', ...base };
  const since = isoDay(windowStart);
  try {
    const { variant, result } = await runVariants(store, [
      ['ne_chain', () => buildQualifiedSessionsQuery({ since, until, excludeCountries: exclusions, variant: 'ne_chain' })],
      ['not_in', () => buildQualifiedSessionsQuery({ since, until, excludeCountries: exclusions, variant: 'not_in' })],
    ], graphql);
    const records = sessionRowsToSnapshots(result.rows, 'total').map((record) => ({
      ...record, dimension: trafficQuality.QUALIFIED_DIMENSION, dimension_value: classification.signature,
    }));
    const rowsStored = await replaceDays(prisma, store.id, trafficQuality.QUALIFIED_DIMENSION, since, until, records, fetchedAt);
    return { status: 'ok', variant, since, until, rows: rowsStored, ...base };
  } catch (error) {
    if (error.code === 'SHOPIFYQL_ACCESS_DENIED') throw error;
    summary.skipped.push({ dimension: trafficQuality.QUALIFIED_DIMENSION, reason: String(error.code || 'error').slice(0, 60) });
    return { status: 'query_failed', reason: String(error.code || 'error').slice(0, 60), ...base };
  }
}

/**
 * Product-level traffic (views, cart adds, checkouts, purchases per product).
 * Availability is verified, not assumed: a parse error records the capability
 * as unsupported in the analytics.reports checkpoint and it is re-probed weekly.
 * Landing-page splits (/products/<handle>) remain the fallback either way.
 */
async function syncProductTraffic(prisma, store, { sinceMs, untilMs, until, graphql, fetchedAt, summary, priorCheckpoint, now }) {
  const prior = priorCheckpoint?.product_traffic;
  const checkedAt = prior?.checked_at ? Date.parse(prior.checked_at) : NaN;
  if (prior?.status === 'unsupported' && Number.isFinite(checkedAt) && now.getTime() - checkedAt < PRODUCT_TRAFFIC_RETRY_MS) {
    return { status: 'unsupported', reason: prior.reason || null, skipped: 'recently_probed', checked_at: prior.checked_at };
  }
  const since = isoDay(Math.max(sinceMs, untilMs - (PRODUCT_TRAFFIC_DAYS - 1) * DAY));
  try {
    const result = await runShopifyql(store, buildProductTrafficQuery({ since, until }), { graphql });
    if (result.rows.length >= MAX_ROWS) {
      summary.skipped.push({ dimension: 'product_id', reason: 'row_limit' });
      return { status: 'row_limit', since, until };
    }
    const records = productRowsToSnapshots(result.rows);
    const rowsStored = await replaceDays(prisma, store.id, 'product_id', since, until, records, fetchedAt, 'shopifyql_products');
    return { status: 'ok', since, until, rows: rowsStored, products: new Set(records.map((record) => record.dimension_value)).size };
  } catch (error) {
    if (error.code === 'SHOPIFYQL_ACCESS_DENIED') throw error;
    if (error.code === 'SHOPIFYQL_PARSE_ERROR') {
      logger.info('funnel_product_traffic_unsupported', { store_id: store.id, parse_error: error.parseErrors?.[0] || null });
      return { status: 'unsupported', reason: String(error.parseErrors?.[0] || error.message).slice(0, 300) };
    }
    summary.skipped.push({ dimension: 'product_id', reason: String(error.code || 'error').slice(0, 60) });
    return { status: 'query_failed', reason: String(error.code || 'error').slice(0, 60) };
  }
}

/**
 * Refresh one store. Returns { status, ... } and never throws for expected
 * Shopify outcomes (missing scope, access denied, rate limit).
 */
async function syncStoreFunnel(prisma, store, { now = new Date(), graphql, force = false, recorder = ledger } = {}) {
  if (!prisma?.funnel_daily_snapshots || !store?.id) return { status: 'unavailable' };
  if (!hasScope(store, 'read_reports')) {
    await recorder.recordBlocked(store.id, DOMAIN, { kind: 'missing_scope', missingScopes: ['read_reports'] }, prisma);
    return { status: 'missing_scope' };
  }
  let priorCheckpoint = null;
  if (!force && prisma.store_sync_domain_states?.findUnique) {
    const row = await prisma.store_sync_domain_states.findUnique({
      where: { store_id_domain: { store_id: store.id, domain: DOMAIN } },
      select: { status: true, last_succeeded_at: true, last_attempted_at: true, checkpoint: true },
    }).catch(() => null);
    priorCheckpoint = row?.checkpoint || null;
    const last = row?.last_succeeded_at ? new Date(row.last_succeeded_at).getTime() : null;
    if (row?.status === 'ok' && last && now.getTime() - last < MIN_REFRESH_INTERVAL_MS) {
      return { status: 'fresh' };
    }
    const attempted = row?.last_attempted_at ? new Date(row.last_attempted_at).getTime() : null;
    if (row?.status === 'blocked_by_auth_or_unsupported' && attempted && now.getTime() - attempted < 24 * 3600000) {
      return { status: 'access_denied_recently' };
    }
  }

  // Shopify reports days in the shop's timezone (UTC-12 to UTC+14). Moving the
  // clock back 12 hours before taking "yesterday" guarantees the last day read
  // is complete in every timezone.
  const untilMs = utcMidnight(new Date(now.getTime() - 12 * 3600000)) - DAY;
  const latest = await latestStoredDay(prisma, store.id);
  const sinceMs = latest && latest >= untilMs - INITIAL_DAYS * DAY
    // Re-read the last week, reaching further back when a gap opened.
    ? Math.min(latest, untilMs) - (REFRESH_DAYS - 1) * DAY
    : untilMs - (INITIAL_DAYS - 1) * DAY;
  const since = isoDay(sinceMs);
  const until = isoDay(untilMs);
  const fetchedAt = new Date();
  const summary = { status: 'ok', since, until, dimensions: {}, skipped: [] };
  let stored = 0;

  await recorder.beginAttempt(store.id, DOMAIN, prisma);
  try {
    const total = await runShopifyql(store, buildSessionsQuery({ dimension: 'total', since, until }), { graphql });
    const totalRecords = sessionRowsToSnapshots(total.rows, 'total');
    stored += await replaceDays(prisma, store.id, 'total', since, until, totalRecords, fetchedAt);
    summary.dimensions.total = totalRecords.length;

    for (const dimension of SESSION_DIMENSIONS) {
      const dimensionSince = dimension === 'landing_page_path'
        ? isoDay(Math.max(sinceMs, untilMs - (LANDING_PAGE_DAYS - 1) * DAY))
        : since;
      try {
        const result = await runShopifyql(store, buildSessionsQuery({ dimension, since: dimensionSince, until }), { graphql });
        if (result.rows.length >= MAX_ROWS) {
          summary.skipped.push({ dimension, reason: 'row_limit' });
          continue;
        }
        const records = sessionRowsToSnapshots(result.rows, dimension);
        stored += await replaceDays(prisma, store.id, dimension, dimensionSince, until, records, fetchedAt);
        summary.dimensions[dimension] = records.length;
      } catch (error) {
        if (error.code === 'SHOPIFYQL_ACCESS_DENIED' || error.code === 'SHOPIFYQL_RATE_LIMITED') throw error;
        // One unsupported split must not discard the others.
        summary.skipped.push({ dimension, reason: String(error.code || 'error').slice(0, 60) });
      }
    }
    summary.traffic_quality = await syncQualifiedReference(prisma, store, { until, untilMs, graphql, fetchedAt, summary });
    stored += summary.traffic_quality.rows || 0;
    summary.product_traffic = await syncProductTraffic(prisma, store, { sinceMs, untilMs, until, graphql, fetchedAt, summary, priorCheckpoint, now });
    stored += summary.product_traffic.rows || 0;
  } catch (error) {
    if (error.code === 'SHOPIFYQL_ACCESS_DENIED') {
      await recorder.recordBlocked(store.id, DOMAIN, {
        kind: 'unsupported',
        reason: 'Shopify denied ShopifyQL access. Revluma needs read_reports and Shopify Level 2 protected customer data approval.',
      }, prisma);
      logger.warn('funnel_shopifyql_access_denied', { store_id: store.id });
      return { status: 'access_denied' };
    }
    await recorder.recordFailure(store.id, DOMAIN, error, {}, prisma);
    logger.warn('funnel_shopifyql_failed', { store_id: store.id, error_code: error.code || 'unknown' });
    return { status: 'failed', error_code: error.code || 'unknown' };
  }

  await recorder.recordSuccess(store.id, DOMAIN, {
    discovered: stored, inserted: stored, updated: 0, paginationComplete: true,
  }, prisma);
  if (typeof recorder.mergeCheckpoint === 'function') {
    await recorder.mergeCheckpoint(store.id, DOMAIN, {
      traffic_quality: checkpointOf(summary.traffic_quality, now),
      product_traffic: checkpointOf(summary.product_traffic, now),
    }, prisma);
  }
  logger.info('funnel_snapshots_synced', { store_id: store.id, since, until, rows: stored, skipped: summary.skipped.length,
    traffic_quality: summary.traffic_quality?.status, product_traffic: summary.product_traffic?.status });
  return { ...summary, rows: stored };
}

/**
 * Refresh every connected store in one organization. Each store is guarded by
 * the 6-hour freshness check, so calling this on every findings pass is cheap.
 * Never throws: one store failing must not stop the others or the findings pass.
 */
async function refreshOrganizationFunnels(prisma, organizationId, options = {}) {
  if (!prisma?.funnel_daily_snapshots || !organizationId) return [];
  const stores = await prisma.stores.findMany({
    where: { organization_id: organizationId, platform: 'shopify', status: { in: ['active', 'syncing'] }, access_token: { not: null } },
  });
  const results = [];
  for (const store of stores) {
    try {
      results.push({ storeId: store.id, ...(await syncStoreFunnel(prisma, store, options)) });
    } catch (error) {
      logger.warn('funnel_refresh_store_failed', { store_id: store.id, error_code: error?.code || error?.name || 'unknown' });
      results.push({ storeId: store.id, status: 'failed' });
    }
  }
  return results;
}

module.exports = { DOMAIN, INITIAL_DAYS, PRODUCT_TRAFFIC_DAYS, syncStoreFunnel, refreshOrganizationFunnels, hasScope };
