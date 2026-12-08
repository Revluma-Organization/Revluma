'use strict';

// Live connection check for one Shopify store — the "Check connection" a
// merchant expects from any connector. It asks Shopify directly (one short,
// read-only GraphQL call) and reads Revluma's own recorded state, and it always
// answers within CHECK_BUDGET_MS: a slow or unreachable Shopify is reported as
// an error, never as an endless spinner. It never modifies the store.

const { shopifyGraphql } = require('./shopifyGraphql');
const { REQUIRED_BASELINE_SCOPES } = require('./shopifyAuthorization');

const CONTRACT_VERSION = 'rev-connection-check-v1';
const SHOPIFY_TIMEOUT_MS = 10_000;
const CHECK_BUDGET_MS = 15_000;
const PIXEL_SCOPES = Object.freeze(['write_pixels', 'read_customer_events']);
const SYNC_LEASE_PREFIX = 'shopify:sync:';
const REQUIRED_DOMAINS = Object.freeze(['products', 'orders', 'abandoned_checkouts']);

const iso = value => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};

function withBudget(promise, ms, code) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('check timed out'), { code })), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function classifyShopifyError(error) {
  const status = Number(error?.status) || null;
  if (error?.code === 'SHOPIFY_ACCESS_TOKEN_MISSING' || error?.code === 'SHOPIFY_CREDENTIAL_UNUSABLE' || error?.code === 'SHOPIFY_REFRESH_TOKEN_INVALID' || status === 401) {
    return { code: 'SHOPIFY_AUTHORIZATION_INVALID', message: 'Shopify did not accept Revluma’s access. Reconnect the store to restore it.', action: 'reconnect' };
  }
  if (status === 402 || status === 423) {
    return { code: 'SHOPIFY_STORE_UNAVAILABLE', message: 'Shopify reports the store as unavailable (frozen, paused or locked).', action: null };
  }
  if (status === 403) {
    return { code: 'SHOPIFY_ACCESS_DENIED', message: 'Shopify refused the request. Reconnect the store and approve the requested access.', action: 'reconnect' };
  }
  if (status === 404) {
    return { code: 'SHOPIFY_STORE_NOT_FOUND', message: 'Shopify could not find this store address.', action: 'reconnect' };
  }
  if (error?.code === 'CONNECTION_CHECK_TIMEOUT' || ['ECONNABORTED', 'ETIMEDOUT'].includes(error?.networkCode)) {
    return { code: 'SHOPIFY_TIMEOUT', message: 'Shopify did not answer within 10 seconds. This is usually temporary; check again shortly.', action: 'retry' };
  }
  if (status === 429) {
    return { code: 'SHOPIFY_RATE_LIMITED', message: 'Shopify is rate-limiting requests right now. Check again in a minute.', action: 'retry' };
  }
  if (status && status >= 500) {
    return { code: 'SHOPIFY_UNAVAILABLE', message: 'Shopify is temporarily unavailable. Check again shortly.', action: 'retry' };
  }
  return { code: 'SHOPIFY_CHECK_FAILED', message: 'Revluma could not reach Shopify for this check. Check again shortly.', action: 'retry' };
}

async function liveShopifyCheck(store, graphql, shopifyMs = SHOPIFY_TIMEOUT_MS) {
  const started = Date.now();
  try {
    const data = await withBudget(
      graphql(store, 'query RevlumaConnectionCheck { shop { name myshopifyDomain } currentAppInstallation { accessScopes { handle } } }', {},
        { timeoutMs: shopifyMs, maxAttempts: 1 }),
      shopifyMs + 1000, 'CONNECTION_CHECK_TIMEOUT');
    const scopes = new Set((data?.currentAppInstallation?.accessScopes || []).map(item => String(item?.handle || '')).filter(Boolean));
    return { ok: Boolean(data?.shop), latency_ms: Date.now() - started, shop_name: data?.shop?.name || null, scopes };
  } catch (error) {
    const providerRejectedToken = Number(error?.status) === 401 || error?.code === 'SHOPIFY_REFRESH_TOKEN_INVALID';
    return { ok: false, latency_ms: Date.now() - started, provider_rejected_token: providerRejectedToken, error: classifyShopifyError(error) };
  }
}

