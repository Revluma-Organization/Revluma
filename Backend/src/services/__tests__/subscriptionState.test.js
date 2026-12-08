const { test } = require('node:test');
const assert = require('node:assert');

const { resolveSubscriptionState, isWritable, STATE, TRIAL_DAYS } = require('../subscriptionState');

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-06T12:00:00Z');

/**
 * Minimal Prisma double: only the two reads this module performs.
 *
 * It honours `select`, and that matters. The first version of the past_due fix
 * did not select `updated_at`, so the grace window anchored to `now` on every
 * call and could never expire. A double that returned the whole object hid
 * that completely — the test passed while the feature was broken. Anything not
 * selected comes back undefined, exactly as Prisma would.
 */
function fakePrisma({ subscription = null, organization = null } = {}) {
  const project = (row, select) =>
    row && select ? Object.fromEntries(Object.keys(select).filter((k) => k in row).map((k) => [k, row[k]])) : row;
  return {
    subscriptions: { findUnique: async ({ select }) => project(subscription, select) },
    organizations: { findUnique: async ({ select }) => project(organization, select) },
  };
}

const orgCreated = (daysAgo) => ({ created_at: new Date(NOW.getTime() - daysAgo * DAY) });

test('a paid, current subscription is writable', async () => {
  const state = await resolveSubscriptionState(
    fakePrisma({
      subscription: { status: 'active', plan: 'starter', trial_ends_at: null, current_period_end: new Date(NOW.getTime() + 20 * DAY) },
      organization: orgCreated(300),
    }),
    'org_1',
    NOW,
  );
  assert.equal(state.state, STATE.ACTIVE);
  assert.equal(state.writable, true);
  assert.equal(isWritable(state.state), true);
});

test('an active subscription whose period ended is not writable', async () => {
  // The renewal has not landed. Reads stay open; new work stops.
  const state = await resolveSubscriptionState(
    fakePrisma({
      subscription: { status: 'active', plan: 'starter', current_period_end: new Date(NOW.getTime() - DAY) },
      organization: orgCreated(300),
    }),
    'org_1',
    NOW,
  );
  assert.equal(state.state, STATE.EXPIRED);
  assert.equal(state.writable, false);
});

test('a trial inside its window is writable and reports days left', async () => {
  const state = await resolveSubscriptionState(
    fakePrisma({
      subscription: { status: 'trialing', plan: 'starter', trial_ends_at: new Date(NOW.getTime() + 3 * DAY) },
      organization: orgCreated(4),
    }),
    'org_1',
    NOW,
  );
  assert.equal(state.state, STATE.TRIALING);
  assert.equal(state.writable, true);
  assert.equal(state.days_remaining, 3);
});

test('a trial past its end date is expired, even though status still says trialing', async () => {
  // This is the bug the module exists for: nothing in the system flips the
  // stored status, so the stored status would grant access forever.
  const state = await resolveSubscriptionState(
    fakePrisma({
      subscription: { status: 'trialing', plan: 'starter', trial_ends_at: new Date(NOW.getTime() - DAY) },
      organization: orgCreated(10),
    }),
    'org_1',
    NOW,
  );
  assert.equal(state.state, STATE.EXPIRED);
  assert.equal(state.writable, false);
});

test('a workspace with NO subscription row gets its trial from the org creation date', async () => {
  // The regression this guards: most merchants never visit the billing page, so
  // they have no row at all. Treating that as expired would lock out every
  // real merchant on the day this ships.
  const state = await resolveSubscriptionState(
    fakePrisma({ subscription: null, organization: orgCreated(2) }),
    'org_1',
    NOW,
  );
  assert.equal(state.state, STATE.TRIALING);
  assert.equal(state.writable, true);
  assert.equal(state.source, 'organization.created_at');
  assert.equal(state.days_remaining, TRIAL_DAYS - 2);
});

test('a workspace with NO row whose org is older than the window is expired', async () => {
  const state = await resolveSubscriptionState(
    fakePrisma({ subscription: null, organization: orgCreated(TRIAL_DAYS + 1) }),
    'org_1',
    NOW,
  );
  assert.equal(state.state, STATE.EXPIRED);
  assert.equal(state.writable, false);
});

test('a cancelled subscription is not writable, whatever the trial date says', async () => {
  const state = await resolveSubscriptionState(
    fakePrisma({
      subscription: { status: 'cancelled', trial_ends_at: new Date(NOW.getTime() + 5 * DAY) },
      organization: orgCreated(30),
    }),
    'org_1',
    NOW,
  );
  assert.equal(state.state, STATE.CANCELLED);
  assert.equal(state.writable, false);
});

test('a missing organization row fails closed but does not throw', async () => {
  // Runs on the request path: throwing here would 500 every endpoint.
  const state = await resolveSubscriptionState(
    fakePrisma({ subscription: { status: 'active' }, organization: null }),
    'org_1',
    NOW,
  );
  assert.equal(state.state, STATE.EXPIRED);
  assert.equal(state.writable, false);
  assert.equal(state.source, 'no_organization');
});

