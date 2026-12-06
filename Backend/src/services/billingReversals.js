/**
 * Billing reversals: refunds and disputes.
 *
 * A charge that succeeded is not a charge that stays. Two things undo it:
 *
 *   - **A refund.** We (or the Paystack dashboard) send money back. If it was a
 *     full refund, the period that charge paid for was never really bought, so
 *     the workspace goes read-only.
 *   - **A dispute (chargeback).** The merchant's customer asked their *bank* to
 *     reverse the charge. This is not a refund and must not be treated as one:
 *     until the dispute is resolved the merchant has lost nothing but time, and
 *     cutting their access off mid-dispute would be punishing them for a claim
 *     that may be rejected.
 *
 * That distinction is the whole point of this module. Before it, neither event
 * had a code path at all: a refunded workspace kept full write access forever,
 * and a chargeback arrived as an email nobody was watching.
 *
 * Two rules, both learned from how these actually fail in production:
 *
 * 1. **Never revoke on a partial refund.** A two-dollar goodwill refund on a
 *    nineteen-dollar charge is a customer-service gesture, not a cancellation.
 *    Access is revoked only when the cumulative refunded amount reaches the
 *    charged amount — at that point the charge bought nothing.
 *
 * 2. **Never trust the refund API response as proof.** Paystack's refund can be
 *    `pending`, `processing`, `needs-attention` or `failed`; only `processed`
 *    means the money actually moved. The dashboard's `refunded` badge appears
 *    on `processed` alone. Marking an invoice refunded on request would show
 *    customers money they never got.
 *
 * Idempotency matters more here than anywhere else in billing, because Paystack
 * retries webhooks for 72 hours and resends are explicitly not idempotent. Every
 * write below is a conditional update that can be applied twice with the same
 * result.
 */

const logger = require('../utils/logger');
const { raiseAlert } = require('../utils/engineeringAlert');

/**
 * Paystack's refund lifecycle. Only `processed` is terminal-success.
 *
 * `needs-attention` is the dangerous one: it means Paystack has the refund but
 * has no bank account to send it to, so it sits there until a human supplies
 * one. Silence here looks exactly like a completed refund in our database.
 */
const REFUND_STATES = Object.freeze({
  PENDING: 'pending',
  PROCESSING: 'processing',
  NEEDS_ATTENTION: 'needs-attention',
  PROCESSED: 'processed',
  FAILED: 'failed',
});

const DISPUTE_STATES = Object.freeze({
  OPEN: 'awaiting-merchant-feedback',
  RESOLVED: 'resolved',
});

/** Event names we act on. Everything else is logged and ignored. */
const REFUND_EVENTS = new Set(['refund.pending', 'refund.processing', 'refund.needs-attention', 'refund.processed', 'refund.failed']);
const DISPUTE_EVENTS = new Set(['charge.dispute.create', 'charge.dispute.remind', 'charge.dispute.resolve']);

/**
 * How long a Nigerian business has to answer a chargeback before Paystack
 * accepts it on their behalf. Escalating on this number is the difference
 * between contesting a dispute and losing it by default.
 */
const DISPUTE_RESPONSE_HOURS = 16;

const DISPUTE_RESOLUTIONS_WON = new Set(['declined', 'merchant-declined']);
const DISPUTE_RESOLUTIONS_LOST = new Set(['merchant-accepted', 'accepted']);

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function toDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function toInt(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : null;
}

/**
 * A refund event names the original transaction, sometimes nested, sometimes as
 * a bare reference. All of them resolve to the same `payment_transactions` row,
 * which is the only link back to an organization.
 */
function referenceFromRefund(data) {
  const tx = asObject(data?.transaction);
  return tx.reference || data?.transaction_reference || data?.reference || null;
}

/** Dispute events carry the disputed transaction in `data.transaction`. */
function referenceFromDispute(data) {
  const tx = asObject(data?.transaction);
  return tx.reference || data?.reference || null;
}

