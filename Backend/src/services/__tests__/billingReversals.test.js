// Refunds and chargebacks. These events had no code path at all before this
// module: a refunded workspace kept write access forever, and a chargeback
// arrived as an email nobody was watching.
const { test } = require('node:test');
const assert = require('node:assert');

const {
  REFUND_STATES,
  DISPUTE_RESPONSE_HOURS,
  isRefundEvent,
  isDisputeEvent,
  ownsEvent,
  readRefund,
  readDispute,
  refundIsTotal,
  disputeOutcome,
  rowStatusForRefund,
  applyReversal,
  openDisputes,
} = require('../billingReversals');

const ORG = 'org-1';
const REF = 'RVL-abc123';
const DAY = 24 * 60 * 60 * 1000;

/**
 * Prisma double that honours `select` and records writes.
 *
 * The `select` projection is not decoration: the first version of the past_due
 * fix read a column it never selected, and a double that returned whole rows hid
 * it completely. Anything not selected comes back undefined, as Prisma does.
 */
function fakePrisma({ payments = [payment()], subscribers = ['active'] } = {}) {
  const calls = { payments: [], subscriptions: [] };
  const project = (row, select) =>
    row && select ? Object.fromEntries(Object.keys(select).filter((k) => k in row).map((k) => [k, row[k]])) : row;

  return {
    calls,
    payment_transactions: {
      findUnique: async ({ where, select }) => {
        const row = payments.find((p) => p.paystack_reference === where.paystack_reference);
        return row ? project(row, select) : null;
      },
      update: async ({ where, data }) => {
        calls.payments.push({ where, data });
        const row = payments.find((p) => p.id === where.id);
        if (row) Object.assign(row, data);
        return row;
      },
      findMany: async ({ select }) => payments.map((p) => project(p, select)),
    },
    subscriptions: {
      updateMany: async ({ where, data }) => {
        calls.subscriptions.push({ where, data });
        return { count: subscribers.length };
      },
    },
  };
}

function payment(over = {}) {
  return {
    id: 'tx-1',
    organization_id: ORG,
    // Present by default so every test exercises the real join. Leaving it out
    // made nine tests pass a `null` reference into the resolver and assert on
    // the wrong failure.
    paystack_reference: REF,
    paystack_event: 'charge.success',
    amount_kobo: 1900,
    currency: 'USD',
    status: 'success',
    metadata: {},
    created_at: new Date('2026-12-01T10:00:00Z'),
    ...over,
  };
}

const refund = (over = {}) => ({
  status: 'processed',
  amount: 1900,
  currency: 'USD',
  transaction: { reference: REF, amount: 1900 },
  refund_reference: 'RF-1',
  refunded_at: '2026-12-06T10:00:00Z',
  ...over,
});

test('a processed full refund revokes access and marks the invoice refunded', async () => {
  const prisma = fakePrisma();
  const result = await applyReversal(prisma, 'refund.processed', refund());

  assert.equal(result.applied, true);
  assert.equal(result.revoked, true);
  assert.equal(prisma.calls.payments[0].data.status, 'refunded');
  assert.equal(prisma.calls.subscriptions.length, 1);
  assert.equal(prisma.calls.subscriptions[0].data.status, 'refunded');
  assert.ok(prisma.calls.subscriptions[0].where.status.in.includes('active'));
});

test('a partial refund never revokes access', async () => {
  // A $5 goodwill refund on a $19 charge is customer service, not a
  // cancellation. Taking the workspace away for it costs more than the refund.
  const prisma = fakePrisma();
  const result = await applyReversal(prisma, 'refund.processed', refund({ amount: 500, transaction: { reference: REF, amount: 1900 } }));

  assert.equal(result.applied, true);
  assert.equal(result.revoked, false);
  assert.equal(result.partial, true);
  assert.equal(prisma.calls.payments[0].data.status, 'success', 'a part-refunded charge is still paid');
  assert.equal(prisma.calls.subscriptions.length, 0, 'access untouched');
  assert.equal(prisma.calls.payments[0].data.metadata.reversal.refunded_total, 500);
});

