'use strict';

const dns = require('dns').promises;
const logger = require('../utils/logger');
const { normalizeStoreDomain, safeFetch } = require('./publicStorefrontScanService');

function getDefaultDb() {
  return require('../configs/database').prisma;
}
const {
  ScopedCookieJar,
  pickCartProbeCandidate,
  runSafeCartAndCheckoutProbe,
  analyzePdpHtml,
} = require('./storefrontScanner/probes');
const {
  INCIDENT_TYPES,
  detectThemePublishRegression,
  detectPaidAdBurn,
  detectCheckoutAndPaymentSpikes,
} = require('./watchdogDetectors');
const {
  analyzeDiscountMarginLeaks,
  detectDiscountExtensionBleedIncident,
} = require('./discountShieldDetectors');
const {
  SETTINGS_GROUP: CHANNELS_SETTINGS_GROUP,
  mergeStoredConfig,
  maskChannelsForResponse,
  sanitizeAndBuildChannelUpdate,
  dispatchWatchdogIncident,
} = require('./watchdogAlertDelivery');

const STATE_SETTINGS_GROUP = 'watchdog_state';
const THEME_WATCH_WINDOW_MS = 30 * 60 * 1000;
const REALTIME_DEBOUNCE_MS = 15 * 1000;
const BASELINE_DAYS = 7;
const MAX_STORED_INCIDENTS = 40;

const inFlightByStore = new Map();
const lastBatchCheckByStore = new Map();

function defaultWatchdogState() {
  return {
    last_evaluated_at: null,
    theme_guard: null,
    last_synthetic_probe: null,
    incidents: [],
  };
}

function normalizeState(raw) {
  const def = defaultWatchdogState();
  if (!raw || typeof raw !== 'object') return def;
  return {
    last_evaluated_at: raw.last_evaluated_at || null,
    theme_guard: raw.theme_guard && typeof raw.theme_guard === 'object' ? raw.theme_guard : null,
    last_synthetic_probe: raw.last_synthetic_probe && typeof raw.last_synthetic_probe === 'object' ? raw.last_synthetic_probe : null,
    incidents: Array.isArray(raw.incidents) ? raw.incidents.slice(0, MAX_STORED_INCIDENTS) : [],
  };
}

async function readStoreSetting(db, storeId, group) {
  if (!db?.store_settings?.findUnique) return null;
  try {
    const row = await db.store_settings.findUnique({
      where: { store_id_settings_group: { store_id: storeId, settings_group: group } },
    });
    return row?.settings || null;
  } catch {
    return null;
  }
}

async function writeStoreSetting(db, storeId, group, settings) {
  if (!db?.store_settings?.upsert) return settings;
  await db.store_settings.upsert({
    where: { store_id_settings_group: { store_id: storeId, settings_group: group } },
    create: { store_id: storeId, settings_group: group, settings },
    update: { settings, updated_at: new Date() },
  });
  return settings;
}

async function resolveStorefrontOrigin(db, store) {
  let candidate = null;
  if (db?.store_domains?.findMany) {
    try {
      const domains = await db.store_domains.findMany({
        where: { store_id: store.id },
        select: { host: true, kind: true },
        take: 10,
      });
      const primary = (domains || []).find((d) => String(d.kind || '').toLowerCase() === 'primary') || domains?.[0];
      if (primary?.host) candidate = primary.host;
    } catch { /* ignore */ }
  }
  if (!candidate && db?.store_profiles?.findFirst) {
    try {
      const profile = await db.store_profiles.findFirst({
        where: { store_id: store.id },
        select: { primary_domain_host: true, myshopify_domain: true },
      });
      candidate = profile?.primary_domain_host || profile?.myshopify_domain || null;
    } catch { /* ignore */ }
  }
  candidate = candidate || store?.shop_domain || null;
  if (!candidate) return null;
  try {
    const host = normalizeStoreDomain(candidate);
    return `https://${host}`;
  } catch {
    return null;
  }
}

/**
 * Polite, SSRF-safe synthetic Add-to-Cart + /cart.js + /checkout handoff probe
 * for a connected Shopify storefront. Always cleans up via /cart/clear.js.
 */
