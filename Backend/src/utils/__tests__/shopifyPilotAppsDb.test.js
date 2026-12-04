// Pilot apps stored in the database (shopify_pilot_apps) and the root-only
// admin API that manages them.
const assert = require('assert');

process.env.SHOPIFY_API_KEY = 'mainclientid0000000000000000000a';
process.env.SHOPIFY_API_SECRET = 'mainsecret000000000000000000000a';
process.env.SHOPIFY_REDIRECT_URI = 'https://api.example.test/api/v1/shopify/callback';
process.env.BACKEND_URL = 'https://api.example.test';
process.env.FRONTEND_URL = 'https://app.example.test';
const now = new Date();
process.env.SHOPIFY_API_VERSION = `${now.getUTCFullYear()}-${String(Math.floor(now.getUTCMonth() / 3) * 3 + 1).padStart(2, '0')}`;
delete process.env.SHOPIFY_PILOT_APPS;
delete process.env.SHOPIFY_SCOPES;

const { encrypt } = require('../encryption');
const dbConfig = require('../../configs/database');
const apps = require('../shopifyApps');
const { buildInstallUrl } = require('../shopify');
const { REQUIRED_BASELINE_SCOPES } = require('../../services/shopifyAuthorization');

const SHOP_A = 'casa-store.myshopify.com';
const SHOP_B = 'sweden-store.myshopify.com';
const KEY_A = 'pilotclientidA00000000000000000a';
const SECRET_A = 'pilotsecretA0000000000000000000a';
const KEY_B = 'pilotclientidB00000000000000000b';
const SECRET_B = 'pilotsecretB0000000000000000000b';

/** Minimal in-memory stand-in for prisma.shopify_pilot_apps. */
function fakeTable(initial = []) {
  const rows = new Map(initial.map((row) => [row.shop_domain, { ...row }]));
  return {
    rows,
    failNext: false,
    async findMany({ where } = {}) {
      if (this.failNext) { this.failNext = false; throw Object.assign(new Error('db down'), { code: 'P1001' }); }
      return [...rows.values()].filter((row) => !(where && 'revoked_at' in where) || row.revoked_at == null);
    },
    async findUnique({ where }) { return rows.get(where.shop_domain) || null; },
    async findFirst({ where }) {
      return [...rows.values()].find((row) => row.api_key === where.api_key && row.shop_domain !== where.NOT.shop_domain) || null;
    },
    async upsert({ where, create, update }) {
      const existing = rows.get(where.shop_domain);
      const next = existing ? { ...existing, ...update } : { ...create };
      rows.set(where.shop_domain, next);
      return next;
    },
    async update({ where, data }) {
      const next = { ...rows.get(where.shop_domain), ...data };
      rows.set(where.shop_domain, next);
      return next;
    },
  };
}

function row(shop, key, secret, extra = {}) {
  return { shop_domain: shop, api_key: key, api_secret_encrypted: encrypt(secret), revoked_at: null, created_at: new Date(), ...extra };
}

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    set(name, value) { this.headers[name] = value; return this; },
    json(body) { this.body = body; return this; },
  };
}

async function call(handler, { params = {}, body = {} } = {}) {
  const res = fakeRes();
  let thrown = null;
  await handler({ params, body, adminKey: { id: 'root', root: true } }, res, (error) => { thrown = error; });
  if (thrown) throw thrown;
  return res;
}

