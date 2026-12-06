/**
 * Reconciliation: what happens when a webhook never arrives.
 *
 * `/subscriptions/verify/:reference` already lets a merchant recover their own
 * payment by visiting the success page. That only helps a merchant who comes
 * back and clicks. Nobody covers the other cases: a charge succeeded while the
 * tab was closed, a renewal fired into a 502, a webhook was delivered to a URL
 * that had not finished deploying.
 *
 * This job closes that gap by asking Paystack directly, on a schedule, about
 * everything that should have settled and did not.
 *
 * What it looks for:
 *
 * 1. **Pending charges.** A `payment_transactions` row still `pending` whose
 *    reference Paystack now reports as `success`. Verified through the API, then
 *    settled with the same arithmetic `charge.success` uses.
 *
 * 2. **Expired paid periods.** A subscription whose `current_period_end` passed
 *    more than a day ago with no renewal recorded. Either Paystack's retry is
 *    still running (leave it alone) or the merchant has lapsed (the state
 *    resolver already handles it, so this only reports).
 *
 * 3. **Stranded disputes.** Open chargebacks whose deadline passed with no
 *    resolution event. Those are money already lost quietly.
 *
 * The governing principle: **this job never invents a payment.** A row is only
 * marked successful when Paystack's own API says the charge succeeded and the
 * amount and currency match what we asked for. A reconciliation job that trusts
 * its own optimism is a way to give away product.
 */

const axios = require('axios');
const logger = require('../utils/logger');
const { raiseAlert } = require('../utils/engineeringAlert');
const { paystackHeaders } = require('./paystackSubscriptions');

const PAYSTACK_BASE = 'https://api.paystack.co';
const DEFAULT_TIMEOUT_MS = 12000;

/** Only look at charges older than this, so we never race a live checkout. */
const MIN_AGE_MS = 10 * 60 * 1000;

/** Stop chasing pending rows after this long; the reference is dead by then. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

async function paystackVerify(reference, { env = process.env, http = axios } = {}) {
  const key = String(env.PAYSTACK_SECRET_KEY || '').trim();
  if (!key) return { ok: false, reason: 'not_configured' };

  try {
    const res = await http({
      method: 'get',
      url: `${PAYSTACK_BASE}/transaction/verify/${encodeURIComponent(reference)}`,
      headers: paystackHeaders(key),
      timeout: DEFAULT_TIMEOUT_MS,
    });
    const data = res?.data?.data;
    if (!data) return { ok: false, reason: 'empty_response' };
    return {
      ok: true,
      status: String(data.status || '').toLowerCase(),
      amount: Number(data.amount),
      currency: String(data.currency || '').toUpperCase(),
      reference: data.reference || reference,
      paidAt: data.paid_at || data.paidAt || null,
      // Never returned to a client; only used to decide, then dropped.
      channel: data.channel || null,
    };
  } catch (error) {
    const status = error?.response?.status;
    if (status === 404) return { ok: false, reason: 'not_found' };
    return { ok: false, reason: error?.code === 'ECONNABORTED' ? 'timeout' : 'request_failed' };
  }
}

/**
 * A charge we recorded as pending that Paystack now says succeeded.
 *
 * Amount and currency must match the row exactly. A merchant charged $19 for a
 * $29 plan is a real failure mode (stale price, wrong currency default), and
 * silently granting Premium for it hides the bug rather than fixing it.
 */
function canSettle(pendingRow, verified) {
  if (!verified?.ok) return { settle: false, reason: verified?.reason || 'unverified' };
  if (verified.status !== 'success') return { settle: false, reason: `status_${verified.status || 'unknown'}` };
  if (Number(verified.amount) !== Number(pendingRow.amount_kobo)) {
    return { settle: false, reason: 'amount_mismatch' };
  }
  if (String(verified.currency).toUpperCase() !== String(pendingRow.currency || 'USD').toUpperCase()) {
    return { settle: false, reason: 'currency_mismatch' };
  }
  return { settle: true };
}

/**
 * One reconciliation pass.
 *
 * `dryRun` reports without writing, which is how this should first be pointed at
 * production. Every write is conditional (`status: 'pending'`), so two app
 * instances running the pass at once cannot both settle the same row.
 */
