'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Module = require('node:module');
const path = require('node:path');

const SECRET = 'sk_test_inline_suite_secret';
const PUBLIC = 'pk_test_inline_suite_public';
process.env.PAYSTACK_SECRET_KEY = SECRET;
process.env.PAYSTACK_PUBLIC_KEY = PUBLIC;
process.env.FRONTEND_URL = 'https://app.revluma.test';
process.env.SHOPIFY_TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

const ORG = 'org_inline_11111111';
const USER = 'user_inline_1';

function createHarness() {
  const state = {
    subs: [
      {
        id: 'sub_1',
        organization_id: ORG,
        plan: 'starter',
        billing_cycle: 'monthly',
        status: 'active',
        paystack_customer_id: 'CUS_old',
        paystack_subscription_code: 'SUB_old',
        paystack_email_token: 'tok_old',
        paystack_plan_code: 'PLN_starter_m',
        paystack_authorization: null,
        next_payment_at: new Date('2027-02-01T00:00:00Z'),
        current_period_start: new Date('2027-01-01T00:00:00Z'),
        current_period_end: new Date('2027-02-01T00:00:00Z'),
        credit_minor: 0,
      },
    ],
    txs: [],
    alerts: [],
    logs: [],
    paystackCalls: [],
  };

  let nextPaystackVerify = null;
  let nextInitError = null;
  let nextRefundOk = true;
  let nextDisableOk = true;

  const prisma = {
    organizations: {
      findUnique: async ({ where }) =>
        where.id === ORG ? { id: ORG, country: 'US', created_at: new Date('2026-01-01T00:00:00Z') } : null,
    },
    organization_members: {
      findMany: async () => [{ id: 'mem_1', organization_id: ORG, role: 'owner', status: 'active' }],
    },
    users: {
      findUnique: async ({ where }) =>
        where.id === USER ? { id: USER, email: 'owner@revluma.test' } : null,
    },
    paystack_plans: {
      findUnique: async () => ({ plan_code: 'PLN_starter_m', active: true }),
      create: async ({ data }) => data,
      upsert: async ({ create }) => create,
    },
    subscriptions: {
      findUnique: async ({ where, select }) => {
        const row = state.subs.find((s) => s.organization_id === where.organization_id) || null;
        if (!row) return null;
        if (!select) return { ...row };
        const out = {};
        for (const k of Object.keys(select)) if (select[k]) out[k] = row[k];
        return out;
      },
      findFirst: async ({ where }) =>
        state.subs.find((s) =>
          (!where?.paystack_subscription_code || s.paystack_subscription_code === where.paystack_subscription_code) &&
          (!where?.organization_id || s.organization_id === where.organization_id)
        ) || null,
      findMany: async () => [],
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const s of state.subs) {
          if (where.organization_id && s.organization_id !== where.organization_id) continue;
          if (where.status?.in && !where.status.in.includes(s.status)) continue;
          Object.assign(s, data);
          count += 1;
        }
        return { count };
      },
      upsert: async ({ where, create, update }) => {
        const idx = state.subs.findIndex((s) => s.organization_id === where.organization_id);
        if (idx >= 0) {
          state.subs[idx] = { ...state.subs[idx], ...update };
          return state.subs[idx];
        }
        const row = { id: `sub_${state.subs.length + 1}`, ...create };
        state.subs.push(row);
        return row;
      },
    },
    payment_transactions: {
      create: async ({ data }) => {
        const row = { id: `tx_${state.txs.length + 1}`, created_at: new Date(), ...data };
        state.txs.push(row);
        return row;
      },
      findUnique: async ({ where }) => {
        return state.txs.find((t) =>
          (where.paystack_reference && t.paystack_reference === where.paystack_reference) ||
          (where.id && t.id === where.id)
        ) || null;
      },
      findFirst: async ({ where }) =>
        state.txs.find((t) =>
          (!where?.paystack_reference || t.paystack_reference === where.paystack_reference) &&
          (!where?.id || t.id === where.id)
        ) || null,
      findMany: async ({ where }) =>
        state.txs
          .filter((t) => {
            if (where?.organization_id && t.organization_id !== where.organization_id) return false;
            if (typeof where?.status === 'string' && t.status !== where.status) return false;
            if (where?.status?.in && !where.status.in.includes(t.status)) return false;
            return true;
          })
          .slice()
          .sort((a, b) => b.created_at - a.created_at),
      count: async () => 0,
      update: async ({ where, data }) => {
        const row = state.txs.find((t) => t.id === where.id);
        if (row) Object.assign(row, data);
        return row;
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const t of state.txs) {
          if (where.paystack_reference && t.paystack_reference !== where.paystack_reference) continue;
          if (where.id && t.id !== where.id) continue;
          if (where.status && typeof where.status === 'string' && t.status !== where.status) continue;
          if (where.status?.not && t.status === where.status.not) continue;
          if (where.status?.notIn && where.status.notIn.includes(t.status)) continue;
          Object.assign(t, data);
          count += 1;
        }
        return { count };
      },
    },
    webhook_events: {
      create: async ({ data }) => ({ id: 'we_1', status: 'pending', attempts: 1, ...data }),
      findUnique: async () => null,
      update: async () => ({}),
    },
    organizations_billing: {},
  };

  const axiosMock = async (configOrUrl, maybeData) => {
    const cfg = typeof configOrUrl === 'string' ? { url: configOrUrl, data: maybeData } : configOrUrl;
    const method = String(cfg.method || 'get').toUpperCase();
    const url = cfg.url || '';
    const data = cfg.data;
    state.paystackCalls.push({ method, url, data, headers: cfg.headers });
    if (url.endsWith('/transaction/initialize')) {
      if (nextInitError) throw nextInitError;
      return {
        data: {
          status: true,
          data: {
            authorization_url: `https://checkout.paystack.com/${data.reference}`,
            access_code: `acc_${data.reference}`,
            reference: data.reference,
          },
        },
      };
    }
    if (url.endsWith('/subscription')) {
      return {
        data: {
          status: true,
          data: { subscription_code: 'SUB_new_card', email_token: 'tok_new_card' },
        },
      };
    }
    if (url.endsWith('/subscription/disable')) {
      if (!nextDisableOk) throw new Error('disable failed');
      return { data: { status: true, data: {} } };
    }
    if (url.endsWith('/refund')) {
      if (!nextRefundOk) throw new Error('refund failed');
      return { data: { status: true, data: { amount: 200 } } };
    }
    if (url.endsWith('/plan')) {
      return { data: { status: true, data: { plan_code: 'PLN_starter_m' } } };
    }
    if (url.includes('/transaction/verify/')) {
      return { data: { status: true, data: nextPaystackVerify } };
    }
    return { data: { status: true, data: {} } };
  };
  axiosMock.post = (url, data) => axiosMock({ method: 'post', url, data });
  axiosMock.get = (url) => axiosMock({ method: 'get', url });

  const originalLoad = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (request === '../configs/database' || request === '../../configs/database') return { prisma };
    if (request === 'axios') return axiosMock;
    if (request.endsWith('logger')) {
      return {
        info: (evt, meta) => state.logs.push({ level: 'info', evt, meta }),
        warn: (evt, meta) => state.logs.push({ level: 'warn', evt, meta }),
        error: (evt, meta) => state.logs.push({ level: 'error', evt, meta }),
      };
    }
    if (request.endsWith('engineeringAlert')) {
      return {
        raiseAlert: (alert, payload) => state.alerts.push({ alert, ...payload }),
      };
    }
    if (request.endsWith('checkoutGuards')) {
      return { guardCheckout: async () => ({ ok: true }) };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  // Clear cached billing modules so every harness loads with clean mocks
  for (const mod of Object.keys(require.cache)) {
    if (
      mod.includes('subscriptionController') ||
      mod.includes('billingController') ||
      mod.includes('billingReversals') ||
      mod.includes('reconciliation') ||
      mod.includes('paystackSubscriptions') ||
      mod.includes('billingLifecycle')
    ) {
      delete require.cache[mod];
    }
  }

  const subCtrl = require(path.join(__dirname, '..', 'subscriptionController.js'));
  const billingCtrl = require(path.join(__dirname, '..', 'billingController.js'));
  const reversals = require(path.join(__dirname, '..', '..', 'services', 'billingReversals.js'));
  const reconciliation = require(path.join(__dirname, '..', '..', 'services', 'reconciliation.js'));
  const paystackSvc = require(path.join(__dirname, '..', '..', 'services', 'paystackSubscriptions.js'));
  Module._load = originalLoad;

  function mockRes() {
    return {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
      send(payload) { this.body = payload; return this; },
    };
  }

  return {
    state,
    prisma,
    subCtrl,
    billingCtrl,
    reversals,
    reconciliation,
    paystackSvc,
    mockRes,
    setVerify(data) { nextPaystackVerify = data; },
    setInitError(err) { nextInitError = err; },
    setDisableOk(v) { nextDisableOk = v; },
    setRefundOk(v) { nextRefundOk = v; },
  };
}