async function runSyntheticStorefrontAtcProbe({
  store,
  db = undefined,
  now = new Date(),
  fetchImpl = fetch,
  lookup = dns.lookup,
} = {}) {
  const client = db === undefined ? getDefaultDb() : db;
  const origin = await resolveStorefrontOrigin(client, store);
  if (!origin) {
    return {
      status: 'skipped',
      reason: 'Storefront public domain could not be resolved.',
      checked_at: now.toISOString(),
      origin: null,
    };
  }
  const host = new URL(origin).hostname;
  const cookieJar = new ScopedCookieJar(host);
  const fetchWithJar = (url, opts = {}) => safeFetch(url, {
    ...opts,
    timeoutMs: 6000,
    maxBytes: 900_000,
    cookieJar,
    lookup,
    fetchImpl,
  });

  let products = [];
  try {
    const prodRes = await fetchWithJar(`${origin}/products.json?limit=15`, {
      method: 'GET',
      headers: { accept: 'application/json' },
    });
    if (prodRes.ok) {
      const parsed = JSON.parse(prodRes.text || '{}');
      if (Array.isArray(parsed?.products)) products = parsed.products;
    }
  } catch { /* fallback handled below */ }

  const candidate = pickCartProbeCandidate(products);
  let pdpAudit = null;
  if (candidate?.product_handle) {
    try {
      const pdpRes = await fetchWithJar(`${origin}/products/${encodeURIComponent(candidate.product_handle)}`, {
        method: 'GET',
      });
      if (pdpRes.ok && pdpRes.text) {
        const matched = products.find((p) => String(p.handle || '') === candidate.product_handle) || null;
        pdpAudit = analyzePdpHtml(pdpRes.text, `${origin}/products/${candidate.product_handle}`, matched);
      }
    } catch { /* optional PDP HTML audit */ }
  }

  const probe = await runSafeCartAndCheckoutProbe({ origin, candidate, fetchWithJar });
  const pdpAtcBroken = Boolean(pdpAudit && (!pdpAudit.has_atc_form || pdpAudit.submit_disabled_initially));
  return {
    ...probe,
    origin,
    pdp_atc_broken: pdpAtcBroken,
    pdp_audit: pdpAudit ? {
      url: pdpAudit.url,
      has_atc_form: pdpAudit.has_atc_form,
      submit_button_found: pdpAudit.submit_button_found,
      submit_disabled_initially: pdpAudit.submit_disabled_initially,
    } : null,
    checked_at: now.toISOString(),
  };
}

function shouldNotifyIncident(existing, incoming, now, cooldownMinutes) {
  if (!existing) return true;
  if (existing.status === 'resolved') return true;
  if (existing.status === 'acknowledged') return false;
  const sevRank = { low: 1, medium: 2, high: 3, critical: 4 };
  if ((sevRank[incoming.severity] || 0) > (sevRank[existing.severity] || 0)) return true;
  if (!existing.last_notified_at) return true;
  const lastMs = Date.parse(existing.last_notified_at);
  if (!Number.isFinite(lastMs)) return true;
  return (now.getTime() - lastMs) >= cooldownMinutes * 60 * 1000;
}

/**
 * Full Watchdog evaluation pass for a single store: runs all 3 real-time
 * detectors, reconciles open/resolved incidents in `store_settings`, and
 * dispatches Slack / Email / Webhook / WhatsApp + In-App alerts.
 */
async function evaluateStoreWatchdog({
  store,
  db = undefined,
  now = new Date(),
  recentEventsOverride = null,
  baselineEventsOverride = null,
  dispatchAlerts = true,
  fetchImpl = fetch,
  lookup = dns.lookup,
  sendMailImpl = undefined,
} = {}) {
  if (!store?.id) return null;
  const resolvedDb = db === undefined ? getDefaultDb() : db;
  return _evaluateStoreWatchdogWithDb({
    store,
    db: resolvedDb,
    now,
    recentEventsOverride,
    baselineEventsOverride,
    dispatchAlerts,
    fetchImpl,
    lookup,
    sendMailImpl,
  });
}