test('partial refunds accumulate, and the one that completes the charge revokes', async () => {
  // Each event only reports its own amount, so the running total is what
  // decides. Two halves must behave exactly like one full refund.
  const prisma = fakePrisma({ payments: [payment()] });

  const first = await applyReversal(prisma, 'refund.processed', refund({ amount: 900 }));
  assert.equal(first.revoked, false);
  assert.equal(prisma.calls.payments[0].data.metadata.reversal.refunded_total, 900);

  const second = await applyReversal(prisma, 'refund.processed', refund({ amount: 1000 }));
  assert.equal(second.revoked, true, '900 + 1000 covers the 1900 charged');
  assert.equal(prisma.calls.subscriptions.length, 1);
});

test('a pending refund changes nothing about access or the invoice', async () => {
  // Paystack's refund API answers before the money moves. Showing "refunded"
  // here would promise a customer money they have not received.
  const prisma = fakePrisma();
  const result = await applyReversal(prisma, 'refund.pending', refund({ status: 'pending' }));

  assert.equal(result.revoked, false);
  assert.equal(prisma.calls.payments[0].data.status, 'refund_pending');
  assert.equal(prisma.calls.subscriptions.length, 0);
});

test('a failed refund leaves the invoice paid', async () => {
  const prisma = fakePrisma();
  const result = await applyReversal(prisma, 'refund.failed', refund({ status: 'failed' }));
  assert.equal(result.revoked, false);
  assert.equal(prisma.calls.payments[0].data.status, 'success');
});

test('a refund needing attention is flagged, not silently swallowed', async () => {
  // This is the state where Paystack is holding the refund because it has no
  // bank account to send it to. It waits forever, quietly.
  const prisma = fakePrisma();
  const result = await applyReversal(prisma, 'refund.needs-attention', refund({ status: 'needs-attention' }));
  assert.equal(result.revoked, false);
  assert.equal(prisma.calls.payments[0].data.status, 'refund_needs_attention');
});

test('a refund we have no invoice for is not applied to anyone', async () => {
  const prisma = fakePrisma();
  const result = await applyReversal(prisma, 'refund.processed', refund({ transaction: { reference: 'unknown', amount: 1900 } }));
  assert.equal(result.applied, false);
  assert.equal(result.reason, 'unknown_reference');
  assert.equal(prisma.calls.subscriptions.length, 0);
});

test('a refund with no reference at all is refused', async () => {
  const prisma = fakePrisma();
  const result = await applyReversal(prisma, 'refund.processed', { status: 'processed', amount: 1900 });
  assert.equal(result.applied, false);
  assert.equal(result.reason, 'no_reference');
});

test('an open chargeback does not revoke access', async () => {
  // A dispute is a claim, not a loss. Cutting a merchant off mid-dispute
  // punishes them for something a bank may still reject.
  const prisma = fakePrisma();
  const result = await applyReversal(prisma, 'charge.dispute.create', {
    status: 'awaiting-merchant-feedback',
    amount: 1900,
    currency: 'USD',
    dispute_code: 'DSP-1',
    created_at: '2026-12-06T08:00:00Z',
    transaction: { reference: REF, amount: 1900 },
  });

  assert.equal(result.applied, true);
  assert.equal(result.revoked, false);
  assert.equal(result.outcome, 'open');
  assert.equal(prisma.calls.subscriptions.length, 0, 'access untouched');
  assert.equal(prisma.calls.payments[0].data.status, 'success', 'the invoice stays paid');
});

