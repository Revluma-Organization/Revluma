// The webhook is the only place Paystack can reach us. These tests drive the
// real handler — HMAC verification, parsing, routing — rather than the service
// in isolation, because the bug being fixed was that the routing never existed.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Module = require('node:module');
const path = require('node:path');

const SECRET = 'sk_test_webhook_secret_for_reversals';
process.env.PAYSTACK_SECRET_KEY = SECRET;

const ORG = 'org-1';
const REF = 'RVL-refundable';

const rows = [
  {
    id: 'tx-1',
    organization_id: ORG,
    paystack_reference: REF,
    paystack_event: 'charge.success',
    plan: 'starter',
    amount_kobo: 1900,
    currency: 'USD',
    status: 'success',
    metadata: {},
    created_at: new Date('2026-12-01T10:00:00Z'),
  },
];

const writes = { payments: [], subscriptions: [] };

const project = (row, select) =>
  row && select ? Object.fromEntries(Object.keys(select).filter((k) => k in row).map((k) => [k, row[k]])) : row;

const prisma = {
  payment_transactions: {
    findUnique: async ({ where, select }) => project(rows.find((r) => r.paystack_reference === where.paystack_reference) || null, select),
    update: async ({ where, data }) => {
      writes.payments.push({ where, data });
      const row = rows.find((r) => r.id === where.id);
      if (row) Object.assign(row, data);
      return row;
    },
    create: async ({ data }) => { writes.payments.push({ create: data }); return data; },
    updateMany: async ({ where, data }) => { writes.payments.push({ where, data }); return { count: 1 }; },
    findMany: async () => rows,
  },
  subscriptions: {
    updateMany: async ({ where, data }) => {
      writes.subscriptions.push({ where, data });
      return { count: 1 };
    },
    findUnique: async () => null,
  },
  organizations: { findUnique: async () => null },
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

/** Sign the raw body exactly as Paystack does: HMAC SHA-512, hex. */
function signedRequest(event) {
  const raw = Buffer.from(JSON.stringify(event), 'utf8');
  const signature = crypto.createHmac('sha512', SECRET).update(raw).digest('hex');
  return { headers: { 'x-paystack-signature': signature }, body: raw, ip: '127.0.0.1' };
}

function harness() {
  const res = {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    send(payload) { this.body = payload; return this; },
    json(payload) { this.body = payload; return this; },
  };
  return res;
}

async function deliver(event) {
  const res = harness();
  await controller.webhook(signedRequest(event), res);
  return res;
}

function reset() {
  writes.payments.length = 0;
  writes.subscriptions.length = 0;
  rows[0].status = 'success';
  rows[0].metadata = {};
}

(async () => {
  // 1. A full refund reaches the database and revokes access — the whole point.
  reset();
  let res = await deliver({
    event: 'refund.processed',
    data: { status: 'processed', amount: 1900, currency: 'USD', transaction: { reference: REF, amount: 1900 } },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(rows[0].status, 'refunded', 'the invoice reflects the refund');
  assert.equal(writes.subscriptions.length, 1);
  assert.equal(writes.subscriptions[0].data.status, 'refunded');
  assert.equal(writes.subscriptions[0].where.organization_id, ORG, 'the org came from the charge, not the event');

  // 2. A partial refund must not revoke — and must not mark the invoice refunded.
  reset();
  res = await deliver({
    event: 'refund.processed',
    data: { status: 'processed', amount: 500, currency: 'USD', transaction: { reference: REF, amount: 1900 } },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(rows[0].status, 'success');
  assert.equal(writes.subscriptions.length, 0, 'no access change for a goodwill refund');

  // 3. A pending refund is not a refund.
  reset();
  res = await deliver({
    event: 'refund.pending',
    data: { status: 'pending', amount: 1900, transaction: { reference: REF, amount: 1900 } },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(rows[0].status, 'refund_pending');
  assert.equal(writes.subscriptions.length, 0);

  // 4. A chargeback is recorded and leaves access alone.
  reset();
  res = await deliver({
    event: 'charge.dispute.create',
    data: {
      status: 'awaiting-merchant-feedback',
      dispute_code: 'DSP-9',
      created_at: '2026-12-06T08:00:00Z',
      amount: 1900,
      currency: 'USD',
      transaction: { reference: REF, amount: 1900 },
    },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(rows[0].status, 'success', 'an open dispute does not change the invoice');
  assert.equal(writes.subscriptions.length, 0, 'an open dispute does not change access');
  assert.equal(rows[0].metadata.reversal.due_at, '2026-12-07T00:00:00.000Z');
  assert.equal(rows[0].metadata.reversal.dispute_code, 'DSP-9');

  // 5. Losing it does.
  reset();
  res = await deliver({
    event: 'charge.dispute.resolve',
    data: {
      status: 'resolved',
      resolution: 'merchant-accepted',
      amount: 1900,
      transaction: { reference: REF, amount: 1900 },
    },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(rows[0].status, 'refunded');
  assert.equal(writes.subscriptions[0].data.status, 'refunded');

  // 6. `charge.success` still works, unchanged: the routing must not have
  //    swallowed it.
  reset();
  res = await deliver({
    event: 'charge.success',
    data: {
      reference: REF,
      amount: 1900,
      currency: 'USD',
      status: 'success',
      metadata: { organization_id: ORG, plan: 'starter', billing_cycle: 'monthly' },
    },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(writes.subscriptions.at(-1).data.status, 'active', 'a real charge still grants access');

  // 7. A forged signature is still refused, for the new events too.
  reset();
  const forged = signedRequest({
    event: 'refund.processed',
    data: { status: 'processed', amount: 1900, transaction: { reference: REF, amount: 1900 } },
  });
  forged.headers['x-paystack-signature'] = 'a'.repeat(128);
  const forgedRes = harness();
  await controller.webhook(forged, forgedRes);
  assert.equal(forgedRes.statusCode, 401);
  assert.equal(rows[0].status, 'success', 'an unsigned refund revokes nothing');

  // 8. An unknown reference is accepted (so Paystack stops retrying) but
  //    changes nothing.
  reset();
  res = await deliver({
    event: 'refund.processed',
    data: { status: 'processed', amount: 1900, transaction: { reference: 'not-ours', amount: 1900 } },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(rows[0].status, 'success');
  assert.equal(writes.subscriptions.length, 0);

  process.stdout.write('subscription.webhookReversals: ok\n');
})().catch((err) => {
  process.stderr.write(`${err.stack}\n`);
  process.exitCode = 1;
});