async function _evaluateStoreWatchdogWithDb({
  store,
  db,
  now = new Date(),
  recentEventsOverride = null,
  baselineEventsOverride = null,
  dispatchAlerts = true,
  fetchImpl = fetch,
  lookup = dns.lookup,
  sendMailImpl = undefined,
} = {}) {
  const orgId = store.organization_id || null;

  const [rawState, rawChannels] = await Promise.all([
    readStoreSetting(db, store.id, STATE_SETTINGS_GROUP),
    readStoreSetting(db, store.id, CHANNELS_SETTINGS_GROUP),
  ]);

  const state = normalizeState(rawState);
  const channels = mergeStoredConfig(rawChannels);

  const window60Start = new Date(now.getTime() - 60 * 60 * 1000);
  const baselineStart = new Date(now.getTime() - BASELINE_DAYS * 24 * 60 * 60 * 1000);

  let allEvents = [];
  if (Array.isArray(recentEventsOverride) || Array.isArray(baselineEventsOverride)) {
    allEvents = [...(baselineEventsOverride || []), ...(recentEventsOverride || [])];
  } else if (db?.events?.findMany) {
    try {
      allEvents = await db.events.findMany({
        where: {
          store_id: store.id,
          source: 'web_pixel',
          created_at: { gte: baselineStart, lte: now },
        },
        select: {
          event_type: true,
          session_id: true,
          anonymous_id: true,
          source_event_id: true,
          payload: true,
          created_at: true,
        },
        orderBy: { created_at: 'desc' },
        take: 8000,
      });
    } catch {
      allEvents = [];
    }
  }

  const recentEvents = allEvents.filter((ev) => {
    const ms = ev?.created_at ? new Date(ev.created_at).getTime() : NaN;
    return Number.isFinite(ms) && ms >= window60Start.getTime();
  });
  const baselineEvents = allEvents.filter((ev) => {
    const ms = ev?.created_at ? new Date(ev.created_at).getTime() : NaN;
    return Number.isFinite(ms) && ms < window60Start.getTime();
  });

  // Load catalog/inventory ONLY when paid traffic landing events occurred in the last 60m
  const paidLandings = recentEvents.filter((ev) =>
    ['PAGE_VIEW', 'PRODUCT_VIEW'].includes(ev.event_type) && ev?.payload?.is_paid_traffic === true,
  );

  let catalogProducts = [];
  let variants = [];
  let inventoryItems = [];
  let inventoryLevels = [];
  let locations = [];
  let redirects = [];

  if (paidLandings.length > 0) {
    const [prods, vars, items, levels, locs, redirRows] = await Promise.all([
      db?.products?.findMany
        ? db.products.findMany({
            where: { store_id: store.id },
            select: { external_id: true, name: true, slug: true, status: true },
            take: 2500,
          }).catch(() => [])
        : [],
      db?.product_variants?.findMany
        ? db.product_variants.findMany({
            where: { store_id: store.id },
            select: { external_id: true, product_external_id: true, title: true, available_for_sale: true, inventory_item_external_id: true },
            take: 10000,
          }).catch(() => [])
        : [],
      db?.inventory_items?.findMany
        ? db.inventory_items.findMany({
            where: { store_id: store.id },
            select: { external_id: true, tracked: true },
            take: 10000,
          }).catch(() => [])
        : [],
      db?.inventory_levels?.findMany
        ? db.inventory_levels.findMany({
            where: { store_id: store.id },
            select: { inventory_item_external_id: true, location_external_id: true, quantities: true },
            take: 20000,
          }).catch(() => [])
        : [],
      db?.locations?.findMany
        ? db.locations.findMany({
            where: { store_id: store.id },
            select: { external_id: true, is_active: true },
            take: 100,
          }).catch(() => [])
        : [],
      db?.commerce_resource_records?.findMany
        ? db.commerce_resource_records.findMany({
            where: { store_id: store.id, resource_id: 'content.redirects', active: true },
            select: { payload: true },
            take: 5000,
          }).catch(() => [])
        : [],
    ]);
    catalogProducts = prods;
    variants = vars;
    inventoryItems = items;
    inventoryLevels = levels;
    locations = locs;
    redirects = (redirRows || []).map((r) => r.payload).filter(Boolean);
  }

  const detected = [];

  // 1. Post-Theme-Publish Guard
  const themeIncident = detectThemePublishRegression({
    store,
    themeGuard: state.theme_guard,
    recentPixelEvents: allEvents,
    baselinePixelEvents: allEvents,
    syntheticProbe: state.last_synthetic_probe,
    now,
  });
  if (themeIncident) detected.push(themeIncident);

  // 2. Paid Ad-Burn on OOS / 404 / Draft
  const adBurnIncidents = detectPaidAdBurn({
    store,
    paidLandingEvents: paidLandings,
    catalogProducts,
    variants,
    inventoryItems,
    inventoryLevels,
    locations,
    redirects,
    now,
  });
  detected.push(...adBurnIncidents);

  // 3. Payment Gateway Collapse & Shipping/Country Alert Spike
  const checkoutIncidents = detectCheckoutAndPaymentSpikes({
    store,
    recentEvents,
    baselineEvents,
    now,
  });
  detected.push(...checkoutIncidents);

  // 4. Coupon Extension & Margin Bleed Guard (only when orders/discounts are available in DB)
  if (db?.orders?.findMany && db?.commerce_resource_records?.findMany) {
    try {
      const since30d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      const [shieldDiscountRows, shieldOrders, shieldOrderItems, shieldSettingsRows] = await Promise.all([
        db.commerce_resource_records.findMany({
          where: { store_id: store.id, resource_id: 'discount-nodes', active: true },
          select: { source_id: true, payload: true },
          take: 200,
        }).catch(() => []),
        db.orders.findMany({
          where: { store_id: store.id, ordered_at: { gte: since30d, lte: now } },
          select: {
            id: true,
            external_order_id: true,
            total: true,
            subtotal: true,
            discount_amount: true,
            shipping_amount: true,
            coupon_code: true,
            currency: true,
            attribution_channel: true,
            source_name: true,
            ordered_at: true,
            test_flag: true,
            cancel_reason: true,
            recovery_status: true,
          },
          orderBy: { ordered_at: 'desc' },
          take: 2500,
        }).catch(() => []),
        db.order_items?.findMany
          ? db.order_items.findMany({
              where: { store_id: store.id, ordered_at: { gte: since30d, lte: now } },
              select: { order_id: true, external_variant_id: true, sku: true, quantity: true, line_total: true },
              take: 6000,
            }).catch(() => [])
          : [],
        db.store_settings?.findMany
          ? db.store_settings.findMany({
              where: {
                store_id: store.id,
                settings_group: { in: ['margin_cogs_ledger', 'discount_shield_state'] },
              },
              select: { settings_group: true, settings: true },
            }).catch(() => [])
          : [],
      ]);

      if (shieldOrders.length > 0 || shieldDiscountRows.length > 0) {
        const sMap = new Map((shieldSettingsRows || []).map((r) => [r.settings_group, r.settings]));
        const shieldAnalysis = analyzeDiscountMarginLeaks({
          store,
          discountNodes: shieldDiscountRows,
          liveNodes: sMap.get('discount_shield_state')?.live_nodes || null,
          orders: shieldOrders,
          orderItems: shieldOrderItems,
          pixelEvents: recentEvents,
          cogsConfig: sMap.get('margin_cogs_ledger') || {},
          now,
        });
        const shieldIncident = detectDiscountExtensionBleedIncident({ store, analysis: shieldAnalysis, now });
        if (shieldIncident) detected.push(shieldIncident);
      }
    } catch (_) {
      // Never block existing watchdog detectors if optional shield tables are mocked/unavailable
    }
  }

  // Reconcile incidents cleanly
  const existingByKey = new Map(state.incidents.map((inc) => [inc.dedupe_key, inc]));
  const activeDetectedKeys = new Set(detected.map((inc) => inc.dedupe_key));
  const dispatches = [];
  const nextIncidentsMap = new Map();

  for (const incoming of detected) {
    const existing = existingByKey.get(incoming.dedupe_key) || null;
    const isReopened = existing?.status === 'resolved';
    const nextStatus = existing && !isReopened ? existing.status : 'open';

    const merged = {
      ...incoming,
      id: existing?.id || incoming.id,
      status: nextStatus,
      detected_at: existing && !isReopened ? existing.detected_at : incoming.detected_at,
      updated_at: now.toISOString(),
      acknowledged_at: existing && !isReopened ? (existing.acknowledged_at || null) : null,
      resolved_at: null,
      last_notified_at: existing?.last_notified_at || null,
      delivery_receipts: existing?.delivery_receipts || {},
    };

    if (dispatchAlerts && shouldNotifyIncident(existing, incoming, now, channels.cooldown_minutes)) {
      const dispatch = await dispatchWatchdogIncident({
        db,
        organizationId: orgId,
        store,
        incident: merged,
        channelConfig: channels,
        fetchImpl,
        lookup,
        ...(sendMailImpl ? { sendMailImpl } : {}),
      });
      if (!dispatch.skipped) {
        merged.last_notified_at = now.toISOString();
        merged.delivery_receipts = dispatch.receipts;
      }
      dispatches.push({ incident_id: merged.id, type: merged.type, ...dispatch });

      try {
        const { emitFlowTrigger } = require('./shopifyFlowService');
        const isCheckoutSpike = [
          INCIDENT_TYPES.PAYMENT_GATEWAY_SPIKE,
          INCIDENT_TYPES.SHIPPING_STEP_SPIKE,
          INCIDENT_TYPES.THEME_PUBLISH_REGRESSION,
        ].includes(merged.type);
        const triggerKey = isCheckoutSpike ? 'checkout_error_spike' : 'revenue_leak_detected';
        await emitFlowTrigger(store, triggerKey, {
          incident_id: merged.id,
          incident_type: merged.type,
          leak_type: merged.type,
          severity: merged.severity,
          title: merged.title,
          error_rate_pct: Number(merged.evidence?.recent_error_rate_pct ?? merged.evidence?.error_rate_pct ?? 0),
          exposed_amount: Number(merged.evidence?.impact_amount ?? merged.evidence?.estimated_monthly_bleed ?? 0),
          shop_domain: store.shop_domain,
          action_url: `https://getrevluma.com${merged.action_url || '/dashboard/watchdog'}`,
          detected_at: merged.detected_at,
        }, { db }).catch(() => null);
      } catch {
        // Flow trigger dispatch never fails Watchdog evaluation
      }
    }

    nextIncidentsMap.set(merged.dedupe_key, merged);
  }

  for (const [key, existing] of existingByKey.entries()) {
    if (nextIncidentsMap.has(key)) continue;
    // Do not auto-resolve theme_publish_regression before its 30m watch expires unless synthetic probe is explicitly verified & no alert
    const watchUntilMs = state.theme_guard?.watch_until ? Date.parse(state.theme_guard.watch_until) : 0;
    const stillWatchingTheme = existing.type === INCIDENT_TYPES.THEME_PUBLISH_REGRESSION && watchUntilMs > now.getTime();
    if (existing.status === 'open' && !stillWatchingTheme) {
      nextIncidentsMap.set(key, {
        ...existing,
        status: 'resolved',
        resolved_at: now.toISOString(),
        updated_at: now.toISOString(),
      });
    } else if (existing.status === 'acknowledged' && !stillWatchingTheme) {
      nextIncidentsMap.set(key, {
        ...existing,
        status: 'resolved',
        resolved_at: now.toISOString(),
        updated_at: now.toISOString(),
      });
    } else {
      nextIncidentsMap.set(key, existing);
    }
  }

  const sortedIncidents = [...nextIncidentsMap.values()]
    .sort((a, b) => {
      const rank = (s) => (s === 'open' ? 0 : s === 'acknowledged' ? 1 : 2);
      const rDiff = rank(a.status) - rank(b.status);
      if (rDiff !== 0) return rDiff;
      return Date.parse(b.updated_at || b.detected_at) - Date.parse(a.updated_at || a.detected_at);
    })
    .slice(0, MAX_STORED_INCIDENTS);

  const nextState = {
    last_evaluated_at: now.toISOString(),
    theme_guard: state.theme_guard,
    last_synthetic_probe: state.last_synthetic_probe,
    incidents: sortedIncidents,
  };

  await writeStoreSetting(db, store.id, STATE_SETTINGS_GROUP, nextState);

  return {
    store_id: store.id,
    evaluated_at: now.toISOString(),
    active_count: sortedIncidents.filter((i) => i.status === 'open').length,
    detected_now: activeDetectedKeys.size,
    incidents: sortedIncidents,
    dispatches,
    channels_summary: maskChannelsForResponse(channels),
  };
}

