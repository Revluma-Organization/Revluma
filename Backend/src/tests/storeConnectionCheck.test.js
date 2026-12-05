'use strict';

// Live connection check: always answers fast, reports Shopify errors
// explicitly, and never claims a sync is running without a live lease.

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkStoreConnection, classifyShopifyError } = require('../services/storeConnectionCheck');

const NOW = new Date('2026-12-04T08:00:00Z');
const STORE = { id: 'a251e17b-94d9-4fc5-9349-bbecf9e90a9a', shop_domain: 'demo.myshopify.com', access_token: 'enc', last_synced_at: new Date('2026-12-04T03:30:00Z') };
const SCOPES = ['read_orders', 'read_products', 'read_inventory', 'read_checkouts', 'read_customers'];
const ok = async () => ({ shop: { name: 'Demo' }, currentAppInstallation: { accessScopes: SCOPES.map(handle => ({ handle })) } });
const webhook = { status: 'active', external_id: 'gid://shopify/WebhookSubscription/1', remediation_required: false };

function db({ domains = [], registrations = [webhook], lease = null } = {}) {
  const writes = [];
  return {
    writes,
    store_sync_domain_states: { findMany: async () => domains },
    webhook_registrations: { findMany: async () => registrations },
    coordination_leases: { findUnique: async () => lease },
    stores: { updateMany: async (args) => { writes.push(args); return { count: 1 }; } },
  };
}

test('a healthy store is verified with Shopify and reported ok', async () => {
  const fake = db();
  let options;
  const result = await checkStoreConnection({ db: fake, store: STORE, now: NOW, graphql: async (s, q, v, o) => { options = o; return ok(); } });
  assert.equal(result.contract_version, 'rev-connection-check-v1');
  assert.equal(result.overall, 'ok');
  assert.deepEqual(result.checks.map(c => [c.id, c.status]), [['connection', 'ok'], ['permissions', 'ok'], ['data_sync', 'ok'], ['webhooks', 'ok']]);
  assert.deepEqual(options, { timeoutMs: 10000, maxAttempts: 1 }, 'interactive check: short timeout, single attempt');
  assert.equal(fake.writes.length, 1, 'a live accepted call records authorization verification');
  assert.deepEqual(fake.writes[0].data, { authorization_verified_at: NOW });
});

test('a rejected token is an explicit error with a reconnect action, not a spinner', async () => {
  const fake = db();
  const result = await checkStoreConnection({ db: fake, store: STORE, now: NOW,
    graphql: async () => { throw Object.assign(new Error('x'), { status: 401 }); } });
  assert.equal(result.overall, 'error');
  const connection = result.checks.find(c => c.id === 'connection');
  assert.equal(connection.code, 'SHOPIFY_AUTHORIZATION_INVALID');
  assert.equal(connection.action, 'reconnect');
  assert.equal(result.checks.find(c => c.id === 'permissions').status, 'skipped');
  assert.equal(fake.writes.length, 0, 'a failed check never records verification');
});

test('a Shopify call that never answers is reported as a timeout within the budget', async () => {
  const started = Date.now();
  const keepAlive = setTimeout(() => {}, 5000);
  const result = await checkStoreConnection({ db: db(), store: STORE, now: NOW, shopifyMs: 50,
    graphql: () => new Promise(() => {}) });
  clearTimeout(keepAlive);
  assert.ok(Date.now() - started < 2000, 'answers within the Shopify budget');
  assert.equal(result.overall, 'error');
  assert.equal(result.checks[0].code, 'SHOPIFY_TIMEOUT');
});

test('missing required permissions are an error; the optional pixel permission is not', async () => {
  const partial = async () => ({ shop: { name: 'Demo' }, currentAppInstallation: { accessScopes: [{ handle: 'read_orders' }] } });
  const result = await checkStoreConnection({ db: db(), store: STORE, now: NOW, graphql: partial });
  const permissions = result.checks.find(c => c.id === 'permissions');
  assert.equal(permissions.status, 'error');
  assert.deepEqual(permissions.missing, ['read_products', 'read_inventory', 'read_checkouts']);
  const full = await checkStoreConnection({ db: db(), store: STORE, now: NOW, graphql: ok });
  const fullPermissions = full.checks.find(c => c.id === 'permissions');
  assert.equal(fullPermissions.status, 'ok');
  assert.deepEqual(fullPermissions.optional_missing, ['write_pixels', 'read_customer_events']);
  // A missing optional scope must read as a consequence, not as a defect and
  // not as a bare statement of fact: the pixel is the only way to measure
  // checkout drop-off, so "off" has to say what the merchant cannot see.
  assert.match(fullPermissions.message, /Storefront insight is off/);
  assert.doesNotMatch(fullPermissions.message, /not granted yet/);
});

