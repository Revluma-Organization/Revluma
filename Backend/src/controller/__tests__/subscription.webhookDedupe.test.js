// Per-delivery idempotency in the real webhook handler.
//
// Driven through `controller.webhook` with a genuine HMAC signature, because the
// bug this guards against is in the handler's control flow: the claim has to sit
// between signature verification and any side effect, and a duplicate has to be
// answered 200 before the switch runs.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Module = require('node:module');
const path = require('node:path');

const SECRET = 'sk_test_webhook_secret_for_dedupe';
process.env.PAYSTACK_SECRET_KEY = SECRET;

const ORG = 'org-1';
const REF = 'rev_dedupe_1';

const writes = { payments: [], subscriptions: [], events: [] };

/** In-memory `webhook_events`, with the unique index enforced like Postgres. */
const eventRows = [];
const p2002 = () => Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });

const prisma = {
  webhook_events: {
    create: async ({ data }) => {
      if (eventRows.some((r) => r.provider === data.provider && r.dedupe_key === data.dedupe_key)) throw p2002();
      const row = { id: `we-${eventRows.length + 1}`, completed_at: null, last_error: null, ...data };
      eventRows.push(row);
      writes.events.push({ create: data });
      return { id: row.id, status: row.status, attempts: row.attempts };
    },
    findUnique: async ({ where }) => {
      const k = where.provider_dedupe_key;
      return eventRows.find((r) => r.provider === k.provider && r.dedupe_key === k.dedupe_key) || null;
    },
    update: async ({ where, data }) => {
      const row = eventRows.find((r) => r.id === where.id);
      if (!row) throw Object.assign(new Error('not found'), { code: 'P2025' });
      const { attempts, ...rest } = data;
      Object.assign(row, rest);
      if (attempts && typeof attempts === 'object' && attempts.increment) row.attempts += attempts.increment;
      writes.events.push({ update: { id: where.id, ...data } });
      return row;
    },
    findMany: async () => eventRows,
    deleteMany: async () => ({ count: 0 }),
  },
  payment_transactions: {
    findUnique: async () => null,
    updateMany: async ({ where, data }) => { writes.payments.push({ where, data }); return { count: 1 }; },
    create: async ({ data }) => { writes.payments.push({ create: data }); return data; },
    findFirst: async () => null,
  },
  subscriptions: {
    updateMany: async ({ where, data }) => { writes.subscriptions.push({ where, data }); return { count: 1 }; },
    findUnique: async () => ({ plan: 'starter', billing_cycle: 'monthly', status: 'active' }),
    // A cancel event resolves the workspace by subscription code, so the double
    // has to have a row on file — `null` models "we never stored it", which is a
    // different scenario, covered in the renewal suite. This file is about
    // deduplication, so every code resolves.
    findFirst: async () => ({
      id: 'sub_1',
      organization_id: ORG,
      current_period_end: new Date('2027-01-01T00:00:00Z'),
      status: 'active',
    }),
  },
  organizations: { findUnique: async () => ({ country: 'NG', company_name: 'Test Co' }) },
};

const stubs = {
  '../configs/database': { prisma },
  '../utils/logger': { info() {}, warn() {}, error() {} },
};
const originalLoad = Module._load;
Module._load = function load(request, parent, isMain) {
  if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
  return originalLoad.call(this, request, parent, isMain);
};
const controller = require(path.join(__dirname, '..', 'subscriptionController.js'));
Module._load = originalLoad;

function signedRequest(event) {
  const raw = Buffer.from(JSON.stringify(event), 'utf8');
  const signature = crypto.createHmac('sha512', SECRET).update(raw).digest('hex');
  return { headers: { 'x-paystack-signature': signature }, body: raw, ip: '127.0.0.1' };
}

