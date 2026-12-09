'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.SHOPIFY_API_SECRET = process.env.SHOPIFY_API_SECRET || 'test-shopify-secret';
process.env.SHOPIFY_API_KEY = process.env.SHOPIFY_API_KEY || 'test-shopify-key';
process.env.FRONTEND_URL = process.env.FRONTEND_URL || 'https://app.example.test';

const {
  managedPricingUrl,
  inferPlanAndCycle,
  remainingTrialDays,
  shouldUseTestCharge,
  createAppSubscription,
  syncStoreSubscription,
  cancelAppSubscription,
  handleAppSubscriptionWebhook,
  ensureBillingWebhookSubscription,
} = require('../shopifyBilling');

function createFakeDb() {
  const state = {
    stores: [
      {
        id: 'store-1',
        organization_id: 'org-1',
        platform: 'shopify',
        shop_domain: 'acme-test.myshopify.com',
        status: 'active',
        access_token: 'encrypted-token',
      },
    ],
    store_profiles: [{ store_id: 'store-1', plan_partner_development: true }],
    organizations: [{ id: 'org-1', created_at: new Date('2026-12-01T00:00:00Z') }],
    subscriptions: null,
    payment_transactions: [],
    webhook_events: [],
  };

  return {
    state,
    stores: {
      findFirst: async ({ where }) => state.stores.find((s) => s.organization_id === where.organization_id) || null,
    },
    store_profiles: {
      findUnique: async ({ where }) => state.store_profiles.find((p) => p.store_id === where.store_id) || null,
      upsert: async ({ where, create, update }) => {
        const idx = state.store_profiles.findIndex((p) => p.store_id === where.store_id);
        if (idx >= 0) Object.assign(state.store_profiles[idx], update);
        else state.store_profiles.push({ ...create });
        return state.store_profiles.find((p) => p.store_id === where.store_id);
      },
    },
    organizations: {
      findUnique: async ({ where }) => state.organizations.find((o) => o.id === where.id) || null,
    },
    subscriptions: {
      findUnique: async ({ where }) => (state.subscriptions?.organization_id === where.organization_id ? { ...state.subscriptions } : null),
      upsert: async ({ create, update }) => {
        state.subscriptions = { ...(state.subscriptions || create), ...(state.subscriptions ? update : {}) };
        return { ...state.subscriptions };
      },
      updateMany: async ({ data }) => {
        if (!state.subscriptions) return { count: 0 };
        Object.assign(state.subscriptions, data);
        return { count: 1 };
      },
    },
    payment_transactions: {
      findUnique: async ({ where }) => state.payment_transactions.find((t) => t.external_reference === where.external_reference) || null,
      create: async ({ data }) => {
        if (state.payment_transactions.some((t) => t.external_reference === data.external_reference)) {
          throw Object.assign(new Error('dup'), { code: 'P2002' });
        }
        state.payment_transactions.push({ ...data });
        return data;
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const tx of state.payment_transactions) {
          if (where.external_reference && tx.external_reference !== where.external_reference) continue;
          if (where.status && tx.status !== where.status) continue;
          Object.assign(tx, data);
          count += 1;
        }
        return { count };
      },
    },
    webhook_events: {
      create: async ({ data }) => {
        if (state.webhook_events.some((e) => e.provider === data.provider && e.dedupe_key === data.dedupe_key)) {
          throw Object.assign(new Error('dup'), { code: 'P2002' });
        }
        const row = { id: `we-${state.webhook_events.length + 1}`, ...data };
        state.webhook_events.push(row);
        return row;
      },
      findUnique: async ({ where }) =>
        state.webhook_events.find(
          (e) => e.provider === where.provider_dedupe_key.provider && e.dedupe_key === where.provider_dedupe_key.dedupe_key,
        ) || null,
      update: async ({ where, data }) => {
        const row = state.webhook_events.find((e) => e.id === where.id);
        if (row) Object.assign(row, data);
        return row;
      },
    },
  };
}

