/**
 * Claim every webhook delivery exactly once.
 *
 * Idempotency in this codebase used to be implicit and accidental:
 * `payment_transactions.paystack_reference` is unique, so a retried
 * `charge.success` hit the constraint and was skipped. That covered exactly one
 * event out of the ones Paystack sends. `subscription.disable`,
 * `invoice.payment_failed` and `charge.dispute.*` carry no reference, so a
 * retried delivery re-ran its write, and nothing about that was recorded
 * anywhere a person could look.
 *
 * Mostly harmless today, because those writes are `updateMany` to a single
 * value. Permanently unsafe the moment a handler sends an email, moves money or
 * calls Paystack. Dunning emails and reconciliation both do.
 *
 * The protocol is claim / run / settle:
 *
 *   claim()    insert a row keyed by the event's identity. A unique violation
 *              means someone already has it, so this delivery is skipped.
 *   settle()   mark it processed or failed, with the reason.
 *
 * A claim that is never settled (the process died mid-handler) is left as
 * `claimed` with an old `received_at`. `reclaimStale` finds those, which is the
 * only way a crash mid-processing avoids either losing the event forever or
 * double-applying it.
 */

const logger = require('../utils/logger');

const STATUS = Object.freeze({
  CLAIMED: 'claimed',
  PROCESSED: 'processed',
  FAILED: 'failed',
});

/** Paystack retries for 72 hours; keep rows well past that, then drop them. */
const RETENTION_DAYS = 30;

/**
 * How long a claim may sit unsettled before it is considered abandoned.
 *
 * Handlers are quick (a few database writes). Ten minutes is far longer than
 * any healthy handler and far shorter than Paystack's retry window, so a crashed
 * delivery is retried by Paystack before we ever need to force a reclaim.
 */
const STALE_CLAIM_MS = 10 * 60 * 1000;

function toDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * The event's business identity.
 *
 * Paystack's event id is authoritative when present. When it is missing — older
 * deliveries, hand-replayed payloads, test fixtures — fall back to what the
 * event is *about*: name plus whichever identifier the payload carries. That
 * combination is stable across retries, which is the only property dedupe needs.
 *
 * Deliberately no timestamp in the key. A key that changes between retries
 * deduplicates nothing.
 */
function dedupeKeyFor(eventName, data = {}) {
  const d = data && typeof data === 'object' ? data : {};
  const tx = d.transaction && typeof d.transaction === 'object' ? d.transaction : {};

  const reference = tx.reference || d.reference || d.transaction_reference || null;
  const disputeCode = d.dispute_code || null;
  const invoiceId = d.invoice_number || d.id || null;
  const subscriptionCode = d.subscription_code || d.code || null;

  /**
   * A refund's own id, and why it has to come before the reference.
   *
   * A refund payload puts the *original transaction* under `data.transaction`,
   * so keying on its reference means two separate partial refunds against one
   * charge derive the same key. The second is dropped as a duplicate, and a
   * merchant who was refunded $10 and then $19 only ever has the first recorded.
   */
  const isRefund = /^refund\./.test(eventName);
  const refundId = d.refund_reference || (isRefund ? d.id : null) || null;

  // The most specific identifier the payload offers, in the order that
  // distinguishes the event families.
  const subject = disputeCode || refundId || reference || invoiceId || subscriptionCode;

  if (!subject) {
    // No identifier at all. Include the amount so two genuinely different
    // anonymous events do not collapse into one, and accept that a retry of an
    // anonymous event is indistinguishable from a new one. Paystack always sends
    // an id, so this path is for odd replays only.
    return `${eventName}:anonymous:${d.amount ?? ''}:${d.status ?? ''}`;
  }
  return `${eventName}:${subject}`;
}

/**
 * Try to claim a delivery.
 *
 * Returns `{ claimed: true, record }` for the first delivery and
 * `{ claimed: false, reason }` for every retry. Never throws for a duplicate —
 * that is the expected case, not an error.
 *
 * A previously *failed* event is claimable again: Paystack retrying something we
 * could not process is exactly what we want, and refusing it would make a
 * transient database error permanent.
 */
async function claim(prisma, { eventName, eventId = null, data = {}, provider = 'paystack', now = new Date() }) {
  if (!eventName) return { claimed: false, reason: 'no_event_name' };

  const dedupeKey = dedupeKeyFor(eventName, data);
  const organizationId = data?.metadata?.organization_id || null;

  try {
    const record = await prisma.webhook_events.create({
      data: {
        provider,
        event_id: eventId == null ? null : String(eventId),
        event_name: String(eventName).slice(0, 120),
        dedupe_key: dedupeKey.slice(0, 300),
        status: STATUS.CLAIMED,
        attempts: 1,
        organization_id: typeof organizationId === 'string' ? organizationId : null,
        first_seen_at: now,
        received_at: now,
      },
      select: { id: true, status: true, attempts: true },
    });
    return { claimed: true, record, dedupeKey };
  } catch (error) {
    if (error?.code !== 'P2002') throw error;

    // Already recorded. If it previously failed, take it over: Paystack is
    // retrying something we could not finish, and that retry is valuable.
    const existing = await prisma.webhook_events.findUnique({
      where: { provider_dedupe_key: { provider, dedupe_key: dedupeKey } },
      select: { id: true, status: true, attempts: true },
    });
    if (!existing) return { claimed: false, reason: 'duplicate' };
    if (existing.status !== STATUS.FAILED) {
      return { claimed: false, reason: existing.status === STATUS.PROCESSED ? 'already_processed' : 'in_flight' };
    }

    const retaken = await prisma.webhook_events.update({
      where: { id: existing.id },
      // Only a row still in `failed` is taken over, so two concurrent retries
      // cannot both win.
      data: { status: STATUS.CLAIMED, attempts: { increment: 1 }, last_error: null, completed_at: null },
      select: { id: true, status: true, attempts: true },
    }).catch((retryError) => {
      if (retryError?.code === 'P2025') return null;
      throw retryError;
    });

    if (!retaken) return { claimed: false, reason: 'duplicate' };
    logger.info('webhook_event_retaken', { event: eventName, attempts: retaken.attempts });
    return { claimed: true, record: retaken, dedupeKey, retried: true };
  }
}

