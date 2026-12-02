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
 * A shop listed here uses its own credentials for OAuth (authorize URL,
 * callback HMAC, code exchange) and webhook signatures. Every other shop uses
 * the main app. Unset or empty means no change at all. A malformed value is
 * ignored as a whole (logged once) so a typo can never break the main app.
 */
const logger = require('./logger');

const SHOP_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const CREDENTIAL = /^[A-Za-z0-9_-]{16,128}$/;

let cache = { raw: undefined, apps: new Map() };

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

function pilotApps(env = process.env) {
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
  cache = { raw: undefined, apps: new Map() };
}

module.exports = {
  parsePilotApps,
  pilotApps,
  shopifyAppForShop,
  resetShopifyAppsCacheForTests,
};
