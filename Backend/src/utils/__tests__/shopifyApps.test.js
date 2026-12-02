const assert = require('assert');
const crypto = require('crypto');

process.env.SHOPIFY_API_KEY = 'mainclientid0000000000000000000a';
process.env.SHOPIFY_API_SECRET = 'mainsecret000000000000000000000a';
process.env.SHOPIFY_REDIRECT_URI = 'https://api.example.test/api/v1/shopify/callback';
process.env.BACKEND_URL = 'https://api.example.test';
process.env.FRONTEND_URL = 'https://app.example.test';
const now = new Date();
process.env.SHOPIFY_API_VERSION = `${now.getUTCFullYear()}-${String(Math.floor(now.getUTCMonth() / 3) * 3 + 1).padStart(2, '0')}`;

const { parsePilotApps, shopifyAppForShop, resetShopifyAppsCacheForTests } = require('../shopifyApps');
const { buildInstallUrl, verifyHmac } = require('../shopify');
const { verifyShopifySignature } = require('../../services/commerceWebhookService');

const PILOT = { shop: 'real-merchant.myshopify.com', apiKey: 'pilotclientid000000000000000000b', apiSecret: 'pilotsecret00000000000000000000b' };

function setPilots(value) {
  if (value === undefined) delete process.env.SHOPIFY_PILOT_APPS;
  else process.env.SHOPIFY_PILOT_APPS = typeof value === 'string' ? value : JSON.stringify(value);
  resetShopifyAppsCacheForTests();
}

function signQuery(params, secret) {
  const message = Object.keys(params).sort().map((key) => `${key}=${params[key]}`).join('&');
  return { ...params, hmac: crypto.createHmac('sha256', secret).update(message).digest('hex') };
}

function signBody(body, secret) {
  return crypto.createHmac('sha256', secret).update(body).digest('base64');
}

// 1. Unset: every shop uses the main app, exactly as before.
setPilots(undefined);
assert.deepStrictEqual(shopifyAppForShop(PILOT.shop), {
  apiKey: process.env.SHOPIFY_API_KEY, apiSecret: process.env.SHOPIFY_API_SECRET, pilot: false,
});

// 2. Parsing is strict and all-or-nothing.
assert.strictEqual(parsePilotApps('').apps.size, 0);
assert.strictEqual(parsePilotApps('not json').error, 'SHOPIFY_PILOT_APPS_INVALID_JSON');
assert.strictEqual(parsePilotApps('{}').error, 'SHOPIFY_PILOT_APPS_NOT_ARRAY');
assert.strictEqual(parsePilotApps(JSON.stringify([{ ...PILOT, shop: 'matsilver.se' }])).error, 'SHOPIFY_PILOT_APPS_ENTRY_INVALID');
assert.strictEqual(parsePilotApps(JSON.stringify([{ ...PILOT, apiSecret: '' }])).error, 'SHOPIFY_PILOT_APPS_ENTRY_INVALID');
assert.strictEqual(parsePilotApps(JSON.stringify([PILOT, PILOT])).error, 'SHOPIFY_PILOT_APPS_DUPLICATE_SHOP');
assert.strictEqual(parsePilotApps(JSON.stringify([{ ...PILOT, apiKey: process.env.SHOPIFY_API_KEY }])).error, 'SHOPIFY_PILOT_APPS_REUSES_MAIN_APP');
const parsed = parsePilotApps(JSON.stringify([{ ...PILOT, shop: 'Real-Merchant.myshopify.com' }]));
assert.strictEqual(parsed.error, null);
assert.ok(parsed.apps.has('real-merchant.myshopify.com'), 'shop domains are normalised to lower case');

// 3. A malformed value is ignored entirely: the main app keeps working.
setPilots('[{"shop": "broken"');
assert.strictEqual(shopifyAppForShop(PILOT.shop).pilot, false);
assert.strictEqual(new URL(buildInstallUrl({ shop: PILOT.shop, state: 's' })).searchParams.get('client_id'), process.env.SHOPIFY_API_KEY);

// 4. Configured: only the listed shop switches to its pilot app.
setPilots([PILOT]);
assert.deepStrictEqual(shopifyAppForShop('REAL-MERCHANT.myshopify.com'), { apiKey: PILOT.apiKey, apiSecret: PILOT.apiSecret, pilot: true });
assert.strictEqual(shopifyAppForShop('other-store.myshopify.com').pilot, false);
assert.strictEqual(shopifyAppForShop('').pilot, false);

// 5. Authorize URL uses the pilot client id for the pilot shop only.
const pilotUrl = new URL(buildInstallUrl({ shop: PILOT.shop, state: 'state-1' }));
assert.strictEqual(pilotUrl.hostname, PILOT.shop);
assert.strictEqual(pilotUrl.searchParams.get('client_id'), PILOT.apiKey);
assert.strictEqual(pilotUrl.searchParams.get('redirect_uri'), process.env.SHOPIFY_REDIRECT_URI);
process.env.SHOPIFY_SCOPES = 'read_checkouts,write_discounts,read_reports';
const pilotScopes = new URL(buildInstallUrl({ shop: PILOT.shop, state: 'state-1' })).searchParams.get('scope').split(',');
assert.ok(pilotScopes.includes('read_checkouts') && pilotScopes.includes('read_orders'));
assert.ok(pilotScopes.every((scope) => scope.startsWith('read_')), 'pilot apps request read scopes only');
const mainScopes = new URL(buildInstallUrl({ shop: 'other-store.myshopify.com', state: 'state-2' })).searchParams.get('scope').split(',');
assert.ok(mainScopes.includes('write_discounts'), 'main app scopes are unchanged');
delete process.env.SHOPIFY_SCOPES;
const mainUrl = new URL(buildInstallUrl({ shop: 'other-store.myshopify.com', state: 'state-2' }));
assert.strictEqual(mainUrl.searchParams.get('client_id'), process.env.SHOPIFY_API_KEY);

// 6. Callback HMAC: the pilot shop must be signed with the pilot secret.
const callback = { code: 'abc', shop: PILOT.shop, state: 'state-1', timestamp: '1700000000' };
assert.strictEqual(verifyHmac(signQuery(callback, PILOT.apiSecret)), true);
assert.strictEqual(verifyHmac(signQuery(callback, process.env.SHOPIFY_API_SECRET)), false, 'main secret must not verify a pilot shop');
const other = { ...callback, shop: 'other-store.myshopify.com' };
assert.strictEqual(verifyHmac(signQuery(other, process.env.SHOPIFY_API_SECRET)), true);
assert.strictEqual(verifyHmac(signQuery(other, PILOT.apiSecret)), false, 'pilot secret must not verify another shop');

// 7. Webhooks: verified with the secret of the shop in the header.
const body = Buffer.from(JSON.stringify({ id: 1 }));
assert.strictEqual(verifyShopifySignature(body, signBody(body, PILOT.apiSecret), PILOT.shop), true);
assert.strictEqual(verifyShopifySignature(body, signBody(body, process.env.SHOPIFY_API_SECRET), PILOT.shop), false);
assert.strictEqual(verifyShopifySignature(body, signBody(body, process.env.SHOPIFY_API_SECRET), 'other-store.myshopify.com'), true);
assert.strictEqual(verifyShopifySignature(body, signBody(body, PILOT.apiSecret), 'other-store.myshopify.com'), false, 'a forged shop header still needs that shop\'s secret');
assert.strictEqual(verifyShopifySignature(body, signBody(body, process.env.SHOPIFY_API_SECRET), undefined), true, 'missing header falls back to the main app');

setPilots(undefined);
console.log('shopifyApps tests passed');
process.exit(0);
