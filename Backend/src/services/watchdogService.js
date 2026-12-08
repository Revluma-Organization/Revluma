'use strict';

const { prisma: defaultDb } = require('../configs/database');
const { publicAction } = require('./commerceActionPolicy');

/**
 * Aggregates real-time storefront protection telemetry strictly from observed
 * DB state: Web Pixel errors & checkout flow, synced themes, active promo
 * codes, broken-link / stockout findings, cart risk, and verified fix ledger.
 */
async function getOrganizationWatchdog(organizationId, deps = {}) {
  const db = deps.db || defaultDb;
  const stores = await db.stores.findMany({
    where: { organization_id: organizationId },
    select: { id: true, shop_domain: true, status: true, last_synced_at: true, granted_scopes: true },
    orderBy: { created_at: 'desc' },
    take: 10,
  }).catch(() => []);

  if (!stores.length) {
    return {
      has_store: false,
      pixel: { status: 'not_connected', last_event_at: null, checkout_errors_24h: 0, checkout_starts_24h: 0, checkout_completions_24h: 0 },
      theme_guard: { active_theme_name: null, last_updated_at: null, recently_changed: false },
      discount_shield: { active_code_count: 0, unexpired_code_count: 0, flagged_codes: [] },
      ad_burn_guard: { open_alerts: 0, alerts: [] },
      verified_ledger: { executed_actions: 0, rolled_back_actions: 0, cleared_findings: 0, recent_actions: [] },
    };
  }

  const storeIds = stores.map(s => s.id);
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const since72h = new Date(Date.now() - 72 * 60 * 60 * 1000);

  const [
    pixelConns,
    pixelEvents,
    themeRecords,
    discountRecords,
    openFindings,
    clearedFindingsCount,
    actionRows,
  ] = await Promise.all([
    db.store_pixel_connections.findMany({
      where: { store_id: { in: storeIds } },
      select: { store_id: true, status: true, last_event_at: true },
    }).catch(() => []),
    db.pixel_events.findMany({
      where: { store_id: { in: storeIds }, occurred_at: { gte: since24h } },
      select: { event_name: true, occurred_at: true, page_url: true },
      orderBy: { occurred_at: 'desc' },
      take: 1500,
    }).catch(() => []),
    db.commerce_resource_records.findMany({
      where: { store_id: { in: storeIds }, resource_id: 'themes', active: true },
      select: { payload: true },
      take: 20,
    }).catch(() => []),
    db.commerce_resource_records.findMany({
      where: { store_id: { in: storeIds }, resource_id: 'discount-nodes', active: true },
      select: { source_id: true, payload: true },
      take: 50,
    }).catch(() => []),
    db.intelligence_findings.findMany({
      where: { organization_id: organizationId, status: 'open' },
      select: { id: true, type: true, severity: true, title: true, metadata: true, detected_at: true },
      orderBy: { detected_at: 'desc' },
      take: 50,
    }).catch(() => []),
    db.intelligence_findings.count({
      where: { organization_id: organizationId, status: 'cleared' },
    }).catch(() => 0),
    db.commerce_action_requests.findMany({
      where: { organization_id: organizationId },
      orderBy: { created_at: 'desc' },
      take: 25,
    }).catch(() => []),
  ]);

  const activePixel = pixelConns.find(p => p.status === 'active') || pixelConns[0] || null;
  const lastPixelEvent = pixelEvents[0]?.occurred_at || activePixel?.last_event_at || null;
  const checkoutErrors24h = pixelEvents.filter(e => ['ui_extension_errored', 'alert_displayed'].includes(e.event_name)).length;
  const checkoutStarts24h = pixelEvents.filter(e => e.event_name === 'checkout_started').length;
  const checkoutCompletions24h = pixelEvents.filter(e => e.event_name === 'checkout_completed').length;

  const mainTheme = themeRecords.map(r => r.payload).find(t => String(t?.role || '').toUpperCase() === 'MAIN') || themeRecords[0]?.payload || null;
  const themeUpdatedAt = mainTheme?.updatedAt || null;
  const themeRecentlyChanged = themeUpdatedAt ? new Date(themeUpdatedAt).getTime() >= since72h.getTime() : false;

  const activeDiscounts = discountRecords
    .map(r => ({ id: r.payload?.id || r.source_id, ...(r.payload?.discount || {}) }))
    .filter(d => String(d.status || '').toUpperCase() === 'ACTIVE');
  const flaggedCodes = activeDiscounts
    .filter(d => !d.endsAt)
    .slice(0, 8)
    .map(d => ({
      id: d.id,
      title: d.title || 'Active promo code',
      code: d.codes?.nodes?.[0]?.code || null,
      ends_at: d.endsAt || null,
    }));

  const watchdogTypes = new Set([
    'broken_internal_links',
    'traffic_to_unavailable_products',
    'zero_price_active_variants',
    'inventory_stockouts',
    'discount_code_volume_spike',
    'discount_dependence',
    'checkout_drop_off',
    'pixel_checkout_error_spike',
  ]);
  const adBurnAlerts = openFindings
    .filter(f => watchdogTypes.has(String(f.type || '')))
    .map(f => ({
      id: f.id,
      type: f.type,
      severity: f.severity,
      title: f.title,
      detected_at: f.detected_at,
    }));

  return {
    has_store: true,
    shop_domain: stores[0].shop_domain,
    store_status: stores[0].status,
    pixel: {
      status: activePixel?.status || 'not_installed',
      last_event_at: lastPixelEvent,
      checkout_errors_24h: checkoutErrors24h,
      checkout_starts_24h: checkoutStarts24h,
      checkout_completions_24h: checkoutCompletions24h,
    },
    theme_guard: {
      active_theme_name: mainTheme?.name || null,
      last_updated_at: themeUpdatedAt,
      recently_changed: themeRecentlyChanged,
    },
    discount_shield: {
      active_code_count: activeDiscounts.length,
      unexpired_code_count: flaggedCodes.length,
      flagged_codes: flaggedCodes,
    },
    ad_burn_guard: {
      open_alerts: adBurnAlerts.length,
      alerts: adBurnAlerts.slice(0, 10),
    },
    verified_ledger: {
      executed_actions: actionRows.filter(a => a.status === 'executed').length,
      rolled_back_actions: actionRows.filter(a => a.status === 'rolled_back').length,
      cleared_findings: clearedFindingsCount,
      recent_actions: actionRows.slice(0, 10).map(publicAction),
    },
  };
}

module.exports = { getOrganizationWatchdog };
