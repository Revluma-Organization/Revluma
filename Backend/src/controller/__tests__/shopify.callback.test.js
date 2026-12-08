const assert = require('assert');
const crypto = require('crypto');

process.env.SHOPIFY_API_KEY ||= 'test-shopify-client-id';
process.env.SHOPIFY_API_SECRET ||= 'test-shopify-client-secret';
process.env.SHOPIFY_REDIRECT_URI ||= 'https://api.example.test/api/v1/shopify/callback';
process.env.BACKEND_URL ||= 'https://api.example.test';
process.env.FRONTEND_URL ||= 'https://app.example.test';
process.env.SHOPIFY_API_VERSION ||= '2026-10';

const mockPrisma = {
  organization_members: { findMany: async () => [{ id: 'member-123', organization_id: 'org-123', role: 'owner', status: 'active' }] },
  organizations: { findFirst: async () => ({ id: 'org-123' }) },
  stores: {
    findFirst: async () => ({
      id: 'store-123',
      status: 'error',
      updated_at: new Date('2026-01-01T00:00:00Z'),
    }),
    update: async () => ({}),
    findMany: async () => [{
      id: 'store-123',
      platform: 'shopify',
      shop_domain: 'revluma-test-store.myshopify.com',
      status: 'active',
      integration_state: 'connected',
      access_token: 'encrypted-token',
      installed_at: new Date('2026-01-01T00:00:00Z'),
      last_synced_at: new Date('2026-01-02T00:00:00Z'),
      // Completion is recorded explicitly; a historical timestamp alone is
      // not proof that the required initial resources finished syncing.
      initial_sync_status: 'completed',
      sync_completed_at: new Date('2026-01-02T00:00:00Z'),
    }],
  },
  store_sync_domain_states: { findMany: async () => ['products', 'orders', 'abandoned_checkouts'].map(domain => ({
    store_id: 'store-123', domain, status: 'ok', pagination_complete: true,
    last_succeeded_at: new Date('2026-01-02T00:00:00Z'),
  })) },
  webhook_registrations: { findMany: async () => [] },
};

function mockModule(relativePath, exports) {
  const id = require.resolve(relativePath);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}

const syncFailure = new Error('webhook setup failed');
syncFailure.code = 'SHOPIFY_WEBHOOK_SETUP_FAILED';
let syncStarted = false;
// OAuth replay protection and OAuth sessions live in Postgres
// (coordination_leases). This in-memory model honours the primary key
// (P2002 on duplicates) and the expiry predicate used for takeover.
const leases = new Map();
let leaseStoreDown = false;
function leaseStoreGuard() {
  if (leaseStoreDown) {
    const error = new Error('database unavailable');
    error.code = 'P1001';
    throw error;
  }
}
mockPrisma.coordination_leases = {
  create: async ({ data }) => {
    leaseStoreGuard();
    if (leases.has(data.lease_key)) { const error = new Error('unique'); error.code = 'P2002'; throw error; }
    leases.set(data.lease_key, { ...data });
    return data;
  },
  updateMany: async ({ where, data }) => {
    leaseStoreGuard();
    const row = leases.get(where.lease_key);
    if (!row) return { count: 0 };
    if (where.expires_at?.lt && !(row.expires_at < where.expires_at.lt)) return { count: 0 };
    if (where.owner && row.owner !== where.owner) return { count: 0 };
    Object.assign(row, data);
    return { count: 1 };
  },
  deleteMany: async ({ where }) => {
    leaseStoreGuard();
    const row = leases.get(where.lease_key);
    if (!row || (where.owner && row.owner !== where.owner)) return { count: 0 };
    leases.delete(where.lease_key);
    return { count: 1 };
  },
};
mockPrisma.authorization_requests = {
  findMany: async () => [],
  updateMany: async () => ({ count: 0 }),
};
let failPersistence = false;
let tokenExchangeCalls = 0;
let deliveryStatus = 'failed';
mockModule('../../configs/database', { prisma: mockPrisma });
mockModule('../../services/mlService', { rfmSync: async () => ({ success: true }) });
mockModule('../../services/shopifyService', {
  exchangeAccessToken: async () => {
    tokenExchangeCalls += 1;
    return { accessToken: 'plain-test-token', grantedScopes: 'read_orders,read_customers' };
  },
  getOrganizationByUser: async () => ({ id: 'org-123' }),
  upsertStore: async ({ organizationId, shop }) => {
    if (failPersistence) {
      const error = new Error('database failure');
      error.code = 'P2021';
      throw error;
    }
    assert.strictEqual(organizationId, 'org-123');
    return { id: 'store-123', organization_id: organizationId, shop_domain: shop };
  },
  syncShopifyStore: () => {
    syncStarted = true;
    return Promise.reject(syncFailure);
  },
});
mockModule('../../services/shopifyAuthorization', {
  verifyShopifyAuthorization: async () => ({ verified: true, grantedScopes: ['read_orders', 'read_products', 'read_inventory', 'read_checkouts'], verifiedAt: new Date('2026-01-03T00:00:00Z') }),
});
mockModule('../../services/shopifyWebhookService', {
  REQUIRED_SUBSCRIPTIONS: require('../../services/shopifyWebhookTopics').REQUIRED_SUBSCRIPTIONS,
  reconcileShopifyWebhooks: async () => ({ required: 12, created: 0, failures: [] }),
});
mockModule('../../services/integrationLifecycleStore', {
  recordIntegrationEvent: async () => ({ accepted: true, state: 'connected', reasonCode: 'CONNECTED' }),
});
mockPrisma.webhook_deliveries = {
  create: async () => {
    const error = new Error('duplicate delivery');
    error.code = 'P2002';
    throw error;
  },
  updateMany: async ({ where }) => {
    if (where.status === 'failed' && deliveryStatus === 'failed') {
      deliveryStatus = 'received';
      return { count: 1 };
    }
    return { count: 0 };
  },
  findUnique: async () => ({ id: 'delivery-row', status: deliveryStatus, store_id: 'store-123', topic: 'orders/create' }),
};