function permissionsCheck(live) {
  if (!live.ok) return { id: 'permissions', status: 'skipped', title: 'Permissions', message: 'Not checked because Shopify could not be reached.' };
  const missingRequired = REQUIRED_BASELINE_SCOPES.filter(scope => !live.scopes.has(scope));
  if (missingRequired.length) {
    return { id: 'permissions', status: 'error', title: 'Permissions', code: 'SHOPIFY_SCOPES_MISSING', action: 'reconnect',
      message: `Shopify has not granted required access (${missingRequired.join(', ')}). Reconnect the store to approve it.`,
      granted_count: live.scopes.size, missing: missingRequired };
  }
  const pixelMissing = PIXEL_SCOPES.filter(scope => !live.scopes.has(scope));
  return { id: 'permissions', status: 'ok', title: 'Permissions',
    // "Not granted yet" read as a defect, and it was the only place a merchant
    // ever saw the pixel mentioned. State it as a choice with a consequence,
    // because the pixel is the only way to see where shoppers abandon.
    message: `${live.scopes.size} read-only permissions verified with Shopify.${pixelMissing.length ? ' Storefront insight is off, so checkout drop-off and cart reasons cannot be measured until it is turned on.' : ' Storefront insight is on.'}`,
    granted_count: live.scopes.size, missing: [], optional_missing: pixelMissing };
}

function syncCheck(store, domainRows, leaseAlive, now) {
  const byDomain = new Map(domainRows.map(row => [row.domain, row]));
  const failedRequired = REQUIRED_DOMAINS.filter(domain => {
    const row = byDomain.get(domain);
    return row && ['failed', 'degraded'].includes(row.status) && !row.last_succeeded_at;
  });
  const lastSynced = iso(store.last_synced_at);
  const running = domainRows.filter(row => row.status === 'running').map(row => row.domain);
  if (failedRequired.length) {
    return { id: 'data_sync', status: 'error', title: 'Data synchronization', code: 'SYNC_REQUIRED_RESOURCE_FAILED', action: 'retry_sync',
      message: `Revluma could not retrieve: ${failedRequired.join(', ')}. Use “Retry sync”; if it fails again, reconnect the store.`, last_synced_at: lastSynced };
  }
  if (!lastSynced) {
    return leaseAlive
      ? { id: 'data_sync', status: 'in_progress', title: 'Data synchronization', message: 'The first synchronization is running.', last_synced_at: null, running_domains: running }
      : { id: 'data_sync', status: 'warning', title: 'Data synchronization', code: 'SYNC_NOT_STARTED', action: 'retry_sync', message: 'No synchronization has completed yet and none is running. Use “Retry sync”.', last_synced_at: null };
  }
  if (running.length && leaseAlive) {
    return { id: 'data_sync', status: 'ok', title: 'Data synchronization', message: `Your data is available (last full sync ${lastSynced}). A refresh is running in the background.`, last_synced_at: lastSynced, refreshing: true, running_domains: running };
  }
  const ageHours = (now.getTime() - Date.parse(lastSynced)) / 3600_000;
  if (ageHours > 24) {
    return { id: 'data_sync', status: 'warning', title: 'Data synchronization', code: 'SYNC_OUT_OF_DATE', action: 'retry_sync', message: `The last full sync finished more than 24 hours ago (${lastSynced}).`, last_synced_at: lastSynced };
  }
  return { id: 'data_sync', status: 'ok', title: 'Data synchronization', message: `Your data is available (last full sync ${lastSynced}).`, last_synced_at: lastSynced, refreshing: false };
}

function webhookCheck(registrations) {
  const verified = registrations.filter(row => ['active', 'succeeded'].includes(row.status)
    && String(row.external_id || '').startsWith('gid://shopify/WebhookSubscription/') && row.remediation_required !== true);
  const failed = registrations.filter(row => row.status === 'failed' || row.remediation_required === true);
  if (!verified.length) {
    return { id: 'webhooks', status: 'warning', title: 'Live updates', code: 'WEBHOOKS_NOT_REGISTERED', action: 'retry_sync', message: 'Live update subscriptions are not registered yet; data refreshes on the regular sync schedule.', active: 0 };
  }
  if (failed.length) {
    return { id: 'webhooks', status: 'warning', title: 'Live updates', code: 'WEBHOOKS_NEED_ATTENTION', action: 'retry_sync', message: `${verified.length} live update subscriptions are active; ${failed.length} need re-registration.`, active: verified.length };
  }
  return { id: 'webhooks', status: 'ok', title: 'Live updates', message: `${verified.length} live update subscriptions are active.`, active: verified.length };
}