/**
 * Handles Shopify `themes/publish` webhook: records 30-min watch window,
 * captures previous active theme, triggers live synthetic ATC & checkout
 * probe, and evaluates Watchdog immediately so <10m regressions fire right away.
 */
async function handleThemePublishedWebhook({
  store,
  payload,
  occurredAt = new Date(),
  db = undefined,
  now = new Date(),
  probeImpl = runSyntheticStorefrontAtcProbe,
  fetchImpl = fetch,
  lookup = dns.lookup,
  sendMailImpl = undefined,
} = {}) {
  if (!store?.id) return null;
  const resolvedDb = db === undefined ? getDefaultDb() : db;
  const publishedAt = occurredAt ? new Date(occurredAt) : now;
  const publishedIso = Number.isFinite(publishedAt.getTime()) ? publishedAt.toISOString() : now.toISOString();
  const watchUntilIso = new Date((Number.isFinite(publishedAt.getTime()) ? publishedAt.getTime() : now.getTime()) + THEME_WATCH_WINDOW_MS).toISOString();

  const rawState = await readStoreSetting(resolvedDb, store.id, STATE_SETTINGS_GROUP);
  const state = normalizeState(rawState);

  // Determine previous active theme from commerce_resource_records or prior theme_guard
  let prevTheme = state.theme_guard ? { id: state.theme_guard.theme_id, name: state.theme_guard.theme_name } : null;
  if (!prevTheme && resolvedDb?.commerce_resource_records?.findMany) {
    try {
      const themes = await resolvedDb.commerce_resource_records.findMany({
        where: { store_id: store.id, resource_id: 'themes', active: true },
        select: { source_id: true, payload: true },
        take: 10,
      });
      const main = (themes || []).find((t) => String(t?.payload?.role || '').toUpperCase() === 'MAIN');
      if (main?.payload) {
        prevTheme = { id: main.source_id || main.payload.id || null, name: main.payload.name || null };
      }
    } catch { /* ignore */ }
  }

  const incomingThemeId = payload?.id != null ? String(payload.id) : null;
  const incomingThemeName = payload?.name ? String(payload.name).slice(0, 120) : 'Newly Published Theme';

  let syntheticProbe = null;
  try {
    syntheticProbe = await probeImpl({ store, db: resolvedDb, now, fetchImpl, lookup });
  } catch (err) {
    syntheticProbe = {
      status: 'error',
      reason: String(err?.message || 'Synthetic probe error').slice(0, 200),
      checked_at: now.toISOString(),
    };
  }

  const nextState = {
    ...state,
    theme_guard: {
      theme_id: incomingThemeId,
      theme_name: incomingThemeName,
      previous_theme_id: prevTheme && prevTheme.id !== incomingThemeId ? prevTheme.id : null,
      previous_theme_name: prevTheme && prevTheme.name !== incomingThemeName ? prevTheme.name : null,
      published_at: publishedIso,
      watch_until: watchUntilIso,
    },
    last_synthetic_probe: syntheticProbe,
  };
  await writeStoreSetting(resolvedDb, store.id, STATE_SETTINGS_GROUP, nextState);

  const evaluation = await evaluateStoreWatchdog({
    store,
    db: resolvedDb,
    now,
    dispatchAlerts: true,
    fetchImpl,
    lookup,
    sendMailImpl,
  });

  logger.info('watchdog_theme_publish_guard_armed', {
    store_id: store.id,
    theme_name: incomingThemeName,
    synthetic_status: syntheticProbe?.status || null,
    active_incidents: evaluation?.active_count || 0,
  });

  return {
    action: 'theme_publish_guard_armed',
    theme_guard: nextState.theme_guard,
    synthetic_probe: syntheticProbe,
    evaluation,
  };
}

