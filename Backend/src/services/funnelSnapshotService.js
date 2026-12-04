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
  runShopifyql,
  sessionRowsToSnapshots,
} = require('./shopifyqlClient');

const DOMAIN = 'analytics.reports';
const DAY = 86400000;
const INITIAL_DAYS = 63; // nine weeks: a 28-day window plus a 35-day baseline
const REFRESH_DAYS = 7; // Shopify can revise recent days
const LANDING_PAGE_DAYS = 28; // highest-cardinality split, shorter window
const MIN_REFRESH_INTERVAL_MS = 6 * 3600000;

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

async function replaceDays(prisma, storeId, dimension, since, until, records, fetchedAt) {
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
    source: 'shopifyql',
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
 * Refresh one store. Returns { status, ... } and never throws for expected
 * Shopify outcomes (missing scope, access denied, rate limit).
 */
async function syncStoreFunnel(prisma, store, { now = new Date(), graphql, force = false, recorder = ledger } = {}) {
  if (!prisma?.funnel_daily_snapshots || !store?.id) return { status: 'unavailable' };
  if (!hasScope(store, 'read_reports')) {
    await recorder.recordBlocked(store.id, DOMAIN, { kind: 'missing_scope', missingScopes: ['read_reports'] }, prisma);
    return { status: 'missing_scope' };
  }
  if (!force && prisma.store_sync_domain_states?.findUnique) {
    const row = await prisma.store_sync_domain_states.findUnique({
      where: { store_id_domain: { store_id: store.id, domain: DOMAIN } },
      select: { status: true, last_succeeded_at: true, last_attempted_at: true },
    }).catch(() => null);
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
  logger.info('funnel_snapshots_synced', { store_id: store.id, since, until, rows: stored, skipped: summary.skipped.length });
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

module.exports = { DOMAIN, INITIAL_DAYS, syncStoreFunnel, refreshOrganizationFunnels, hasScope };
