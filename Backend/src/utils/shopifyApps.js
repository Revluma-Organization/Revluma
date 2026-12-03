/**
 * Which Shopify app credentials belong to a given shop.
 *
 * Revluma's main app (SHOPIFY_API_KEY / SHOPIFY_API_SECRET) is a public app.
 * Until Shopify approves it, it can only be installed on development stores.
 * To run Revluma on a real merchant store before then, we create a separate
 * app with *custom distribution* for that one store in the Dev Dashboard and
 * list it here. Custom distribution is permanent for the app it is chosen on,
 * so it must never be chosen on the main app.
 *
 * SHOPIFY_PILOT_APPS is a JSON array:
 *   [{"shop":"example.myshopify.com","apiKey":"<client id>","apiSecret":"<client secret>"}]
 *
 * Pilot apps can also live in the shopify_pilot_apps table (client secret
 * encrypted), managed through the root-only admin API, so adding a store needs
 * no Render edit or redeploy. The table is read at startup, every minute, and
 * right after an admin change. If a shop is in both places the environment
 * entry wins. A database outage keeps the last list that loaded.
 *
 * A shop listed here uses its own credentials for OAuth (authorize URL,
 * callback HMAC, code exchange) and webhook signatures. Every other shop uses
 * the main app. Unset or empty means no change at all. A malformed value is
 * ignored as a whole (logged once) so a typo can never break the main app.
 * A malformed database row is skipped on its own (logged), never the rest.
 */
const logger = require('./logger');

const SHOP_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const CREDENTIAL = /^[A-Za-z0-9_-]{16,128}$/;

const DB_REFRESH_INTERVAL_MS = 60 * 1000;

let cache = { raw: undefined, apps: new Map() };
let dbApps = new Map();
let dbSignature = '';
let refreshTimer = null;

function parsePilotApps(raw) {
  const apps = new Map();
  const text = String(raw || '').trim();
  if (!text) return { apps, error: null };

  let entries;
  try {
    entries = JSON.parse(text);
  } catch {
    return { apps: new Map(), error: 'SHOPIFY_PILOT_APPS_INVALID_JSON' };
  }
  if (!Array.isArray(entries)) return { apps: new Map(), error: 'SHOPIFY_PILOT_APPS_NOT_ARRAY' };

  for (const entry of entries) {
    const shop = String(entry?.shop || '').trim().toLowerCase();
    const apiKey = String(entry?.apiKey || '').trim();
    const apiSecret = String(entry?.apiSecret || '').trim();
    if (!SHOP_DOMAIN.test(shop) || !CREDENTIAL.test(apiKey) || !CREDENTIAL.test(apiSecret)) {
      return { apps: new Map(), error: 'SHOPIFY_PILOT_APPS_ENTRY_INVALID' };
    }
    if (apps.has(shop)) return { apps: new Map(), error: 'SHOPIFY_PILOT_APPS_DUPLICATE_SHOP' };
    if (apiKey === process.env.SHOPIFY_API_KEY) {
      // The main app must never be listed as a pilot app.
      return { apps: new Map(), error: 'SHOPIFY_PILOT_APPS_REUSES_MAIN_APP' };
    }
    apps.set(shop, { apiKey, apiSecret });
  }
  return { apps, error: null };
}

function envPilotApps(env = process.env) {
  const raw = env.SHOPIFY_PILOT_APPS;
  if (cache.raw === raw) return cache.apps;
  const { apps, error } = parsePilotApps(raw);
  if (error) {
    logger.error('shopify_pilot_apps_config_ignored', { error_code: error });
  } else if (apps.size) {
    logger.info('shopify_pilot_apps_loaded', { shops: [...apps.keys()] });
  }
  cache = { raw, apps };
  return apps;
}

/** Every pilot app: database rows, overridden by SHOPIFY_PILOT_APPS entries. */
function pilotApps(env = process.env) {
  const fromEnv = envPilotApps(env);
  if (!dbApps.size) return fromEnv;
  const merged = new Map(dbApps);
  for (const [shop, app] of fromEnv) merged.set(shop, app);
  return merged;
}