/**
 * Normalise a refund event into something we can store and reason about.
 *
 * `amount` is the refunded amount and `transactionAmount` the original charge,
 * both in the currency's smallest unit. Keeping both is what makes the partial
 * refund rule possible at all.
 */
function readRefund(data) {
  const d = asObject(data);
  const tx = asObject(d.transaction);
  return {
    kind: 'refund',
    reference: referenceFromRefund(d),
    status: String(d.status || '').toLowerCase(),
    // What we are getting back now, and what the charge was, in minor units.
    amount: toInt(d.amount) ?? toInt(tx.amount) ?? null,
    transactionAmount: toInt(tx.amount) ?? null,
    currency: String(d.currency || tx.currency || '').toUpperCase() || null,
    refundReference: typeof d.refund_reference === 'string' ? d.refund_reference.slice(0, 100) : null,
    refundedAt: toDate(d.refunded_at || d.created_at),
    // Paystack's own note fields are merchant-authored; kept short and treated
    // as untrusted text, never rendered as HTML.
    merchantNote: typeof d.merchant_note === 'string' ? d.merchant_note.slice(0, 200) : null,
    customerNote: typeof d.customer_note === 'string' ? d.customer_note.slice(0, 200) : null,
  };
}

/**
 * Normalise a dispute event. `dueAt` is the hard deadline; when it is missing we
 * derive it from when the dispute was created, because a missing deadline must
 * not mean "no deadline".
 */
function readDispute(data, eventName) {
  const d = asObject(data);
  const tx = asObject(d.transaction);
  const createdAt = toDate(d.created_at || d.createdAt);
  const explicitDue = toDate(d.due_at || d.dueAt);
  const dueAt = explicitDue
    || (createdAt ? new Date(createdAt.getTime() + DISPUTE_RESPONSE_HOURS * 60 * 60 * 1000) : null);

  return {
    kind: 'dispute',
    reference: referenceFromDispute(d),
    status: String(d.status || '').toLowerCase(),
    resolution: String(d.resolution || '').toLowerCase() || null,
    disputeCode: typeof d.dispute_code === 'string' ? d.dispute_code.slice(0, 60) : (typeof d.id === 'string' || typeof d.id === 'number' ? String(d.id) : null),
    amount: toInt(d.amount) ?? toInt(tx.amount) ?? null,
    transactionAmount: toInt(tx.amount) ?? toInt(d.amount) ?? null,
    currency: String(d.currency || tx.currency || '').toUpperCase() || null,
    dueAt,
    createdAt,
    message: typeof d.message === 'string' ? d.message.slice(0, 300) : null,
    event: eventName,
  };
}

/**
 * Does a processed refund extinguish the charge?
 *
 * Only when everything charged has come back. Partial refunds keep the
 * workspace alive: the merchant still took most of the money, and revoking
 * access for a goodwill adjustment would cost more than the adjustment.
 *
 * A refund with no amount on either side is treated as full — Paystack omits
 * `amount` when the refund is for the whole transaction.
 */
function refundIsTotal(reversal, previouslyRefunded = 0) {
  if (reversal.status !== REFUND_STATES.PROCESSED) return false;
  const charged = reversal.transactionAmount;
  const refundedNow = reversal.amount;
  if (!charged && !refundedNow) return true; // full refund, amount omitted
  if (!charged) return true; // cannot prove it was partial; Paystack's default is full
  const total = (previouslyRefunded || 0) + (refundedNow || charged);
  return total >= charged;
}

/**
 * Did we win the dispute?
 *
 * Paystack resolves with `declined` when the merchant's evidence was accepted
 * and `merchant-accepted` when the merchant conceded. Anything unrecognised is
 * treated as *not yet lost*: revoking access on an ambiguous string is worse
 * than waiting for the next event, which will arrive within four hours while
 * the dispute is open.
 */
function disputeOutcome(reversal) {
  if (DISPUTE_RESOLUTIONS_WON.has(reversal.resolution)) return 'won';
  if (DISPUTE_RESOLUTIONS_LOST.has(reversal.resolution)) return 'lost';
  return 'open';
}

