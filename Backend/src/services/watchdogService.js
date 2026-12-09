'use strict';

const { publicAction } = require('./commerceActionPolicy');

function getDefaultDb() {
  return require('../configs/database').prisma;
}
const {
  STATE_SETTINGS_GROUP,
  CHANNELS_SETTINGS_GROUP,
} = require('./watchdogRealtimeService');
const { maskChannelsForResponse } = require('./watchdogAlertDelivery');
const { getOrganizationDiscountShield } = require('./discountShieldService');
const { getOrganizationFlowStatus } = require('./shopifyFlowService');

const PIXEL_ERROR_EVENT_TYPES = new Set([
  'CHECKOUT_EXTENSION_ERROR',
  'CHECKOUT_ALERT',
  'ui_extension_errored',
  'alert_displayed',
]);

const PIXEL_CHECKOUT_START_TYPES = new Set([
  'CHECKOUT_STARTED',
  'checkout_started',
]);

const PIXEL_CHECKOUT_COMPLETE_TYPES = new Set([
  'PURCHASE_COMPLETED',
  'checkout_completed',
]);

/**
 * Aggregates real-time storefront protection telemetry strictly from observed
 * DB state: Web Pixel events (`db.events` with `source='web_pixel'`), real-time
 * Watchdog state/incidents (`store_settings`), alert channel readiness, synced
 * themes, active promo codes, broken-link / stockout findings, cart recovery,
 * and verified reversible action receipts.
 */
