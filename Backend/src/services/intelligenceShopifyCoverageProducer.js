'use strict';

// Re-read the bounded Shopify source of truth after order ingestion. Never
// certify a period from local row counts or a generic "sync succeeded" flag.
const crypto = require('crypto');
const { shopifyGraphql } = require('./shopifyGraphql');
const { fetchConnection, verifyOrderReadScope } = require('./shopifySync');
const { TRUSTED_SOURCE, certifyOrderCoverage } = require('./intelligenceOrderCoverage');

const DAY = 86400000;
// Compare decimal strings exactly rather than rounding all currencies to two
// places (some currencies and Shopify money values have finer precision).
// Prisma Decimal supplies an exact toString; arbitrary objects and exponent
// notation are deliberately rejected rather than silently rounded.
function canonicalMoney(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'number' && (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER)) return null;
  if (typeof value === 'object') {
    if (Array.isArray(value) || typeof value.toString !== 'function') return null;
    value = value.toString();
  }
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const text = String(value).trim();
  if (text.length > 128 || !/^\d+(?:\.\d+)?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  const integer = whole.replace(/^0+(?=\d)/, '');
  const decimals = fraction.replace(/0+$/, '');
  return decimals ? `${integer}.${decimals}` : integer;
}
const orderId = gid => String(gid || '').split('/').pop();
function verificationError(code) {
  return Object.assign(new Error('Shopify historical coverage verification incomplete'), { code });
}

async function verifyShopifyOrderCoverage(prisma, store, { now = new Date(), graphql = shopifyGraphql, fetchPages = fetchConnection } = {}) {
  if (store.platform !== 'shopify' || !store.access_token || !store.organization_id) {
    throw verificationError('ORDER_COVERAGE_STORE_UNAUTHORIZED');
  }
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const start = new Date(end.getTime() - 14 * DAY);
  // read_orders normally covers only recent orders. Keep the certified
  // interval inside that window; older periods require read_all_orders.
  if (now.getTime() - start.getTime() >= 60 * DAY) {
    throw verificationError('ORDER_COVERAGE_HISTORICAL_SCOPE_REQUIRED');
  }
  const permissions = await verifyOrderReadScope(store, graphql);
  if (!permissions.readOrders) throw verificationError('ORDER_COVERAGE_ORDER_SCOPE_MISSING');
  const query = `query RevlumaCoverage($first: Int!, $after: String) {
    orders(first: $first, after: $after, sortKey: CREATED_AT, reverse: true,
      query: "created_at:>='${start.toISOString()}' created_at:<'${end.toISOString()}'") {
      nodes { id createdAt cancelledAt displayFinancialStatus
        currentTotalPriceSet { shopMoney { amount currencyCode } } }
      pageInfo { hasNextPage endCursor }
    }
  }`;
  const source = await fetchPages(store, query, 'orders', graphql);
  const sourceById = new Map();
  const cancelledIds = new Set();
  for (const order of source) {
    const id = orderId(order.id);
    const created = new Date(order.createdAt);
    if (!id || sourceById.has(id) || cancelledIds.has(id) || !Number.isFinite(created.getTime())) {
      throw verificationError('ORDER_COVERAGE_SOURCE_FINANCIALS_UNVERIFIED');
    }
    // The search filter is a bound, not the proof: anything Shopify returns
    // outside the exact interval is simply not part of this certificate.
    if (created < start || created >= end) continue;
    if (order.cancelledAt || ['CANCELLED', 'FAILED', 'VOIDED'].includes(order.displayFinancialStatus)) {
      // Cancelled sales carry no revenue. They are certifiable only when the
      // cancellation itself has been reconciled locally (checked below).
      cancelledIds.add(id);
      continue;
    }
    const amount = canonicalMoney(order.currentTotalPriceSet?.shopMoney?.amount);
    const currency = order.currentTotalPriceSet?.shopMoney?.currencyCode;
    if (amount === null || !currency) throw verificationError('ORDER_COVERAGE_SOURCE_FINANCIALS_UNVERIFIED');
    sourceById.set(id, { amount, currency, createdAt: created.getTime() });
  }
  const local = await prisma.orders.findMany({
    where: { store_id: store.id, ordered_at: { gte: start, lt: end } },
    select: { external_order_id: true, total: true, currency: true, ordered_at: true, recovery_status: true },
  });
  const excluded = row => ['cancelled', 'canceled', 'voided', 'deleted'].includes(String(row.recovery_status || '').toLowerCase());
  // Every Shopify cancellation must be reflected locally: a cancellation
  // tombstone exists, and any persisted row is marked cancelled (never counted
  // as a sale). Otherwise the window stays uncertified.
  if (cancelledIds.size) {
    const tombstones = prisma.order_cancellation_tombstones && typeof prisma.order_cancellation_tombstones.findMany === 'function'
      ? await prisma.order_cancellation_tombstones.findMany({
          where: { store_id: store.id, external_order_id: { in: [...cancelledIds] } },
          select: { external_order_id: true },
        })
      : [];
    const reconciled = new Set(tombstones.map(row => row.external_order_id));
    for (const id of cancelledIds) {
      if (!reconciled.has(id)) throw verificationError('ORDER_COVERAGE_CANCELLATION_UNRECONCILED');
    }
  }
  const seenLocalIds = new Set();
  let counted = 0;
  for (const row of local) {
    if (seenLocalIds.has(row.external_order_id)) throw verificationError('ORDER_COVERAGE_ORDER_TOTAL_MISMATCH');
    seenLocalIds.add(row.external_order_id);
    if (cancelledIds.has(row.external_order_id)) {
      if (!excluded(row)) throw verificationError('ORDER_COVERAGE_CANCELLATION_UNRECONCILED');
      continue;
    }
    const expected = sourceById.get(row.external_order_id);
    const localDate = row.ordered_at instanceof Date ? row.ordered_at.getTime() : NaN;
    if (!expected || expected.currency !== row.currency ||
        !Number.isFinite(localDate) || localDate !== expected.createdAt || excluded(row) ||
        canonicalMoney(row.total) !== expected.amount) {
      throw verificationError('ORDER_COVERAGE_ORDER_TOTAL_MISMATCH');
    }
    counted += 1;
  }
  if (counted !== sourceById.size) throw verificationError('ORDER_COVERAGE_ORDER_SET_MISMATCH');
  const gaps = await prisma.webhook_deliveries.count({
    where: { store_id: store.id, provider: 'shopify',
      received_at: { gte: start, lt: end },
      status: { not: 'processed' },
      topic: { in: ['orders/create', 'orders/updated', 'orders/cancelled', 'orders/delete'] } },
  });
  if (gaps) throw verificationError('ORDER_COVERAGE_WEBHOOK_GAPS');
  // The Shopify response has reached a terminal page and every source order
  // matches the persisted, refund-adjusted total for this exact interval.
  return certifyOrderCoverage(prisma, {
    source: TRUSTED_SOURCE, organizationId: store.organization_id, storeId: store.id,
    runId: 'coverage-' + crypto.randomUUID(), start, end,
    paginationComplete: true, orderReadScopeVerified: true,
    historicalAccessVerified: true, refundsAndCancellationsReconciled: true,
    persistedOrdersVerified: true, noKnownIngestionGaps: true,
    customerLifetimeVerified: false,
  });
}

