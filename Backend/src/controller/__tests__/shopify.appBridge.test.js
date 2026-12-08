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

test('launchShopify verifies HMAC and handles standalone checkout, connected dashboard, and immediate OAuth install', async () => {
  let mockStoreRow = null;
  const dbPath = require.resolve('../../configs/database');
  const prevDb = require.cache[dbPath];
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: {
      prisma: {
        stores: { findFirst: async () => mockStoreRow },
      },
    },
  };
  const ctrlPath = require.resolve('../shopifyController');
  delete require.cache[ctrlPath];
  const { launchShopify } = require('../shopifyController');
  if (prevDb) require.cache[dbPath] = prevDb; else delete require.cache[dbPath];

  function signedQuery(extra = {}) {
    const query = {
      shop: 'demo-shop.myshopify.com',
      timestamp: '1700000000',
      ...extra,
    };
    const msg = Object.keys(query).sort().map((k) => `${k}=${query[k]}`).join('&');
    query.hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET).update(msg).digest('hex');
    return query;
  }

  // 1. Billing charge_id routes directly to standalone /dashboard/checkout without embedded=1
  let redirected = null;
  let statusCode = null;
  await launchShopify(
    { query: signedQuery({ charge_id: '123456' }), headers: {} },
    {
      redirect(url) { redirected = url; return this; },
      status(code) { statusCode = code; return { json() { return this; } }; },
    },
    (err) => { throw err; },
  );
  assert.equal(statusCode, null);
  const checkoutParsed = new URL(redirected);
  assert.equal(checkoutParsed.pathname, '/dashboard/checkout');
  assert.equal(checkoutParsed.searchParams.get('shop'), 'demo-shop.myshopify.com');
  assert.equal(checkoutParsed.searchParams.get('embedded'), null);
  assert.equal(checkoutParsed.searchParams.get('charge_id'), '123456');

  // 2. Fresh or uninstalled store immediately redirects to Shopify OAuth authorize URL
  const oauthCookies = {};
  let oauthRedirect = null;
  await launchShopify(
    { query: signedQuery(), headers: { host: 'api.example.test' } },
    {
      cookie(name, val, opts) { oauthCookies[name] = { val, opts }; },
      redirect(url) { oauthRedirect = url; return this; },
      status(code) { statusCode = code; return { json() { return this; } }; },
    },
    (err) => { throw err; },
  );
  const oauthParsed = new URL(oauthRedirect);
  assert.equal(oauthParsed.origin, 'https://demo-shop.myshopify.com');
  assert.equal(oauthParsed.pathname, '/admin/oauth/authorize');
  assert.equal(oauthCookies.shopify_launch_install.val, '1');
  assert.equal(oauthCookies.shopify_shop.val, 'demo-shop.myshopify.com');
  assert.ok(oauthCookies.shopify_state.val);

  // 3. Connected active store opens standalone /dashboard cleanly without embedded=1
  mockStoreRow = {
    id: 'store-1',
    access_token: 'encrypted',
    status: 'active',
    integration_state: 'connected',
  };
  let connectedRedirect = null;
  await launchShopify(
    { query: signedQuery(), headers: {} },
    {
      redirect(url) { connectedRedirect = url; return this; },
      status(code) { statusCode = code; return { json() { return this; } }; },
    },
    (err) => { throw err; },
  );
  const connectedParsed = new URL(connectedRedirect);
  assert.equal(connectedParsed.pathname, '/dashboard');
  assert.equal(connectedParsed.searchParams.get('shop'), 'demo-shop.myshopify.com');
  assert.equal(connectedParsed.searchParams.get('embedded'), null);

  // 4. Bad HMAC returns 401
  let rejectedStatus = null;
  await launchShopify(
    { query: { ...signedQuery(), hmac: 'deadbeef' }, headers: {} },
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

test('shopifyCallback completes standalone launch install by provisioning workspace, setting refresh cookie, and redirecting to /dashboard', async () => {
  const state = { users: [], organizations: [], memberships: [], subscriptions: [], stores: [], leases: new Set() };
  const fakePrisma = {
    stores: {
      findMany: async () => state.stores,
      update: async () => ({}),
    },
    users: {
      findUnique: async ({ where }) => state.users.find((u) => u.id === where.id || u.email === where.email) || null,
      create: async ({ data }) => {
        const user = { id: 'user-launch-1', ...data };
        state.users.push(user);
        return user;
      },
    },
    organizations: {
      findUnique: async ({ where }) => state.organizations.find((o) => o.id === where.id) || null,
      create: async ({ data }) => {
        const org = { id: 'org-launch-1', ...data };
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
    store_profiles: { upsert: async () => ({}) },
    coordination_leases: {
      create: async ({ data }) => {
        if (state.leases.has(data.lease_key)) throw Object.assign(new Error('dup'), { code: 'P2002' });
        state.leases.add(data.lease_key);
        return data;
      },
      updateMany: async () => ({ count: 0 }),
      deleteMany: async () => ({ count: 0 }),
    },
    authorization_requests: { findMany: async () => [], updateMany: async () => ({ count: 0 }) },
  };

  const dbPath = require.resolve('../../configs/database');
  const svcPath = require.resolve('../../services/shopifyService');
  const secPath = require.resolve('../../services/sessionSecurity');
  const authPath = require.resolve('../../services/shopifyAuthorization');
  const whPath = require.resolve('../../services/shopifyWebhookService');
  const lifePath = require.resolve('../../services/integrationLifecycleStore');
  const billPath = require.resolve('../../services/shopifyBilling');
  const gfxPath = require.resolve('../../services/shopifyGraphql');

  let billingWebhookEnsured = false;
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { prisma: fakePrisma } };
  require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: { verifyShopifyAuthorization: async () => ({ verified: true, grantedScopes: ['read_orders', 'read_products', 'read_inventory', 'read_checkouts'], verifiedAt: new Date() }) } };
  require.cache[whPath] = { id: whPath, filename: whPath, loaded: true, exports: { REQUIRED_SUBSCRIPTIONS: require('../../services/shopifyWebhookTopics').REQUIRED_SUBSCRIPTIONS, reconcileShopifyWebhooks: async () => ({ required: 12, created: 0, failures: [] }) } };
  require.cache[lifePath] = { id: lifePath, filename: lifePath, loaded: true, exports: { recordIntegrationEvent: async () => ({ accepted: true }) } };
  require.cache[billPath] = { id: billPath, filename: billPath, loaded: true, exports: { ensureBillingWebhookSubscription: async () => { billingWebhookEnsured = true; return { ok: true }; } } };
  require.cache[gfxPath] = { id: gfxPath, filename: gfxPath, loaded: true, exports: { shopifyGraphql: async () => ({ shop: { name: 'Standalone Shop', plan: { partnerDevelopment: true } } }) } };
  require.cache[svcPath] = {
    id: svcPath,
    filename: svcPath,
    loaded: true,
    exports: {
      exchangeAccessToken: async () => ({ accessToken: 'shpat_standalone', grantedScopes: 'read_orders,read_products,read_inventory,read_checkouts' }),
      getOrganizationByUser: async () => null,
      upsertStore: async ({ organizationId, shop }) => {
        const store = { id: 'store-launch-1', organization_id: organizationId, shop_domain: shop, status: 'active' };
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
        startSession: async () => ({ sessionId: 'sess-launch-1', refreshToken: 'a'.repeat(64), refreshMaxAgeMs: 604800000 }),
      }),
    },
  };
  delete require.cache[require.resolve('../shopifyController')];

  const { shopifyCallback } = require('../shopifyController');
  const oauthState = 'randomstatehex1234';
  const query = {
    code: 'oauth-code-123',
    shop: 'standalone-shop.myshopify.com',
    state: oauthState,
    timestamp: '1700000000',
  };
  query.hmac = crypto
    .createHmac('sha256', process.env.SHOPIFY_API_SECRET)
    .update(Object.keys(query).sort().map((k) => `${k}=${query[k]}`).join('&'))
    .digest('hex');

  const cookiesSet = {};
  const cookiesCleared = [];
  let redirectUrl = null;
  await shopifyCallback(
    {
      query,
      headers: { host: 'api.example.test' },
      cookies: {},
      signedCookies: {
        shopify_state: oauthState,
        shopify_shop: 'standalone-shop.myshopify.com',
        shopify_launch_install: '1',
      },
    },
    {
      cookie(name, val, opts) { cookiesSet[name] = { val, opts }; },
      clearCookie(name) { cookiesCleared.push(name); },
      redirect(url) { redirectUrl = url; return this; },
      status() { return { json() { return this; } }; },
    },
    (err) => { throw err; },
  );

  const parsed = new URL(redirectUrl);
  assert.equal(parsed.pathname, '/dashboard');
  assert.equal(parsed.searchParams.get('shopify'), 'connected');
  assert.equal(parsed.searchParams.get('shop'), 'standalone-shop.myshopify.com');
  assert.equal(cookiesSet.refresh_token.val, 'a'.repeat(64));
  assert.equal(cookiesSet.refresh_token.opts.path, '/api/v1/auth');
  assert.ok(cookiesCleared.includes('shopify_launch_install'));
  assert.equal(billingWebhookEnsured, true);
  assert.equal(state.subscriptions[0].billing_provider, 'shopify');
});

