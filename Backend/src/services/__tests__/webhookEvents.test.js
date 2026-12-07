// Webhook idempotency. The old guard was `paystack_reference` being unique,
// which only ever covered `charge.success`; every other event re-ran on each
// Paystack retry with nothing recorded.
const { test } = require('node:test');
const assert = require('node:assert');

const webhookEvents = require('../webhookEvents');

const { dedupeKeyFor, claim, settle, once, releaseStaleClaims, prune, STATUS } = webhookEvents;

/** Prisma double for `webhook_events`, honouring the unique index. */
function fakePrisma({ now = new Date() } = {}) {
  const rows = [];
  const calls = { create: 0, update: 0, deleteMany: 0 };

  const p2002 = () => Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });

  return {
    rows,
    calls,
    webhook_events: {
      create: async ({ data }) => {
        calls.create += 1;
        const clash = rows.find(
          (r) => r.provider === data.provider && (
            (data.dedupe_key && r.dedupe_key === data.dedupe_key) ||
            (data.event_id && r.event_id === data.event_id)
          ),
        );
        if (clash) throw p2002();
        const row = { id: `we-${rows.length + 1}`, completed_at: null, last_error: null, ...data };
        rows.push(row);
        return { id: row.id, status: row.status, attempts: row.attempts };
      },
      findUnique: async ({ where }) => {
        const key = where.provider_dedupe_key;
        return rows.find((r) => r.provider === key.provider && r.dedupe_key === key.dedupe_key) || null;
      },
      findMany: async ({ where }) => {
        if (where.status === STATUS.CLAIMED) {
          return rows.filter((r) => r.status === STATUS.CLAIMED && new Date(r.received_at) < new Date(where.received_at.lt));
        }
        if (where.status === STATUS.FAILED) return rows.filter((r) => r.status === STATUS.FAILED);
        return rows;
      },
      update: async ({ where, data }) => {
        calls.update += 1;
        const row = rows.find((r) => r.id === where.id);
        if (!row) throw Object.assign(new Error('not found'), { code: 'P2025' });
        // Prisma's `{ increment: n }` is an operator, not a value; assigning it
        // raw would store an object and make every attempt count useless.
        const { attempts, ...rest } = data;
        Object.assign(row, rest);
        if (attempts && typeof attempts === 'object' && attempts.increment) row.attempts += attempts.increment;
        else if (typeof attempts === 'number') row.attempts = attempts;
        return row;
      },
      deleteMany: async ({ where }) => {
        calls.deleteMany += 1;
        const before = rows.length;
        const cutoff = new Date(where.received_at.lt);
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          if (new Date(rows[i].received_at) < cutoff && where.status.in.includes(rows[i].status)) rows.splice(i, 1);
        }
        return { count: before - rows.length };
      },
    },
    _now: now,
  };
}

test('the same event delivered twice is claimed once', async () => {
  const prisma = fakePrisma();
  const payload = { reference: 'rev_org_1_abc' };

  const first = await claim(prisma, { eventName: 'charge.success', data: payload });
  const second = await claim(prisma, { eventName: 'charge.success', data: payload });

  assert.equal(first.claimed, true);
  assert.equal(second.claimed, false);
  assert.equal(second.reason, 'in_flight');
  assert.equal(prisma.rows.length, 1, 'one row, not two');
  assert.equal(prisma.rows[0].provider, 'shopify', 'default webhook provider is shopify');
});

test('app_subscriptions/update derives a stable per-status key', () => {
  const key = dedupeKeyFor('app_subscriptions/update', {
    app_subscription: {
      admin_graphql_api_id: 'gid://shopify/AppSubscription/42',
      status: 'ACTIVE',
      updated_at: '2026-12-03T10:00:00Z',
    },
  });
  assert.equal(key, 'app_subscriptions/update:gid://shopify/AppSubscription/42:ACTIVE:2026-12-03T10:00:00Z');
});

test('a completed event is never re-claimed', async () => {
  const prisma = fakePrisma();
  const first = await claim(prisma, { eventName: 'subscription.disable', data: { subscription_code: 'SUB-1' } });
  await settle(prisma, first.record.id, { ok: true });

  const again = await claim(prisma, { eventName: 'subscription.disable', data: { subscription_code: 'SUB-1' } });
  assert.equal(again.claimed, false);
  assert.equal(again.reason, 'already_processed');
});

