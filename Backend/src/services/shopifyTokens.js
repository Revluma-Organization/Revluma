/**
 * Shopify expiring offline access tokens.
 *
 * Every Shopify app created on or after 1 December 2026, custom apps included
 * (so every new pilot app), must use expiring offline access tokens: the
 * access token lasts one hour and comes with a refresh token (90 days) that
 * rotates on every refresh. Public apps must migrate by 1 January 2027.
 *
 * Which shops ask for expiring tokens at install:
 *   - every pilot app (SHOPIFY_PILOT_APPS / shopify_pilot_apps), always;
 *   - the main app only when SHOPIFY_EXPIRING_OFFLINE_TOKENS=true (flip it
 *     after testing on a development store; existing installs keep working
 *     until they reconnect).
 *
 * The access token stays in stores.access_token, so every reader is unchanged.
 * Refresh happens lazily before an Admin API call when the token is within
 * five minutes of expiry, and once on a 401. One refresh per store at a time
 * in this process; the latest pair is re-read from the database first so a
 * refresh done elsewhere is reused, never repeated.
 */
'use strict';

const axios = require('axios');
const { encrypt, decrypt } = require('../utils/encryption');
const { shopifyAppForShop } = require('../utils/shopifyApps');
const logger = require('../utils/logger');

const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const inFlight = new Map();

function usesExpiringTokens(shop) {
  return shopifyAppForShop(shop).pilot === true || process.env.SHOPIFY_EXPIRING_OFFLINE_TOKENS === 'true';
}

function secondsFromNow(seconds, now) {
  const value = Number(seconds);
  return Number.isFinite(value) && value > 0 ? new Date(now.getTime() + value * 1000) : null;
}

/** Token data from Shopify's token endpoint -> encrypted stores columns. */
function tokenColumns(token, now = new Date()) {
  const refreshToken = token.refreshToken ? String(token.refreshToken) : null;
  return {
    access_token: encrypt(String(token.accessToken)),
    access_token_expires_at: refreshToken ? secondsFromNow(token.expiresIn, now) : null,
    refresh_token: refreshToken ? encrypt(refreshToken) : null,
    refresh_token_expires_at: refreshToken ? secondsFromNow(token.refreshTokenExpiresIn, now) : null,
  };
}

/** The camelCase token fields from a Shopify token endpoint response body. */
function tokenFromResponse(data) {
  return {
    accessToken: data?.access_token,
    grantedScopes: String(data?.scope || ''),
    expiresIn: data?.expires_in ?? null,
    refreshToken: data?.refresh_token || null,
    refreshTokenExpiresIn: data?.refresh_token_expires_in ?? null,
  };
}

function needsRefresh(store, now = Date.now()) {
  if (!store?.refresh_token || !store?.access_token_expires_at) return false;
  const expiresAt = new Date(store.access_token_expires_at).getTime();
  return !Number.isFinite(expiresAt) || expiresAt - now <= REFRESH_MARGIN_MS;
}

function unusable(message = 'Shopify credential is unusable; merchant reauthorization is required') {
  return Object.assign(new Error(message), { code: 'SHOPIFY_CREDENTIAL_UNUSABLE', retryable: false });
}

function decryptOrThrow(value) {
  try {
    return decrypt(value);
  } catch {
    throw unusable();
  }
}

async function loadTokenColumns(prisma, storeId) {
  if (!storeId || typeof prisma?.stores?.findUnique !== 'function') return null;
  return prisma.stores.findUnique({
    where: { id: storeId },
    select: { access_token: true, access_token_expires_at: true, refresh_token: true, refresh_token_expires_at: true },
  });
}

