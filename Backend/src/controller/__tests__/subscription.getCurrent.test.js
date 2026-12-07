// `GET /billing/subscription` is what the dashboard's banner reads on load.
// It has to tell the truth about a workspace that never visits settings, and it
// has to say *why* when the answer is read-only.
//
// Runs without a database: Prisma and the membership lookup are stubbed before
// the controller loads, exactly like billing.records.test.js.
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

// `getCurrent` reads the wall clock itself (the dashboard needs the real
// answer), so relative dates are built from the real clock. Only the historical
// row below is pinned to a literal date.
const NOW = new Date();
const DAY = 24 * 60 * 60 * 1000;
const ORG = '1dc6aa19-9737-4770-a340-ff812a8b139a';

// The real production row for the owner's test workspace on 2026-12-06:
// `status` still `trialing`, `trial_ends_at` four days gone. Nothing writes
// `expired`, which is why the banner was invisible.
const row = {
  id: 'row-1',
  organization_id: ORG,
  plan: 'starter',
  billing_cycle: 'monthly',
  status: 'trialing',
  trial_ends_at: new Date('2026-12-03T21:31:45.008Z'),
  current_period_end: null,
  cancelled_at: null,
  created_at: new Date('2026-08-19T12:41:00Z'),
  updated_at: new Date('2026-08-19T12:41:00Z'),
};

const organization = { id: ORG, company_name: 'Revluma test Store', created_at: new Date('2026-08-19T12:41:00Z') };

const project = (source, select) =>
  source && select ? Object.fromEntries(Object.keys(select).filter((k) => k in source).map((k) => [k, source[k]])) : source;

let subscriptionRow = row;
let organizationRow = organization;
let role = 'owner';

