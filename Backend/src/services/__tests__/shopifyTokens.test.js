// Expiring offline access tokens: who asks for them, how they are stored,
// and how they are refreshed before (and once after) an Admin API call.
const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');

process.env.SHOPIFY_API_KEY = 'mainclientid0000000000000000000a';
process.env.SHOPIFY_API_SECRET = 'mainsecret000000000000000000000a';
const PILOT_SHOP = 'live-merchant.myshopify.com';
const PILOT = { shop: PILOT_SHOP, apiKey: 'pilotclientid000000000000000000b', apiSecret: 'pilotsecret00000000000000000000b' };
process.env.SHOPIFY_PILOT_APPS = JSON.stringify([PILOT]);
delete process.env.SHOPIFY_EXPIRING_OFFLINE_TOKENS;

const { encrypt, decrypt } = require('../../utils/encryption');
const tokens = require('../shopifyTokens');
const { shopifyGraphql } = require('../shopifyGraphql');

function fakePrisma(row) {
  const updates = [];
  return {
    updates,
    stores: {
      async findUnique() { return row ? { ...row } : null; },
      async update({ data }) { updates.push(data); if (row) Object.assign(row, data); return row; },
    },
  };
}

function expiringStore(overrides = {}) {
  return {
    id: 'store-1',
    shop_domain: PILOT_SHOP,
    access_token: encrypt('shpat_old'),
    access_token_expires_at: new Date(Date.now() - 1000),
    refresh_token: encrypt('shprt_old'),
    refresh_token_expires_at: new Date(Date.now() + 80 * 86400 * 1000),
    ...overrides,
  };
}

test('pilot apps always ask for expiring tokens; the main app only behind the flag', () => {
  assert.equal(tokens.usesExpiringTokens(PILOT_SHOP), true);
  assert.equal(tokens.usesExpiringTokens('dev-store.myshopify.com'), false);
  process.env.SHOPIFY_EXPIRING_OFFLINE_TOKENS = 'true';
  assert.equal(tokens.usesExpiringTokens('dev-store.myshopify.com'), true);
  delete process.env.SHOPIFY_EXPIRING_OFFLINE_TOKENS;
});

test('token columns: encrypted pair with expiry times; a permanent token clears them', () => {
  const now = new Date('2026-12-03T10:00:00Z');
  const expiring = tokens.tokenColumns({ accessToken: 'shpat_a', expiresIn: 3600, refreshToken: 'shprt_a', refreshTokenExpiresIn: 7776000 }, now);
  assert.equal(decrypt(expiring.access_token), 'shpat_a');
  assert.equal(decrypt(expiring.refresh_token), 'shprt_a');
  assert.ok(expiring.refresh_token.startsWith('v2:'));
  assert.equal(expiring.access_token_expires_at.toISOString(), '2026-12-03T11:00:00.000Z');
  assert.equal(expiring.refresh_token_expires_at.toISOString(), '2027-03-03T10:00:00.000Z');

  const permanent = tokens.tokenColumns({ accessToken: 'shpat_b' }, now);
  assert.equal(decrypt(permanent.access_token), 'shpat_b');
  assert.equal(permanent.refresh_token, null);
  assert.equal(permanent.access_token_expires_at, null);
  assert.equal(permanent.refresh_token_expires_at, null);
});

