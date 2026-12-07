'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');

process.env.SHOPIFY_API_KEY = 'shopify-client-id-123';
process.env.SHOPIFY_API_SECRET = 'shopify-client-secret-abc';
process.env.SHOPIFY_TOKEN_ENCRYPTION_KEY = process.env.SHOPIFY_TOKEN_ENCRYPTION_KEY || '0'.repeat(64);
process.env.JWT_SECRET = process.env.JWT_SECRET || 'revluma-test-jwt-secret-123456';
process.env.COOKIE_SECRET = process.env.COOKIE_SECRET || 'revluma-test-cookie-secret';
process.env.FRONTEND_URL = 'https://app.example.test';
process.env.SHOPIFY_REDIRECT_URI = 'https://api.example.test/api/v1/shopify/callback';
process.env.BACKEND_URL = 'https://api.example.test';

const { requestedScopes, verifyShopifySessionToken } = require('../../utils/shopify');

test('requestedScopes strips the 8 unused dead scopes while keeping the 7-scope baseline and active scopes', () => {
  const prev = process.env.SHOPIFY_SCOPES;
  process.env.SHOPIFY_SCOPES = [
    'read_orders',
    'read_products',
    'write_pixels',
    'read_customer_events',
    'read_analytics',
    'read_assigned_fulfillment_orders',
    'read_fulfillments',
    'read_payment_terms',
    'read_price_rules',
    'read_shopify_payments_accounts',
    'read_shopify_payments_disputes',
    'read_shopify_payments_payouts',
  ].join(',');

  try {
    const { scope } = requestedScopes({ shop: 'demo-shop.myshopify.com' });
    const list = scope.split(',');
    assert.ok(list.includes('read_orders'));
    assert.ok(list.includes('read_products'));
    assert.ok(list.includes('write_pixels'));
    assert.ok(list.includes('read_customer_events'));
    assert.ok(list.includes('read_legal_policies'));
    for (const dead of [
      'read_analytics',
      'read_assigned_fulfillment_orders',
      'read_fulfillments',
      'read_payment_terms',
      'read_price_rules',
      'read_shopify_payments_accounts',
      'read_shopify_payments_disputes',
      'read_shopify_payments_payouts',
    ]) {
      assert.ok(!list.includes(dead), `${dead} must be pruned`);
    }
  } finally {
    if (prev === undefined) delete process.env.SHOPIFY_SCOPES;
    else process.env.SHOPIFY_SCOPES = prev;
  }
});

test('verifyShopifySessionToken validates HS256 JWT signature, issuer, destination, and audience', () => {
  const idToken = jwt.sign(
    {
      iss: 'https://brand-new.myshopify.com/admin',
      dest: 'https://brand-new.myshopify.com',
      aud: process.env.SHOPIFY_API_KEY,
      sub: '42',
    },
    process.env.SHOPIFY_API_SECRET,
    { algorithm: 'HS256', expiresIn: '5m' },
  );

  const verified = verifyShopifySessionToken(idToken);
  assert.equal(verified.shopDomain, 'brand-new.myshopify.com');
  assert.equal(verified.shopifyUserId, '42');

  assert.throws(
    () => verifyShopifySessionToken(idToken, { expectedShop: 'other.myshopify.com' }),
    { code: 'SHOPIFY_SESSION_TOKEN_SHOP_MISMATCH' },
  );

  const wrongSecret = jwt.sign(
    { iss: 'https://brand-new.myshopify.com/admin', dest: 'https://brand-new.myshopify.com', aud: process.env.SHOPIFY_API_KEY, sub: '42' },
    'wrong-secret',
    { algorithm: 'HS256', expiresIn: '5m' },
  );
  assert.throws(() => verifyShopifySessionToken(wrongSecret), { code: 'SHOPIFY_SESSION_TOKEN_INVALID' });
});

test('launchShopify verifies HMAC and redirects to embedded /dashboard (or /dashboard/checkout when charge_id is present)', async () => {
  const dbPath = require.resolve('../../configs/database');
  const prevDb = require.cache[dbPath];
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { prisma: {} } };
  const ctrlPath = require.resolve('../shopifyController');
  delete require.cache[ctrlPath];
  const { launchShopify } = require('../shopifyController');
  if (prevDb) require.cache[dbPath] = prevDb; else delete require.cache[dbPath];

  const query = {
    shop: 'demo-shop.myshopify.com',
    host: 'YWRtaW4uc2hvcGlmeS5jb20vc3RvcmUvZGVtby1zaG9w',
    timestamp: '1700000000',
    charge_id: '123456',
  };
  const msg = Object.keys(query).sort().map((k) => `${k}=${query[k]}`).join('&');
  query.hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET).update(msg).digest('hex');

  let redirected = null;
  let statusCode = null;
  await launchShopify(
    { query },
    {
      redirect(url) { redirected = url; return this; },
      status(code) { statusCode = code; return { json() { return this; } }; },
    },
    (err) => { throw err; },
  );
  assert.equal(statusCode, null);
  const parsed = new URL(redirected);
  assert.equal(parsed.pathname, '/dashboard/checkout');
  assert.equal(parsed.searchParams.get('shop'), 'demo-shop.myshopify.com');
  assert.equal(parsed.searchParams.get('embedded'), '1');
  assert.equal(parsed.searchParams.get('charge_id'), '123456');

  // Bad HMAC returns 401
  let rejectedStatus = null;
  await launchShopify(
    { query: { ...query, hmac: 'deadbeef' } },
    {
      redirect() { throw new Error('must not redirect on bad HMAC'); },
      status(code) { rejectedStatus = code; return { json() { return this; } }; },
    },
    (err) => { throw err; },
  );
  assert.equal(rejectedStatus, 401);
});