/**
 * Fast, debounced trigger called by POST /api/v1/pixel/collect right after
 * inserting normalized events. Only triggers full evaluation when events carry
 * paid traffic, 404s, checkout alerts, UI extension errors, payment completions,
 * or while an active 30m Theme Publish Guard window is open.
 */
async function onPixelBatchIngested({ storeId, store = null, events = [], now = new Date(), db = undefined } = {}) {
  const resolvedDb = db === undefined ? getDefaultDb() : db;
  if (!storeId || !Array.isArray(events) || events.length === 0) return null;

  const hasHighSignalEvent = events.some((ev) => {
    const p = ev?.payload || {};
    return (
      p.is_paid_traffic === true ||
      p.page_not_found === true ||
      ['CHECKOUT_ALERT', 'CHECKOUT_EXTENSION_ERROR', 'PAYMENT_INFO_SUBMITTED', 'PURCHASE_COMPLETED'].includes(ev.event_type)
    );
  });

  if (!hasHighSignalEvent) {
    const state = normalizeState(await readStoreSetting(resolvedDb, storeId, STATE_SETTINGS_GROUP));
    const watchUntilMs = state.theme_guard?.watch_until ? Date.parse(state.theme_guard.watch_until) : 0;
    if (!(watchUntilMs > now.getTime())) return null;
  }

  const lastRun = lastBatchCheckByStore.get(storeId) || 0;
  const urgentEvent = events.some((ev) => ['CHECKOUT_ALERT', 'CHECKOUT_EXTENSION_ERROR'].includes(ev.event_type) || ev?.payload?.page_not_found === true);
  if (!urgentEvent && (now.getTime() - lastRun) < REALTIME_DEBOUNCE_MS) {
    return null;
  }
  if (inFlightByStore.has(storeId)) return inFlightByStore.get(storeId);

  const run = (async () => {
    try {
      lastBatchCheckByStore.set(storeId, now.getTime());
      const resolvedStore = store?.organization_id
        ? store
        : await resolvedDb.stores.findUnique({ where: { id: storeId }, select: { id: true, organization_id: true, shop_domain: true, status: true } });
      if (!resolvedStore) return null;
      return await evaluateStoreWatchdog({ store: resolvedStore, db: resolvedDb, now });
    } finally {
      inFlightByStore.delete(storeId);
      if (lastBatchCheckByStore.size > 1000) lastBatchCheckByStore.delete(lastBatchCheckByStore.keys().next().value);
    }
  })();

  inFlightByStore.set(storeId, run);
  return run;
}

