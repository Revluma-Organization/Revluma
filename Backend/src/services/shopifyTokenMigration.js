/**
 * Migrate stored non-expiring Shopify offline tokens to expiring ones.
 *
 * Public apps cannot use non-expiring offline tokens after 1 January 2027.
 * New installs already ask for expiring tokens (shopifyTokens.usesExpiringTokens);
 * this pass moves the installs that predate that switch, without a reconnect,
 * through Shopify's token exchange:
 *
 *   POST https://{shop}/admin/oauth/access_token   (form encoded)
 *     grant_type=urn:ietf:params:oauth:grant-type:token-exchange
 *     subject_token=<the stored non-expiring token>
 *     subject_token_type=requested_token_type=urn:shopify:params:oauth:token-type:offline-access-token
 *     expiring=1
 *
 * Shopify retires the old token as soon as it issues the pair, and keeps one
 * current expiring token per app and shop. So:
 *   - The pair is written with a compare-and-set on the exact token that was
 *     exchanged; a reconnect that lands meanwhile is never overwritten.
 *   - If anything fails before the write, the old token stays stored. Shopify
 *     returns the same pair for the original token for seven days, so the next
 *     pass recovers it.
 *   - A shop held by two store rows is skipped: one exchange would strand the
 *     other row with a dead token. An operator must remove the duplicate first.
 *   - Pilot-app stores already install with expiring tokens; any that do not
 *     have a refresh token must reconnect, so they are reported, not exchanged.
 *
 * Runs only when SHOPIFY_EXPIRING_OFFLINE_TOKENS=true. Results and logs carry
 * store ids and outcomes only, never token material.
 */
'use strict';

const axios = require('axios');
const { decrypt } = require('../utils/encryption');
const { shopifyAppForShop, SHOP_DOMAIN } = require('../utils/shopifyApps');
const { tokenColumns, tokenFromResponse } = require('./shopifyTokens');
const logger = require('../utils/logger');

const MAX_PER_PASS = 25;
const OFFLINE_TOKEN_TYPE = 'urn:shopify:params:oauth:token-type:offline-access-token';
const TOKEN_EXCHANGE_GRANT = 'urn:ietf:params:oauth:grant-type:token-exchange';
const INACTIVE_STATUSES = ['disconnected', 'uninstalled', 'not_connected', 'revoked', 'inactive', 'deleted'];

function migrationEnabled(env = process.env) {
  return env.SHOPIFY_EXPIRING_OFFLINE_TOKENS === 'true';
}

function normalizedShop(value) {
  return String(value || '').trim().toLowerCase();
}

/** Stores holding a permanent offline token, split into eligible and skipped. */
async function findMigrationCandidates(prisma) {
  const rows = await prisma.stores.findMany({
    where: {
      platform: 'shopify',
      access_token: { not: null },
      refresh_token: null,
      status: { notIn: INACTIVE_STATUSES },
    },
    select: { id: true, shop_domain: true },
  });

  const perShop = new Map();
  for (const row of rows) {
    const shop = normalizedShop(row.shop_domain);
    perShop.set(shop, (perShop.get(shop) || 0) + 1);
  }

  const eligible = [];
  const skipped = [];
  for (const row of rows) {
    const shop = normalizedShop(row.shop_domain);
    if (!SHOP_DOMAIN.test(shop)) skipped.push({ store_id: row.id, reason: 'invalid_shop_domain' });
    else if (shopifyAppForShop(shop).pilot) skipped.push({ store_id: row.id, reason: 'pilot_app_reconnect_required' });
    else if (perShop.get(shop) > 1) skipped.push({ store_id: row.id, reason: 'shop_shared_by_multiple_stores' });
    else eligible.push({ id: row.id, shop_domain: shop });
  }
  return { eligible, skipped };
}

function exchangeBody(app, subjectToken) {
  return new URLSearchParams({
    grant_type: TOKEN_EXCHANGE_GRANT,
    client_id: String(app.apiKey || ''),
    client_secret: String(app.apiSecret || ''),
    subject_token: subjectToken,
    subject_token_type: OFFLINE_TOKEN_TYPE,
    requested_token_type: OFFLINE_TOKEN_TYPE,
    expiring: '1',
  }).toString();
}