test('managedPricingUrl formats the hosted Shopify pricing page URL', () => {
  assert.equal(
    managedPricingUrl('Acme-Shop.myshopify.com', { SHOPIFY_APP_HANDLE: 'revluma' }),
    'https://admin.shopify.com/store/acme-shop/charges/revluma/pricing_plans',
  );
  assert.equal(managedPricingUrl('acme.myshopify.com', {}), null);
});

test('inferPlanAndCycle maps Shopify recurring subscription payloads accurately', () => {
  assert.deepEqual(
    inferPlanAndCycle({ name: 'Starter Monthly', lineItems: [{ plan: { pricingDetails: { interval: 'EVERY_30_DAYS', price: { amount: '19.00' } } } }] }),
    { plan: 'starter', billingCycle: 'monthly', amountCents: 1900 },
  );
  assert.deepEqual(
    inferPlanAndCycle({ name: 'Premium Yearly', lineItems: [{ plan: { pricingDetails: { interval: 'ANNUAL', price: { amount: '276.00' } } } }] }),
    { plan: 'premium', billingCycle: 'annual', amountCents: 27600 },
  );
});

test('shouldUseTestCharge sets test=true on partner development stores even in production', () => {
  assert.equal(shouldUseTestCharge({ storeProfile: { plan_partner_development: true }, env: { NODE_ENV: 'production' } }), true);
  assert.equal(shouldUseTestCharge({ storeProfile: { plan_partner_development: false }, env: { NODE_ENV: 'production' } }), false);
  assert.equal(shouldUseTestCharge({ storeProfile: { plan_partner_development: false }, env: { NODE_ENV: 'production', SHOPIFY_BILLING_TEST: 'true' } }), true);
});

test('remainingTrialDays caps between 0 and 7 days from workspace creation', () => {
  const now = new Date('2026-12-03T00:00:00Z');
  assert.equal(remainingTrialDays(null, { created_at: new Date('2026-12-01T00:00:00Z') }, now), 5);
  assert.equal(remainingTrialDays(null, { created_at: new Date('2026-11-01T00:00:00Z') }, now), 0);
});

test('createAppSubscription creates Shopify charge and pending transaction row', async () => {
  const db = createFakeDb();
  const res = await createAppSubscription(db, {
    organizationId: 'org-1',
    plan: 'starter',
    billingCycle: 'monthly',
    now: new Date('2026-12-03T00:00:00Z'),
    graphql: async (_store, _q, vars) => {
      assert.equal(vars.test, true);
      assert.equal(vars.trialDays, 5);
      assert.equal(vars.lineItems[0].plan.appRecurringPricingDetails.price.amount, 19);
      return {
        appSubscriptionCreate: {
          userErrors: [],
          confirmationUrl: 'https://acme-test.myshopify.com/admin/charges/777/confirm',
          appSubscription: {
            id: 'gid://shopify/AppSubscription/777',
            name: vars.name,
            status: 'PENDING',
            test: true,
            currentPeriodEnd: '2026-12-10T00:00:00Z',
          },
        },
      };
    },
  });

  assert.equal(res.mode, 'api');
  assert.equal(res.charge_id, '777');
  assert.equal(res.trial_days, 5);
  assert.equal(db.state.payment_transactions.length, 1);
  assert.equal(db.state.payment_transactions[0].status, 'pending');
  assert.equal(db.state.payment_transactions[0].amount_cents, 1900);
});