async function runReconciliationPass(prisma, {
  now = new Date(),
  env = process.env,
  http = axios,
  verify = paystackVerify,
  dryRun = false,
  logger: log = logger,
  limit = 100,
} = {}) {
  const results = {
    dryRun,
    pending_examined: 0,
    settled: 0,
    still_pending: 0,
    mismatched: 0,
    unverifiable: 0,
    lapsed_periods: 0,
    missing_recurring: 0,
    stranded_disputes: 0,
  };

  // ── 1. Pending charges ────────────────────────────────────────────────────
  const oldest = new Date(now.getTime() - MAX_AGE_MS);
  const newest = new Date(now.getTime() - MIN_AGE_MS);

  const pending = await prisma.payment_transactions.findMany({
    where: {
      status: 'pending',
      created_at: { gte: oldest, lt: newest },
    },
    select: {
      id: true,
      organization_id: true,
      paystack_reference: true,
      amount_kobo: true,
      currency: true,
      plan: true,
      metadata: true,
      created_at: true,
    },
    orderBy: { created_at: 'asc' },
    take: limit,
  });

  results.pending_examined = pending.length;

  for (const row of pending) {
    if (!row.paystack_reference) continue;
    const rowMeta = row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata) ? row.metadata : {};
    // Card-replacement verification charges ($1) must never grant/extend a
    // subscription period or appear as a $1 subscription invoice.
    if (rowMeta.purpose === 'card_update') continue;

    const verified = await verify(row.paystack_reference, { env, http });
    const verdict = canSettle(row, verified);

    if (!verdict.settle) {
      if (verdict.reason === 'amount_mismatch' || verdict.reason === 'currency_mismatch') {
        results.mismatched += 1;
        // A mismatch is never auto-resolved: it means the merchant paid a
        // different amount than we asked for, and only a human can decide
        // whether to honour it.
        raiseAlert('reconciliation_charge_mismatch', {
          severity: 'error',
          subject: row.paystack_reference,
          reason: verdict.reason,
          expected: `${row.amount_kobo} ${row.currency}`,
          charged: `${verified.amount} ${verified.currency}`,
        });
      } else if (['not_configured', 'timeout', 'request_failed'].includes(verdict.reason)) {
        results.unverifiable += 1;
      } else {
        results.still_pending += 1;
      }
      continue;
    }

    if (dryRun) {
      results.settled += 1;
      log.info('reconciliation_dry_run_settle', { reference: row.paystack_reference });
      continue;
    }

    // Conditional update: only a row still `pending` is settled, so this cannot
    // overwrite a refund or a second pass.
    const updated = await prisma.payment_transactions.updateMany({
      where: { id: row.id, status: 'pending' },
      data: {
        status: 'success',
        paystack_event: 'reconciliation.verified',
        metadata: {
          ...(row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata) ? row.metadata : {}),
          settled_by: 'reconciliation',
          settled_at: now.toISOString(),
          paystack_paid_at: verified.paidAt,
        },
      },
    });

    if (updated.count === 1) {
      // Grant the period exactly as the webhook would have.
      const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
      const billing = meta.billing_cycle === 'annual' ? 'annual' : 'monthly';
      const end = new Date(now);
      if (billing === 'annual') end.setFullYear(end.getFullYear() + 1);
      else end.setMonth(end.getMonth() + 1);

      await prisma.subscriptions.updateMany({
        where: { organization_id: row.organization_id },
        data: { status: 'active', current_period_start: now, current_period_end: end, updated_at: now },
      });

      results.settled += 1;
      log.warn('reconciliation_settled_charge', {
        reference: row.paystack_reference,
        // Worth a look: a webhook that never arrived is a symptom.
        note: 'charge was verified directly with Paystack because no webhook settled it',
      });
    }
  }

  // ── 2. Paid periods that ended without a renewal ──────────────────────────
  const staleCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const lapsed = await prisma.subscriptions.findMany({
    where: { status: 'active', current_period_end: { lt: staleCutoff } },
    select: { organization_id: true, current_period_end: true, plan: true },
    take: limit,
  });
  results.lapsed_periods = lapsed.length;
  for (const sub of lapsed) {
    // Not auto-cancelled here: `resolveSubscriptionState` already treats an
    // ended period as read-only, and writing `expired` would destroy the fact
    // that this workspace is a paying customer whose renewal is late.
    log.warn('reconciliation_period_lapsed', {
      organization_id: sub.organization_id,
      period_end: sub.current_period_end?.toISOString?.() || null,
    });
  }

  // ── 3. Paid workspaces with no recurring subscription ─────────────────────
  /**
   * A merchant whose card was charged but whose subscription never got created.
   *
   * Two ways in: Paystack's `/subscription` endpoint failed after a successful
   * charge (the lifecycle logs it and grants access anyway), or the workspace paid
   * before recurring billing existed. Either way the row says `active`, the period
   * will end, and nothing will bill them again — which is the exact failure this
   * whole piece of work exists to remove.
   *
   * Deliberately *reported*, not silently repaired: creating a subscription
   * requires the reusable authorization from the last charge, and re-attaching it
   * without a human looking is how a merchant gets billed for a plan they did not
   * choose after a refund.
   */
  const activeWithoutRecurring = await prisma.subscriptions.findMany({
    where: {
      status: 'active',
      paystack_subscription_code: null,
      current_period_end: { gt: now },
    },
    select: { organization_id: true, plan: true, current_period_end: true, paystack_customer_id: true },
    take: limit,
  });
  results.missing_recurring = activeWithoutRecurring.length;
  for (const sub of activeWithoutRecurring) {
    log.warn('subscription_missing_recurring', {
      organization_id: sub.organization_id,
      plan: sub.plan,
      period_end: sub.current_period_end?.toISOString?.() || null,
      has_customer_code: Boolean(sub.paystack_customer_id),
    });
  }
  if (activeWithoutRecurring.length > 0) {
    raiseAlert('subscription_missing_recurring', {
      severity: 'warning',
      count: activeWithoutRecurring.length,
      reason: 'paid workspaces that will not renew; recurrence must be attached by hand',
    });
  }

  // ── 4. Disputes whose deadline passed unresolved ──────────────────────────
  const { openDisputes } = require('./billingReversals');
  const disputes = await openDisputes(prisma, { now });
  for (const dispute of disputes) {
    if (dispute.hours_left !== null && dispute.hours_left < -24) {
      results.stranded_disputes += 1;
      raiseAlert('dispute_deadline_missed', {
        severity: 'critical',
        subject: dispute.dispute_code || dispute.reference,
        hours_left: dispute.hours_left,
        amount: dispute.amount,
      });
    }
  }

  return results;
}

module.exports = {
  MIN_AGE_MS,
  MAX_AGE_MS,
  paystackVerify,
  canSettle,
  runReconciliationPass,
};