test('sessionExchange exchanges id_token and auto-provisions workspace + trial on fresh App Store install', async () => {
  const state = { users: [], organizations: [], memberships: [], subscriptions: [], stores: [], sessions: [], tokens: [] };
  const fakePrisma = {
    stores: {
      findMany: async () => state.stores,
    },
    users: {
      findUnique: async ({ where }) => state.users.find((u) => u.id === where.id || u.email === where.email) || null,
      create: async ({ data }) => {
        const user = { id: 'user-auto-1', ...data };
        state.users.push(user);
        return user;
      },
    },
    organizations: {
      findUnique: async ({ where }) => state.organizations.find((o) => o.id === where.id) || null,
      create: async ({ data }) => {
        const org = { id: 'org-auto-1', ...data };
        state.organizations.push(org);
        return org;
      },
    },
    organization_members: {
      findFirst: async () => null,
      create: async ({ data }) => {
        state.memberships.push(data);
        return data;
      },
    },
    subscriptions: {
      upsert: async ({ create }) => {
        state.subscriptions.push(create);
        return create;
      },
    },
    store_profiles: {
      upsert: async () => ({}),
    },
    user_sessions: {
      create: async ({ data }) => ({ id: 'sess-1', ...data }),
    },
    refresh_tokens: {
      create: async ({ data }) => { state.tokens.push(data); return data; },
    },
    user_devices: {
      findUnique: async () => null,
      create: async ({ data }) => ({ id: 'dev-1', ...data }),
    },
    security_events: {
      create: async () => ({}),
    },
    $transaction: async (fn) => fn(fakePrisma),
  };

  const dbPath = require.resolve('../../configs/database');
  const svcPath = require.resolve('../../services/shopifyService');
  const secPath = require.resolve('../../services/sessionSecurity');
  const gfxPath = require.resolve('../../services/shopifyGraphql');

  const authPath = require.resolve('../../services/shopifyAuthorization');
  const whPath = require.resolve('../../services/shopifyWebhookService');

  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { prisma: fakePrisma } };
  require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: { verifyShopifyAuthorization: async () => ({ verified: true, grantedScopes: ['read_orders', 'read_products'], verifiedAt: new Date() }) } };
  require.cache[whPath] = { id: whPath, filename: whPath, loaded: true, exports: { reconcileShopifyWebhooks: async () => ({ required: 12, created: 0, failures: [] }) } };
  require.cache[svcPath] = {
    id: svcPath,
    filename: svcPath,
    loaded: true,
    exports: {
      exchangeAccessToken: async () => ({}),
      exchangeSessionTokenForOfflineToken: async () => ({ accessToken: 'shpat_offline_test', grantedScopes: 'read_orders,read_products' }),
      getOrganizationByUser: async () => null,
      upsertStore: async ({ organizationId, shop }) => {
        const store = { id: 'store-auto-1', organization_id: organizationId, shop_domain: shop, status: 'active' };
        state.stores.push(store);
        return store;
      },
      syncShopifyStore: async () => ({}),
    },
  };
  require.cache[secPath] = {
    id: secPath,
    filename: secPath,
    loaded: true,
    exports: {
      createSessionSecurity: () => ({
        startSession: async () => ({ sessionId: 'sess-1', refreshToken: 'raw-refresh-1', refreshMaxAgeMs: 604800000 }),
      }),
    },
  };
  require.cache[gfxPath] = {
    id: gfxPath,
    filename: gfxPath,
    loaded: true,
    exports: {
      shopifyGraphql: async () => ({
        shop: { name: 'Fresh Apparel', primaryDomain: { url: 'https://freshapparel.com' }, billingAddress: { countryCodeV2: 'US' }, plan: { partnerDevelopment: true } },
      }),
    },
  };
  delete require.cache[require.resolve('../shopifyController')];

  const { sessionExchange } = require('../shopifyController');

  const idToken = jwt.sign(
    {
      iss: 'https://fresh-apparel.myshopify.com/admin',
      dest: 'https://fresh-apparel.myshopify.com',
      aud: process.env.SHOPIFY_API_KEY,
      sub: '777',
    },
    process.env.SHOPIFY_API_SECRET,
    { algorithm: 'HS256', expiresIn: '5m' },
  );

  const cookies = {};
  let resPayload = null;
  let resStatus = null;
  await sessionExchange(
    { body: { id_token: idToken, shop: 'fresh-apparel.myshopify.com' }, headers: {}, cookies: {}, signedCookies: {} },
    {
      cookie(name, val, opts) { cookies[name] = { val, opts }; },
      status(code) { resStatus = code; return this; },
      json(payload) { resPayload = payload; return this; },
    },
    (err) => { throw err; },
  );

  assert.equal(resStatus, 200);
  assert.equal(resPayload.success, true);
  assert.equal(resPayload.data.auto_provisioned, true);
  assert.equal(resPayload.data.organization_id, 'org-auto-1');
  assert.equal(resPayload.data.shop_domain, 'fresh-apparel.myshopify.com');
  assert.ok(resPayload.data.access_token);
  assert.ok(cookies.refresh_token);
  assert.equal(state.subscriptions[0].billing_provider, 'shopify');
  assert.equal(state.subscriptions[0].status, 'trialing');
  assert.equal(state.users[0].email, 'shopify+fresh-apparel@shops.getrevluma.com');
});