const { generateState } = require('../../utils/shopify');
const shopifyController = require('../shopifyController');
const storeController = require('../storeController');
const { REQUIRED_SUBSCRIPTIONS } = require('../../services/shopifyWebhookService');

function callbackHmac(query) {
  const message = Object.keys(query)
    .sort()
    .map((key) => `${key}=${query[key]}`)
    .join('&');
  return crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET).update(message).digest('hex');
}

function rejection(response) {
  assert.ok(response.redirectUrl, 'a rejected callback returns the merchant to the Dashboard, never a raw JSON page');
  assert.strictEqual(response.payload, null);
  const url = new URL(response.redirectUrl);
  assert.strictEqual(url.pathname, '/dashboard/integrations');
  assert.strictEqual(url.searchParams.get('shopify'), 'error');
  assert.ok(url.searchParams.get('reference'), 'a support reference is always included');
  assert.strictEqual(url.searchParams.has('code'), false, 'the authorization code never reaches the Dashboard URL');
  assert.strictEqual(url.searchParams.has('hmac'), false);
  assert.strictEqual(url.searchParams.has('state'), false);
  return url.searchParams;
}

function callbackRequest(query, signedCookies = {}) {
  const response = { statusCode: null, payload: null, redirectUrl: null, clearedCookies: [] };
  const res = {
    clearCookie(name) {
      response.clearedCookies.push(name);
    },
    redirect(url) {
      response.redirectUrl = url;
      return this;
    },
    status(code) {
      response.statusCode = code;
      return this;
    },
    json(payload) {
      response.payload = payload;
      return response;
    },
  };
  return {
    response,
    invoke: () => shopifyController.shopifyCallback({
      query,
      cookies: {},
      signedCookies,
      headers: {},
    }, res),
  };
}

