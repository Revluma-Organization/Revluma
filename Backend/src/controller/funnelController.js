'use strict';

// Merchant endpoints for the conversion funnel: overview, Web Pixel connection,
// "Was this right?" feedback, and a manual funnel refresh. Organization scoped.

const { prisma } = require('../configs/database');
const logger = require('../utils/logger');
const { buildSnapshotEvidence, buildTrafficQualityEvidence, loadPixelEvidence, loadPixelHealth } = require('../services/funnelEvidenceService');
const { syncStoreFunnel } = require('../services/funnelSnapshotService');
const pixel = require('../services/pixelConnectionService');
const accuracy = require('../services/findingAccuracyService');
const { rate, round } = require('../services/funnelStats');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = 86400000;

function organizationId(req) {
  return req.orgMembership?.organizationId || null;
}

async function ownedStore(req, storeId, { full = false } = {}) {
  const orgId = organizationId(req);
  if (!orgId) return null;
  const where = { organization_id: orgId, ...(storeId ? { id: storeId } : {}) };
  if (storeId && !UUID.test(String(storeId))) return null;
  return prisma.stores.findFirst({
    where,
    orderBy: { created_at: 'asc' },
    ...(full ? {} : { select: { id: true, organization_id: true, shop_domain: true, granted_scopes: true, status: true } }),
  });
}

function stageRates(totals) {
  if (!totals) return null;
  return {
    sessions: totals.sessions,
    add_to_cart_rate: round(rate(totals.cart, totals.sessions), 4),
    reached_checkout_rate: round(rate(totals.checkout, totals.sessions), 4),
    conversion_rate: round(rate(totals.completed, totals.sessions), 4),
    checkout_completion_rate: round(rate(totals.completed, totals.checkout), 4),
    counts: totals,
  };
}

exports.getOverview = async (req, res, next) => {
  try {
    const store = await ownedStore(req, req.query.store_id);
    if (!store) return res.status(404).json({ success: false, error: { code: 'STORE_NOT_FOUND' } });
    const now = new Date();
    const [ledgerRows, snapshotRows, pixelState] = await Promise.all([
      prisma.store_sync_domain_states.findMany({
        where: { store_id: store.id, domain: { in: ['analytics.reports', 'pixel_events'] } },
        select: { domain: true, status: true, error_code: true, error_details: true, last_succeeded_at: true },
      }),
      prisma.funnel_daily_snapshots.findMany({
        where: { store_id: store.id, day: { gte: new Date(now.getTime() - 75 * DAY) } },
        select: { day: true, dimension: true, dimension_value: true, sessions: true, cart_sessions: true,
          checkout_sessions: true, completed_sessions: true, bounces: true, avg_session_seconds: true },
      }),
      pixel.pixelStatus(prisma, store, now),
    ]);
    const snap = buildSnapshotEvidence(snapshotRows, now);
    // Traffic quality (Phase 1): raw and qualified sessions side by side, the
    // non-buying segments behind the difference, and the ShopifyQL reconciliation.
    const quality = buildTrafficQualityEvidence(snapshotRows);
    const qualifiedSnap = quality.exclusions.length
      ? buildSnapshotEvidence(snapshotRows, now, { exclusions: quality.exclusions, nonBuying: quality.nonBuying }) : snap;
    const pixelEvidence = pixelState.state === 'active' || pixelState.state === 'awaiting_events'
      ? await loadPixelEvidence(prisma, store.id, now) : { status: pixelState.state };
    const daily = snapshotRows.filter((row) => row.dimension === 'total')
      .sort((a, b) => new Date(a.day) - new Date(b.day)).slice(-28)
      .map((row) => ({ day: new Date(row.day).toISOString().slice(0, 10), sessions: row.sessions, cart: row.cart_sessions,
        checkout: row.checkout_sessions, completed: row.completed_sessions }));
    const ledger = Object.fromEntries(ledgerRows.map((row) => [row.domain, {
      status: row.status, error_code: row.error_code, detail: row.error_details,
      last_succeeded_at: row.last_succeeded_at ? new Date(row.last_succeeded_at).toISOString() : null,
    }]));
    return res.status(200).json({
      success: true,
      data: {
        store_id: store.id,
        sources: {
          shopify_sessions: { status: snap.status, ledger: ledger['analytics.reports'] || null,
            has_read_reports: String(store.granted_scopes || '').split(',').map((s) => s.trim()).includes('read_reports') },
          pixel: { ...pixelState, ledger: ledger.pixel_events || null },
        },
        window: snap.window || null,
        current: stageRates(snap.current),
        baseline: stageRates(snap.baseline),
        traffic_quality: quality.summary ? {
          ...quality.summary,
          current_qualified: qualifiedSnap.status === 'ok' ? stageRates(qualifiedSnap.current) : null,
          baseline_qualified: qualifiedSnap.status === 'ok' ? stageRates(qualifiedSnap.baseline) : null,
        } : null,
        weekly_trend: quality.weeklyTrend || null,
        daily,
        checkout_steps: pixelEvidence.status === 'ok' ? pixelEvidence.steps : null,
        pixel_window: pixelEvidence.window || null,
        notes: [
          'Session counts are Shopify human sessions; days are complete days in the store timezone.',
          'Checkout steps come from the Revluma pixel and only include shoppers who allowed analytics.',
          'Qualified sessions leave out countries with no cart, checkout or order in the last 8 weeks (seen in at least 4 of them), where that many sessions with zero carts cannot be chance.',
          'The running week is compared with the same weekdays of the four weeks before it, never with whole weeks.',
        ],
      },
    });
  } catch (error) { next(error); }
};