/**
 * Background scheduler pass: scans stores that either have active Theme Publish
 * Guard windows or recent Web Pixel traffic in the last 60 minutes.
 */
async function runWatchdogMonitorPass({ db = undefined, now = new Date() } = {}) {
  const resolvedDb = db === undefined ? getDefaultDb() : db;
  if (!resolvedDb?.stores?.findMany) return { checked_stores: 0, incidents_active: 0 };
  const activeStores = await resolvedDb.stores.findMany({
    where: { platform: 'shopify', status: { in: ['active', 'connected'] } },
    select: { id: true, organization_id: true, shop_domain: true, status: true },
    take: 100,
  }).catch(() => []);

  if (!activeStores.length) return { checked_stores: 0, incidents_active: 0 };

  const since60m = new Date(now.getTime() - 60 * 60 * 1000);
  let checkedStores = 0;
  let activeIncidents = 0;

  for (const store of activeStores) {
    try {
      const [recentCount, rawState] = await Promise.all([
        resolvedDb?.events?.count
          ? resolvedDb.events.count({ where: { store_id: store.id, source: 'web_pixel', created_at: { gte: since60m } } }).catch(() => 0)
          : 0,
        readStoreSetting(resolvedDb, store.id, STATE_SETTINGS_GROUP),
      ]);
      const state = normalizeState(rawState);
      const watchActive = Boolean(state.theme_guard?.watch_until && Date.parse(state.theme_guard.watch_until) > now.getTime());
      const hasOpenIncidents = state.incidents.some((i) => i.status === 'open');

      if (!recentCount && !watchActive && !hasOpenIncidents) continue;

      const res = await evaluateStoreWatchdog({ store, db: resolvedDb, now });
      checkedStores += 1;
      activeIncidents += res?.active_count || 0;
    } catch (err) {
      logger.warn('watchdog_monitor_store_failed', {
        store_id: store.id,
        error_type: err?.code || err?.name || 'watchdog_error',
      });
    }
  }

  return { checked_stores: checkedStores, incidents_active: activeIncidents };
}

