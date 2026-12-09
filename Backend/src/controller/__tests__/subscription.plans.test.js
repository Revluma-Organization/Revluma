// Plan registry, server-side USD pricing, trial management, and Shopify App
// Billing flow tests (initialize, sync/verify, plan-change, cancel).
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

process.env.FRONTEND_URL = process.env.FRONTEND_URL || 'https://revluma.test';

const calls = { graphql: [], transactions: [], txUpdates: [], subscription: null, stores: null, storeProfile: null, orgCreatedAt: null };
const prisma = {
  users: { findUnique: async () => ({ id: 'user-1', email: 'owner@example.test' }) },
  organizations: { findUnique: async () => ({ id: 'org-12345678', company_name: 'Test Store', created_at: calls.orgCreatedAt || new Date() }) },
  stores: {
    findFirst: async () => calls.stores,
  },
  store_profiles: {
    findUnique: async () => calls.storeProfile,
    upsert: async ({ create }) => create,
  },
  subscriptions: {
    findUnique: async () => (calls.subscription ? { ...calls.subscription } : null),
    upsert: async ({ create, update }) => {
      calls.subscription = { ...(calls.subscription || create), ...(calls.subscription ? update : {}) };
      return { ...calls.subscription };
    },
    update: async ({ data }) => {
      Object.assign(calls.subscription, data);
      return { ...calls.subscription };
    },
    updateMany: async ({ data }) => {
      if (calls.subscription) Object.assign(calls.subscription, data);
      return { count: calls.subscription ? 1 : 0 };
    },
  },
  payment_transactions: {
    create: async ({ data }) => {
      calls.transactions.push(data);
      return data;
    },
    findUnique: async ({ where }) => calls.transactions.find((t) => t.external_reference === where.external_reference) || null,
    updateMany: async ({ where, data }) => {
      calls.txUpdates.push({ where, data });
      for (const tx of calls.transactions) {
        if (!where.external_reference || tx.external_reference === where.external_reference) Object.assign(tx, data);
      }
      return { count: 1 };
    },
  },
  webhook_events: {
    create: async ({ data }) => ({ id: 'we-1', ...data }),
    update: async ({ data }) => data,
  },
};

let graphqlHandler = async (store, query, variables) => {
  calls.graphql.push({ store, query, variables });
  if (query.includes('appSubscriptionCreate')) {
    return {
      appSubscriptionCreate: {
        userErrors: [],
        confirmationUrl: 'https://test-shop.myshopify.com/admin/charges/999001/confirm_recurring',
        appSubscription: {
          id: 'gid://shopify/AppSubscription/999001',
          name: variables.name,
          status: 'PENDING',
          test: variables.test,
          trialDays: variables.trialDays,
          currentPeriodEnd: '2026-12-31T00:00:00Z',
        },
      },
    };
  }
  if (query.includes('currentAppInstallationBilling')) {
    return {
      currentAppInstallation: {
        activeSubscriptions: [
          {
            id: 'gid://shopify/AppSubscription/999001',
            name: 'Premium Yearly',
            status: 'ACTIVE',
            test: false,
            trialDays: 7,
            currentPeriodEnd: '2027-12-03T00:00:00Z',
            createdAt: '2026-12-03T00:00:00Z',
            lineItems: [
              {
                id: 'li-1',
                plan: {
                  pricingDetails: {
                    __typename: 'AppRecurringPricing',
                    interval: 'ANNUAL',
                    price: { amount: '276.00', currencyCode: 'USD' },
                  },
                },
              },
            ],
          },
        ],
      },
    };
  }
  return {};
};

const stubs = {
  '../configs/database': { prisma },
  '../utils/logger': { info() {}, warn() {}, error() {} },
  '../utils/organizationContext': { requireMembership: async () => ({ role: 'owner', organization_id: 'org-12345678' }) },
  './shopifyGraphql': { shopifyGraphql: (...args) => graphqlHandler(...args) },
};
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
  return originalLoad.call(this, request, parent, isMain);
};
for (const key of Object.keys(require.cache)) {
  if (key.includes('subscriptionController') || key.includes('shopifyBilling')) delete require.cache[key];
}
const controller = require(path.join(__dirname, '..', 'subscriptionController.js'));
Module._load = originalLoad;