async function verifyCallbackSurvivesDeferredSetupFailure() {
  const state = generateState('merchant-123');
  const query = {
    code: 'test-authorization-code',
    shop: 'revluma-test-store.myshopify.com',
    state,
    timestamp: '1792240000',
  };
  query.hmac = callbackHmac(query);

  const callback = callbackRequest(query, { shopify_state: state, shopify_user: 'merchant-123', shopify_shop: 'revluma-test-store.myshopify.com' });
  await callback.invoke();

  assert.ok(syncStarted, 'initial setup should start after the token is persisted');
  assert.ok(callback.response.redirectUrl, 'the merchant should be redirected despite deferred webhook failure');
  assert.strictEqual(new URL(callback.response.redirectUrl).searchParams.get('shopify'), 'authorized');
  assert.strictEqual(new URL(callback.response.redirectUrl).searchParams.get('shop'), query.shop);
  assert.strictEqual(tokenExchangeCalls, 1);
}

async function verifyReplayedCallbackIsRejectedWithoutSecondExchange() {
  const state = generateState('merchant-123');
  const query = { code: 'replay-code', shop: 'revluma-test-store.myshopify.com', state, timestamp: '1792240001' };
  query.hmac = callbackHmac(query);
  const cookies = { shopify_state: state, shopify_user: 'merchant-123', shopify_shop: 'revluma-test-store.myshopify.com' };
  const before = tokenExchangeCalls;
  const first = callbackRequest(query, cookies);
  await first.invoke();
  assert.strictEqual(tokenExchangeCalls, before + 1);
  const replay = callbackRequest(query, cookies);
  await replay.invoke();
  assert.strictEqual(rejection(replay.response).get('reason'), 'already_processed', 'a replayed OAuth state must be rejected');
  assert.strictEqual(tokenExchangeCalls, before + 1, 'a replayed state must never reach token exchange');
  const digest = crypto.createHash('sha256').update(state).digest('hex');
  assert.ok(leases.has(`shopify:oauth:consumed:${digest}`), 'state consumption is a durable Postgres claim');
}

async function verifyReplayStoreOutageFailsClosed() {
  const state = generateState('merchant-123');
  const query = { code: 'outage-code', shop: 'revluma-test-store.myshopify.com', state, timestamp: '1792240002' };
  query.hmac = callbackHmac(query);
  const before = tokenExchangeCalls;
  leaseStoreDown = true;
  const callback = callbackRequest(query, { shopify_state: state, shopify_user: 'merchant-123', shopify_shop: 'revluma-test-store.myshopify.com' });
  try {
    await callback.invoke();
  } finally {
    leaseStoreDown = false;
  }
  assert.strictEqual(rejection(callback.response).get('reason'), 'verification_unavailable', 'an unanswerable replay store must fail closed');
  assert.strictEqual(tokenExchangeCalls, before, 'no code exchange while replay protection is unavailable');
}

async function verifyInvalidHmacAndStateAreRejected() {
  const state = generateState('merchant-123');
  const query = {
    code: 'test-authorization-code',
    shop: 'revluma-test-store.myshopify.com',
    state,
    timestamp: '1792240000',
  };
  query.hmac = callbackHmac(query);

  const invalidHmac = callbackRequest({ ...query, hmac: 'not-a-real-hmac' }, {
    shopify_state: state,
    shopify_user: 'merchant-123',
    shopify_shop: 'revluma-test-store.myshopify.com',
  });
  await invalidHmac.invoke();
  assert.strictEqual(rejection(invalidHmac.response).get('reason'), 'invalid_callback');
  assert.strictEqual(tokenExchangeCalls, 1, 'invalid HMAC must be rejected before token exchange');

  const invalidState = callbackRequest(query, {
    shopify_state: `${state}-tampered`,
    shopify_user: 'merchant-123',
    shopify_shop: 'revluma-test-store.myshopify.com',
  });
  await invalidState.invoke();
  assert.strictEqual(rejection(invalidState.response).get('reason'), 'session_replaced');
  assert.strictEqual(tokenExchangeCalls, 1, 'invalid OAuth state must be rejected before token exchange');

  // Cookies missing (expired after 30 minutes, another browser, or a reload
  // of the success page after they were cleared).
  const noCookies = callbackRequest(query, {});
  await noCookies.invoke();
  const expired = rejection(noCookies.response);
  assert.strictEqual(expired.get('reason'), 'session_expired');
  assert.strictEqual(expired.get('shop'), 'revluma-test-store.myshopify.com', 'the Dashboard can check whether this store is in fact connected');
  assert.strictEqual(tokenExchangeCalls, 1, 'a callback without its session cookies never reaches token exchange');

  const otherShop = callbackRequest(query, { shopify_state: state, shopify_user: 'merchant-123', shopify_shop: 'another-store.myshopify.com' });
  await otherShop.invoke();
  assert.strictEqual(rejection(otherShop.response).get('reason'), 'shop_mismatch');

  const otherUser = callbackRequest(query, { shopify_state: state, shopify_user: 'merchant-999', shopify_shop: 'revluma-test-store.myshopify.com' });
  await otherUser.invoke();
  assert.strictEqual(rejection(otherUser.response).get('reason'), 'session_expired');

  const missingParameters = callbackRequest({ shop: 'revluma-test-store.myshopify.com' }, {});
  await missingParameters.invoke();
  assert.strictEqual(rejection(missingParameters.response).get('reason'), 'invalid_callback');

  const badShop = callbackRequest({ ...query, shop: 'evil.example.com' }, {});
  await badShop.invoke();
  const badShopParams = rejection(badShop.response);
  assert.strictEqual(badShopParams.get('reason'), 'invalid_callback');
  assert.strictEqual(badShopParams.has('shop'), false, 'an invalid shop is never echoed');
  assert.strictEqual(tokenExchangeCalls, 1);
}