module.exports = { verifyShopifyOrderCoverage };

// ── Independent certification pass ───────────────────────────────────────────
// Certification used to run only at the very end of a full store sync, so a
// sync interrupted by a deploy (or still running) left the store labelled
// "limited history" for hours. This pass certifies directly from Shopify on
// its own cadence, and records every outcome where operators can read it
// (automation_job_state 'order-coverage:<store>'), instead of a log line only.
const COVERAGE_RECERTIFY_MS = 12 * 3600 * 1000;

async function recordCoverageOutcome(prisma, storeId, outcome) {
  if (!prisma?.automation_job_state || typeof prisma.automation_job_state.upsert !== 'function') return;
  const jobName = `order-coverage:${storeId}`;
  const now = new Date();
  const data = {
    status: outcome.certified ? 'completed' : 'failed',
    last_started_at: outcome.startedAt || now,
    last_completed_at: now,
    last_result: { certified: Boolean(outcome.certified), reason: outcome.reason || null },
    last_error: outcome.certified ? null : String(outcome.reason || 'verification_failed').slice(0, 120),
    updated_at: now,
  };
  try {
    await prisma.automation_job_state.upsert({ where: { job_name: jobName }, create: { job_name: jobName, ...data }, update: data });
  } catch {
    // Observability only; never affects certification.
  }
}

async function certifyAndRecord(prisma, store, options = {}) {
  const startedAt = new Date();
  try {
    const certificate = await verifyShopifyOrderCoverage(prisma, store, options);
    await recordCoverageOutcome(prisma, store.id, { certified: true, startedAt });
    return { certified: true, certificate };
  } catch (error) {
    const reason = error?.code || error?.name || 'verification_failed';
    await recordCoverageOutcome(prisma, store.id, { certified: false, reason, startedAt });
    return { certified: false, reason };
  }
}

async function runCoverageCertificationPass(prisma, { now = new Date(), limit = 20, certify = certifyAndRecord } = {}) {
  const stores = await prisma.stores.findMany({
    where: { platform: 'shopify', access_token: { not: null }, status: { in: ['active', 'connected', 'syncing'] } },
    take: limit,
  });
  const summary = { considered: stores.length, certified: 0, failed: 0, skipped: 0, reasons: {} };
  for (const store of stores) {
    const [orders, coverage] = await Promise.all([
      prisma.store_sync_domain_states.findFirst({ where: { store_id: store.id, domain: 'orders' }, select: { status: true, last_succeeded_at: true } }),
      prisma.intelligence_order_coverage.findFirst({ where: { store_id: store.id }, select: { certified_at: true } }),
    ]);
    // Only after orders have been retrieved at least once; never certify an
    // empty local table against a populated store.
    const recentlyCertified = coverage?.certified_at && now.getTime() - new Date(coverage.certified_at).getTime() < COVERAGE_RECERTIFY_MS;
    if (!orders?.last_succeeded_at || recentlyCertified) { summary.skipped += 1; continue; }
    const result = await certify(prisma, store, { now });
    if (result.certified) summary.certified += 1;
    else {
      summary.failed += 1;
      summary.reasons[result.reason] = (summary.reasons[result.reason] || 0) + 1;
    }
  }
  return summary;
}

module.exports.certifyAndRecord = certifyAndRecord;
module.exports.recordCoverageOutcome = recordCoverageOutcome;
module.exports.runCoverageCertificationPass = runCoverageCertificationPass;
module.exports.COVERAGE_RECERTIFY_MS = COVERAGE_RECERTIFY_MS;