test('syncStoreSubscription + app_subscriptions/update webhook + cancelAppSubscription stay consistent', async () => {
  const db = createFakeDb();
  const synced = await syncStoreSubscription(db, {
    organizationId: 'org-1',
    chargeId: '888',
    graphql: async () => ({
      currentAppInstallation: {
        activeSubscriptions: [
          {
            id: 'gid://shopify/AppSubscription/888',
            name: 'Premium Monthly',
            status: 'ACTIVE',
            test: false,
            createdAt: '2026-12-03T00:00:00Z',
            currentPeriodEnd: '2027-01-03T00:00:00Z',
            lineItems: [{ plan: { pricingDetails: { interval: 'EVERY_30_DAYS', price: { amount: '29.00', currencyCode: 'USD' } } } }],
          },
        ],
      },
    }),
  });
  assert.equal(synced.active, true);
  assert.equal(synced.plan, 'premium');
  assert.equal(db.state.subscriptions.status, 'active');
  assert.equal(db.state.payment_transactions[0].status, 'success');

  // Webhook freeze puts workspace into past_due
  const frozen = await handleAppSubscriptionWebhook(db, {
    store: db.state.stores[0],
    payload: {
      app_subscription: {
        admin_graphql_api_id: 'gid://shopify/AppSubscription/888',
        name: 'Premium Monthly',
        status: 'FROZEN',
        updated_at: '2026-12-04T00:00:00Z',
      },
    },
  });
  assert.equal(frozen.status, 'past_due');
  assert.equal(db.state.subscriptions.status, 'past_due');

  // Duplicate webhook with identical key is skipped idempotently
  const dup = await handleAppSubscriptionWebhook(db, {
    store: db.state.stores[0],
    payload: {
      app_subscription: {
        admin_graphql_api_id: 'gid://shopify/AppSubscription/888',
        name: 'Premium Monthly',
        status: 'FROZEN',
        updated_at: '2026-12-04T00:00:00Z',
      },
    },
  });
  assert.equal(dup.action, 'shopify_subscription_duplicate_ignored');

  // Cancel issues GraphQL appSubscriptionCancel
  let cancelledId = null;
  const cancelRes = await cancelAppSubscription(db, {
    organizationId: 'org-1',
    graphql: async (_store, _q, vars) => {
      cancelledId = vars.id;
      return { appSubscriptionCancel: { userErrors: [], appSubscription: { id: vars.id, status: 'CANCELLED' } } };
    },
  });
  assert.equal(cancelledId, 'gid://shopify/AppSubscription/888');
  assert.equal(cancelRes.shopify_cancelled, true);
  assert.equal(db.state.subscriptions.status, 'cancelled');
});

test('compliance and billing webhooks return 200 on valid HMAC with unknown store, 401 on bad HMAC, and 404 on normal missing-store topics', async () => {
  const dbPath = require.resolve('../../configs/database');
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: { prisma: { stores: { findMany: async () => [] } } },
  };
  for (const key of Object.keys(require.cache)) {
    if (key.includes('commerceWebhook')) delete require.cache[key];
  }
  const { receive } = require('../../controller/commerceWebhookController');

  async function callWebhook(topic, sigOverride = null) {
    const raw = Buffer.from(JSON.stringify({ shop_id: 1, shop_domain: 'unknown.myshopify.com' }));
    const signature = sigOverride ?? crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET).update(raw).digest('base64');
    let statusCode = null;
    let body = null;
    await receive(
      {
        params: { provider: 'shopify', topic },
        body: raw,
        headers: {
          'x-shopify-shop-domain': 'unknown.myshopify.com',
          'x-shopify-hmac-sha256': signature,
        },
      },
      {
        status(code) { statusCode = code; return this; },
        json(payload) { body = payload; return this; },
      },
      (err) => { throw err; },
    );
    return { statusCode, body };
  }

  for (const topic of ['customers/data_request', 'customers/redact', 'shop/redact', 'app/uninstalled', 'app_subscriptions/update']) {
    const ok = await callWebhook(topic);
    assert.equal(ok.statusCode, 200, `${topic} must acknowledge 200 on valid HMAC when shop is absent`);
    assert.equal(ok.body.store_found, false);

    const bad = await callWebhook(topic, 'tampered-hmac');
    assert.equal(bad.statusCode, 401, `${topic} must reject invalid HMAC with 401`);
  }

  const normalMissing = await callWebhook('orders/create');
  assert.equal(normalMissing.statusCode, 404, 'commerce data topics still return 404 when store does not exist');
});