(async () => {
  // 1. Database rows become pilot apps; revoked rows do not.
  apps.resetShopifyAppsCacheForTests();
  let table = fakeTable([
    row(SHOP_A, KEY_A, SECRET_A),
    row('gone-store.myshopify.com', 'pilotclientidG00000000000000000g', 'pilotsecretG0000000000000000000g', { revoked_at: new Date() }),
  ]);
  await apps.refreshPilotAppsFromDb({ prismaClient: { shopify_pilot_apps: table } });
  assert.deepStrictEqual(apps.shopifyAppForShop(SHOP_A), { apiKey: KEY_A, apiSecret: SECRET_A, pilot: true });
  assert.strictEqual(apps.shopifyAppForShop('gone-store.myshopify.com').pilot, false, 'revoked pilots fall back to the main app');
  assert.strictEqual(apps.shopifyAppForShop('other.myshopify.com').apiKey, process.env.SHOPIFY_API_KEY);

  // 2. One bad row is skipped on its own; the good rows still load.
  table = fakeTable([
    row(SHOP_A, KEY_A, SECRET_A),
    { shop_domain: SHOP_B, api_key: KEY_B, api_secret_encrypted: 'v2:00:00:00', revoked_at: null },
    row('main-reuse.myshopify.com', process.env.SHOPIFY_API_KEY, SECRET_B),
    row('Not A Shop', KEY_B, SECRET_B),
  ]);
  await apps.refreshPilotAppsFromDb({ prismaClient: { shopify_pilot_apps: table } });
  assert.strictEqual(apps.shopifyAppForShop(SHOP_A).pilot, true);
  assert.strictEqual(apps.shopifyAppForShop(SHOP_B).pilot, false, 'an unreadable secret is skipped');
  assert.strictEqual(apps.shopifyAppForShop('main-reuse.myshopify.com').apiSecret, process.env.SHOPIFY_API_SECRET, 'the main app can never be a pilot row');

  // 3. A database outage keeps the last list that loaded.
  table.failNext = true;
  await apps.refreshPilotAppsFromDb({ prismaClient: { shopify_pilot_apps: table } });
  assert.strictEqual(apps.shopifyAppForShop(SHOP_A).pilot, true, 'outage keeps last good list');

  // 4. A missing table (backend deployed before the migration) changes nothing.
  apps.resetShopifyAppsCacheForTests();
  await apps.refreshPilotAppsFromDb({ prismaClient: {} });
  assert.strictEqual(apps.shopifyAppForShop(SHOP_A).pilot, false);

  // 5. SHOPIFY_PILOT_APPS wins over a database row for the same shop.
  table = fakeTable([row(SHOP_A, KEY_A, SECRET_A), row(SHOP_B, KEY_B, SECRET_B)]);
  await apps.refreshPilotAppsFromDb({ prismaClient: { shopify_pilot_apps: table } });
  process.env.SHOPIFY_PILOT_APPS = JSON.stringify([{ shop: SHOP_A, apiKey: 'envclientid00000000000000000000e', apiSecret: 'envsecret0000000000000000000000e' }]);
  assert.strictEqual(apps.shopifyAppForShop(SHOP_A).apiKey, 'envclientid00000000000000000000e');
  assert.strictEqual(apps.shopifyAppForShop(SHOP_B).apiKey, KEY_B, 'database pilots still work next to env pilots');
  delete process.env.SHOPIFY_PILOT_APPS;
  assert.strictEqual(apps.shopifyAppForShop(SHOP_A).apiKey, KEY_A);

  // 6. Pilot install links always carry every baseline scope, read-only except
  //    write_pixels (the Revluma analytics pixel), which passes when configured.
  process.env.SHOPIFY_SCOPES = 'write_discounts';
  const pilotScopes = new URL(buildInstallUrl({ shop: SHOP_B, state: 's' })).searchParams.get('scope').split(',');
  for (const scope of REQUIRED_BASELINE_SCOPES) assert.ok(pilotScopes.includes(scope), `pilot requests ${scope}`);
  assert.ok(pilotScopes.every((scope) => scope.startsWith('read_')));
  process.env.SHOPIFY_SCOPES = 'write_discounts,write_pixels,read_customer_events';
  const pixelScopes = new URL(buildInstallUrl({ shop: SHOP_B, state: 's' })).searchParams.get('scope').split(',');
  assert.ok(pixelScopes.includes('write_pixels') && pixelScopes.includes('read_customer_events'), 'pilot may request the pixel scope');
  assert.ok(!pixelScopes.includes('write_discounts'), 'other write scopes stay refused');
  assert.ok(pixelScopes.every((scope) => scope.startsWith('read_') || scope === 'write_pixels'));
  assert.throws(() => buildInstallUrl({ shop: SHOP_B, state: 's', scopePlan: { added: ['write_products'] } }), { code: 'SHOPIFY_REAUTH_SCOPE_REFUSED' });
  assert.doesNotThrow(() => buildInstallUrl({ shop: SHOP_B, state: 's', scopePlan: { added: ['write_pixels', 'read_customer_events'] } }));
  process.env.SHOPIFY_SCOPES = 'write_discounts';
  assert.strictEqual(new URL(buildInstallUrl({ shop: SHOP_B, state: 's' })).searchParams.get('client_id'), KEY_B);
  const mainScopes = new URL(buildInstallUrl({ shop: 'other.myshopify.com', state: 's' })).searchParams.get('scope').split(',');
  assert.ok(mainScopes.includes('write_discounts') && !mainScopes.includes('read_checkouts'), 'main app scopes unchanged');
  delete process.env.SHOPIFY_SCOPES;

  // 7. Admin API: add, list (no secrets), replace, conflicts, revoke.
  apps.resetShopifyAppsCacheForTests();
  table = fakeTable();
  dbConfig.prisma.shopify_pilot_apps = table;
  const controller = require('../../controller/adminShopifyPilotAppsController');

  let res = await call(controller.upsertPilotApp, { params: { shop: 'Casa-Store.myshopify.com' }, body: { apiKey: KEY_A, apiSecret: SECRET_A, note: 'Casa Carlini' } });
  assert.strictEqual(res.statusCode, 201);
  assert.strictEqual(res.body.pilot.shop, SHOP_A);
  assert.ok(!JSON.stringify(res.body).includes(SECRET_A), 'secret never returned');
  assert.ok(!JSON.stringify(res.body).includes(KEY_A), 'client id is masked');
  assert.ok(table.rows.get(SHOP_A).api_secret_encrypted.startsWith('v2:'), 'secret stored encrypted');
  assert.ok(!table.rows.get(SHOP_A).api_secret_encrypted.includes(SECRET_A));
  assert.deepStrictEqual(apps.shopifyAppForShop(SHOP_A), { apiKey: KEY_A, apiSecret: SECRET_A, pilot: true }, 'live immediately, no redeploy');

  res = await call(controller.listPilotApps);
  assert.strictEqual(res.body.pilots.length, 1);
  assert.strictEqual(res.headers['Cache-Control'], 'no-store');
  assert.ok(!JSON.stringify(res.body).includes(SECRET_A));

  res = await call(controller.upsertPilotApp, { params: { shop: SHOP_B }, body: { apiKey: KEY_A, apiSecret: SECRET_B } });
  assert.strictEqual(res.statusCode, 409, 'one client id per store');
  res = await call(controller.upsertPilotApp, { params: { shop: SHOP_B }, body: { apiKey: process.env.SHOPIFY_API_KEY, apiSecret: SECRET_B } });
  assert.strictEqual(res.statusCode, 400, 'main app refused');
  res = await call(controller.upsertPilotApp, { params: { shop: 'casacarlini.com' }, body: { apiKey: KEY_B, apiSecret: SECRET_B } });
  assert.strictEqual(res.statusCode, 400, 'custom domain refused');
  res = await call(controller.upsertPilotApp, { params: { shop: SHOP_B }, body: { apiKey: 'short', apiSecret: SECRET_B } });
  assert.strictEqual(res.statusCode, 400);
  res = await call(controller.upsertPilotApp, { params: { shop: SHOP_B }, body: { apiKey: KEY_B, apiSecret: KEY_B } });
  assert.strictEqual(res.statusCode, 400, 'id and secret swapped or duplicated');

  res = await call(controller.upsertPilotApp, { params: { shop: SHOP_A }, body: { apiKey: KEY_A, apiSecret: SECRET_B } });
  assert.strictEqual(res.statusCode, 200, 'replacing a rotated secret');
  assert.strictEqual(apps.shopifyAppForShop(SHOP_A).apiSecret, SECRET_B);

  res = await call(controller.revokePilotApp, { params: { shop: SHOP_A } });
  assert.strictEqual(res.statusCode, 200);
  assert.ok(table.rows.get(SHOP_A).revoked_at instanceof Date, 'row kept for audit');
  assert.strictEqual(apps.shopifyAppForShop(SHOP_A).pilot, false, 'removed immediately');
  res = await call(controller.revokePilotApp, { params: { shop: SHOP_A } });
  assert.strictEqual(res.statusCode, 404);

  // Re-adding a revoked store works.
  res = await call(controller.upsertPilotApp, { params: { shop: SHOP_A }, body: { apiKey: KEY_A, apiSecret: SECRET_A } });
  assert.strictEqual(res.statusCode, 201);
  assert.strictEqual(table.rows.get(SHOP_A).revoked_at, null);

  // 8. Before the migration has run, writes answer 503 instead of crashing.
  dbConfig.prisma.shopify_pilot_apps = undefined;
  res = await call(controller.upsertPilotApp, { params: { shop: SHOP_B }, body: { apiKey: KEY_B, apiSecret: SECRET_B } });
  assert.strictEqual(res.statusCode, 503);

  apps.resetShopifyAppsCacheForTests();
  console.log('shopifyPilotAppsDb tests passed');
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