async function getStoreWatchdogChannels(storeId, { db = undefined, env = process.env } = {}) {
  const resolvedDb = db === undefined ? getDefaultDb() : db;
  const raw = await readStoreSetting(resolvedDb, storeId, CHANNELS_SETTINGS_GROUP);
  return maskChannelsForResponse(raw, env);
}

async function updateStoreWatchdogChannels(storeId, input, { db = undefined, env = process.env, lookup = dns.lookup } = {}) {
  const resolvedDb = db === undefined ? getDefaultDb() : db;
  const existing = await readStoreSetting(resolvedDb, storeId, CHANNELS_SETTINGS_GROUP);
  const next = await sanitizeAndBuildChannelUpdate(existing, input, { env, lookup });
  await writeStoreSetting(resolvedDb, storeId, CHANNELS_SETTINGS_GROUP, next);
  return maskChannelsForResponse(next, env);
}

async function updateWatchdogIncidentStatus(storeId, incidentId, status, { db = undefined, now = new Date() } = {}) {
  const resolvedDb = db === undefined ? getDefaultDb() : db;
  if (!['open', 'acknowledged', 'resolved'].includes(status)) {
    throw Object.assign(new Error('Invalid incident status.'), { code: 'INVALID_STATUS', statusCode: 400 });
  }
  const raw = await readStoreSetting(resolvedDb, storeId, STATE_SETTINGS_GROUP);
  const state = normalizeState(raw);
  const idx = state.incidents.findIndex((i) => i.id === incidentId);
  if (idx === -1) {
    throw Object.assign(new Error('Watchdog incident not found.'), { code: 'INCIDENT_NOT_FOUND', statusCode: 404 });
  }
  const current = state.incidents[idx];
  const updated = {
    ...current,
    status,
    updated_at: now.toISOString(),
    ...(status === 'acknowledged' ? { acknowledged_at: now.toISOString() } : {}),
    ...(status === 'resolved' ? { resolved_at: now.toISOString() } : { resolved_at: null }),
  };
  state.incidents[idx] = updated;
  await writeStoreSetting(resolvedDb, storeId, STATE_SETTINGS_GROUP, state);
  return updated;
}