async function getOrganizationWatchdog(organizationId, deps = {}) {
  const db = deps.db || getDefaultDb();
  const checkedAt = new Date().toISOString();

  const stores = db.stores?.findMany
    ? await db.stores.findMany({
        where: { organization_id: organizationId },
        select: {
          id: true,
          shop_domain: true,
          status: true,
          initial_sync_status: true,
          last_synced_at: true,
          granted_scopes: true,
        },
        orderBy: { created_at: 'desc' },
        take: 10,
      }).catch(() => [])
    : [];

  if (!stores.length) {
    return {
      checked_at: checkedAt,
      has_store: false,
      store: null,
      status: 'disconnected',
      pixel: {
        connected: false,
        status: 'not_connected',
        total_events: 0,
        error_events: 0,
        events_24h: 0,
        errors_24h: 0,
        last_event_at: null,
        checkout_errors_24h: 0,
        checkout_starts_24h: 0,
        checkout_completions_24h: 0,
      },
      themes: {
        active_theme_name: null,
        published_at: null,
      },
      theme_guard: { active_theme_name: null, last_updated_at: null, recently_changed: false },
      discounts: { total_count: 0, unexpired_count: 0 },
      discount_shield: { active_code_count: 0, unexpired_code_count: 0, flagged_codes: [] },
      findings: { open_count: 0, critical_open_count: 0, recent: [] },
      ad_burn_guard: { open_alerts: 0, alerts: [] },
      cart_recovery: {
        abandoned_count: 0,
        queued_count: 0,
        sent_count: 0,
        recovered_count: 0,
        recovered_revenue: 0,
      },
      actions: { executed_count: 0, rolled_back_count: 0, recent: [] },
      verified_ledger: { executed_actions: 0, rolled_back_actions: 0, cleared_findings: 0, recent_actions: [] },
      live_watchdog: {
        active_incidents: [],
        resolved_incidents: [],
        theme_publish_guard: null,
        last_synthetic_probe: null,
        last_evaluated_at: null,
        channels: maskChannelsForResponse(null),
      },
    };
  }

  const primaryStore = stores[0];
  const storeIds = stores.map((s) => s.id);
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const since72h = new Date(Date.now() - 72 * 60 * 60 * 1000);

  const readEvents = async () => {
    if (db.events?.findMany) {
      const rows = await db.events.findMany({
        where: {
          store_id: { in: storeIds },
          source: 'web_pixel',
          created_at: { gte: since24h },
        },
        select: { event_type: true, created_at: true, payload: true },
        orderBy: { created_at: 'desc' },
        take: 1500,
      }).catch(() => []);
      return rows.map((r) => ({
        event_name: r.event_type,
        occurred_at: r.created_at,
        payload: r.payload || {},
      }));
    }
    if (db.pixel_events?.findMany) {
      return db.pixel_events.findMany({
        where: { store_id: { in: storeIds }, occurred_at: { gte: since24h } },
        select: { event_name: true, occurred_at: true, page_url: true },
        orderBy: { occurred_at: 'desc' },
        take: 1500,
      }).catch(() => []);
    }
    return [];
  };

  const [
    pixelConns,
    pixelEvents,
    themeRecords,
    discountRecords,
    openFindings,
    clearedFindingsCount,
    actionRows,
    abandonedCarts,
    watchdogSettingsRows,
    profileRow,
  ] = await Promise.all([
    db.store_pixel_connections?.findMany
      ? db.store_pixel_connections.findMany({
          where: { store_id: { in: storeIds } },
          select: { store_id: true, status: true, last_event_at: true },
        }).catch(() => [])
      : [],
    readEvents(),
    db.commerce_resource_records?.findMany
      ? db.commerce_resource_records.findMany({
          where: { store_id: { in: storeIds }, resource_id: 'themes', active: true },
          select: { payload: true },
          take: 20,
        }).catch(() => [])
      : [],
    db.commerce_resource_records?.findMany
      ? db.commerce_resource_records.findMany({
          where: { store_id: { in: storeIds }, resource_id: 'discount-nodes', active: true },
          select: { source_id: true, payload: true },
          take: 50,
        }).catch(() => [])
      : [],
    db.intelligence_findings?.findMany
      ? db.intelligence_findings.findMany({
          where: { organization_id: organizationId, status: 'open' },
          select: { id: true, type: true, severity: true, title: true, evidence: true, detected_at: true },
          orderBy: { detected_at: 'desc' },
          take: 50,
        }).catch(() => [])
      : [],
    db.intelligence_findings?.count
      ? db.intelligence_findings.count({
          where: { organization_id: organizationId, status: 'cleared' },
        }).catch(() => 0)
      : 0,
    db.commerce_action_requests?.findMany
      ? db.commerce_action_requests.findMany({
          where: { organization_id: organizationId },
          orderBy: { created_at: 'desc' },
          take: 25,
        }).catch(() => [])
      : [],
    db.abandoned_carts?.findMany
      ? db.abandoned_carts.findMany({
          where: { store_id: { in: storeIds } },
          select: { status: true, cart_value: true },
          take: 1000,
        }).catch(() => [])
      : [],
    db.store_settings?.findMany
      ? db.store_settings.findMany({
          where: {
            store_id: primaryStore.id,
            settings_group: { in: [STATE_SETTINGS_GROUP, CHANNELS_SETTINGS_GROUP] },
          },
          select: { settings_group: true, settings: true },
        }).catch(() => [])
      : [],
    db.store_profiles?.findFirst
      ? db.store_profiles.findFirst({
          where: { store_id: primaryStore.id },
          select: { shop_name: true, primary_domain_host: true },
        }).catch(() => null)
      : null,
  ]);

  const settingsMap = new Map((watchdogSettingsRows || []).map((r) => [r.settings_group, r.settings]));
  const rawWatchdogState = settingsMap.get(STATE_SETTINGS_GROUP) || {};
  const rawChannelConfig = settingsMap.get(CHANNELS_SETTINGS_GROUP) || null;

  const activePixel = pixelConns.find((p) => p.status === 'active') || pixelConns[0] || null;
  const lastPixelEvent = pixelEvents[0]?.occurred_at || activePixel?.last_event_at || null;
  const checkoutErrors24h = pixelEvents.filter((e) => PIXEL_ERROR_EVENT_TYPES.has(e.event_name)).length;
  const checkoutStarts24h = pixelEvents.filter((e) => PIXEL_CHECKOUT_START_TYPES.has(e.event_name)).length;
  const checkoutCompletions24h = pixelEvents.filter((e) => PIXEL_CHECKOUT_COMPLETE_TYPES.has(e.event_name)).length;
  const pixelConnected = Boolean(activePixel && activePixel.status === 'active') || pixelEvents.length > 0;

  const mainTheme =
    themeRecords.map((r) => r.payload).find((t) => String(t?.role || '').toUpperCase() === 'MAIN') ||
    themeRecords[0]?.payload ||
    null;
  const themeUpdatedAt = mainTheme?.updatedAt || rawWatchdogState?.theme_guard?.published_at || null;
  const themeRecentlyChanged = themeUpdatedAt ? new Date(themeUpdatedAt).getTime() >= since72h.getTime() : false;

  const activeDiscounts = discountRecords
    .map((r) => ({ id: r.payload?.id || r.source_id, ...(r.payload?.discount || {}) }))
    .filter((d) => String(d.status || '').toUpperCase() === 'ACTIVE');
  const flaggedCodes = activeDiscounts
    .filter((d) => !d.endsAt)
    .slice(0, 8)
    .map((d) => ({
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
    .filter((f) => watchdogTypes.has(String(f.type || '')))
    .map((f) => ({
      id: f.id,
      type: f.type,
      severity: f.severity,
      title: f.title,
      detected_at: f.detected_at,
    }));

  const storedIncidents = Array.isArray(rawWatchdogState?.incidents) ? rawWatchdogState.incidents : [];
  const activeIncidents = storedIncidents.filter((i) => i.status === 'open' || i.status === 'acknowledged');
  const resolvedIncidents = storedIncidents.filter((i) => i.status === 'resolved').slice(0, 12);

  const criticalOpenFindingsCount = openFindings.filter((f) =>
    ['critical', 'high'].includes(String(f.severity || '').toLowerCase()),
  ).length;
  const criticalOrOpenIncidentsCount = activeIncidents.filter((i) => i.status === 'open').length;

  const storeDisconnected = ['disconnected', 'uninstalled', 'error'].includes(String(primaryStore.status || '').toLowerCase());
  const overallStatus = storeDisconnected
    ? 'disconnected'
    : (criticalOrOpenIncidentsCount > 0 || checkoutErrors24h > 0 || criticalOpenFindingsCount > 0)
      ? 'needs_attention'
      : 'healthy';

  let queuedCount = 0;
  let sentCount = 0;
  let recoveredCount = 0;
  let recoveredRevenue = 0;
  for (const cart of abandonedCarts || []) {
    const rs = String(cart.status || '').toLowerCase();
    if (rs === 'in_sequence' || rs === 'queued' || rs === 'pending') queuedCount += 1;
    else if (rs === 'sent') sentCount += 1;
    else if (rs === 'recovered') {
      recoveredCount += 1;
      recoveredRevenue += Number(cart.cart_value || 0);
    }
  }

  const enrichedShield = await getOrganizationDiscountShield(
    organizationId,
    { liveShopifyScan: false },
    { db, store: primaryStore, env: deps.env },
  ).catch(() => null);

  const publicActions = actionRows.slice(0, 10).map(publicAction);

  return {
    checked_at: checkedAt,
    has_store: true,
    shop_domain: primaryStore.shop_domain,
    store_status: primaryStore.status,
    store: {
      id: primaryStore.id,
      domain: profileRow?.primary_domain_host || primaryStore.shop_domain || null,
      name: profileRow?.shop_name || primaryStore.shop_domain || 'Connected Store',
      status: primaryStore.status,
      sync_status: primaryStore.initial_sync_status || 'completed',
    },
    status: overallStatus,
    pixel: {
      connected: pixelConnected,
      status: activePixel?.status || (pixelEvents.length > 0 ? 'active' : 'not_installed'),
      total_events: pixelEvents.length,
      error_events: checkoutErrors24h,
      events_24h: pixelEvents.length,
      errors_24h: checkoutErrors24h,
      last_event_at: lastPixelEvent,
      checkout_errors_24h: checkoutErrors24h,
      checkout_starts_24h: checkoutStarts24h,
      checkout_completions_24h: checkoutCompletions24h,
    },
    themes: {
      active_theme_name: rawWatchdogState?.theme_guard?.theme_name || mainTheme?.name || null,
      published_at: themeUpdatedAt,
    },
    theme_guard: {
      active_theme_name: mainTheme?.name || rawWatchdogState?.theme_guard?.theme_name || null,
      last_updated_at: themeUpdatedAt,
      recently_changed: themeRecentlyChanged,
    },
    discounts: {
      total_count: activeDiscounts.length,
      unexpired_count: flaggedCodes.length,
    },
    discount_shield: {
      active_code_count: activeDiscounts.length,
      unexpired_code_count: flaggedCodes.length,
      flagged_codes: flaggedCodes,
      ...(enrichedShield
        ? {
            currency: enrichedShield.currency,
            cogs_mode: enrichedShield.cogs_mode,
            cogs_coverage_pct: enrichedShield.cogs_coverage_pct,
            cogs_config: enrichedShield.cogs_config,
            summary: enrichedShield.summary,
            signals: enrichedShield.signals,
            leaking_codes: enrichedShield.leaking_codes,
            codes: enrichedShield.codes,
            actionable_summary: enrichedShield.actionable_summary,
            last_scanned_at: enrichedShield.last_scanned_at,
            write_scope_granted: enrichedShield.write_scope_granted,
            actions_enabled: enrichedShield.actions_enabled,
          }
        : {}),
    },
    findings: {
      open_count: openFindings.length,
      critical_open_count: criticalOpenFindingsCount,
      recent: openFindings.slice(0, 8).map((f) => ({
        id: f.id,
        type: f.type,
        title: f.title,
        severity: f.severity,
        detected_at: f.detected_at,
      })),
    },
    ad_burn_guard: {
      open_alerts: adBurnAlerts.length + activeIncidents.filter((i) => i.type === 'paid_ad_burn_oos_404').length,
      alerts: adBurnAlerts.slice(0, 10),
    },
    cart_recovery: {
      abandoned_count: (abandonedCarts || []).length,
      queued_count: queuedCount,
      sent_count: sentCount,
      recovered_count: recoveredCount,
      recovered_revenue: Number(recoveredRevenue.toFixed(2)),
    },
    actions: {
      executed_count: actionRows.filter((a) => a.status === 'executed').length,
      rolled_back_count: actionRows.filter((a) => a.status === 'rolled_back').length,
      recent: publicActions,
    },
    verified_ledger: {
      executed_actions: actionRows.filter((a) => a.status === 'executed').length,
      rolled_back_actions: actionRows.filter((a) => a.status === 'rolled_back').length,
      cleared_findings: clearedFindingsCount,
      recent_actions: publicActions,
    },
    live_watchdog: {
      active_incidents: activeIncidents,
      resolved_incidents: resolvedIncidents,
      theme_publish_guard: rawWatchdogState?.theme_guard || null,
      last_synthetic_probe: rawWatchdogState?.last_synthetic_probe || null,
      last_evaluated_at: rawWatchdogState?.last_evaluated_at || null,
      channels: maskChannelsForResponse(rawChannelConfig),
    },
    shopify_flow: await getOrganizationFlowStatus(organizationId, { db, store: primaryStore }).catch(() => null),
  };
}

module.exports = { getOrganizationWatchdog };