test('paystackPublicKey ignores missing or misconfigured secret keys', () => {
  const { paystackSvc } = createHarness();
  assert.equal(paystackSvc.paystackPublicKey({ PAYSTACK_PUBLIC_KEY: 'pk_live_123' }), 'pk_live_123');
  assert.equal(paystackSvc.paystackPublicKey({ PAYSTACK_PUBLIC_KEY: 'sk_live_accident' }), null);
  assert.equal(paystackSvc.paystackPublicKey({}), null);
});

test('initialize returns access_code + public_key, keeps all channels, and charges computed amount', async () => {
  const h = createHarness();
  h.state.subs[0].status = 'trialing';
  h.state.subs[0].paystack_subscription_code = null;

  const req = {
    user: { id: USER, tenantId: ORG },
    body: { plan: 'premium', billing_cycle: 'monthly' },
  };
  const res = h.mockRes();
  await h.subCtrl.initialize(req, res, (e) => { throw e; });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.public_key, PUBLIC);
  assert.ok(res.body.data.access_code.startsWith('acc_rev_'));
  assert.ok(res.body.data.authorization_url.includes('https://checkout.paystack.com/'));
  assert.equal(res.body.data.amount, undefined);

  const initCall = h.state.paystackCalls.find((c) => c.url.endsWith('/transaction/initialize'));
  assert.equal(initCall.data.amount, 2900);
  assert.equal(initCall.data.plan, undefined, 'must not override amount with plan at initialize');
  assert.equal(initCall.data.channels, undefined, 'must allow all Paystack channels');
});

