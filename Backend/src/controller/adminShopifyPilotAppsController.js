/**
 * Admin: custom-distribution Shopify pilot apps (one per live merchant store).
 *
 * Root admin key only. The client secret is encrypted before it is stored and
 * is never returned by any endpoint.
 *
 *   GET    /admin/shopify-pilot-apps         list pilots (no secrets)
 *   PUT    /admin/shopify-pilot-apps/:shop   add or replace a store's pilot app
 *   DELETE /admin/shopify-pilot-apps/:shop   remove (revoke) a store's pilot app
 *
 * Every change reloads the in-memory list straight away, so the next OAuth
 * install for that store uses the new app without a redeploy.
 */
'use strict';

const dbConfig = require('../configs/database');
const logger = require('../utils/logger');
const {
  SHOP_DOMAIN,
  CREDENTIAL,
  envPilotApps,
  refreshPilotAppsFromDb,
} = require('../utils/shopifyApps');

function table() {
  const model = dbConfig.prisma?.shopify_pilot_apps;
  return model && typeof model.findMany === 'function' ? model : null;
}

function encryptSecret(value) {
  return require('../utils/encryption').encrypt(value);
}

function normalizeShop(value) {
  const shop = String(value || '').trim().toLowerCase();
  return SHOP_DOMAIN.test(shop) ? shop : null;
}

function maskKey(apiKey) {
  const key = String(apiKey || '');
  return key.length > 8 ? `${key.slice(0, 4)}…${key.slice(-4)}` : '…';
}

function unavailable(res) {
  return res.status(503).json({ success: false, error: 'Pilot app storage is not available yet. Deploy the latest backend first.' });
}

function view(row, source = 'database') {
  return {
    shop: row.shop_domain,
    api_key: maskKey(row.api_key),
    source,
    note: row.note || null,
    created_at: row.created_at || null,
    updated_at: row.updated_at || null,
  };
}

exports.listPilotApps = async (req, res, next) => {
  try {
    const model = table();
    const rows = model ? await model.findMany({ where: { revoked_at: null }, orderBy: { created_at: 'asc' } }) : [];
    const env = [...envPilotApps().entries()].map(([shop, app]) => ({
      shop, api_key: maskKey(app.apiKey), source: 'environment', note: null, created_at: null, updated_at: null,
    }));
    const envShops = new Set(env.map((item) => item.shop));
    const pilots = [...rows.map((row) => view(row)), ...env];
    return res.set('Cache-Control', 'no-store').json({
      success: true,
      pilots,
      // A shop listed in SHOPIFY_PILOT_APPS overrides its database row.
      overridden_by_environment: rows.filter((row) => envShops.has(row.shop_domain)).map((row) => row.shop_domain),
    });
  } catch (error) {
    return next(error);
  }
};

exports.upsertPilotApp = async (req, res, next) => {
  try {
    const model = table();
    if (!model) return unavailable(res);

    const shop = normalizeShop(req.params.shop);
    const apiKey = String(req.body?.apiKey || '').trim();
    const apiSecret = String(req.body?.apiSecret || '').trim();
    const noteRaw = req.body?.note == null ? null : String(req.body.note).trim();

    if (!shop) {
      return res.status(400).json({ success: false, error: 'Use the store\'s .myshopify.com address, for example example.myshopify.com.' });
    }
    if (!CREDENTIAL.test(apiKey) || !CREDENTIAL.test(apiSecret)) {
      return res.status(400).json({ success: false, error: 'apiKey (client ID) and apiSecret (client secret) are required, exactly as shown in the Dev Dashboard.' });
    }
    if (apiKey === apiSecret) {
      return res.status(400).json({ success: false, error: 'The client ID and client secret must be different values.' });
    }
    if (apiKey === process.env.SHOPIFY_API_KEY) {
      return res.status(400).json({ success: false, error: 'That is the main Revluma app. Each pilot store needs its own custom app.' });
    }
    if (noteRaw && noteRaw.length > 200) {
      return res.status(400).json({ success: false, error: 'note must be 200 characters or less.' });
    }

    const clash = await model.findFirst({ where: { api_key: apiKey, NOT: { shop_domain: shop } } });
    if (clash) {
      return res.status(409).json({ success: false, error: 'That client ID is already used by another store. Custom apps are one store each.' });
    }

    const now = new Date();
    const data = {
      api_key: apiKey,
      api_secret_encrypted: encryptSecret(apiSecret),
      note: noteRaw || null,
      updated_at: now,
      revoked_at: null,
    };
    const existing = await model.findUnique({ where: { shop_domain: shop } });
    const row = await model.upsert({
      where: { shop_domain: shop },
      create: { shop_domain: shop, ...data, created_at: now },
      update: data,
    });

    await refreshPilotAppsFromDb();
    logger.info('shopify_pilot_app_saved', { shop_domain: shop, replaced: Boolean(existing && !existing.revoked_at), admin_key: req.adminKey?.id || null });

    return res.status(existing && !existing.revoked_at ? 200 : 201).set('Cache-Control', 'no-store').json({
      success: true,
      pilot: view(row),
      overridden_by_environment: envPilotApps().has(shop),
    });
  } catch (error) {
    return next(error);
  }
};

exports.revokePilotApp = async (req, res, next) => {
  try {
    const model = table();
    if (!model) return unavailable(res);
    const shop = normalizeShop(req.params.shop);
    if (!shop) return res.status(400).json({ success: false, error: 'Use the store\'s .myshopify.com address.' });

    const existing = await model.findUnique({ where: { shop_domain: shop } });
    if (!existing || existing.revoked_at) return res.status(404).json({ success: false, error: 'No active pilot app for that store.' });

    const now = new Date();
    await model.update({ where: { shop_domain: shop }, data: { revoked_at: now, updated_at: now } });
    await refreshPilotAppsFromDb();
    logger.info('shopify_pilot_app_revoked', { shop_domain: shop, admin_key: req.adminKey?.id || null });

    return res.set('Cache-Control', 'no-store').json({
      success: true,
      shop,
      revoked_at: now,
      still_listed_in_environment: envPilotApps().has(shop),
    });
  } catch (error) {
    return next(error);
  }
};