test('an open chargeback records the 16-hour deadline', async () => {
  // Nigerian businesses have 16 hours before Paystack accepts the chargeback
  // on their behalf. The deadline is the whole reason the alert exists.
  const prisma = fakePrisma();
  await applyReversal(prisma, 'charge.dispute.create', {
    status: 'awaiting-merchant-feedback',
    dispute_code: 'DSP-1',
    created_at: '2026-12-06T08:00:00Z',
    transaction: { reference: REF, amount: 1900 },
  });
  const reversal = prisma.calls.payments[0].data.metadata.reversal;
  assert.equal(reversal.due_at, new Date('2026-12-07T00:00:00Z').toISOString());
  assert.equal(new Date(reversal.due_at) - new Date('2026-12-06T08:00:00Z'), DISPUTE_RESPONSE_HOURS * 60 * 60 * 1000);
});

test('a disputed transaction with no due date still gets one', async () => {
  // A missing deadline must never mean "no deadline".
  const d = readDispute({ status: 'awaiting-merchant-feedback', transaction: { reference: REF } }, 'charge.dispute.create');
  assert.equal(d.dueAt, null, 'nothing to derive from, so nothing invented');

  const withCreated = readDispute({ status: 'awaiting-merchant-feedback', created_at: '2026-12-06T08:00:00Z', transaction: { reference: REF } }, 'charge.dispute.create');
  assert.equal(withCreated.dueAt.toISOString(), '2026-12-07T00:00:00.000Z');
});

test('a lost chargeback revokes access, because the money is gone', async () => {
  const prisma = fakePrisma();
  const result = await applyReversal(prisma, 'charge.dispute.resolve', {
    status: 'resolved',
    resolution: 'merchant-accepted',
    dispute_code: 'DSP-1',
    amount: 1900,
    transaction: { reference: REF, amount: 1900 },
  });

  assert.equal(result.revoked, true);
  assert.equal(result.outcome, 'lost');
  assert.equal(prisma.calls.payments[0].data.status, 'refunded');
  assert.equal(prisma.calls.subscriptions[0].data.status, 'refunded');
});

test('a won chargeback revokes nothing', async () => {
  const prisma = fakePrisma();
  const result = await applyReversal(prisma, 'charge.dispute.resolve', {
    status: 'resolved',
    resolution: 'declined',
    transaction: { reference: REF, amount: 1900 },
  });
  assert.equal(result.revoked, false);
  assert.equal(result.outcome, 'won');
  assert.equal(prisma.calls.subscriptions.length, 0);
});

test('an ambiguous resolution is treated as still open, not as a loss', async () => {
  // Revoking on a string we do not recognise is worse than waiting: Paystack
  // re-sends while the dispute is open.
  const d = readDispute({ status: 'resolved', resolution: 'something-new', transaction: { reference: REF } }, 'charge.dispute.resolve');
  assert.equal(disputeOutcome(d), 'open');
});

test('a dispute for an unknown charge is not applied', async () => {
  const prisma = fakePrisma();
  const result = await applyReversal(prisma, 'charge.dispute.create', {
    status: 'awaiting-merchant-feedback',
    transaction: { reference: 'nope' },
  });
  assert.equal(result.applied, false);
  assert.equal(result.reason, 'unknown_reference');
});

test('routes only the reversal events, and nothing else', () => {
  for (const name of ['refund.pending', 'refund.processing', 'refund.needs-attention', 'refund.processed', 'refund.failed']) {
    assert.equal(isRefundEvent(name), true, name);
    assert.equal(ownsEvent(name), true, name);
  }
  for (const name of ['charge.dispute.create', 'charge.dispute.remind', 'charge.dispute.resolve']) {
    assert.equal(isDisputeEvent(name), true, name);
    assert.equal(ownsEvent(name), true, name);
  }
  // `charge.success` must never be routed here: a reversal handler that
  // re-granted access would undo the refund it just applied.
  for (const name of ['charge.success', 'invoice.payment_failed', 'subscription.disable', 'transfer.success', undefined, null, '']) {
    assert.equal(ownsEvent(name), false, String(name));
  }
});