async function runChecks({ db, store, graphql, now, shopifyMs, recordVerification }) {
  const startedAt = Date.now();
  const [live, domainRows, registrations, lease] = await Promise.all([
    store.access_token ? liveShopifyCheck(store, graphql, shopifyMs) : Promise.resolve({ ok: false, latency_ms: 0, error: classifyShopifyError({ code: 'SHOPIFY_ACCESS_TOKEN_MISSING' }) }),
    db.store_sync_domain_states.findMany({ where: { store_id: store.id } }).catch(() => []),
    db.webhook_registrations.findMany({ where: { store_id: store.id } }).catch(() => []),
    db.coordination_leases?.findUnique
      ? db.coordination_leases.findUnique({ where: { lease_key: `${SYNC_LEASE_PREFIX}${store.id}` } }).catch(() => null)
      : Promise.resolve(null),
  ]);
  const leaseAlive = Boolean(lease && new Date(lease.expires_at).getTime() > now.getTime());
  const checks = [
    live.ok
      ? { id: 'connection', status: 'ok', title: 'Shopify connection', message: `Shopify answered in ${(live.latency_ms / 1000).toFixed(1)} s${live.shop_name ? ` for ${live.shop_name}` : ''}.`, latency_ms: live.latency_ms }
      : { id: 'connection', status: 'error', title: 'Shopify connection', code: live.error.code, action: live.error.action, message: live.error.message, latency_ms: live.latency_ms },
    permissionsCheck(live),
    syncCheck(store, domainRows, leaseAlive, now),
    webhookCheck(registrations),
  ];
  if (live.ok && recordVerification && db.stores?.updateMany) {
    // A live, accepted Shopify call is current proof of authorization.
    await db.stores.updateMany({ where: { id: store.id }, data: { authorization_verified_at: now } }).catch(() => null);
  }
  let authorizationRevoked = false;
  if (
    !live.ok
    && live.provider_rejected_token
    && recordVerification
    && typeof db?.$transaction === 'function'
    && store.status !== 'disconnected'
    && !['disconnected', 'authorization_revoked'].includes(store.integration_state)
  ) {
    try {
      const { recordIntegrationEvent } = require('./integrationLifecycleStore');
      const transition = await recordIntegrationEvent({
        storeId: store.id,
        type: 'authorization_revoked',
        reasonCode: 'AUTHORIZATION_REVOKED',
        observedAt: now,
        source: 'shopify_connection_check',
      }, db);
      authorizationRevoked = Boolean(transition?.accepted);
    } catch {
      // Never block returning the explicit Shopify error if lifecycle persistence fails.
    }
  }
  const overall = checks.some(check => check.status === 'error') ? 'error'
    : checks.some(check => check.status === 'warning') ? 'warning' : 'ok';
  return { contract_version: CONTRACT_VERSION, store_id: store.id, shop_domain: store.shop_domain, overall, checks,
    ...(authorizationRevoked ? { authorization_revoked: true } : {}),
    checked_at: now.toISOString(), duration_ms: Date.now() - startedAt };
}

async function checkStoreConnection({ db, store, graphql = shopifyGraphql, now = new Date(), shopifyMs = SHOPIFY_TIMEOUT_MS, budgetMs = CHECK_BUDGET_MS, recordVerification = true }) {
  try {
    return await withBudget(runChecks({ db, store, graphql, now, shopifyMs, recordVerification }), budgetMs, 'CONNECTION_CHECK_TIMEOUT');
  } catch (error) {
    // The whole check ran out of time (database or Shopify): an answer, not a spinner.
    return { contract_version: CONTRACT_VERSION, store_id: store.id, shop_domain: store.shop_domain, overall: 'error',
      checks: [{ id: 'connection', status: 'error', title: 'Shopify connection', code: 'CONNECTION_CHECK_TIMEOUT', action: 'retry',
        message: 'The connection check did not finish within 15 seconds. Check again shortly.' }],
      checked_at: now.toISOString(), duration_ms: budgetMs, error_code: error?.code || 'CONNECTION_CHECK_FAILED' };
  }
}

module.exports = { CONTRACT_VERSION, CHECK_BUDGET_MS, SHOPIFY_TIMEOUT_MS, checkStoreConnection, classifyShopifyError };
