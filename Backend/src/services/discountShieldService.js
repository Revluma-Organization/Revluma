'use strict';

const { randomUUID } = require('crypto');
const shopify = require('./shopifyProductAction');
const {
  analyzeDiscountMarginLeaks,
  detectDiscountExtensionBleedIncident,
} = require('./discountShieldDetectors');

function getDefaultDb() {
  return require('../configs/database').prisma;
}

const COGS_SETTINGS_GROUP = 'margin_cogs_ledger';
const SHOPIFY_UNIT_COSTS_GROUP = 'shopify_unit_costs';
const SHIELD_STATE_SETTINGS_GROUP = 'discount_shield_state';
const DAY_MS = 24 * 60 * 60 * 1000;

function mergeEffectiveCogsConfig(manualConfig, shopifyUnitCosts) {
  const manual = manualConfig && typeof manualConfig === 'object' ? manualConfig : {};
  const shopify = shopifyUnitCosts && typeof shopifyUnitCosts === 'object' ? shopifyUnitCosts : {};
  const shopifyBySku = shopify.by_sku && typeof shopify.by_sku === 'object' ? shopify.by_sku : {};
  const manualSkus = manual.sku_costs && typeof manual.sku_costs === 'object' ? manual.sku_costs : {};
  return {
    default_cogs_pct: manual.default_cogs_pct ?? null,
    sku_costs: { ...shopifyBySku, ...manualSkus },
    manual_sku_costs: manualSkus,
    shopify_unit_cost_skus: Object.keys(shopifyBySku).length,
    shopify_unit_cost_items: Number(shopify.item_count || Object.keys(shopify.by_inventory_item_id || {}).length || 0),
    shopify_unit_costs_synced_at: shopify.synced_at || null,
    updated_at: manual.updated_at || shopify.synced_at || null,
  };
}

function sanitizeCogsInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    const err = new Error('COGS update body must be a JSON object.');
    err.status = 400;
    err.code = 'INVALID_COGS_CONFIG';
    throw err;
  }

  let defaultCogsPct = null;
  if (body.default_cogs_pct !== undefined && body.default_cogs_pct !== null && body.default_cogs_pct !== '') {
    const pct = Number(body.default_cogs_pct);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      const err = new Error('default_cogs_pct must be between 0 and 100.');
      err.status = 400;
      err.code = 'INVALID_COGS_PCT';
      throw err;
    }
    defaultCogsPct = Math.round(pct * 100) / 100;
  }

  const skuCosts = {};
  if (body.sku_costs && typeof body.sku_costs === 'object' && !Array.isArray(body.sku_costs)) {
    for (const [rawKey, rawVal] of Object.entries(body.sku_costs).slice(0, 500)) {
      const key = String(rawKey || '').trim().slice(0, 120);
      if (!key) continue;
      if (rawVal === null || rawVal === '') continue;
      const val = Number(rawVal);
      if (!Number.isFinite(val) || val < 0 || val > 1_000_000) {
        const err = new Error(`Invalid unit cost for SKU/variant "${key}".`);
        err.status = 400;
        err.code = 'INVALID_SKU_COGS';
        throw err;
      }
      skuCosts[key] = Math.round(val * 100) / 100;
    }
  }

  return {
    default_cogs_pct: defaultCogsPct,
    sku_costs: skuCosts,
    updated_at: new Date().toISOString(),
  };
}

async function upsertStoreSettings(db, storeId, group, settings) {
  if (!db?.store_settings?.findFirst) return settings;
  const existing = await db.store_settings.findFirst({
    where: { store_id: storeId, settings_group: group },
    select: { id: true },
  }).catch(() => null);
  const now = new Date();
  if (existing?.id && db.store_settings.update) {
    await db.store_settings.update({
      where: { id: existing.id },
      data: { settings, updated_at: now },
    });
  } else if (db.store_settings.create) {
    await db.store_settings.create({
      data: {
        id: randomUUID(),
        store_id: storeId,
        settings_group: group,
        settings,
        created_at: now,
        updated_at: now,
      },
    });
  }
  return settings;
}