async function sendTestWatchdogAlert({ store, organizationId, channels: requestedChannels = null, db = undefined, now = new Date(), env = process.env, fetchImpl = fetch, sendMailImpl = undefined, lookup = dns.lookup } = {}) {
  const resolvedDb = db === undefined ? getDefaultDb() : db;
  const rawChannels = await readStoreSetting(resolvedDb, store.id, CHANNELS_SETTINGS_GROUP);
  const cfg = mergeStoredConfig(rawChannels);
  const testIncident = {
    id: `inc_test_${now.getTime()}`,
    dedupe_key: `watchdog_test:${store.id}:${now.getTime()}`,
    type: 'watchdog_test_alert',
    category: 'watchdog_diagnostics',
    severity: 'high',
    status: 'open',
    title: `Test Watchdog Alert for ${store.shop_domain || 'your store'}`,
    summary: 'This is a verification alert confirming live Slack, Email, Webhook, and WhatsApp Watchdog delivery.',
    detected_at: now.toISOString(),
    action_url: '/dashboard/watchdog',
    evidence: { test: true },
  };
  const selected = Array.isArray(requestedChannels) && requestedChannels.length
    ? requestedChannels
    : ['slack', 'email', 'webhook', 'whatsapp'].filter((c) => cfg[c]?.enabled);

  const res = await dispatchWatchdogIncident({
    db: resolvedDb,
    organizationId,
    store,
    incident: testIncident,
    channelConfig: cfg,
    selectedChannels: selected,
    onlyExternal: false,
    env,
    fetchImpl,
    lookup,
    ...(sendMailImpl ? { sendMailImpl } : {}),
  });
  return { incident: testIncident, selected_channels: selected, receipts: res.receipts };
}

module.exports = {
  STATE_SETTINGS_GROUP,
  CHANNELS_SETTINGS_GROUP,
  runSyntheticStorefrontAtcProbe,
  evaluateStoreWatchdog,
  handleThemePublishedWebhook,
  onPixelBatchIngested,
  runWatchdogMonitorPass,
  getStoreWatchdogChannels,
  updateStoreWatchdogChannels,
  updateWatchdogIncidentStatus,
  sendTestWatchdogAlert,
};