test('ensureBillingWebhookSubscription registers APP_SUBSCRIPTIONS_UPDATE via GraphQL when absent and skips when present', async () => {
  const store = { id: 'store-1', access_token: 'shpat_encrypted' };
  const calls = [];
  const created = await ensureBillingWebhookSubscription(store, {
    env: { BACKEND_URL: 'https://api.example.test' },
    graphql: async (_s, query, vars) => {
      calls.push({ query, vars });
      if (query.includes('webhookSubscriptions')) {
        return { webhookSubscriptions: { nodes: [] } };
      }
      return {
        webhookSubscriptionCreate: {
          webhookSubscription: { id: 'gid://shopify/WebhookSubscription/99', topic: vars.topic, uri: vars.subscription.uri },
          userErrors: [],
        },
      };
    },
  });
  assert.equal(created.ok, true);
  assert.equal(created.alreadyRegistered, false);
  assert.equal(created.uri, 'https://api.example.test/api/v1/webhooks/shopify/app_subscriptions/update');
  assert.equal(calls.length, 2);

  const existingCalls = [];
  const existing = await ensureBillingWebhookSubscription(store, {
    env: { BACKEND_URL: 'https://api.example.test' },
    graphql: async (_s, query) => {
      existingCalls.push(query);
      return {
        webhookSubscriptions: {
          nodes: [{ id: 'gid://shopify/WebhookSubscription/99', topic: 'APP_SUBSCRIPTIONS_UPDATE', uri: 'https://api.example.test/api/v1/webhooks/shopify/app_subscriptions/update' }],
        },
      };
    },
  });
  assert.equal(existing.ok, true);
  assert.equal(existing.alreadyRegistered, true);
  assert.equal(existingCalls.length, 1);

  const migratedCalls = [];
  const migrated = await ensureBillingWebhookSubscription(store, {
    env: { BACKEND_URL: 'https://api.example.test' },
    graphql: async (_s, query, vars) => {
      migratedCalls.push({ query, vars });
      if (query.includes('webhookSubscriptions')) {
        return {
          webhookSubscriptions: {
            nodes: [{ id: 'gid://shopify/WebhookSubscription/99', topic: 'APP_SUBSCRIPTIONS_UPDATE', uri: 'https://revluma-backend-vrsd.onrender.com/api/v1/webhooks/shopify/app_subscriptions/update' }],
          },
        };
      }
      return {
        webhookSubscriptionUpdate: {
          webhookSubscription: { id: vars.id, topic: 'APP_SUBSCRIPTIONS_UPDATE', uri: vars.subscription.uri },
          userErrors: [],
        },
      };
    },
  });
  assert.equal(migrated.ok, true);
  assert.equal(migrated.alreadyRegistered, false);
  assert.equal(migrated.migrated, true);
  assert.equal(migrated.uri, 'https://api.example.test/api/v1/webhooks/shopify/app_subscriptions/update');
  assert.equal(migratedCalls.length, 2);
});

test('commerceWebhookRoute POST /:provider falls back to x-shopify-topic header when topic is omitted from path', async () => {
  const dbPath = require.resolve('../../configs/database');
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: { prisma: { stores: { findMany: async () => [] } } },
  };
  for (const key of Object.keys(require.cache)) {
    if (key.includes('commerceWebhook')) delete require.cache[key];
  }
  const webhookRouter = require('../../route/commerceWebhookRoute');

  const raw = Buffer.from(JSON.stringify({ shop_id: 1, shop_domain: 'unknown.myshopify.com' }));
  const sig = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET).update(raw).digest('base64');

  let statusCode = null;
  let body = null;
  await new Promise((resolve, reject) => {
    const req = {
      method: 'POST',
      url: '/shopify',
      originalUrl: '/api/v1/webhooks/shopify',
      body: raw,
      params: {},
      headers: {
        'x-shopify-topic': 'app_subscriptions/update',
        'x-shopify-shop-domain': 'unknown.myshopify.com',
        'x-shopify-hmac-sha256': sig,
      },
    };
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { body = payload; resolve(); return this; },
    };
    webhookRouter.handle(req, res, (err) => (err ? reject(err) : resolve()));
  });

  assert.equal(statusCode, 200);
  assert.equal(body.success, true);
  assert.equal(body.acknowledged, true);
  assert.equal(body.topic, 'app_subscriptions/update');
});