test('verify keeps pending bank transfer pending (202) and settles when Paystack confirms success', async () => {
  const h = createHarness();
  h.state.subs[0].status = 'trialing';
  h.state.subs[0].paystack_subscription_code = null;

  h.state.txs.push({
    id: 'tx_bt_1',
    organization_id: ORG,
    paystack_reference: 'rev_bt_1',
    paystack_event: 'initialize',
    plan: 'starter',
    amount_kobo: 1900,
    currency: 'USD',
    status: 'pending',
    metadata: { billing_cycle: 'monthly' },
    created_at: new Date(),
  });

  // First check: Paystack reports bank transfer still ongoing
  h.setVerify({ status: 'pending', amount: 1900, currency: 'USD', reference: 'rev_bt_1' });
  let res = h.mockRes();
  await h.subCtrl.verify({ user: { id: USER, tenantId: ORG }, params: { reference: 'rev_bt_1' } }, res, (e) => { throw e; });
  assert.equal(res.statusCode, 202);
  assert.equal(res.body.pending, true);
  assert.equal(h.state.txs[0].status, 'pending', 'pending bank transfer must NOT be marked failed');

  // Second check: transfer confirmed
  h.setVerify({
    status: 'success',
    amount: 1900,
    currency: 'USD',
    reference: 'rev_bt_1',
    channel: 'bank_transfer',
    authorization: { reusable: false, channel: 'bank_transfer' },
  });
  res = h.mockRes();
  await h.subCtrl.verify({ user: { id: USER, tenantId: ORG }, params: { reference: 'rev_bt_1' } }, res, (e) => { throw e; });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.status, 'active');
  assert.equal(res.body.data.recurring, false);
  assert.equal(h.state.txs[0].status, 'success');
});

