/**
 * The single answer to "can this workspace use Revluma right now?"
 *
 * Before this module, nothing asked that question. `subscriptions.trial_ends_at`
 * was written when a merchant started a trial and then nothing ever read it
 * again: there was no job to expire a trial, and no gate to enforce one. A
 * merchant could trial for a year, and one who never clicked "upgrade" had no
 * subscription row at all, so `status` was undefined rather than `trialing`.
 *
 * Two rules follow from that, and both matter:
 *
 * 1. **Expiry is computed, never stored.** A `status` column can only be
 *    trusted if something keeps it current, and no scheduler does. Reading
 *    `trial_ends_at` and comparing it to now is always correct, costs nothing,
 *    and cannot drift. A stored status is still honoured where it is definite
 *    (`active`, `cancelled`), because those are written by the billing
 *    controller on a real event rather than by the passage of time.
 *
 * 2. **No row means the trial has not started, not that it never existed.**
 *    Treating a missing row as "expired" would lock out every merchant who
 *    signed up and used the product without clicking upgrade — which, today,
 *    is all of them. The anchor is the organization's `created_at`, so a
 *    workspace gets its trial window from the day it was created whether or not
 *    anyone ever visited the billing page.
 *
 * Read-only, not locked. An expired workspace keeps full read access to the
 * findings, KPIs and history it already generated; only the endpoints that
 * create new work are gated. Locking a merchant out of data they already paid
 * attention to creates churn, and Shopify webhooks keep syncing either way, so
 * returning is a matter of paying rather than rebuilding months of history.
 */

const TRIAL_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** States a workspace can be in, in the order the UI cares about them. */
const STATE = Object.freeze({
  ACTIVE: 'active',       // paid and current
  TRIALING: 'trialing',   // inside the free window
  EXPIRED: 'expired',     // trial over, never paid
  CANCELLED: 'cancelled', // paid before, stopped
});

/** States that permit creating new work. */
const WRITABLE_STATES = new Set([STATE.ACTIVE, STATE.TRIALING]);

function isWritable(state) {
  return WRITABLE_STATES.has(state);
}

/**
 * Whole days left in the trial, floored at 0. Used for the nag banner so the
 * merchant sees "3 days left" rather than an ISO timestamp.
 */
function daysRemaining(endsAt, now) {
  if (!endsAt) return 0;
  return Math.max(0, Math.ceil((endsAt.getTime() - now.getTime()) / DAY_MS));
}

/**
 * Resolve the state of one workspace.
 *
 * @param prisma  the Prisma client, passed in so this stays testable
 * @param {string} organizationId
 * @param {Date}   [now] injectable clock; tests must not depend on wall time
 */
async function resolveSubscriptionState(prisma, organizationId, now = new Date()) {
  const [subscription, organization] = await Promise.all([
    prisma.subscriptions.findUnique({
      where: { organization_id: organizationId },
      select: { status: true, trial_ends_at: true, plan: true, current_period_end: true },
    }),
    prisma.organizations.findUnique({
      where: { id: organizationId },
      select: { created_at: true },
    }),
  ]);

  // A workspace with no organization row cannot be resolved; treat it as
  // expired rather than throwing, because this runs on the request path and a
  // 500 here would take down every endpoint for a data-consistency bug.
  if (!organization) {
    return { state: STATE.EXPIRED, writable: false, days_remaining: 0, source: 'no_organization' };
  }

  const storedStatus = String(subscription?.status || '').toLowerCase();

  // A paid subscription is the only stored status worth trusting outright: it
  // is written when a charge succeeds or a webhook confirms one, not by time.
  if (storedStatus === 'active') {
    const periodEnd = subscription.current_period_end ? new Date(subscription.current_period_end) : null;
    // If a period end is recorded and has passed, the renewal simply has not
    // landed yet. Stay writable through the grace window a failed retry needs,
    // rather than cutting off a paying merchant mid-renewal.
    if (!periodEnd || periodEnd.getTime() > now.getTime()) {
      return {
        state: STATE.ACTIVE,
        writable: true,
        days_remaining: null,
        plan: subscription.plan || null,
        source: 'subscriptions.status',
      };
    }
    return {
      state: STATE.EXPIRED,
      writable: false,
      days_remaining: 0,
      plan: subscription.plan || null,
      source: 'period_ended',
    };
  }

  if (storedStatus === 'cancelled' || storedStatus === 'canceled') {
    return { state: STATE.CANCELLED, writable: false, days_remaining: 0, source: 'subscriptions.status' };
  }

  // Trial end: the row's own date wins when present. Without a row, the trial
  // window starts at the organization's creation, so signup-and-use merchants
  // are treated exactly like those who visited the billing page.
  const trialEndsAt = subscription?.trial_ends_at
    ? new Date(subscription.trial_ends_at)
    : organization.created_at
      ? new Date(new Date(organization.created_at).getTime() + TRIAL_DAYS * DAY_MS)
      : null;

  if (!trialEndsAt) {
    // No row and no creation timestamp: cannot prove entitlement, so do not
    // grant write access. Reads stay open regardless.
    return { state: STATE.EXPIRED, writable: false, days_remaining: 0, source: 'undetermined' };
  }

  if (trialEndsAt.getTime() > now.getTime()) {
    return {
      state: STATE.TRIALING,
      writable: true,
      days_remaining: daysRemaining(trialEndsAt, now),
      trial_ends_at: trialEndsAt.toISOString(),
      plan: subscription?.plan || null,
      source: subscription?.trial_ends_at ? 'subscriptions.trial_ends_at' : 'organization.created_at',
    };
  }

  return {
    state: STATE.EXPIRED,
    writable: false,
    days_remaining: 0,
    trial_ends_at: trialEndsAt.toISOString(),
    source: subscription?.trial_ends_at ? 'subscriptions.trial_ends_at' : 'organization.created_at',
  };
}

module.exports = {
  STATE,
  TRIAL_DAYS,
  resolveSubscriptionState,
  isWritable,
  daysRemaining,
};