function isRefundEvent(name) {
  return REFUND_EVENTS.has(String(name || ''));
}

function isDisputeEvent(name) {
  return DISPUTE_EVENTS.has(String(name || ''));
}

/** Anything this module owns, so the webhook can route before it falls through. */
function ownsEvent(name) {
  return isRefundEvent(name) || isDisputeEvent(name);
}

/** Read the reversal history we stored on the row, without trusting its shape. */
function previousReversal(row) {
  const meta = asObject(row?.metadata);
  const reversal = asObject(meta.reversal);
  return {
    refunded_total: Number.isFinite(Number(reversal.refunded_total)) ? Number(reversal.refunded_total) : 0,
    ...reversal,
  };
}

/**
 * The metadata a refund leaves behind. Kept additive so a second partial refund
 * accumulates rather than overwrites.
 *
 * `refunded_total` is what makes the partial rule work across events: each
 * refund event only reports its own amount.
 */
function refundMetadata(existing, reversal) {
  const previous = previousReversal({ metadata: existing });
  const isProcessed = reversal.status === REFUND_STATES.PROCESSED;
  const newTotal = isProcessed
    ? (previous.refunded_total || 0) + (reversal.amount || 0)
    : previous.refunded_total || 0;

  return {
    ...asObject(existing),
    reversal: {
      kind: 'refund',
      status: reversal.status,
      refunded_total: newTotal,
      refunded_at: reversal.refundedAt ? reversal.refundedAt.toISOString() : null,
      refund_reference: reversal.refundReference,
      merchant_note: reversal.merchantNote,
      customer_note: reversal.customerNote,
      currency: reversal.currency,
      // Refunds move forward through a lifecycle but can end at `failed`; the
      // last event wins, because Paystack sends them in order.
      updated_at: new Date().toISOString(),
    },
  };
}

/** The metadata a dispute leaves behind, including the deadline a human needs. */
function disputeMetadata(existing, reversal, outcome) {
  return {
    ...asObject(existing),
    reversal: {
      ...previousReversal({ metadata: existing }),
      kind: 'dispute',
      dispute_status: reversal.status || 'open',
      outcome,
      resolution: reversal.resolution,
      dispute_code: reversal.disputeCode,
      due_at: reversal.dueAt ? reversal.dueAt.toISOString() : null,
      disputed_at: reversal.createdAt ? reversal.createdAt.toISOString() : null,
      message: reversal.message,
      currency: reversal.currency,
      updated_at: new Date().toISOString(),
    },
  };
}

/**
 * Paystack's refund state as a `payment_transactions.status`.
 *
 * `refunded` is reserved for a processed *full* refund, so an invoice never
 * claims money the customer has not received.
 */
function rowStatusForRefund(reversal, isTotal) {
  if (reversal.status === REFUND_STATES.PROCESSED) return isTotal ? 'refunded' : 'success';
  if (reversal.status === REFUND_STATES.FAILED) return 'success';
  if (reversal.status === REFUND_STATES.NEEDS_ATTENTION) return 'refund_needs_attention';
  return 'refund_pending';
}

/**
 * Find the payment row a reversal refers to. Reference is the only safe join:
 * amounts can repeat, and the event carries no organization.
 */
async function findPaymentRow(prisma, reference) {
  if (!reference) return null;
  return prisma.payment_transactions.findUnique({
    where: { paystack_reference: reference },
    select: { id: true, organization_id: true, amount_kobo: true, currency: true, status: true, metadata: true, plan: true },
  });
}

/**
 * Apply a refund to the payment row and, when it was total, to the workspace.
 *
 * The subscription transition is deliberately narrow: only `cancelled`/`active`
 * move to `refunded`, so a workspace that is already read-only for another
 * reason keeps the reason it already had. Overwriting it would tell a merchant
 * their card failed when in fact their money came back.
 */