function harness() {
  return {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    send(payload) { this.body = payload; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

async function deliver(event) {
  const res = harness();
  await controller.webhook(signedRequest(event), res);
  return res;
}

function reset() {
  writes.payments.length = 0;
  writes.subscriptions.length = 0;
  writes.events.length = 0;
  eventRows.length = 0;
}

/** A failed-payment event: the handler writes `past_due`. */
const failedPayment = (id = 'evt_1') => ({
  event: 'invoice.payment_failed',
  data: {
    id,
    subscription_code: 'SUB-1',
    status: 'failed',
    metadata: { organization_id: ORG },
  },
});

(async () => {
  // 1. The same delivery twice: the second does zero work.
  reset();
  let res = await deliver(failedPayment());
  assert.equal(res.statusCode, 200);
  assert.equal(writes.subscriptions.length, 1, 'first delivery processes');

  res = await deliver(failedPayment());
  assert.equal(res.statusCode, 200, 'a duplicate is still a success to Paystack');
  assert.equal(writes.subscriptions.length, 1, 'the duplicate caused no second write');
  assert.equal(eventRows[0].status, 'processed', 'and it is recorded as processed');

  // 2. Different events on the same subscription are independent: an event
  //    already handled must not swallow the next one.
  reset();
  await deliver(failedPayment('evt_10'));
  await deliver({ event: 'subscription.disable', data: { id: 'evt_11', subscription_code: 'SUB-1', metadata: { organization_id: ORG } } });
  assert.equal(writes.subscriptions.length, 2, 'both events ran');

  // 3. A retry of an event that failed is retried, not swallowed.
  reset();
  await deliver(failedPayment('evt_20'));
  eventRows[0].status = 'failed'; // as if the handler had thrown
  const retried = await deliver(failedPayment('evt_20'));
  assert.equal(retried.statusCode, 200);
  assert.equal(writes.subscriptions.length, 2, 'the retry got through');
  assert.equal(eventRows[0].attempts, 2);

  // 4. An invalid signature is rejected before a claim is taken, so a forged
  //    request cannot consume a real delivery's idempotency slot.
  reset();
  const forged = signedRequest(failedPayment());
  forged.headers['x-paystack-signature'] = 'a'.repeat(128);
  let resForged = harness();
  await controller.webhook(forged, resForged);
  assert.equal(resForged.statusCode, 401);
  assert.equal(eventRows.length, 0, 'nothing was claimed for an unsigned request');

  // 5. A broken dedupe table must not stop billing. The event processes anyway.
  reset();
  const savedCreate = prisma.webhook_events.create;
  prisma.webhook_events.create = async () => { throw new Error('relation "webhook_events" does not exist'); };
  res = await deliver(failedPayment('evt_30'));
  prisma.webhook_events.create = savedCreate;
  assert.equal(res.statusCode, 200, 'a degraded claim still answers Paystack');
  assert.equal(writes.subscriptions.length, 1, 'and the subscription still moved to past_due');

  // 6. A charge that would have granted a plan is not granted twice.
  reset();
  const charge = {
    event: 'charge.success',
    data: {
      id: 'evt_40',
      reference: REF,
      amount: 1900,
      currency: 'USD',
      status: 'success',
      metadata: { organization_id: ORG, plan: 'starter', billing_cycle: 'monthly' },
    },
  };
  await deliver(charge);
  const afterFirst = writes.subscriptions.length;
  assert.ok(afterFirst >= 1, 'the charge granted access');
  await deliver(charge);
  assert.equal(writes.subscriptions.length, afterFirst, 'a replayed charge granted nothing new');

  // 7. A replay that carries no `data.id` is still deduplicated.
  reset();
  const anonymous = { event: 'subscription.disable', data: { subscription_code: 'SUB-7', metadata: { organization_id: ORG } } };
  await deliver(anonymous);
  await deliver(anonymous);
  assert.equal(writes.subscriptions.length, 1, 'derived key covered the missing id');

  console.log('webhookDedupe: 7 scenarios ok');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