async function performRefresh(store, { prisma, http, now, force }) {
  // Another request (or process) may already have refreshed: reuse that pair.
  const latest = await loadTokenColumns(prisma, store.id).catch(() => null);
  if (latest?.access_token) Object.assign(store, latest);
  if (!store.refresh_token) return decryptOrThrow(store.access_token);
  if (!force && !needsRefresh(store, now().getTime())) return decryptOrThrow(store.access_token);

  const app = shopifyAppForShop(store.shop_domain);
  const body = new URLSearchParams({
    client_id: String(app.apiKey || ''),
    client_secret: String(app.apiSecret || ''),
    grant_type: 'refresh_token',
    refresh_token: decryptOrThrow(store.refresh_token),
  });

  let response;
  try {
    response = await http.post(`https://${store.shop_domain}/admin/oauth/access_token`, body.toString(), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      timeout: 10000,
      maxRedirects: 0,
    });
  } catch (cause) {
    const status = cause.response?.status || null;
    if (status === 400 || status === 401) {
      // Refresh token expired or revoked: only a reconnect can fix this.
      logger.warn('shopify_token_refresh_rejected', { store_id: store.id, provider_status: status, pilot_app: app.pilot });
      throw Object.assign(new Error('Shopify refresh token is no longer valid; merchant reauthorization is required'), {
        code: 'SHOPIFY_REFRESH_TOKEN_INVALID', status: 401, retryable: false,
      });
    }
    // Timeouts and 5xx: the refresh token we hold stays valid; retry later.
    logger.warn('shopify_token_refresh_failed', { store_id: store.id, provider_status: status, network_code: cause.code || null });
    throw Object.assign(new Error('Shopify token refresh failed'), {
      code: 'SHOPIFY_TOKEN_REFRESH_UNAVAILABLE', status, retryable: true,
    });
  }

  const token = tokenFromResponse(response.data);
  if (!token.accessToken || !token.refreshToken) {
    throw Object.assign(new Error('Shopify token refresh returned no token'), { code: 'SHOPIFY_TOKEN_REFRESH_UNAVAILABLE', retryable: true });
  }
  const columns = tokenColumns(token, now());
  if (store.id && typeof prisma?.stores?.update === 'function') {
    await prisma.stores.update({ where: { id: store.id }, data: { ...columns, updated_at: now() } });
  }
  Object.assign(store, columns);
  logger.info('shopify_token_refreshed', { store_id: store.id, pilot_app: app.pilot });
  return token.accessToken;
}

/**
 * Refresh a store's access token (one refresh per store at a time). Mutates
 * `store` with the new encrypted columns and returns the plaintext token.
 */
async function refreshStoreAccessToken(store, options = {}) {
  const prisma = options.prisma || require('../configs/database').prisma;
  const http = options.http || axios;
  const now = options.now || (() => new Date());
  const key = store.id || store.shop_domain;
  if (inFlight.has(key)) {
    const columns = await inFlight.get(key);
    Object.assign(store, columns);
    return decryptOrThrow(store.access_token);
  }
  const run = (async () => {
    await performRefresh(store, { prisma, http, now, force: options.force === true });
    return {
      access_token: store.access_token,
      access_token_expires_at: store.access_token_expires_at,
      refresh_token: store.refresh_token,
      refresh_token_expires_at: store.refresh_token_expires_at,
    };
  })();
  inFlight.set(key, run);
  try {
    const columns = await run;
    Object.assign(store, columns);
    return decryptOrThrow(store.access_token);
  } finally {
    inFlight.delete(key);
  }
}

/** The access token to use now: refreshed first when it is about to expire. */
async function freshAccessToken(store, options = {}) {
  if (!store?.access_token) {
    throw Object.assign(new Error('Shopify access token is missing'), { code: 'SHOPIFY_ACCESS_TOKEN_MISSING' });
  }
  if (needsRefresh(store, (options.now ? options.now() : new Date()).getTime())) {
    return refreshStoreAccessToken(store, options);
  }
  return decryptOrThrow(store.access_token);
}

/**
 * After a 401 from the Admin API: can this store refresh? True when it holds
 * a refresh token (re-read from the database if the row was loaded partially).
 */
async function canRefreshAfterUnauthorized(store, options = {}) {
  if (store?.refresh_token) return true;
  if (!store?.id) return false;
  const prisma = options.prisma || require('../configs/database').prisma;
  const latest = await loadTokenColumns(prisma, store.id).catch(() => null);
  if (!latest?.refresh_token) return false;
  Object.assign(store, latest);
  return true;
}

function resetShopifyTokensForTests() {
  inFlight.clear();
}

module.exports = {
  REFRESH_MARGIN_MS,
  usesExpiringTokens,
  tokenColumns,
  tokenFromResponse,
  needsRefresh,
  freshAccessToken,
  refreshStoreAccessToken,
  canRefreshAfterUnauthorized,
  resetShopifyTokensForTests,
};