function response() {
  return {
    statusCode: 0,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}
async function initialize(body) {
  const res = response();
  let error = null;
  await controller.initialize({ body, user: { id: 'user-1', tenantId: 'org-12345678' } }, res, (err) => { error = err; });
  if (error) throw error;
  return res;
}

(async () => {
  // Registry matches the pricing page (Starter $19/mo & $180/yr, Premium $29/mo & $276/yr).
  assert.deepEqual(Object.keys(controller.PLANS).sort(), ['premium', 'starter']);
  assert.equal(controller.resolveAmount('starter', 'monthly', 'USD'), 1900);
  assert.equal(controller.resolveAmount('starter', 'annual', 'USD'), 15 * 12 * 100);
  assert.equal(controller.resolveAmount('premium', 'monthly', 'USD'), 2900);
  assert.equal(controller.resolveAmount('premium', 'annual', 'USD'), 23 * 12 * 100);
  for (const plan of ['starter', 'premium']) {
    const monthly = controller.resolveAmount(plan, 'monthly', 'USD');
    const annual = controller.resolveAmount(plan, 'annual', 'USD');
    assert.equal(annual / 12, Math.floor((monthly / 100) * 0.8) * 100);
  }
  assert.throws(() => controller.resolveAmount('premium', 'monthly', 'NGN'), /Unsupported currency/);

  // Legacy identifiers map onto the current plans; unknown plans are rejected.
  assert.equal(controller.normalizePlan('growth'), 'starter');
  assert.equal(controller.normalizePlan('scale'), 'premium');
  assert.equal(controller.normalizePlan(' Premium '), 'premium');
  assert.equal(controller.normalizePlan('enterprise'), null);
  assert.equal(controller.normalizePlan('__proto__'), null);

  // Without a connected Shopify store, checkout surfaces SHOPIFY_STORE_REQUIRED (409).
  calls.stores = null;
  let res = await initialize({ plan: 'premium', billing_cycle: 'annual' });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'SHOPIFY_STORE_REQUIRED');

  // With a connected Shopify store, initialize runs appSubscriptionCreate and returns Shopify confirmation_url.
  calls.stores = { id: 'store-1', organization_id: 'org-12345678', platform: 'shopify', shop_domain: 'test-shop.myshopify.com', status: 'active', access_token: 'v2:enc' };
  calls.storeProfile = { plan_partner_development: true };
  res = await initialize({ plan: 'premium', billing_cycle: 'annual', currency: 'USD' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.confirmation_url, 'https://test-shop.myshopify.com/admin/charges/999001/confirm_recurring');
  assert.equal(res.body.data.charge_id, '999001');
  assert.equal(res.body.data.test, true);
  assert.equal(calls.graphql.at(-1).variables.lineItems[0].plan.appRecurringPricingDetails.price.amount, 276);
  assert.equal(calls.transactions.at(-1).provider, 'shopify');
  assert.equal(calls.transactions.at(-1).amount_cents, 27600);

  // Client-supplied amounts are ignored; server price wins.
  res = await initialize({ plan: 'starter', amount: 1, currency: 'USD' });
  assert.equal(res.statusCode, 200);
  assert.equal(calls.graphql.at(-1).variables.lineItems[0].plan.appRecurringPricingDetails.price.amount, 19);

  // Non-USD rejected cleanly.
  res = await initialize({ plan: 'starter', currency: 'NGN' });
  assert.equal(res.statusCode, 400);

  for (const plan of ['enterprise', 'free', '', null]) {
    res = await initialize({ plan });
    assert.equal(res.statusCode, 400);
  }

  // Trial start/switch/expiry rules unchanged.
  async function startTrial(body) {
    const r = response();
    let error = null;
    await controller.startTrial({ body, user: { id: 'user-1', tenantId: 'org-12345678' } }, r, (err) => { error = err; });
    if (error) throw error;
    return r;
  }
  calls.subscription = null;
  res = await startTrial({ plan: 'scale', billing_cycle: 'annual' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.status, 'in_trial');
  assert.equal(calls.subscription.plan, 'premium');
  assert.equal(calls.subscription.billing_provider, 'shopify');

  const trialEnds = calls.subscription.trial_ends_at;
  res = await startTrial({ plan: 'starter' });
  assert.equal(res.statusCode, 200);
  assert.equal(calls.subscription.plan, 'starter');
  assert.equal(calls.subscription.trial_ends_at, trialEnds);

  calls.subscription.trial_ends_at = new Date(Date.now() - 1000);
  res = await startTrial({ plan: 'starter' });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'TRIAL_USED');

  // Reconciled single 7-day trial window: an org created >7 days ago with no
  // subscription row cannot claim a second 7-day trial via /start-trial.
  calls.subscription = null;
  calls.orgCreatedAt = new Date(Date.now() - 9 * 24 * 60 * 60 * 1000);
  res = await startTrial({ plan: 'starter' });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'TRIAL_USED');
  calls.orgCreatedAt = new Date();
  calls.subscription = { status: 'trialing', plan: 'starter', billing_cycle: 'monthly', trial_ends_at: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000) };

  // Verify / sync activates subscription from live Shopify activeSubscriptions.
  const verifyRes = response();
  await controller.verify({ params: { reference: '999001' }, user: { id: 'user-1', tenantId: 'org-12345678' } }, verifyRes, (e) => { throw e; });
  assert.equal(verifyRes.statusCode, 200);
  assert.equal(verifyRes.body.data.status, 'active');
  assert.equal(verifyRes.body.data.plan, 'premium');
  assert.equal(verifyRes.body.data.billing_cycle, 'annual');
  assert.equal(calls.subscription.shopify_charge_id, '999001');
  assert.equal(calls.subscription.billing_provider, 'shopify');

  // Plan change returns a fresh Shopify confirmationUrl with APPLY_IMMEDIATELY.
  const changeRes = response();
  await controller.planChange({ body: { plan: 'starter', billing_cycle: 'monthly' }, user: { id: 'user-1', tenantId: 'org-12345678' } }, changeRes, (e) => { throw e; });
  assert.equal(changeRes.statusCode, 200);
  assert.equal(changeRes.body.data.requires_confirmation, true);
  assert.equal(calls.graphql.at(-1).variables.replacementBehavior, 'APPLY_IMMEDIATELY');

  console.log('subscription plans (Shopify App Billing): all assertions passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