async function verifyPersistenceFailureReportsStageWithoutSecrets() {
  failPersistence = true;
  const state = generateState('merchant-123');
  const query = {
    code: 'test-authorization-code',
    shop: 'revluma-test-store.myshopify.com',
    state,
    timestamp: '1792240000',
  };
  query.hmac = callbackHmac(query);

  const callback = callbackRequest(query, { shopify_state: state, shopify_user: 'merchant-123', shopify_shop: 'revluma-test-store.myshopify.com' });
  await callback.invoke();
  failPersistence = false;

  const redirect = new URL(callback.response.redirectUrl);
  assert.strictEqual(redirect.searchParams.get('shopify'), 'error');
  assert.strictEqual(redirect.searchParams.get('stage'), 'store_persistence');
  assert.strictEqual(redirect.searchParams.get('reason'), 'connection_failed');
  assert.ok(redirect.searchParams.get('reference'));
  assert.strictEqual(redirect.searchParams.has('code'), false);
}

async function verifyAuthorizationDenialAndRetrySetup() {
  const denied = callbackRequest({ error: 'access_denied' }, {});
  await denied.invoke();
  assert.strictEqual(new URL(denied.response.redirectUrl).searchParams.get('shopify'), 'cancelled');
  assert.deepStrictEqual(denied.response.clearedCookies.sort(), ['oauth_user', 'shopify_launch_install', 'shopify_organization', 'shopify_reauth_store', 'shopify_reconnect_attempt', 'shopify_reconnect_store', 'shopify_shop', 'shopify_state', 'shopify_user']);

  let retryResponse;
  const res = {
    status(code) {
      return {
        json(payload) {
          retryResponse = { code, payload };
          return retryResponse;
        },
      };
    },
  };
  await shopifyController.retryShopifySetup({
    user: { id: 'merchant-123' },
    body: {},
  }, res, (error) => {
    throw error;
  });
  assert.strictEqual(retryResponse.code, 202);
  assert.strictEqual(retryResponse.payload.data.setup_status, 'in_progress');
}

async function verifyPersistedStoreIsReturnedWithoutCredentials() {
  // These fixture rows represent webhook registrations confirmed active in Shopify.
  mockPrisma.webhook_registrations.findMany = async () => REQUIRED_SUBSCRIPTIONS.map(([topic]) => ({
    store_id: 'store-123',
    topic,
    status: 'active',
    external_id: `gid://shopify/WebhookSubscription/${topic}`,
    last_verified_at: new Date('2026-01-03T00:00:00Z'),
  }));

  let response;
  const res = {
    status(code) {
      return {
        json(payload) {
          response = { code, payload };
          return response;
        },
      };
    },
  };

  await storeController.getStores({ user: { id: 'merchant-123' } }, res, (error) => {
    throw error;
  });

  assert.strictEqual(response.code, 200);
  const [store] = response.payload.data.stores;
  assert.strictEqual(store.shop_domain, 'revluma-test-store.myshopify.com');
  assert.strictEqual(store.connection_status, 'connected');
  assert.strictEqual(store.setup_status, 'complete');
  assert.strictEqual(store.sync_status, 'complete');
  assert.strictEqual(store.diagnostics.synchronization.required_resources_complete, true);
  assert.strictEqual(store.webhooks_registered, REQUIRED_SUBSCRIPTIONS.length);
  assert.strictEqual(Object.hasOwn(store, 'access_token'), false);
}