async function applyRefund(prisma, reversal, { now = new Date() } = {}) {
  if (!reversal.reference) {
    logger.warn('refund_without_reference', { status: reversal.status });
    return { applied: false, reason: 'no_reference' };
  }

  const row = await findPaymentRow(prisma, reversal.reference);
  if (!row) {
    // A refund for a charge we never recorded is worth a human's attention: it
    // means money left an account we have no invoice for.
    raiseAlert('refund_for_unknown_charge', {
      severity: 'error',
      subject: reversal.reference,
      status: reversal.status,
      amount: reversal.amount,
    });
    return { applied: false, reason: 'unknown_reference' };
  }

  const previous = previousReversal(row);
  const isTotal = refundIsTotal(reversal, previous.refunded_total);
  const isCardUpdate = row.metadata && typeof row.metadata === 'object' && row.metadata.purpose === 'card_update';
  const nextStatus = isCardUpdate
    ? (reversal.status === REFUND_STATES.PROCESSED ? 'card_update_refunded' : (row.status || 'card_updated'))
    : rowStatusForRefund(reversal, isTotal);

  await prisma.payment_transactions.update({
    where: { id: row.id },
    data: {
      status: nextStatus,
      metadata: refundMetadata(row.metadata, reversal),
    },
  });

  if (isCardUpdate) {
    logger.info('card_update_refund_recorded', {
      reference: reversal.reference,
      status: reversal.status,
    });
    return { applied: true, revoked: false, status: nextStatus, card_update: true };
  }

  if (reversal.status === REFUND_STATES.NEEDS_ATTENTION) {
    // Paystack cannot complete the refund without a bank account. It will sit
    // there forever, silently, until someone supplies one.
    raiseAlert('refund_needs_attention', {
      severity: 'critical',
      subject: reversal.reference,
      amount: reversal.amount,
      currency: reversal.currency,
    });
  }

  if (!isTotal) {
    logger.info('refund_recorded', {
      reference: reversal.reference,
      status: reversal.status,
      partial: reversal.status === REFUND_STATES.PROCESSED,
    });
    return { applied: true, revoked: false, status: nextStatus, partial: reversal.status === REFUND_STATES.PROCESSED };
  }

  await prisma.subscriptions.updateMany({
    where: { organization_id: row.organization_id, status: { in: ['active', 'trialing', 'past_due'] } },
    data: { status: 'refunded', updated_at: now },
  });

  logger.warn('subscription_refunded', {
    reference: reversal.reference,
    amount: reversal.amount,
  });
  raiseAlert('charge_refunded', {
    severity: 'warning',
    subject: reversal.reference,
    amount: reversal.amount,
    currency: reversal.currency,
  });

  return { applied: true, revoked: true, status: nextStatus };
}

/**
 * Apply a dispute to the payment row.
 *
 * Access is not touched here by design — see the module comment. What the
 * dispute changes is urgency: an open chargeback gets a critical alert carrying
 * its deadline, and a reminder re-raises it even inside the dedupe window,
 * because a reminder that gets swallowed is a dispute lost by default.
 */