test('refresh: posts the pilot credentials, stores the rotated pair, reuses one refresh for concurrent calls', async () => {
  tokens.resetShopifyTokensForTests();
  const row = expiringStore();
  const prisma = fakePrisma(row);
  const calls = [];
  const http = {
    async post(url, body, config) {
      calls.push({ url, body: new URLSearchParams(body), config });
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { data: { access_token: 'shpat_new', expires_in: 3600, refresh_token: 'shprt_new', refresh_token_expires_in: 7776000, scope: 'read_orders' } };
    },
  };
  const store = expiringStore();
  const twin = expiringStore();
  const [a, b] = await Promise.all([
    tokens.freshAccessToken(store, { prisma, http }),
    tokens.freshAccessToken(twin, { prisma, http }),
  ]);
  assert.equal(a, 'shpat_new');
  assert.equal(b, 'shpat_new');
  assert.equal(calls.length, 1, 'one refresh for concurrent callers');
  assert.equal(calls[0].url, `https://${PILOT_SHOP}/admin/oauth/access_token`);
  assert.equal(calls[0].body.get('grant_type'), 'refresh_token');
  assert.equal(calls[0].body.get('client_id'), PILOT.apiKey);
  assert.equal(calls[0].body.get('client_secret'), PILOT.apiSecret);
  assert.equal(calls[0].body.get('refresh_token'), 'shprt_old');
  assert.equal(calls[0].config.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(prisma.updates.length, 1);
  assert.equal(decrypt(prisma.updates[0].refresh_token), 'shprt_new', 'rotated refresh token stored');
  assert.equal(decrypt(store.access_token), 'shpat_new', 'caller store updated in place');
  assert.equal(decrypt(twin.refresh_token), 'shprt_new');
});

test('refresh: a token still valid for more than five minutes is used as is', async () => {
  tokens.resetShopifyTokensForTests();
  const store = expiringStore({ access_token_expires_at: new Date(Date.now() + 30 * 60 * 1000) });
  const http = { async post() { throw new Error('must not refresh'); } };
  assert.equal(await tokens.freshAccessToken(store, { prisma: fakePrisma(null), http }), 'shpat_old');
  // A permanent token never refreshes.
  const permanent = { id: 'p', shop_domain: 'dev-store.myshopify.com', access_token: encrypt('shpat_perm') };
  assert.equal(await tokens.freshAccessToken(permanent, { prisma: fakePrisma(null), http }), 'shpat_perm');
});

test('refresh: reuses a pair another process already refreshed', async () => {
  tokens.resetShopifyTokensForTests();
  const row = expiringStore({ access_token: encrypt('shpat_elsewhere'), access_token_expires_at: new Date(Date.now() + 50 * 60 * 1000), refresh_token: encrypt('shprt_elsewhere') });
  const http = { async post() { throw new Error('must not refresh again'); } };
  const store = expiringStore();
  assert.equal(await tokens.freshAccessToken(store, { prisma: fakePrisma(row), http }), 'shpat_elsewhere');
});

test('refresh failures: 401 needs a reconnect, 5xx and timeouts are retryable', async () => {
  tokens.resetShopifyTokensForTests();
  const rejected = { async post() { throw Object.assign(new Error('401'), { response: { status: 401, data: { error: 'invalid_request' } } }); } };
  await assert.rejects(tokens.freshAccessToken(expiringStore(), { prisma: fakePrisma(null), http: rejected }), (error) => {
    assert.equal(error.code, 'SHOPIFY_REFRESH_TOKEN_INVALID');
    assert.equal(error.retryable, false);
    const { classifyShopifyError } = require('../integrationLifecycle');
    assert.equal(classifyShopifyError(error), 'AUTHORIZATION_REQUIRED');
    return true;
  });
  const down = { async post() { throw Object.assign(new Error('timeout'), { code: 'ECONNABORTED' }); } };
  await assert.rejects(tokens.freshAccessToken(expiringStore(), { prisma: fakePrisma(null), http: down }), (error) => {
    assert.equal(error.code, 'SHOPIFY_TOKEN_REFRESH_UNAVAILABLE');
    assert.equal(error.retryable, true);
    const { classifyShopifyError } = require('../integrationLifecycle');
    assert.equal(classifyShopifyError(error), 'PROVIDER_UNAVAILABLE');
    return true;
  });
});

test('Admin API calls: refresh before an expired token, and once after a 401', async (t) => {
  tokens.resetShopifyTokensForTests();
  const dbConfig = require('../../configs/database');
  const row = expiringStore();
  const originalStores = dbConfig.prisma.stores;
  dbConfig.prisma.stores = fakePrisma(row).stores;
  const originalPost = axios.post;
  t.after(() => { axios.post = originalPost; dbConfig.prisma.stores = originalStores; });

  const seen = [];
  let rejectNext = false;
  let refreshes = 0;
  axios.post = async (url, body, config) => {
    if (url.endsWith('/admin/oauth/access_token')) {
      const n = ++refreshes;
      seen.push({ type: 'refresh' });
      return { data: { access_token: `shpat_r${n}`, expires_in: 3600, refresh_token: `shprt_r${n}`, refresh_token_expires_in: 7776000 } };
    }
    seen.push({ type: 'graphql', token: config.headers['X-Shopify-Access-Token'] });
    if (rejectNext) { rejectNext = false; throw Object.assign(new Error('401'), { response: { status: 401, data: {} } }); }
    return { status: 200, data: { data: { shop: { name: 'Live' } } } };
  };

  const store = expiringStore();
  const data = await shopifyGraphql(store, '{ shop { name } }');
  assert.deepEqual(data, { shop: { name: 'Live' } });
  assert.deepEqual(seen.map((item) => item.type), ['refresh', 'graphql']);
  assert.equal(seen[1].token, 'shpat_r1', 'the refreshed token is used');

  // Token revoked early (401): refresh once and retry straight away.
  seen.length = 0;
  rejectNext = true;
  const again = await shopifyGraphql(store, '{ shop { name } }');
  assert.deepEqual(again, { shop: { name: 'Live' } });
  assert.deepEqual(seen.map((item) => item.type), ['graphql', 'refresh', 'graphql']);
  assert.equal(seen[2].token, 'shpat_r2');
});

test('Admin API calls: a permanent token behaves exactly as before', async (t) => {
  tokens.resetShopifyTokensForTests();
  const originalPost = axios.post;
  t.after(() => { axios.post = originalPost; });
  const tokensSeen = [];
  axios.post = async (url, body, config) => {
    assert.ok(!url.endsWith('/admin/oauth/access_token'), 'no refresh for permanent tokens');
    tokensSeen.push(config.headers['X-Shopify-Access-Token']);
    return { status: 200, data: { data: { ok: true } } };
  };
  await shopifyGraphql({ id: 'p', shop_domain: 'dev-store.myshopify.com', access_token: encrypt('shpat_perm') }, '{ ok }');
  assert.deepEqual(tokensSeen, ['shpat_perm']);
});