const prisma = {
  subscriptions: { findUnique: async ({ select }) => project(subscriptionRow, select) },
  organizations: { findUnique: async ({ select }) => project(organizationRow, select) },
  organization_members: { findMany: async () => [{ id: 'm1', organization_id: ORG, role, status: 'active' }] },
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

async function call() {
  const res = { statusCode: 0, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  let error = null;
  await controller.getCurrent({ user: { id: 'user-1', tenantId: ORG, email: 'owner@example.test' } }, res, (err) => { error = err; });
  return { res, error };
}

(async () => {
  // 1. The row that shipped the bug: a lapsed trial whose stored status lies.
  let { res, error } = await call();
  assert.equal(error, null);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.status, 'expired', 'date decides, not the stored `trialing`');
  assert.equal(res.body.data.read_only, true);
  assert.equal(res.body.data.days_remaining, 0);
  assert.equal(res.body.data.reason, 'trial_ended');
  assert.equal(res.body.data.trial_ends_at, '2026-12-03T21:31:45.008Z', 'the date the banner reasons from is returned');

  // 2. A live trial still counts down and stays writable.
  subscriptionRow = { ...row, trial_ends_at: new Date(NOW.getTime() + 4 * DAY) };
  ({ res } = await call());
  assert.equal(res.body.data.status, 'trialing');
  assert.equal(res.body.data.read_only, false);
  assert.equal(res.body.data.days_remaining, 4);
  assert.equal(res.body.data.reason, null);

  // 3. A paid subscription is honoured while its period runs.
  subscriptionRow = { ...row, status: 'active', trial_ends_at: null, current_period_end: new Date(NOW.getTime() + 20 * DAY) };
  ({ res } = await call());
  assert.equal(res.body.data.status, 'active');
  assert.equal(res.body.data.read_only, false);

  // 4. A renewal that never landed is read-only, and says it is a renewal.
  subscriptionRow = { ...row, status: 'active', trial_ends_at: null, current_period_end: new Date(NOW.getTime() - DAY) };
  ({ res } = await call());
  assert.equal(res.body.data.status, 'expired');
  assert.equal(res.body.data.reason, 'period_ended', 'a dead card is not a used-up trial');

  // 5. Inside the past_due grace window: writable, with the window surfaced.
  subscriptionRow = { ...row, status: 'past_due', trial_ends_at: new Date(NOW.getTime() - 30 * DAY), updated_at: NOW };
  ({ res } = await call());
  assert.equal(res.body.data.status, 'past_due');
  assert.equal(res.body.data.read_only, false);
  assert.ok(res.body.data.days_remaining >= 1, 'grace days are reported, not zero');

  // 6. Grace exhausted: read-only, and the banner can tell the merchant to fix
  //    the card instead of asking them to buy a plan they already bought.
  subscriptionRow = { ...row, status: 'past_due', trial_ends_at: new Date(NOW.getTime() - 30 * DAY), updated_at: new Date(NOW.getTime() - 10 * DAY) };
  ({ res } = await call());
  assert.equal(res.body.data.status, 'expired');
  assert.equal(res.body.data.read_only, true);
  assert.equal(res.body.data.reason, 'past_due_grace_exhausted');

  // 7. Cancelled is its own state, never conflated with a failed trial.
  subscriptionRow = { ...row, status: 'cancelled' };
  ({ res } = await call());
  assert.equal(res.body.data.status, 'cancelled');
  assert.equal(res.body.data.reason, 'cancelled');

  // 8. No subscription row at all: the trial window comes from the org's
  //    creation date, so signup-and-use merchants are treated the same.
  subscriptionRow = null;
  organizationRow = { ...organization, created_at: new Date(NOW.getTime() - 2 * DAY) };
  ({ res } = await call());
  assert.equal(res.body.data.status, 'trialing', 'no row is "trial not started", not "free forever"');
  assert.equal(res.body.data.read_only, false);
  assert.equal(res.body.data.days_remaining, 5);

  // ...and the same org after its window: expired, still with a reason.
  organizationRow = { ...organization, created_at: new Date(NOW.getTime() - 30 * DAY) };
  ({ res } = await call());
  assert.equal(res.body.data.status, 'expired');
  assert.equal(res.body.data.read_only, true);
  assert.equal(res.body.data.reason, 'trial_ended');

  // 9. A workspace whose organization row is gone cannot prove entitlement.
  //    The controller reports that as an error the client can retry, never as
  //    200-with-nothing (which would leave the banner blank).
  organizationRow = null;
  ({ res, error } = await call());
  assert.ok(error, 'a missing organization surfaces as an error, not an empty 200');
  assert.equal(res.statusCode, 0);

  // 10. Internal billing identifiers stay out of the payload.
  organizationRow = organization;
  subscriptionRow = { ...row, shopify_subscription_gid: 'gid://shopify/AppSubscription/999', shopify_charge_id: '999', amount_cents: 1900 };
  ({ res } = await call());
  const serialized = JSON.stringify(res.body);
  assert.ok(!serialized.includes('gid://shopify/AppSubscription/999'), 'subscription gid is never returned');
  assert.ok(!serialized.includes('"amount_cents"'), 'raw internal amount column is never returned');

  // 11. Billing *state* must not be owner-only.
  //     This endpoint used to require `role === 'owner'`, so every teammate got
  //     a 403 here, the banner had no snapshot, and they hit the 402 gate with
  //     no explanation at all. A plan is a property of the workspace.
  role = 'admin';
  subscriptionRow = row;
  ({ res, error } = await call());
  assert.equal(error, null, 'a teammate can read their workspace plan');
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.status, 'expired');

  // 12. Billing *administration* stays owner-only: nobody but the owner can
  //     pull the org's invoices or the card on file.
  role = 'admin';
  const { getAuthenticatedOrg } = require(path.join(__dirname, '..', 'subscriptionController.js'));
  await assert.rejects(
    () => getAuthenticatedOrg('user-1', ORG),
    (err) => err.statusCode === 403,
    'invoice and card data remain owner-only',
  );

  role = 'owner';
  subscriptionRow = row;
  process.stdout.write('subscription.getCurrent: ok\n');
})().catch((err) => {
  process.stderr.write(`${err.stack}\n`);
  process.exitCode = 1;
});