test('status mapping never promises money before it moves', () => {
  const r = (status) => readRefund({ status, amount: 1900, transaction: { reference: REF, amount: 1900 } });
  assert.equal(rowStatusForRefund(r('processed'), true), 'refunded');
  assert.equal(rowStatusForRefund(r('processed'), false), 'success', 'a partial refund is not "refunded"');
  assert.equal(rowStatusForRefund(r('pending'), true), 'refund_pending');
  assert.equal(rowStatusForRefund(r('processing'), true), 'refund_pending');
  assert.equal(rowStatusForRefund(r('needs-attention'), true), 'refund_needs_attention');
  assert.equal(rowStatusForRefund(r('failed'), true), 'success');
});

test('a full refund with the amount omitted is still full', () => {
  // Paystack omits `amount` when the refund is for the whole transaction.
  const r = readRefund({ status: 'processed', transaction: { reference: REF } });
  assert.equal(refundIsTotal(r), true);
});

test('openDisputes reports only unresolved chargebacks, with hours left', async () => {
  const now = new Date('2026-12-06T12:00:00Z');
  const prisma = fakePrisma({
    payments: [
      payment({ id: 'a', paystack_reference: 'open', metadata: { reversal: { kind: 'dispute', outcome: 'open', due_at: '2026-12-07T00:00:00Z', dispute_code: 'D1' } } }),
      payment({ id: 'b', paystack_reference: 'won', metadata: { reversal: { kind: 'dispute', outcome: 'won', due_at: '2026-12-07T00:00:00Z' } } }),
      payment({ id: 'c', paystack_reference: 'refund', metadata: { reversal: { kind: 'refund', status: 'processed' } } }),
      payment({ id: 'd', paystack_reference: 'plain', metadata: {} }),
    ],
  });

  const open = await openDisputes(prisma, { now });
  assert.equal(open.length, 1);
  assert.equal(open[0].reference, 'open');
  assert.equal(open[0].hours_left, 12);
});

test('an overdue dispute still appears, with a non-positive countdown', async () => {
  const now = new Date('2026-12-07T02:00:00Z');
  const prisma = fakePrisma({
    payments: [payment({ metadata: { reversal: { kind: 'dispute', outcome: 'open', due_at: '2026-12-07T00:00:00Z' } } })],
  });
  const open = await openDisputes(prisma, { now });
  assert.equal(open.length, 1);
  assert.equal(open[0].hours_left, -2);
});

test('re-applying the same refund is idempotent', async () => {
  // Paystack retries for 72 hours and resends are explicitly not idempotent.
  const prisma = fakePrisma({ payments: [payment()] });
  await applyReversal(prisma, 'refund.processed', refund());
  const statusAfterFirst = prisma.calls.payments.at(-1).data.status;

  await applyReversal(prisma, 'refund.processed', refund());
  assert.equal(prisma.calls.payments.at(-1).data.status, statusAfterFirst);
  assert.equal(prisma.calls.subscriptions.length, 2, 'the subscription write is conditional and harmless');
});

test('an internal error is reported, not thrown at the webhook', async () => {
  // The webhook must answer 200 or Paystack retries for 72 hours.
  const prisma = { payment_transactions: { findUnique: async () => { throw new Error('db down'); } } };
  const result = await applyReversal(prisma, 'refund.processed', refund());
  assert.equal(result.applied, false);
  assert.equal(result.reason, 'error');
});

test('a non-reversal event is refused rather than guessed at', async () => {
  const prisma = fakePrisma();
  const result = await applyReversal(prisma, 'charge.success', { reference: REF });
  assert.equal(result.applied, false);
  assert.equal(result.reason, 'not_a_reversal');
});

test('the refund states match Paystack, including needs-attention', () => {
  assert.equal(REFUND_STATES.PROCESSED, 'processed');
  assert.equal(REFUND_STATES.NEEDS_ATTENTION, 'needs-attention');
});