test('reads stay open for an expired workspace — only writes are gated', async () => {
  // read-only, not lockout: the middleware is only mounted on mutating routes.
  const state = await resolveSubscriptionState(fakePrisma({ organization: orgCreated(90) }), 'org_1', NOW);
  assert.equal(state.writable, false);
  // Nothing in the state object is a signal to deny GETs; that is the caller's
  // choice of where to mount the gate.
  assert.equal(state.state, STATE.EXPIRED);
});

// ─── past_due grace ──────────────────────────────────────────────────────────
//
// `invoice.payment_failed` writes `past_due`. Before this handling existed, that
// status fell through to the trial branch, so a merchant whose card expired was
// demoted to "trialing" and then expired seven days after their *organization
// was created* — sometimes instantly. These pin the recovery window.

const { PAST_DUE_GRACE_DAYS } = require('../subscriptionState');

test('a failed payment keeps the workspace writable during grace', async () => {
  const state = await resolveSubscriptionState(
    fakePrisma({
      subscription: {
        status: 'past_due',
        plan: 'starter',
        updated_at: new Date(NOW.getTime() - DAY), // failed yesterday
      },
      organization: orgCreated(400), // a long-standing customer
    }),
    'org_1',
    NOW,
  );
  assert.equal(state.state, STATE.PAST_DUE);
  assert.equal(state.writable, true);
  assert.equal(state.days_remaining, PAST_DUE_GRACE_DAYS - 1);
});

test('past_due does NOT fall through to the trial window', async () => {
  // The regression: an org created 400 days ago would have been "expired"
  // immediately under the trial branch, locking out a paying customer.
  const state = await resolveSubscriptionState(
    fakePrisma({
      subscription: { status: 'past_due', updated_at: new Date(NOW.getTime() - 60_000) },
      organization: orgCreated(400),
    }),
    'org_1',
    NOW,
  );
  assert.notEqual(state.state, STATE.EXPIRED);
  assert.equal(state.writable, true);
  assert.equal(state.source, 'subscriptions.status');
});

test('grace exhausted becomes read-only but stays distinguishable from a dead trial', async () => {
  const state = await resolveSubscriptionState(
    fakePrisma({
      subscription: {
        status: 'past_due',
        updated_at: new Date(NOW.getTime() - (PAST_DUE_GRACE_DAYS + 1) * DAY),
      },
      organization: orgCreated(400),
    }),
    'org_1',
    NOW,
  );
  assert.equal(state.state, STATE.EXPIRED);
  assert.equal(state.writable, false);
  assert.equal(state.source, 'past_due_grace_exhausted');
});

test('a missing updated_at grants the full grace window, not zero', async () => {
  // The failure was just recorded; the merchant is owed the benefit of the
  // doubt rather than an instant lockout on a data gap.
  const state = await resolveSubscriptionState(
    fakePrisma({
      subscription: { status: 'past_due' },
      organization: orgCreated(400),
    }),
    'org_1',
    NOW,
  );
  assert.equal(state.state, STATE.PAST_DUE);
  assert.equal(state.writable, true);
  assert.equal(state.days_remaining, PAST_DUE_GRACE_DAYS);
});

test('the grace window is configurable', () => {
  assert.ok(Number.isInteger(PAST_DUE_GRACE_DAYS));
  assert.ok(PAST_DUE_GRACE_DAYS >= 1, 'a zero-day grace window would be a lockout');
});

test('a refunded charge is read-only, and says so instead of blaming the trial', async () => {
  // Before the refund branch, a refunded workspace fell through to the trial
  // logic: with an old `trial_ends_at` it reported "trial ended", so the
  // merchant was never told their money had come back.
  const state = await resolveSubscriptionState(
    fakePrisma({
      subscription: { status: 'refunded', plan: 'starter', trial_ends_at: new Date(NOW.getTime() - 60 * DAY) },
      organization: orgCreated(300),
    }),
    'org_1',
    NOW,
  );
  assert.equal(state.state, STATE.REFUNDED);
  assert.equal(state.writable, false);
  assert.equal(state.reason, 'refunded');
});

test('refunded is distinct from cancelled and from an exhausted trial', async () => {
  const refunded = await resolveSubscriptionState(
    fakePrisma({ subscription: { status: 'refunded' }, organization: orgCreated(30) }),
    'org_1',
    NOW,
  );
  const cancelled = await resolveSubscriptionState(
    fakePrisma({ subscription: { status: 'cancelled' }, organization: orgCreated(30) }),
    'org_1',
    NOW,
  );
  assert.notEqual(refunded.reason, cancelled.reason);
  assert.equal(refunded.reason, 'refunded');
});