test('launchShopify detects a revoked token (401) even before webhook delivery and launches OAuth', async () => {
  const storeRow = {
    id: 'store-revoked-1',
    shop_domain: 'revoked-shop.myshopify.com',
    platform: 'shopify',
    access_token: 'enc',
    status: 'active',
    integration_state: 'connected',
    integration_version: 1,
    integration_changed_at: null,
    authorization_verified_at: null,
  };
  const events = [];
  const dbPath = require.resolve('../../configs/database');
  const gqlPath = require.resolve('../../services/shopifyGraphql');
  const lifePath = require.resolve('../../services/integrationLifecycleStore');
  const prevDb = require.cache[dbPath];
  const prevGql = require.cache[gqlPath];
  const prevLife = require.cache[lifePath];
  delete require.cache[lifePath];

  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: {
      prisma: {
        stores: { findFirst: async () => ({ ...storeRow }) },
        $transaction: async (fn) => fn({
          stores: {
            findUnique: async () => ({ ...storeRow }),
            updateMany: async ({ data }) => {
              Object.assign(storeRow, data);
              return { count: 1 };
            },
          },
          integration_lifecycle_events: {
            findUnique: async () => null,
            create: async ({ data }) => { events.push(data); return { id: 'ev-1', ...data }; },
          },
        }),
      },
    },
  };
  require.cache[gqlPath] = {
    id: gqlPath,
    filename: gqlPath,
    loaded: true,
    exports: {
      shopifyGraphql: async () => { throw Object.assign(new Error('401'), { status: 401 }); },
    },
  };
  const ctrlPath = require.resolve('../shopifyController');
  delete require.cache[ctrlPath];
  const { launchShopify } = require('../shopifyController');

  const query = { shop: 'revoked-shop.myshopify.com', timestamp: '1700000000' };
  const msg = Object.keys(query).sort().map((k) => `${k}=${query[k]}`).join('&');
  query.hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET).update(msg).digest('hex');

  let redirectUrl = null;
  try {
    await launchShopify(
      { query, headers: { host: 'api.example.test' } },
      {
        cookie() {},
        redirect(url) { redirectUrl = url; return this; },
        status() { return { json() { return this; } }; },
      },
      (err) => { throw err; },
    );
  } finally {
    if (prevDb) require.cache[dbPath] = prevDb; else delete require.cache[dbPath];
    if (prevGql) require.cache[gqlPath] = prevGql; else delete require.cache[gqlPath];
    if (prevLife) require.cache[lifePath] = prevLife; else delete require.cache[lifePath];
  }

  const parsed = new URL(redirectUrl);
  assert.equal(parsed.origin, 'https://revoked-shop.myshopify.com');
  assert.equal(parsed.pathname, '/admin/oauth/authorize');
  assert.equal(storeRow.status, 'disconnected');
  assert.equal(storeRow.access_token, null);
  assert.equal(storeRow.integration_state, 'authorization_revoked');
  assert.equal(events[0].event_type, 'authorization_revoked');
  assert.equal(events[0].source, 'shopify_launch');
});