/** Mark a claim finished. Never throws: the webhook must still answer 200. */
async function settle(prisma, recordId, { ok, error = null, now = new Date() } = {}) {
  if (!recordId) return;
  try {
    await prisma.webhook_events.update({
      where: { id: recordId },
      data: {
        status: ok ? STATUS.PROCESSED : STATUS.FAILED,
        last_error: ok ? null : String(error?.message || error || 'unknown').slice(0, 500),
        completed_at: now,
      },
    });
  } catch (updateError) {
    logger.warn('webhook_event_settle_failed', {
      error_type: updateError?.code || updateError?.name || 'settle_error',
    });
  }
}

/**
 * Claim, run, settle — the shape every handler should use.
 *
 * Returns `{ ran: true, result }` when the handler executed and `{ ran: false,
 * reason }` when the delivery was a duplicate. A throwing handler settles the
 * claim as failed and rethrows, so the caller decides the HTTP status; the row
 * keeps the reason either way.
 */
async function once(prisma, details, run) {
  const claimResult = await claim(prisma, details);
  if (!claimResult.claimed) {
    logger.info('webhook_duplicate_skipped', {
      event: details.eventName,
      reason: claimResult.reason,
    });
    return { ran: false, reason: claimResult.reason };
  }

  try {
    const result = await run(claimResult);
    await settle(prisma, claimResult.record.id, { ok: true });
    return { ran: true, result };
  } catch (error) {
    await settle(prisma, claimResult.record.id, { ok: false, error });
    throw error;
  }
}

/**
 * Claims left unsettled by a crash, older than the staleness window.
 *
 * These are the events that neither succeeded nor failed: the process died
 * between the insert and the settle. Paystack will retry them, and the retry
 * finds `claimed` and is skipped — so without this they would be lost.
 */
async function findStaleClaims(prisma, { now = new Date(), olderThanMs = STALE_CLAIM_MS } = {}) {
  const cutoff = new Date(now.getTime() - olderThanMs);
  return prisma.webhook_events.findMany({
    where: { status: STATUS.CLAIMED, received_at: { lt: cutoff } },
    select: { id: true, event_name: true, dedupe_key: true, received_at: true, attempts: true },
    orderBy: { received_at: 'asc' },
    take: 100,
  });
}

/**
 * Release abandoned claims so Paystack's next retry is accepted.
 *
 * Marking them `failed` rather than deleting is deliberate: the row keeps the
 * fact that a delivery was received and never finished, which is what an
 * operator needs to see. `claim()` takes over failed rows.
 */
async function releaseStaleClaims(prisma, { now = new Date(), olderThanMs = STALE_CLAIM_MS } = {}) {
  const stale = await findStaleClaims(prisma, { now, olderThanMs });
  let released = 0;
  for (const row of stale) {
    try {
      await prisma.webhook_events.update({
        where: { id: row.id },
        data: {
          status: STATUS.FAILED,
          last_error: 'abandoned: claimed but never settled',
          completed_at: now,
        },
      });
      released += 1;
    } catch {
      // Another instance got there first; nothing to do.
    }
  }
  return { released, examined: stale.length };
}

/** Drop rows past retention. Small table, but it only ever grows otherwise. */
async function prune(prisma, { now = new Date(), days = RETENTION_DAYS } = {}) {
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const result = await prisma.webhook_events.deleteMany({
    where: { received_at: { lt: cutoff }, status: { in: [STATUS.PROCESSED, STATUS.FAILED] } },
  });
  return { deleted: result?.count ?? 0, cutoff };
}

/** Recent failures, for an operator asking "what has Paystack sent that we dropped?" */
async function recentFailures(prisma, { limit = 50 } = {}) {
  return prisma.webhook_events.findMany({
    where: { status: STATUS.FAILED },
    select: { id: true, event_name: true, dedupe_key: true, attempts: true, last_error: true, received_at: true },
    orderBy: { received_at: 'desc' },
    take: limit,
  });
}

module.exports = {
  STATUS,
  RETENTION_DAYS,
  STALE_CLAIM_MS,
  dedupeKeyFor,
  claim,
  settle,
  once,
  findStaleClaims,
  releaseStaleClaims,
  prune,
  recentFailures,
  toDate,
};