/** Exchange one store's permanent token. Never throws; returns an outcome. */
async function migrateStoreToken(prisma, candidate, { http = axios, now = () => new Date() } = {}) {
  const storeId = candidate.id;
  let row;
  try {
    row = await prisma.stores.findUnique({
      where: { id: storeId },
      select: { id: true, shop_domain: true, access_token: true, refresh_token: true },
    });
  } catch (error) {
    return { store_id: storeId, outcome: 'retry_later', reason: 'store_read_failed', error_type: error?.code || error?.name || 'db_error' };
  }
  if (!row?.access_token) return { store_id: storeId, outcome: 'superseded', reason: 'token_removed' };
  if (row.refresh_token) return { store_id: storeId, outcome: 'already_migrated' };

  const shop = normalizedShop(row.shop_domain);
  const app = shopifyAppForShop(shop);
  if (!app.apiKey || !app.apiSecret) return { store_id: storeId, outcome: 'skipped', reason: 'app_credentials_missing' };

  let subjectToken;
  try {
    subjectToken = decrypt(row.access_token);
  } catch {
    return { store_id: storeId, outcome: 'skipped', reason: 'credential_unreadable' };
  }
  if (!subjectToken) return { store_id: storeId, outcome: 'skipped', reason: 'credential_unreadable' };

  let response;
  try {
    response = await http.post(`https://${shop}/admin/oauth/access_token`, exchangeBody(app, subjectToken), {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      timeout: 15000,
      maxRedirects: 0,
    });
  } catch (cause) {
    const status = cause?.response?.status || null;
    if (status === 400 || status === 401 || status === 403) {
      const providerError = typeof cause.response?.data?.error === 'string' ? cause.response.data.error.slice(0, 64) : null;
      return { store_id: storeId, outcome: 'rejected', provider_status: status, provider_error: providerError };
    }
    return { store_id: storeId, outcome: 'retry_later', reason: 'exchange_unavailable', provider_status: status, network_code: cause?.code || null };
  }

  const token = tokenFromResponse(response?.data);
  if (!token.accessToken || !token.refreshToken) {
    return { store_id: storeId, outcome: 'retry_later', reason: 'no_expiring_pair_returned' };
  }

  const at = now();
  try {
    const written = await prisma.stores.updateMany({
      where: { id: storeId, access_token: row.access_token, refresh_token: null },
      data: { ...tokenColumns(token, at), updated_at: at },
    });
    if (!written || written.count === 0) return { store_id: storeId, outcome: 'superseded', reason: 'token_changed_during_exchange' };
  } catch (error) {
    // The stored token is still the original: Shopify hands back the same pair
    // for it on the next pass (seven-day window).
    return { store_id: storeId, outcome: 'retry_later', reason: 'store_write_failed', error_type: error?.code || error?.name || 'db_error' };
  }
  return { store_id: storeId, outcome: 'migrated' };
}

/** One bounded pass over every store still on a permanent token. */
async function runTokenMigrationPass(prisma, { env = process.env, http = axios, now = () => new Date(), limit = MAX_PER_PASS } = {}) {
  if (!migrationEnabled(env)) return { status: 'disabled' };

  const { eligible, skipped } = await findMigrationCandidates(prisma);
  const batch = eligible.slice(0, limit);
  const results = [];
  for (const candidate of batch) {
    const result = await migrateStoreToken(prisma, candidate, { http, now });
    results.push(result);
    const log = result.outcome === 'migrated' || result.outcome === 'already_migrated' ? logger.info : logger.warn;
    log.call(logger, 'shopify_token_migration_store', result);
  }

  const count = outcome => results.filter(result => result.outcome === outcome).length;
  for (const item of skipped) logger.warn('shopify_token_migration_skipped', item);
  return {
    status: 'completed',
    candidates: eligible.length,
    attempted: batch.length,
    deferred: eligible.length - batch.length,
    migrated: count('migrated'),
    already_migrated: count('already_migrated'),
    rejected: count('rejected'),
    retry_later: count('retry_later'),
    superseded: count('superseded'),
    skipped: [...skipped, ...results.filter(result => result.outcome === 'skipped').map(({ store_id, reason }) => ({ store_id, reason }))],
    results,
  };
}

module.exports = { MAX_PER_PASS, INACTIVE_STATUSES, migrationEnabled, findMigrationCandidates, migrateStoreToken, runTokenMigrationPass };