/** Validate one database row; returns the app or an error code. */
function pilotAppFromRow(row, decryptSecret) {
  const shop = String(row?.shop_domain || '').trim().toLowerCase();
  const apiKey = String(row?.api_key || '').trim();
  if (!SHOP_DOMAIN.test(shop) || !CREDENTIAL.test(apiKey)) return { error: 'SHOPIFY_PILOT_APP_ROW_INVALID', shop };
  if (apiKey === process.env.SHOPIFY_API_KEY) return { error: 'SHOPIFY_PILOT_APPS_REUSES_MAIN_APP', shop };
  let apiSecret;
  try {
    apiSecret = String(decryptSecret(row.api_secret_encrypted) || '').trim();
  } catch {
    return { error: 'SHOPIFY_PILOT_APP_SECRET_UNREADABLE', shop };
  }
  if (!CREDENTIAL.test(apiSecret)) return { error: 'SHOPIFY_PILOT_APP_SECRET_INVALID', shop };
  return { shop, app: { apiKey, apiSecret } };
}

/**
 * Reload pilot apps from the shopify_pilot_apps table. Never throws: on any
 * database error the previous list stays in place.
 */
async function refreshPilotAppsFromDb({ prismaClient, decryptSecret } = {}) {
  let prisma = prismaClient;
  let decrypt = decryptSecret;
  try {
    if (!prisma) prisma = require('../configs/database').prisma;
    if (!decrypt) decrypt = require('./encryption').decrypt;
  } catch (error) {
    logger.warn('shopify_pilot_apps_db_unavailable', { error_type: error?.code || error?.name || 'error' });
    return dbApps;
  }
  const table = prisma?.shopify_pilot_apps;
  if (!table || typeof table.findMany !== 'function') return dbApps;

  let rows;
  try {
    rows = await table.findMany({ where: { revoked_at: null } });
  } catch (error) {
    logger.warn('shopify_pilot_apps_db_refresh_failed', { error_type: error?.code || error?.name || 'error' });
    return dbApps;
  }

  const next = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const result = pilotAppFromRow(row, decrypt);
    if (result.error) {
      logger.error('shopify_pilot_app_row_ignored', { error_code: result.error, shop_domain: result.shop || null });
      continue;
    }
    if (next.has(result.shop)) continue;
    next.set(result.shop, result.app);
  }
  const signature = [...next.entries()].map(([shop, app]) => `${shop}:${app.apiKey}`).sort().join(',');
  if (signature !== dbSignature) {
    logger.info('shopify_pilot_apps_db_loaded', { shops: [...next.keys()].sort() });
    dbSignature = signature;
  }
  dbApps = next;
  return dbApps;
}

/** Load once now (awaitable, bounded) and then every minute in the background. */
async function startPilotAppRefresh({ intervalMs = DB_REFRESH_INTERVAL_MS, timeoutMs = 5000 } = {}) {
  stopPilotAppRefresh();
  let timeout;
  await Promise.race([
    refreshPilotAppsFromDb(),
    new Promise((resolve) => { timeout = setTimeout(resolve, timeoutMs); timeout.unref?.(); }),
  ]);
  clearTimeout(timeout);
  refreshTimer = setInterval(() => { refreshPilotAppsFromDb(); }, intervalMs);
  refreshTimer.unref?.();
}

function stopPilotAppRefresh() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
}

/** Credentials for a shop: its pilot app if listed, otherwise the main app. */
function shopifyAppForShop(shop) {
  const normalized = String(shop || '').trim().toLowerCase();
  const pilot = SHOP_DOMAIN.test(normalized) ? pilotApps().get(normalized) : undefined;
  if (pilot) return { ...pilot, pilot: true };
  return {
    apiKey: process.env.SHOPIFY_API_KEY,
    apiSecret: process.env.SHOPIFY_API_SECRET,
    pilot: false,
  };
}

function resetShopifyAppsCacheForTests() {
  stopPilotAppRefresh();
  cache = { raw: undefined, apps: new Map() };
  dbApps = new Map();
  dbSignature = '';
}

module.exports = {
  SHOP_DOMAIN,
  CREDENTIAL,
  parsePilotApps,
  pilotApps,
  envPilotApps,
  pilotAppFromRow,
  refreshPilotAppsFromDb,
  startPilotAppRefresh,
  stopPilotAppRefresh,
  shopifyAppForShop,
  resetShopifyAppsCacheForTests,
};