test('cardUpdateInitialize + cardUpdateComplete replaces card, refunds $1, isolates from invoices, and surfaces in payment methods', async () => {
  const h = createHarness();

  // 1. Initialize card update
  const initRes = h.mockRes();
  await h.subCtrl.cardUpdateInitialize({ user: { id: USER, tenantId: ORG }, body: {} }, initRes, (e) => { throw e; });
  assert.equal(initRes.statusCode, 200);
  assert.equal(initRes.body.data.public_key, PUBLIC);
  assert.ok(initRes.body.data.reference.startsWith('rev_card_'));
  assert.ok(initRes.body.data.access_code);
  const ref = initRes.body.data.reference;

  const txRow = h.state.txs.find((t) => t.paystack_reference === ref);
  assert.equal(txRow.paystack_event, 'card_update.initialize');
  assert.equal(txRow.plan, 'starter');
  assert.equal(txRow.amount_kobo, 200);

  const initCall = h.state.paystackCalls.find((c) => c.url.endsWith('/transaction/initialize'));
  assert.equal(initCall.data.callback_url, 'https://app.revluma.test/dashboard/settings/payment-methods?card_update=1');

  // 2. Non-reusable card is rejected with 422 AND refunded
  h.setVerify({
    status: 'success',
    amount: 200,
    currency: 'USD',
    reference: ref,
    authorization: { authorization_code: 'AUTH_once', reusable: false, brand: 'visa', last4: '1111' },
  });
  const nonReuseRes = h.mockRes();
  await h.subCtrl.cardUpdateComplete({ user: { id: USER, tenantId: ORG }, body: { reference: ref } }, nonReuseRes, (e) => { throw e; });
  assert.equal(nonReuseRes.statusCode, 422);
  assert.equal(nonReuseRes.body.code, 'CARD_NOT_REUSABLE');
  assert.ok(h.state.paystackCalls.some((c) => c.url.endsWith('/refund')), 'non-reusable $2 charge must be refunded');

  // Reset status to pending for valid reusable card completion
  txRow.status = 'pending';
  h.state.paystackCalls.length = 0;

  // 3. Valid reusable card completes card update
  h.setVerify({
    status: 'success',
    amount: 200,
    currency: 'USD',
    reference: ref,
    customer: { customer_code: 'CUS_new' },
    authorization: {
      authorization_code: 'AUTH_new_card_secret',
      signature: 'SIG_secret',
      bin: '424242',
      reusable: true,
      brand: 'visa',
      last4: '4242',
      exp_month: '09',
      exp_year: '2030',
      bank: 'Chase',
    },
  });

  const completeRes = h.mockRes();
  await h.subCtrl.cardUpdateComplete({ user: { id: USER, tenantId: ORG }, body: { reference: ref } }, completeRes, (e) => { throw e; });
  assert.equal(completeRes.statusCode, 200);
  assert.equal(completeRes.body.data.updated, true);
  assert.equal(completeRes.body.data.card.last4, '4242');
  assert.equal(completeRes.body.data.card.authorization_code, undefined);
  assert.equal(completeRes.body.data.old_subscription_disabled, true);
  assert.equal(completeRes.body.data.refunded, true);

  // New subscription created, old subscription disabled, $1 refunded
  const subCreateCall = h.state.paystackCalls.find((c) => c.url === 'https://api.paystack.co/subscription' || c.url.endsWith('/subscription'));
  assert.equal(subCreateCall.data.authorization, 'AUTH_new_card_secret');
  assert.equal(subCreateCall.data.start_date, '2027-02-01T00:00:00.000Z');
  assert.ok(h.state.paystackCalls.some((c) => c.url.endsWith('/subscription/disable') && c.data.code === 'SUB_old'));
  assert.ok(h.state.paystackCalls.some((c) => c.url.endsWith('/refund') && c.data.transaction === ref));

  // Encrypted AUTH_ stored on subscription; zero secret leakage in payment_transactions
  assert.ok(h.state.subs[0].paystack_authorization.startsWith('v2:'));
  assert.equal(h.state.subs[0].paystack_subscription_code, 'SUB_new_card');
  const serializedTx = JSON.stringify(txRow);
  assert.ok(!serializedTx.includes('AUTH_new_card_secret'));
  assert.ok(!serializedTx.includes('SIG_secret'));
  assert.ok(!serializedTx.includes('424242'));
  assert.equal(txRow.status, 'card_updated');

  // 4. Idempotent replay does NOT create another subscription
  h.state.paystackCalls.length = 0;
  const replayRes = h.mockRes();
  await h.subCtrl.cardUpdateComplete({ user: { id: USER, tenantId: ORG }, body: { reference: ref } }, replayRes, (e) => { throw e; });
  assert.equal(replayRes.statusCode, 200);
  assert.equal(replayRes.body.data.already_completed, true);
  assert.equal(h.state.paystackCalls.length, 0);

  // 5. $2 refund webhook does NOT revoke active subscription or alert
  const reversalOutcome = await h.reversals.applyRefund(h.prisma, {
    reference: ref,
    status: 'processed',
    amount: 200,
    currency: 'USD',
    reason: 'Verification refund',
    refundId: 'rf_1',
  });
  assert.equal(reversalOutcome.applied, true);
  assert.equal(reversalOutcome.revoked, false);
  assert.equal(h.state.subs[0].status, 'active', 'subscription must stay active after $2 card verification refund');
  assert.equal(h.state.alerts.length, 0);
  assert.equal(txRow.status, 'card_update_refunded');

  // 6. Payment methods returns the new card even after $2 refund; invoices exclude $2 verification
  const pmRes = h.mockRes();
  await h.billingCtrl.getPaymentMethods({ user: { id: USER, tenantId: ORG } }, pmRes, (e) => { throw e; });
  assert.equal(pmRes.statusCode, 200);
  assert.equal(pmRes.body.data.default.last4, '4242');
  assert.equal(pmRes.body.data.default.brand, 'visa');

  const invRes = h.mockRes();
  await h.billingCtrl.listInvoices({ user: { id: USER, tenantId: ORG }, query: {} }, invRes, (e) => { throw e; });
  assert.equal(invRes.statusCode, 200);
  assert.equal(invRes.body.data.length, 0, '$2 verification charge must not appear as an invoice');
});