test('two different refunds on the same transaction are both processed', async () => {
  const prisma = fakePrisma();
  // The payload for a refund carries its own id, and the original transaction
  // nested under `transaction`. Keying on the transaction reference alone would
  // collapse a second, separate partial refund into the first.
  const a = await claim(prisma, { eventName: 'refund.processed', data: { id: 5001, transaction: { reference: 'RVL-1' } } });
  const b = await claim(prisma, { eventName: 'refund.processed', data: { id: 5002, transaction: { reference: 'RVL-1' } } });

  assert.equal(a.claimed, true);
  assert.equal(b.claimed, true);
  assert.equal(prisma.rows.length, 2);
});

test('an identical refund retry is still deduplicated', async () => {
  const prisma = fakePrisma();
  const payload = { id: 5001, transaction: { reference: 'RVL-1' } };
  assert.equal((await claim(prisma, { eventName: 'refund.processed', data: payload })).claimed, true);
  assert.equal((await claim(prisma, { eventName: 'refund.processed', data: payload })).claimed, false);
});

test('an absent event id still deduplicates on the derived key', async () => {
  const prisma = fakePrisma();
  // Older deliveries and hand-replayed payloads omit `data.id`.
  const payload = { reference: 'rev_org_2_xyz' };
  const first = await claim(prisma, { eventName: 'invoice.payment_failed', eventId: null, data: payload });
  const second = await claim(prisma, { eventName: 'invoice.payment_failed', eventId: null, data: payload });

  assert.equal(first.claimed, true);
  assert.equal(second.claimed, false);
});

test('a present event id deduplicates even when the payload body differs', async () => {
  const prisma = fakePrisma();
  // Paystack can resend with a different rendered body (amount formatting,
  // metadata growth). The id is what makes it the same delivery.
  const one = await claim(prisma, { eventName: 'charge.success', eventId: '9001', data: { reference: 'A' } });
  const two = await claim(prisma, { eventName: 'charge.success', eventId: '9001', data: { reference: 'A', extra: true } });

  assert.equal(one.claimed, true);
  assert.equal(two.claimed, false);
});

test('different events on the same reference are independent', async () => {
  const prisma = fakePrisma();
  const ref = 'RVL-same';
  const charge = await claim(prisma, { eventName: 'charge.success', data: { reference: ref } });
  const refund = await claim(prisma, { eventName: 'refund.processed', data: { reference: ref } });

  assert.equal(charge.claimed, true);
  assert.equal(refund.claimed, true, 'a refund is not a duplicate of the charge');
});

test('a failed event can be retried and taken over', async () => {
  const prisma = fakePrisma();
  const payload = { subscription_code: 'SUB-2' };
  const first = await claim(prisma, { eventName: 'subscription.disable', data: payload });
  await settle(prisma, first.record.id, { ok: false, error: new Error('db blip') });

  assert.equal(prisma.rows[0].status, STATUS.FAILED);
  assert.equal(prisma.rows[0].last_error, 'db blip');

  const retry = await claim(prisma, { eventName: 'subscription.disable', data: payload });
  assert.equal(retry.claimed, true, 'a Paystack retry of a failed event must be honoured');
  assert.equal(retry.retried, true);
  assert.equal(prisma.rows[0].attempts, 2);
  assert.equal(prisma.rows[0].status, STATUS.CLAIMED);
});

test('once() runs the handler exactly once across retries', async () => {
  const prisma = fakePrisma();
  let sideEffects = 0;
  const details = { eventName: 'charge.success', data: { reference: 'rev_once' } };

  const first = await once(prisma, details, async () => { sideEffects += 1; });
  const second = await once(prisma, details, async () => { sideEffects += 1; });

  assert.equal(first.ran, true);
  assert.equal(second.ran, false);
  assert.equal(sideEffects, 1, 'the side effect happened once, not twice');
});

test('once() settles as failed and rethrows so the caller decides the status', async () => {
  const prisma = fakePrisma();
  await assert.rejects(
    () => once(prisma, { eventName: 'charge.success', data: { reference: 'rev_boom' } }, async () => {
      throw Object.assign(new Error('handler exploded'), { code: 'E_HANDLER' });
    }),
    /handler exploded/,
  );
  assert.equal(prisma.rows[0].status, STATUS.FAILED);
  assert.match(prisma.rows[0].last_error, /handler exploded/);
});

test('settle never throws, so a broken update cannot fail the webhook', async () => {
  const prisma = { webhook_events: { update: async () => { throw new Error('connection reset'); } } };
  await assert.doesNotReject(() => settle(prisma, 'we-x', { ok: true }));
});

test('a claim insert that fails is not silently treated as a duplicate', async () => {
  // The controller distinguishes this case (`degraded`) and processes anyway;
  // the service must surface it rather than pretending the event was handled.
  const prisma = { webhook_events: { create: async () => { throw new Error('relation does not exist'); } } };
  await assert.rejects(() => claim(prisma, { eventName: 'charge.success', data: { reference: 'x' } }), /does not exist/);
});