async function primaryStoreForOrg(db, organizationId) {
  if (!db?.stores?.findMany) return null;
  const stores = await db.stores.findMany({
    where: { organization_id: organizationId },
    select: {
      id: true,
      shop_domain: true,
      platform: true,
      status: true,
      access_token: true,
      refresh_token: true,
      granted_scopes: true,
    },
    orderBy: { created_at: 'desc' },
    take: 5,
  }).catch(() => []);
  return stores.find((s) => String(s.platform || '').toLowerCase() === 'shopify') || stores[0] || null;
}

async function getOrganizationDiscountShield(organizationId, options = {}, deps = {}) {
  const db = deps.db || getDefaultDb();
  const now = deps.now instanceof Date ? deps.now : new Date();
  const store = deps.store || await primaryStoreForOrg(db, organizationId);

  if (!store) {
    return {
      has_store: false,
      store: null,
      live_scanned: false,
      live_scan_error: null,
      cogs_config: { default_cogs_pct: null, sku_costs: {} },
      write_scope_granted: false,
      actions_enabled: (deps.env || process.env).COMMERCE_ACTIONS_ENABLED === 'true',
      ...analyzeDiscountMarginLeaks({ now }),
      incident: null,
    };
  }

  const scopes = new Set(String(store.granted_scopes || '').split(',').map((s) => s.trim()).filter(Boolean));
  const writeScopeGranted = scopes.has('write_discounts');
  const since63d = new Date(now.getTime() - 63 * DAY_MS);
  const since7d = new Date(now.getTime() - 7 * DAY_MS);

  const [
    discountRows,
    orderRows,
    orderItemRows,
    pixelEventRows,
    settingsRows,
    profileRow,
  ] = await Promise.all([
    db.commerce_resource_records?.findMany
      ? db.commerce_resource_records.findMany({
          where: { store_id: store.id, resource_id: 'discount-nodes', active: true },
          select: { source_id: true, payload: true },
          take: 250,
        }).catch(() => [])
      : [],
    db.orders?.findMany
      ? db.orders.findMany({
          where: { store_id: store.id, ordered_at: { gte: since63d, lte: now } },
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
          take: 4000,
        }).catch(() => [])
      : [],
    db.order_items?.findMany
      ? db.order_items.findMany({
          where: { store_id: store.id, ordered_at: { gte: since63d, lte: now } },
          select: {
            order_id: true,
            external_variant_id: true,
            sku: true,
            quantity: true,
            line_total: true,
          },
          take: 10000,
        }).catch(() => [])
      : [],
    db.events?.findMany
      ? db.events.findMany({
          where: { store_id: store.id, source: 'web_pixel', created_at: { gte: since7d } },
          select: { event_type: true, created_at: true, payload: true },
          orderBy: { created_at: 'desc' },
          take: 2000,
        }).catch(() => [])
      : [],
    db.store_settings?.findMany
      ? db.store_settings.findMany({
          where: {
            store_id: store.id,
            settings_group: { in: [COGS_SETTINGS_GROUP, SHOPIFY_UNIT_COSTS_GROUP, SHIELD_STATE_SETTINGS_GROUP] },
          },
          select: { settings_group: true, settings: true },
        }).catch(() => [])
      : [],
    db.store_profiles?.findFirst
      ? db.store_profiles.findFirst({
          where: { store_id: store.id },
          select: { currency_code: true, primary_domain_host: true, shop_name: true },
        }).catch(() => null)
      : null,
  ]);

  const settingsMap = new Map((settingsRows || []).map((r) => [r.settings_group, r.settings]));
  const rawManualCogs = settingsMap.get(COGS_SETTINGS_GROUP) || { default_cogs_pct: null, sku_costs: {} };
  const rawShopifyUnitCosts = settingsMap.get(SHOPIFY_UNIT_COSTS_GROUP) || null;
  const cogsConfig = mergeEffectiveCogsConfig(rawManualCogs, rawShopifyUnitCosts);
  const cachedShieldState = settingsMap.get(SHIELD_STATE_SETTINGS_GROUP) || {};

  let liveNodes = Array.isArray(cachedShieldState?.live_nodes) ? cachedShieldState.live_nodes : null;
  let liveScanned = false;
  let liveScanError = null;
  let lastLiveScannedAt = cachedShieldState?.scanned_at || null;

  const canQueryShopify = Boolean(store.access_token && (scopes.has('read_discounts') || scopes.has('write_discounts')));
  if (options.liveShopifyScan && canQueryShopify) {
    try {
      const queried = await shopify.listDiscountNodesLive(store, { first: 50 }, deps.graphql);
      liveNodes = queried.map((n) => ({
        ...n,
        // Strip verbose GraphQL wrappers when persisting snapshot
        discount: n.rawDiscount,
      }));
      liveScanned = true;
      lastLiveScannedAt = now.toISOString();
      await upsertStoreSettings(db, store.id, SHIELD_STATE_SETTINGS_GROUP, {
        scanned_at: lastLiveScannedAt,
        live_nodes: liveNodes,
      }).catch(() => null);
    } catch (err) {
      liveScanError = String(err?.code || err?.message || 'live_discount_scan_failed').slice(0, 120);
    }
  } else if (options.liveShopifyScan && !canQueryShopify) {
    liveScanError = store.access_token ? 'REQUIRED_SCOPE_NOT_GRANTED:read_discounts' : 'SHOPIFY_TOKEN_MISSING';
  }

  const analysis = analyzeDiscountMarginLeaks({
    store,
    discountNodes: discountRows,
    liveNodes,
    orders: orderRows,
    orderItems: orderItemRows,
    pixelEvents: pixelEventRows,
    cogsConfig,
    currency: profileRow?.currency_code || null,
    now,
  });

  const incident = detectDiscountExtensionBleedIncident({ store, analysis, now });

  return {
    has_store: true,
    store: {
      id: store.id,
      shop_domain: store.shop_domain,
      name: profileRow?.shop_name || store.shop_domain || 'Connected Store',
    },
    live_scanned: liveScanned,
    last_scanned_at: lastLiveScannedAt,
    live_scan_error: liveScanError,
    write_scope_granted: writeScopeGranted,
    actions_enabled: (deps.env || process.env).COMMERCE_ACTIONS_ENABLED === 'true',
    cogs_config: {
      default_cogs_pct: cogsConfig?.default_cogs_pct ?? null,
      sku_costs: cogsConfig?.sku_costs || {},
      manual_sku_costs: cogsConfig?.manual_sku_costs || {},
      shopify_unit_cost_skus: cogsConfig?.shopify_unit_cost_skus || 0,
      shopify_unit_cost_items: cogsConfig?.shopify_unit_cost_items || 0,
      shopify_unit_costs_synced_at: cogsConfig?.shopify_unit_costs_synced_at || null,
      updated_at: cogsConfig?.updated_at || null,
    },
    ...analysis,
    incident,
  };
}

async function updateOrganizationCogsConfig(organizationId, body, deps = {}) {
  const db = deps.db || getDefaultDb();
  const store = deps.store || await primaryStoreForOrg(db, organizationId);
  if (!store) {
    const err = new Error('No connected store found for this organization.');
    err.status = 404;
    err.code = 'STORE_NOT_FOUND';
    throw err;
  }
  const clean = sanitizeCogsInput(body);
  await upsertStoreSettings(db, store.id, COGS_SETTINGS_GROUP, clean);
  return getOrganizationDiscountShield(organizationId, { liveShopifyScan: false }, { ...deps, db, store });
}

module.exports = {
  COGS_SETTINGS_GROUP,
  SHOPIFY_UNIT_COSTS_GROUP,
  SHIELD_STATE_SETTINGS_GROUP,
  mergeEffectiveCogsConfig,
  sanitizeCogsInput,
  getOrganizationDiscountShield,
  updateOrganizationCogsConfig,
};