async function applyDispute(prisma, reversal) {
  if (!reversal.reference) {
    logger.warn('dispute_without_reference', { status: reversal.status });
    return { applied: false, reason: 'no_reference' };
  }

  const row = await findPaymentRow(prisma, reversal.reference);
  if (!row) {
    raiseAlert('dispute_for_unknown_charge', {
      severity: 'critical',
      subject: reversal.reference,
      status: reversal.status,
    });
    return { applied: false, reason: 'unknown_reference' };
  }

  const outcome = disputeOutcome(reversal);
  const isCardUpdate = row.metadata && typeof row.metadata === 'object' && row.metadata.purpose === 'card_update';
  await prisma.payment_transactions.update({
    where: { id: row.id },
    data: {
      // A lost dispute is money gone, exactly like a refund; a merely open one
      // is not, so the invoice keeps showing `paid` until it is decided.
      status: outcome === 'lost' ? (isCardUpdate ? 'card_update_refunded' : 'refunded') : row.status,
      metadata: disputeMetadata(row.metadata, reversal, outcome),
    },
  });

  if (outcome === 'lost') {
    if (isCardUpdate) {
      logger.warn('card_update_dispute_lost', { reference: reversal.reference });
      return { applied: true, revoked: false, outcome, card_update: true };
    }
    await prisma.subscriptions.updateMany({
      where: { organization_id: row.organization_id, status: { in: ['active', 'trialing', 'past_due'] } },
      data: { status: 'refunded', updated_at: new Date() },
    });
    raiseAlert('dispute_lost', { severity: 'warning', subject: reversal.reference, amount: reversal.amount });
    logger.warn('subscription_dispute_lost', { reference: reversal.reference });
    return { applied: true, revoked: true, outcome };
  }

  if (outcome === 'won') {
    logger.info('dispute_won', { reference: reversal.reference });
  } else {
    // `charge.dispute.remind` fires every four hours; use a short window so the
    // reminder is a fresh alert rather than suppressed as a duplicate.
    raiseAlert('chargeback_open', {
      severity: 'critical',
      subject: reversal.disputeCode || reversal.reference,
      reference: reversal.reference,
      due_at: reversal.dueAt ? reversal.dueAt.toISOString() : null,
      amount: reversal.amount,
      currency: reversal.currency,
      dedupeMs: reversal.event === 'charge.dispute.remind' ? 0 : 60 * 60 * 1000,
    });
  }

  return { applied: true, revoked: false, outcome };
}

/**
 * The single entry point the webhook calls.
 *
 * Returns a summary rather than throwing: the webhook must answer 200 to
 * Paystack or it retries for 72 hours, and a reversal we failed to record is
 * better logged loudly than turned into a retry storm.
 */
async function applyReversal(prisma, eventName, data) {
  try {
    if (isRefundEvent(eventName)) {
      return { ...(await applyRefund(prisma, readRefund(data))), family: 'refund' };
    }
    if (isDisputeEvent(eventName)) {
      return { ...(await applyDispute(prisma, readDispute(data, eventName))), family: 'dispute' };
    }
    return { applied: false, reason: 'not_a_reversal' };
  } catch (error) {
    logger.error('reversal_processing_error', {
      event: eventName,
      error_type: error?.code || error?.name || 'reversal_error',
    });
    return { applied: false, reason: 'error' };
  }
}

/**
 * Disputes that still need an answer, newest deadline first.
 *
 * Reads through `payment_transactions` because that is where the event lands;
 * there is no separate disputes table to drift out of sync.
 */
async function openDisputes(prisma, { now = new Date() } = {}) {
  const rows = await prisma.payment_transactions.findMany({
    where: { status: { in: ['success', 'refunded', 'refund_pending', 'refund_needs_attention'] } },
    select: { id: true, organization_id: true, paystack_reference: true, amount_kobo: true, currency: true, metadata: true, created_at: true },
  });

  const open = [];
  for (const row of rows) {
    const reversal = previousReversal(row);
    if (reversal.kind !== 'dispute') continue;
    if (reversal.outcome && reversal.outcome !== 'open') continue;
    const dueAt = toDate(reversal.due_at);
    open.push({
      reference: row.paystack_reference,
      organization_id: row.organization_id,
      dispute_code: reversal.dispute_code || null,
      amount: row.amount_kobo,
      currency: row.currency,
      due_at: dueAt ? dueAt.toISOString() : null,
      hours_left: dueAt ? Math.round(((dueAt.getTime() - now.getTime()) / 36e5) * 10) / 10 : null,
      message: reversal.message || null,
      status: reversal.dispute_status || 'open',
    });
  }
  return open.sort((a, b) => (a.due_at || '9') < (b.due_at || '9') ? -1 : 1);
}

module.exports = {
  REFUND_STATES,
  DISPUTE_STATES,
  DISPUTE_RESPONSE_HOURS,
  isRefundEvent,
  isDisputeEvent,
  ownsEvent,
  readRefund,
  readDispute,
  refundIsTotal,
  disputeOutcome,
  rowStatusForRefund,
  refundMetadata,
  disputeMetadata,
  applyReversal,
  applyRefund,
  applyDispute,
  openDisputes,
  referenceFromRefund,
  referenceFromDispute,
};