test('launchShopify refreshes cookie session on re-open for Shopify-provisioned stores when timestamp is fresh', async () => {
  const storeRow = {
    id: 'store-reopen-1',
    organization_id: 'org-reopen-1',
    shop_domain: 'reopen-shop.myshopify.com',
    platform: 'shopify',
    access_token: 'enc',
    status: 'active',
    integration_state: 'connected',
  };
  let ownerEmail = 'shopify+reopen-shop@shops.getrevluma.com';
  const dbPath = require.resolve('../../configs/database');
  const gqlPath = require.resolve('../../services/shopifyGraphql');
  const secPath = require.resolve('../../services/sessionSecurity');
  const prevDb = require.cache[dbPath];
  const prevGql = require.cache[gqlPath];
  const prevSec = require.cache[secPath];

  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: {
      prisma: {
        stores: { findFirst: async () => storeRow },
        organizations: { findUnique: async () => ({ id: 'org-reopen-1', owner_id: 'user-reopen-1' }) },
        users: { findUnique: async () => ({ id: 'user-reopen-1', email: ownerEmail, status: 'active' }) },
      },
    },
  };
  require.cache[gqlPath] = {
    id: gqlPath,
    filename: gqlPath,
    loaded: true,
    exports: { shopifyGraphql: async () => ({ shop: { id: 'gid://shopify/Shop/1' } }) },
  };
  require.cache[secPath] = {
    id: secPath,
    filename: secPath,
    loaded: true,
    exports: {
      createSessionSecurity: () => ({
        startSession: async () => ({ sessionId: 'sess-reopen', refreshToken: 'raw-refresh-reopen', refreshMaxAgeMs: 604800000 }),
      }),
    },
  };
  const ctrlPath = require.resolve('../shopifyController');
  delete require.cache[ctrlPath];
  const { launchShopify } = require('../shopifyController');

  const sign = (ts) => {
    const q = { shop: 'reopen-shop.myshopify.com', timestamp: String(ts) };
    const msg = Object.keys(q).sort().map((k) => `${k}=${q[k]}`).join('&');
    q.hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET).update(msg).digest('hex');
    return q;
  };

  try {
    const freshCookies = {};
    let redirect1 = null;
    await launchShopify(
      { query: sign(Math.floor(Date.now() / 1000)), headers: { host: 'api.example.test' }, cookies: {} },
      { cookie(name, val, opts) { freshCookies[name] = { val, opts }; }, redirect(u) { redirect1 = u; return this; }, status() { return { json() {} }; } },
      (err) => { throw err; },
    );
    assert.equal(new URL(redirect1).pathname, '/dashboard');
    assert.equal(freshCookies.refresh_token.val, 'raw-refresh-reopen');
    assert.equal(freshCookies.refresh_token.opts.path, '/api/v1/auth');

    // Manual email+password workspace owners must never bypass normal login via launch
    ownerEmail = 'founder@brand.com';
    const manualCookies = {};
    await launchShopify(
      { query: sign(Math.floor(Date.now() / 1000)), headers: { host: 'api.example.test' }, cookies: {} },
      { cookie(name, val, opts) { manualCookies[name] = { val, opts }; }, redirect() { return this; }, status() { return { json() {} }; } },
      (err) => { throw err; },
    );
    assert.equal(manualCookies.refresh_token, undefined);

    // Stale timestamp must not bootstrap a fresh session cookie
    ownerEmail = 'shopify+reopen-shop@shops.getrevluma.com';
    const staleCookies = {};
    await launchShopify(
      { query: sign(Math.floor(Date.now() / 1000) - 3600), headers: { host: 'api.example.test' }, cookies: {} },
      { cookie(name, val, opts) { staleCookies[name] = { val, opts }; }, redirect() { return this; }, status() { return { json() {} }; } },
      (err) => { throw err; },
    );
    assert.equal(staleCookies.refresh_token, undefined);
  } finally {
    if (prevDb) require.cache[dbPath] = prevDb; else delete require.cache[dbPath];
    if (prevGql) require.cache[gqlPath] = prevGql; else delete require.cache[gqlPath];
    if (prevSec) require.cache[secPath] = prevSec; else delete require.cache[secPath];
  }
});