test('granted pixel access says storefront insight is on', async () => {
  const withPixel = async () => ({
    shop: { name: 'Demo' },
    currentAppInstallation: { accessScopes: [
      { handle: 'read_orders' }, { handle: 'read_products' }, { handle: 'read_inventory' },
      { handle: 'read_checkouts' }, { handle: 'write_pixels' }, { handle: 'read_customer_events' },
    ] },
  });
  const result = await checkStoreConnection({ db: db(), store: STORE, now: NOW, graphql: withPixel });
  const permissions = result.checks.find(c => c.id === 'permissions');
  assert.equal(permissions.status, 'ok');
  assert.deepEqual(permissions.optional_missing, []);
  assert.match(permissions.message, /Storefront insight is on/);
});

test('a refresh is reported as running only with a live sync lease', async () => {
  const domains = [{ domain: 'products', status: 'running', last_succeeded_at: new Date('2026-12-04T06:51:00Z') }];
  const live = await checkStoreConnection({ db: db({ domains, lease: { expires_at: new Date('2026-12-04T08:10:00Z') } }), store: STORE, now: NOW, graphql: ok });
  const sync = live.checks.find(c => c.id === 'data_sync');
  assert.equal(sync.status, 'ok');
  assert.equal(sync.refreshing, true);
  const orphan = await checkStoreConnection({ db: db({ domains, lease: { expires_at: new Date('2026-12-04T07:00:00Z') } }), store: STORE, now: NOW, graphql: ok });
  assert.equal(orphan.checks.find(c => c.id === 'data_sync').refreshing, false, 'no live lease: not presented as refreshing');
});

test('a required resource that never succeeded is an error with a retry action', async () => {
  const domains = [{ domain: 'orders', status: 'failed', last_succeeded_at: null }];
  const result = await checkStoreConnection({ db: db({ domains }), store: { ...STORE, last_synced_at: null }, now: NOW, graphql: ok });
  const sync = result.checks.find(c => c.id === 'data_sync');
  assert.equal(sync.status, 'error');
  assert.equal(sync.action, 'retry_sync');
  assert.equal(result.overall, 'error');
});

test('error classification covers the common Shopify failures', () => {
  assert.equal(classifyShopifyError({ status: 403 }).code, 'SHOPIFY_ACCESS_DENIED');
  assert.equal(classifyShopifyError({ status: 402 }).code, 'SHOPIFY_STORE_UNAVAILABLE');
  assert.equal(classifyShopifyError({ status: 429 }).code, 'SHOPIFY_RATE_LIMITED');
  assert.equal(classifyShopifyError({ status: 503 }).code, 'SHOPIFY_UNAVAILABLE');
  assert.equal(classifyShopifyError({ code: 'SHOPIFY_CREDENTIAL_UNUSABLE' }).action, 'reconnect');
  assert.equal(classifyShopifyError({ networkCode: 'ECONNABORTED' }).code, 'SHOPIFY_TIMEOUT');
});

test('a check whose dependencies hang still answers within the overall budget', async () => {
  const hanging = db();
  hanging.store_sync_domain_states.findMany = () => new Promise(() => {});
  const keepAlive = setTimeout(() => {}, 5000);
  const result = await checkStoreConnection({ db: hanging, store: STORE, now: NOW, graphql: ok, budgetMs: 50 });
  clearTimeout(keepAlive);
  assert.equal(result.overall, 'error');
  assert.equal(result.checks[0].code, 'CONNECTION_CHECK_TIMEOUT');
});

test('the read-only support view never records verification', async () => {
  const fake = db();
  const result = await checkStoreConnection({ db: fake, store: STORE, now: NOW, graphql: ok, recordVerification: false });
  assert.equal(result.overall, 'ok');
  assert.equal(fake.writes.length, 0);
});