test('cardUpdateComplete omits startDate when subscription next payment date is already in the past (past_due recovery)', async () => {
  const h = createHarness();
  h.state.subs[0].status = 'past_due';
  h.state.subs[0].next_payment_at = new Date('2020-01-01T00:00:00Z');
  h.state.subs[0].current_period_end = new Date('2020-01-01T00:00:00Z');

  h.state.txs.push({
    id: 'tx_past_due',
    organization_id: ORG,
    paystack_reference: 'rev_card_pd_1',
    paystack_event: 'card_update.initialize',
    plan: 'starter',
    amount_kobo: 200,
    currency: 'USD',
    status: 'pending',
    metadata: { purpose: 'card_update' },
    created_at: new Date(),
  });

  h.setVerify({
    status: 'success',
    amount: 200,
    currency: 'USD',
    reference: 'rev_card_pd_1',
    customer: { customer_code: 'CUS_pd' },
    authorization: { authorization_code: 'AUTH_pd', reusable: true, brand: 'mastercard', last4: '5555' },
  });

  const res = h.mockRes();
  await h.subCtrl.cardUpdateComplete({ user: { id: USER, tenantId: ORG }, body: { reference: 'rev_card_pd_1' } }, res, (e) => { throw e; });
  assert.equal(res.statusCode, 200);
  const subCreateCall = h.state.paystackCalls.find((c) => c.url.endsWith('/subscription'));
  assert.equal(subCreateCall.data.start_date, undefined, 'past start_date must be omitted');
});

test('webhook charge.success and reconciliation skip subscription period mutation for card_update charges', async () => {
  const h = createHarness();
  const originalEnd = h.state.subs[0].current_period_end;

  h.state.txs.push({
    id: 'tx_wh_card',
    organization_id: ORG,
    paystack_reference: 'rev_card_wh_1',
    paystack_event: 'card_update.initialize',
    plan: 'starter',
    amount_kobo: 200,
    currency: 'USD',
    status: 'pending',
    metadata: { purpose: 'card_update' },
    created_at: new Date(Date.now() - 60 * 60 * 1000),
  });

  // Reconciliation pass must skip card_update rows
  const recResults = await h.reconciliation.runReconciliationPass(h.prisma, {
    now: new Date(),
    verify: async () => ({ status: 'success', amount: 200, currency: 'USD', paidAt: new Date().toISOString() }),
  });
  assert.equal(recResults.settled, 0);
  assert.equal(h.state.subs[0].current_period_end.getTime(), originalEnd.getTime());

  // Webhook charge.success must not overwrite period dates or invoice status
  const payload = {
    event: 'charge.success',
    data: {
      id: 'evt_card_wh_1',
      reference: 'rev_card_wh_1',
      amount: 200,
      currency: 'USD',
      status: 'success',
      metadata: { organization_id: ORG, purpose: 'card_update' },
      authorization: { brand: 'visa', last4: '9999', exp_month: '01', exp_year: '2030' },
    },
  };
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  const sig = crypto.createHmac('sha512', SECRET).update(raw).digest('hex');
  const whRes = h.mockRes();
  await h.subCtrl.webhook({ headers: { 'x-paystack-signature': sig }, body: raw, ip: '127.0.0.1' }, whRes);
  assert.equal(whRes.statusCode, 200);
  assert.equal(h.state.subs[0].current_period_end.getTime(), originalEnd.getTime());
  assert.notEqual(h.state.txs[0].status, 'success');
});

