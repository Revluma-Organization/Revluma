const { test } = require('node:test');
const assert = require('node:assert');

const { resolveSubscriptionState, isWritable, STATE, TRIAL_DAYS } = require('../subscriptionState');

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-06T12:00:00Z');

/** Minimal Prisma double: only the two reads this module performs. */
function fakePrisma({ subscription = null, organization = null } = {}) {
  return {
    subscriptions: { findUnique: async () => subscription },
    organizations: { findUnique: async () => organization },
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