test('stale claims are released so Paystack retries are accepted', async () => {
  const now = new Date('2026-12-06T12:00:00Z');
  const prisma = fakePrisma({ now });
  const first = await claim(prisma, { eventName: 'charge.success', data: { reference: 'crashed' }, now: new Date('2026-12-06T11:00:00Z') });
  // Never settled: the process died mid-handler.
  assert.equal(prisma.rows[0].status, STATUS.CLAIMED);

  const released = await releaseStaleClaims(prisma, { now, olderThanMs: 10 * 60 * 1000 });
  assert.equal(released.released, 1);
  assert.equal(prisma.rows[0].status, STATUS.FAILED);
  assert.match(prisma.rows[0].last_error, /never settled/);

  // And now the retry is accepted, which is the whole point.
  const retry = await claim(prisma, { eventName: 'charge.success', data: { reference: 'crashed' }, now });
  assert.equal(retry.claimed, true);
  void first;
});

test('a fresh claim is not released as stale', async () => {
  const now = new Date('2026-12-06T12:00:00Z');
  const prisma = fakePrisma({ now });
  await claim(prisma, { eventName: 'charge.success', data: { reference: 'in-progress' }, now });
  const released = await releaseStaleClaims(prisma, { now, olderThanMs: 10 * 60 * 1000 });
  assert.equal(released.released, 0);
});

test('prune drops settled rows past retention and keeps recent ones', async () => {
  const now = new Date('2026-12-06T12:00:00Z');
  const prisma = fakePrisma({ now });
  const old = await claim(prisma, { eventName: 'charge.success', data: { reference: 'old' }, now: new Date('2026-10-01T00:00:00Z') });
  await settle(prisma, old.record.id, { ok: true, now: new Date('2026-10-01T00:00:01Z') });
  const fresh = await claim(prisma, { eventName: 'charge.success', data: { reference: 'fresh' }, now });
  await settle(prisma, fresh.record.id, { ok: true, now });

  const pruned = await prune(prisma, { now, days: 30 });
  assert.equal(pruned.deleted, 1);
  assert.equal(prisma.rows.length, 1);
  assert.equal(prisma.rows[0].dedupe_key, 'charge.success:fresh');
});

test('an unsettled claim is never pruned, however old', async () => {
  const now = new Date('2026-12-06T12:00:00Z');
  const prisma = fakePrisma({ now });
  await claim(prisma, { eventName: 'charge.success', data: { reference: 'stuck' }, now: new Date('2026-01-01T00:00:00Z') });
  const pruned = await prune(prisma, { now, days: 30 });
  assert.equal(pruned.deleted, 0, 'a claim that never settled is evidence, not garbage');
});

// ── Key derivation ─────────────────────────────────────────────────────────

test('the derived key is stable and identifying, per event family', () => {
  assert.equal(dedupeKeyFor('charge.success', { reference: 'RVL-1' }), 'charge.success:RVL-1');
  assert.equal(dedupeKeyFor('refund.processed', { transaction: { reference: 'RVL-1' } }), 'refund.processed:RVL-1');
  assert.equal(dedupeKeyFor('charge.dispute.create', { dispute_code: 'DSP-1' }), 'charge.dispute.create:DSP-1');
  assert.equal(dedupeKeyFor('subscription.disable', { subscription_code: 'SUB-9' }), 'subscription.disable:SUB-9');
});

test('the same payload always derives the same key', () => {
  const payload = { reference: 'RVL-1', amount: 2900 };
  assert.equal(dedupeKeyFor('charge.success', payload), dedupeKeyFor('charge.success', payload));
});

test('a dispute prefers its dispute code over the transaction reference', () => {
  // Both disputes on one charge matter separately; the transaction reference
  // would collapse them into a single event.
  const key = dedupeKeyFor('charge.dispute.create', { dispute_code: 'DSP-7', transaction: { reference: 'RVL-1' } });
  assert.equal(key, 'charge.dispute.create:DSP-7');
});

test('a payload with no identifier still yields a usable key', () => {
  const key = dedupeKeyFor('transfer.success', { amount: 500, status: 'success' });
  assert.match(key, /^transfer\.success:anonymous:500:success$/);
});

test('a null or non-object payload does not throw', () => {
  assert.doesNotThrow(() => dedupeKeyFor('charge.success', null));
  assert.doesNotThrow(() => dedupeKeyFor('charge.success', 'nonsense'));
});