test('Paystack HTTP helper sets User-Agent/Accept, trims keys, and surfaces 403/currency diagnostics without leaking secrets', async () => {
  const h = createHarness();
  const prevFrontend = process.env.FRONTEND_URL;
  const prevSecret = process.env.PAYSTACK_SECRET_KEY;

  try {
    // 1. Headers trim secret keys and include User-Agent + Accept
    const hdrs = h.paystackSvc.paystackHeaders('  sk_live_trimmed \n');
    assert.equal(hdrs.Authorization, 'Bearer sk_live_trimmed');
    assert.equal(hdrs.Accept, 'application/json');
    assert.match(hdrs['User-Agent'], /^Mozilla\/5\.0/);

    // 2. initialize sends User-Agent/Accept headers and omits callback_url when FRONTEND_URL is blank
    h.state.subs[0].status = 'cancelled';
    process.env.FRONTEND_URL = '   ';
    process.env.PAYSTACK_SECRET_KEY = ` ${SECRET}\n`;

    const okRes = h.mockRes();
    await h.subCtrl.initialize({ user: { id: USER, tenantId: ORG }, body: { plan: 'starter', billing_cycle: 'monthly' } }, okRes, (e) => { throw e; });
    assert.equal(okRes.statusCode, 200);
    const okCall = h.state.paystackCalls.find((c) => c.url.endsWith('/transaction/initialize'));
    assert.equal(okCall.headers.Authorization, `Bearer ${SECRET}`);
    assert.equal(okCall.headers.Accept, 'application/json');
    assert.match(okCall.headers['User-Agent'], /^Mozilla\/5\.0/);
    assert.equal(okCall.data.callback_url, undefined);

    // 3. Currency not supported returns actionable 422
    const currencyErr = Object.assign(new Error('Request failed with status code 400'), {
      code: 'ERR_BAD_REQUEST',
      response: {
        status: 400,
        headers: { 'cf-ray': 'ray-usd-400' },
        data: { status: false, message: 'Currency not supported by merchant' },
      },
    });
    h.setInitError(currencyErr);
    const currRes = h.mockRes();
    await h.subCtrl.initialize({ user: { id: USER, tenantId: ORG }, body: { plan: 'starter', billing_cycle: 'monthly' } }, currRes, (e) => { throw e; });
    assert.equal(currRes.statusCode, 422);
    assert.equal(currRes.body.code, 'CURRENCY_NOT_SUPPORTED');
    assert.match(currRes.body.error, /USD/i);

    // 4. 403 logs Cloudflare/provider diagnostics safely without leaking secret keys
    const forbiddenErr = Object.assign(new Error('Request failed with status code 403'), {
      code: 'ERR_BAD_REQUEST',
      response: {
        status: 403,
        headers: { 'cf-ray': '9ab1234-LHR' },
        data: { status: false, message: 'This restricted key is not permitted to perform this action' },
      },
    });
    h.setInitError(forbiddenErr);
    const errRes = h.mockRes();
    await h.subCtrl.initialize({ user: { id: USER, tenantId: ORG }, body: { plan: 'starter', billing_cycle: 'monthly' } }, errRes, (e) => { throw e; });
    assert.equal(errRes.statusCode, 502);
    assert.equal(errRes.body.code, 'PAYMENT_PROVIDER_REJECTED');

    const failLog = h.state.logs.filter((l) => l.evt === 'paystack_initialize_failed').at(-1);
    assert.ok(failLog);
    assert.equal(failLog.meta.status, 403);
    assert.equal(failLog.meta.cfRay, '9ab1234-LHR');
    assert.match(failLog.meta.providerMessage, /restricted key/i);
    assert.ok(!JSON.stringify(failLog).includes(SECRET), 'secret key must never appear in error logs');
  } finally {
    process.env.FRONTEND_URL = prevFrontend;
    process.env.PAYSTACK_SECRET_KEY = prevSecret;
  }
});

