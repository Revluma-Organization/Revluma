// Renewals and failed renewals, driven through the real webhook handler with a
// genuine HMAC signature.
//
// The bug being guarded: a successful renewal carried a Paystack `plan` object
// but no reference we had created, so it fell through to the checkout branch,
// which insists on metadata our checkout wrote. Renewals are now the common path
// — every customer, once a month — so getting them wrong is not an edge case.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Module = require('node:module');
const path = require('node:path');

const SECRET = 'sk_test_webhook_secret_for_renewals';
process.env.PAYSTACK_SECRET_KEY = SECRET;

const ORG = 'org-1';
const SUB_CODE = 'SUB_live_1';

const row = {
  organization_id: ORG,
  plan: 'premium',
  billing_cycle: 'monthly',
  status: 'active',
  current_period_start: new Date('2026-12-01T00:00:00Z'),
  current_period_end: new Date('2027-01-01T00:00:00Z'),
  paystack_subscription_code: SUB_CODE,
  paystack_plan_code: 'PLN_premium_monthly',
  paystack_customer_id: 'CUS_1',
};

const writes = { payments: [], subscriptions: [] };
const eventRows = [];

const prisma = {
  webhook_events: {
    create: async ({ data }) => {
      if (eventRows.some((r) => r.dedupe_key === data.dedupe_key)) {
        throw Object.assign(new Error('unique'), { code: 'P2002' });
      }
      const created = { id: `we-${eventRows.length + 1}`, attempts: 1, ...data };
      eventRows.push(created);
      return { id: created.id, status: created.status, attempts: 1 };
    },
    findUnique: async ({ where }) => eventRows.find((r) => r.dedupe_key === where.provider_dedupe_key.dedupe_key) || null,
    update: async ({ where, data }) => {
      const found = eventRows.find((r) => r.id === where.id);
      if (found) Object.assign(found, data);
      return found;
    },
    updateMany: async () => ({ count: 1 }),
    findMany: async () => eventRows,
    deleteMany: async () => ({ count: 0 }),
  },
  subscriptions: {
    findUnique: async () => ({ ...row }),
    // Honour the filter, and return the fields a caller would `select`.
    findFirst: async ({ where } = {}) => {
      // Match on whatever the query actually asked for, so a lookup by an
      // unknown subscription code returns nothing — as Postgres would.
      if (where?.paystack_subscription_code && where.paystack_subscription_code !== row.paystack_subscription_code) return null;
      if (where?.organization_id && where.organization_id !== ORG) return null;
      return {
        id: 'sub_1',
        organization_id: ORG,
        current_period_end: row.current_period_end,
        status: row.status,
      };
    },
    updateMany: async ({ where, data }) => {
      // Honour the filter, as Postgres does. A double that applies every update
      // regardless of `where` would "pass" the test that a cancelled plan is not
      // resurrected, while the real database silently skipped it.
      if (where?.status?.in && !where.status.in.includes(row.status)) return { count: 0 };
      if (where?.id && where.id !== 'sub_1') return { count: 0 };
      writes.subscriptions.push({ where, data });
      Object.assign(row, data);
      return { count: 1 };
    },
  },
  payment_transactions: {
    findUnique: async () => null,
    findFirst: async () => null,
    create: async ({ data }) => { writes.payments.push(data); return data; },
    updateMany: async ({ data }) => { writes.payments.push(data); return { count: 1 }; },
  },
  organizations: { findUnique: async () => ({ country: 'NG' }) },
  users: { findUnique: async () => ({ id: 'u-1', email: 'owner@example.test' }) },
  paystack_plans: { findUnique: async () => null, create: async ({ data }) => data },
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
  eventRows.length = 0;
  row.status = 'active';
  row.current_period_end = new Date('2027-01-01T00:00:00Z');
}

/** A renewal as Paystack sends it: a plan object, no reference we created. */
const renewal = (id = 'evt_r1') => ({
  event: 'charge.success',
  data: {
    id,
    reference: 'paystack_made_this_up_1',
    amount: 3143,
    currency: 'USD',
    status: 'success',
    paid_at: '2027-01-01T00:00:05.000Z',
    plan: { plan_code: 'PLN_premium_monthly', name: 'Revluma Premium (monthly)' },
    metadata: { organization_id: ORG },
  },
});