async function verifyTimestampAloneDoesNotClaimCompletedSetup() {
  const findStores = mockPrisma.stores.findMany;
  const findDomains = mockPrisma.store_sync_domain_states.findMany;
  try {
    mockPrisma.stores.findMany = async () => (await findStores()).map(store => ({
      ...store, initial_sync_status: null, sync_completed_at: null,
    }));
    mockPrisma.store_sync_domain_states.findMany = async () => [];
    let response;
    const res = { status(code) { return { json(payload) { response = { code, payload }; } }; } };
    await storeController.getStores({ user: { id: 'merchant-123' } }, res, (error) => { throw error; });
    assert.strictEqual(response.code, 200);
    const [store] = response.payload.data.stores;
    assert.ok(store.last_synced_at, 'the historical timestamp is deliberately present');
    assert.strictEqual(store.webhooks_registered, REQUIRED_SUBSCRIPTIONS.length);
    assert.strictEqual(store.sync_status, 'unknown');
    assert.strictEqual(store.setup_status, 'unknown');
    assert.strictEqual(store.diagnostics.synchronization.required_resources_complete, false);
    assert.strictEqual(Object.hasOwn(store, 'access_token'), false);
  } finally {
    mockPrisma.stores.findMany = findStores;
    mockPrisma.store_sync_domain_states.findMany = findDomains;
  }
}

async function verifyHistoricalFailuresDoNotOverrideActiveWebhooks() {
  mockPrisma.webhook_registrations.findMany = async () => [
    ...REQUIRED_SUBSCRIPTIONS.map(([topic]) => ({
      store_id: 'store-123',
      topic,
      status: 'active',
      external_id: `gid://shopify/WebhookSubscription/${topic}`,
    last_verified_at: new Date('2026-01-03T00:00:00Z'),
    })),
    ...REQUIRED_SUBSCRIPTIONS.map(([topic]) => ({
      store_id: 'store-123',
      topic,
      status: 'failed',
      external_id: `setup-failure:${topic}`,
      last_error: 'Historical registration failure',
    })),
    { store_id: 'store-123', topic: 'UNRELATED_TOPIC', status: 'active', external_id: 'extra-topic' },
  ];
  let response;
  const res = { status(code) { return { json(payload) { response = { code, payload }; } }; } };
  await storeController.getStores({ user: { id: 'merchant-123' } }, res, (error) => { throw error; });
  assert.strictEqual(response.code, 200);
  const [store] = response.payload.data.stores;
  assert.strictEqual(store.setup_status, 'complete');
  assert.strictEqual(store.webhooks_registered, REQUIRED_SUBSCRIPTIONS.length);
  assert.ok(store.webhook_details.every((item) => item.status === 'registered' && item.error === null));
}

async function verifyFailedWebhookDeliveryCanRetryOnce() {
  const { claimDelivery } = require('../../services/commerceWebhookService');
  const retry = await claimDelivery('shopify', 'delivery-123', 'store-123', 'orders/create');
  assert.strictEqual(retry.status, 'received');
  await assert.rejects(claimDelivery('shopify', 'delivery-123', 'store-123', 'orders/create'), { code: 'WEBHOOK_DELIVERY_PENDING' });
  deliveryStatus = 'processed';
  assert.strictEqual(await claimDelivery('shopify', 'delivery-123', 'store-123', 'orders/create'), null);
}