/**
 * Pixel status plus health (Phase 5): coverage of pixel page-view sessions
 * against Shopify sessions, the marketing-consent share, and silence. Health is
 * best effort: a failure leaves it null and never hides the connection state.
 */
async function pixelStatusWithHealth(store, now = new Date()) {
  const status = await pixel.pixelStatus(prisma, store, now);
  let health = null;
  if (['active', 'awaiting_events', 'silent'].includes(status.state)) {
    health = await loadPixelHealth(prisma, store, now).catch((error) => {
      logger.warn('pixel_health_failed', { store_id: store.id, error_type: error?.code || error?.name || 'unknown' });
      return null;
    });
  }
  return { ...status, health: health ? { status: health.status, coverage: health.coverage, consent: health.consent,
    coverage_line_pct: health.coverageLinePct, hours_since_last_event: health.hoursSinceLastEvent } : null };
}

exports.getPixel = async (req, res, next) => {
  try {
    const store = await ownedStore(req, req.query.store_id);
    if (!store) return res.status(404).json({ success: false, error: { code: 'STORE_NOT_FOUND' } });
    return res.status(200).json({ success: true, data: await pixelStatusWithHealth(store) });
  } catch (error) { next(error); }
};

exports.connectPixel = async (req, res, next) => {
  try {
    const store = await ownedStore(req, req.body?.store_id, { full: true });
    if (!store) return res.status(404).json({ success: false, error: { code: 'STORE_NOT_FOUND' } });
    const result = await pixel.connectPixel(prisma, store);
    if (result.status === 'missing_scope') {
      // Say what will actually fix it. "Reconnect" is only true when the app
      // version already declares the scope and the merchant withheld consent;
      // when the version never declared it, reconnecting loops forever and an
      // operator has to update the app. The old message told merchants to
      // reconnect in both cases.
      const message = result.access_reason === 'app_version_missing_scope'
        ? "This store's Revluma app version does not permit storefront insight. An operator must update the app's scopes; reconnecting will not help."
        : 'Reconnect Shopify to grant pixel access.';
      return res.status(409).json({
        success: false,
        error: { code: 'PIXEL_SCOPE_REQUIRED', message, missing_scopes: result.missing_scopes, access_reason: result.access_reason ?? null },
      });
    }
    if (result.status !== 'connected') {
      return res.status(502).json({ success: false, error: { code: 'PIXEL_CONNECT_FAILED', message: result.error || 'Shopify did not accept the pixel.' } });
    }
    return res.status(200).json({ success: true, data: await pixel.pixelStatus(prisma, store) });
  } catch (error) { next(error); }
};

exports.disconnectPixel = async (req, res, next) => {
  try {
    const store = await ownedStore(req, req.body?.store_id, { full: true });
    if (!store) return res.status(404).json({ success: false, error: { code: 'STORE_NOT_FOUND' } });
    const result = await pixel.disconnectPixel(prisma, store);
    if (result.status !== 'removed') return res.status(502).json({ success: false, error: { code: 'PIXEL_REMOVE_FAILED', message: result.error } });
    return res.status(200).json({ success: true, data: await pixel.pixelStatus(prisma, store) });
  } catch (error) { next(error); }
};

exports.refreshFunnel = async (req, res, next) => {
  try {
    const store = await ownedStore(req, req.body?.store_id, { full: true });
    if (!store) return res.status(404).json({ success: false, error: { code: 'STORE_NOT_FOUND' } });
    const result = await syncStoreFunnel(prisma, store, { force: false });
    return res.status(200).json({ success: true, data: { status: result.status, since: result.since || null, until: result.until || null } });
  } catch (error) { next(error); }
};

exports.submitFeedback = async (req, res, next) => {
  try {
    const result = await accuracy.recordFeedback(prisma, {
      organizationId: organizationId(req), userId: req.user?.id, findingId: req.params.id,
      verdict: req.body?.verdict, note: req.body?.note,
    });
    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    if (error.statusCode && error.code) return res.status(error.statusCode).json({ success: false, error: { code: error.code } });
    logger.error('finding_feedback_failed', { error_type: error?.code || error?.name || 'unknown' });
    return next(error);
  }
};

exports.getFeedback = async (req, res, next) => {
  try {
    const ids = String(req.query.ids || '').split(',').map((id) => id.trim()).filter(Boolean);
    const data = await accuracy.feedbackForFindings(prisma, { organizationId: organizationId(req), userId: req.user?.id, findingIds: ids });
    return res.status(200).json({ success: true, data });
  } catch (error) { next(error); }
};