(async () => {
  // 1. A renewal records an invoice and extends the period by one cycle.
  reset();
  let res = await deliver(renewal());
  assert.equal(res.statusCode, 200);
  assert.equal(writes.payments.length, 1, 'the renewal is recorded as its own paid invoice');
  assert.equal(writes.payments[0].status, 'success');
  assert.equal(writes.payments[0].amount_kobo, 3143, 'for the amount actually charged');
  assert.equal(writes.payments[0].metadata.renewal, true);

  assert.equal(writes.subscriptions.length, 1);
  // Continuity: the new period starts where the old one ended, so no days are
  // lost and none are granted twice.
  assert.equal(
    new Date(writes.subscriptions[0].data.current_period_start).toISOString(),
    '2027-01-01T00:00:00.000Z',
    'renewal continues from the previous period end, not from now',
  );
  assert.equal(
    new Date(writes.subscriptions[0].data.current_period_end).toISOString(),
    '2027-02-01T00:00:00.000Z',
    'extended by exactly one cycle',
  );

  // 2. A renewal clears a stale past_due and cancellation.
  reset();
  row.status = 'past_due';
  await deliver(renewal('evt_r2'));
  assert.equal(row.status, 'active', 'a renewal proves the card works');
  assert.equal(row.cancelled_at, null);

  // 3. The same renewal delivered twice extends the period once.
  reset();
  const before = new Date(row.current_period_end).toISOString();
  await deliver(renewal('evt_r3'));
  const afterFirst = new Date(row.current_period_end).toISOString();
  await deliver(renewal('evt_r3'));
  assert.equal(new Date(row.current_period_end).toISOString(), afterFirst, 'a duplicate renewed nothing');
  assert.ok(afterFirst !== before, 'but the first one did');

  // 4. The checkout path is not touched by a renewal: no new checkout row with
  //    a generated reference, and no `initialize` record.
  reset();
  await deliver(renewal('evt_r4'));
  assert.ok(!writes.payments.some((p) => p.paystack_event === 'initialize'), 'a renewal is not a checkout');

  // 5. A failed renewal marks the plan past_due even when the org id sits on the
  //    nested plan metadata rather than ours — the shape that made the old
  //    handler silently do nothing.
  reset();
  res = await deliver({
    event: 'invoice.payment_failed',
    data: {
      id: 'evt_f1',
      invoice_number: 'INV_1',
      status: 'failed',
      subscription: { subscription_code: SUB_CODE },
      plan: { plan_code: 'PLN_premium_monthly', metadata: { organization_id: ORG } },
    },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(writes.subscriptions.length, 1, 'past_due was written');
  assert.equal(writes.subscriptions[0].data.status, 'past_due');
  assert.equal(row.status, 'past_due');

  // 6. A failed renewal does not resurrect a cancelled or refunded plan.
  reset();
  row.status = 'cancelled';
  await deliver({
    event: 'invoice.payment_failed',
    data: {
      id: 'evt_f2',
      subscription: { subscription_code: SUB_CODE },
      metadata: { organization_id: ORG },
    },
  });
  assert.equal(row.status, 'cancelled', 'a cancelled plan stays cancelled');

  // 7. A failed renewal with no resolvable org is dropped, loudly, not crashed.
  reset();
  res = await deliver({ event: 'invoice.payment_failed', data: { id: 'evt_f3', status: 'failed' } });
  assert.equal(res.statusCode, 200);
  assert.equal(writes.subscriptions.length, 0);

  // 8. A cancel event that carries only the subscription code still lands.
  //    Paystack's `not_renew` has no idea about our metadata; the old handler
  //    read `metadata.organization_id` and therefore did nothing at all.
  reset();
  row.status = 'active';
  row.cancelled_at = null;
  await deliver({
    event: 'subscription.not_renew',
    data: { id: 'evt_c1', subscription_code: SUB_CODE },
  });
  assert.equal(row.status, 'cancelled', 'a Paystack-side cancel is reflected locally');
  assert.ok(row.cancelled_at, 'and the date is recorded');

  // 9. `disable` on a period that has already ended is expiry, not cancellation:
  //    there is no paid time left, so the workspace must go read-only.
  reset();
  row.status = 'active';
  row.current_period_end = new Date(Date.now() - 60 * 60 * 1000);
  await deliver({
    event: 'subscription.disable',
    data: { id: 'evt_c2', subscription_code: SUB_CODE },
  });
  assert.equal(row.status, 'expired', 'a lapsed subscription does not keep access');

  // 10. A cancel event must not clear a running dunning sequence.
  reset();
  row.status = 'past_due';
  await deliver({
    event: 'subscription.not_renew',
    data: { id: 'evt_c3', subscription_code: SUB_CODE },
  });
  assert.equal(row.status, 'past_due', 'past_due has its own path and its own emails');

  // 11. An unmatched subscription code is ignored quietly, with a 200.
  reset();
  res = await deliver({
    event: 'subscription.not_renew',
    data: { id: 'evt_c4', subscription_code: 'SUB_unknown' },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(writes.subscriptions.length, 0);

  console.log('renewal: 11 scenarios ok');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