async function verifyConnectStartsReturnToTheirOwnHostAndCanBeRetried() {
  const storeId = '11111111-1111-4111-8111-111111111111';
  const shop = 'revluma-test-store.myshopify.com';
  const originalFindFirst = mockPrisma.stores.findFirst;
  const originalBackendUrl = process.env.BACKEND_URL;
  process.env.BACKEND_URL = 'https://revluma-backend-lqve.onrender.com';
  mockPrisma.stores.findFirst = async () => ({ id: storeId, organization_id: 'org-123', platform: 'shopify', shop_domain: shop, status: 'active' });
  const start = async ({ host = 'api.getrevluma.com', signedCookies = {}, query = { shop, mode: 'reconnect', store_id: storeId } } = {}) => {
    const result = { code: null, payload: null, cookies: {} };
    const res = {
      cookie(name, value, options) { result.cookies[name] = { value, options }; },
      status(code) { result.code = code; return { json(payload) { result.payload = payload; return result; } }; },
    };
    await shopifyController.installShopify({ query, signedCookies, headers: { host }, user: { id: 'merchant-123' } }, res, (error) => { throw error; });
    return result;
  };
  const callbackOf = (result) => new URL(result.payload.redirectUrl).searchParams.get('redirect_uri');
  try {
    // A connect started through api.getrevluma.com comes back there; one
    // started through the onrender.com name comes back there. Either way the
    // callback can read the state cookies set by the same host.
    const viaApi = await start({ query: { shop } });
    assert.strictEqual(viaApi.code, 200);
    assert.strictEqual(callbackOf(viaApi), 'https://api.getrevluma.com/api/v1/shopify/callback');
    assert.strictEqual(viaApi.cookies.shopify_state.options.maxAge, 30 * 60 * 1000, 'merchants have 30 minutes to sign in to Shopify and approve');
    const viaRender = await start({ host: 'revluma-backend-lqve.onrender.com', query: { shop } });
    assert.strictEqual(callbackOf(viaRender), 'https://revluma-backend-lqve.onrender.com/api/v1/shopify/callback');
    const viaUnknownHost = await start({ host: 'attacker.example', query: { shop } });
    assert.strictEqual(callbackOf(viaUnknownHost), process.env.SHOPIFY_REDIRECT_URI);

    // Reconnect, abandon (close the Shopify tab), click again in the same browser.
    const first = await start();
    assert.strictEqual(first.code, 200);
    const attempt = first.cookies.shopify_reconnect_attempt.value;
    assert.ok(attempt.startsWith(`${storeId}.`));
    const retry = await start({ signedCookies: { shopify_reconnect_attempt: attempt } });
    assert.strictEqual(retry.code, 200, 'retrying an abandoned reconnect must not be blocked');
    assert.notStrictEqual(retry.cookies.shopify_reconnect_attempt.value, attempt, 'the retry owns a fresh session');

    // A concurrent attempt from somewhere without that proof is still refused,
    // and a stale proof cannot release the newer session.
    const elsewhere = await start({ signedCookies: { shopify_reconnect_attempt: attempt } });
    assert.strictEqual(elsewhere.code, 409);
    const noProof = await start();
    assert.strictEqual(noProof.code, 409);
  } finally {
    mockPrisma.stores.findFirst = originalFindFirst;
    process.env.BACKEND_URL = originalBackendUrl;
    leases.delete(`shopify:oauth:session:${storeId}`);
  }
}

(async () => {
  await verifyCallbackSurvivesDeferredSetupFailure();
  await verifyInvalidHmacAndStateAreRejected();
  await verifyReplayedCallbackIsRejectedWithoutSecondExchange();
  await verifyReplayStoreOutageFailsClosed();
  await verifyPersistenceFailureReportsStageWithoutSecrets();
  await verifyAuthorizationDenialAndRetrySetup();
  await verifyPersistedStoreIsReturnedWithoutCredentials();
  await verifyHistoricalFailuresDoNotOverrideActiveWebhooks();
  await verifyTimestampAloneDoesNotClaimCompletedSetup();
  await verifyFailedWebhookDeliveryCanRetryOnce();
  await verifyConnectStartsReturnToTheirOwnHostAndCanBeRetried();
  console.log('shopify.callback.test.js: all assertions passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
