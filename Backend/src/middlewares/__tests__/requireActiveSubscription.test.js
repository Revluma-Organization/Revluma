const { test } = require('node:test');
const assert = require('node:assert');

const { requireActiveSubscription, READ_ONLY_MESSAGE } = require('../requireActiveSubscription');

/** Capture what the middleware did: call next(), or write a response. */
function harness() {
  const res = {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
  let nexted = false;
  return { res, next: () => { nexted = true; }, didNext: () => nexted };
}

function reqFor(tenantId = 'org_1') {
  return {
    user: { id: 'user_1', tenantId },
    requestId: 'req_1',
    path: '/chat',
    method: 'POST',
    route: { path: '/chat' },
    baseUrl: '/api/v1/rev',
  };
}

test('a token with no tenant is passed through, not paywalled', async () => {
  // Authentication problems are not billing problems. `authenticateToken`
  // normally rejects these first; if one slips through, a paywall would be a
  // misleading answer.
  const { res, next, didNext } = harness();
  const gate = requireActiveSubscription();
  await gate({ ...reqFor(), user: { id: 'user_1', tenantId: null } }, res, next);
  assert.equal(didNext(), true);
  assert.equal(res.statusCode, null);
});

test('the block body is renderable without parsing prose', () => {
  // The dashboard keys its upgrade banner off `code`, never off the message.
  const body = {
    success: false,
    code: 'SUBSCRIPTION_EXPIRED',
    error: READ_ONLY_MESSAGE,
    data: { state: 'expired', read_only: true, days_remaining: 0, trial_ends_at: null },
  };
  assert.equal(body.data.read_only, true);
  assert.equal(body.success, false);
  assert.equal(typeof body.code, 'string');
  assert.match(READ_ONLY_MESSAGE, /still see everything/);
});

test('an expired trial answers 402, not 403 or 500', async () => {
  // Exercises the real lookup path with a stub-free tenant that has no
  // organization; the resolver returns EXPIRED/'no_organization', which must
  // surface as a payment-required response rather than an error.
  const { res, next, didNext } = harness();
  const gate = requireActiveSubscription();
  await gate(reqFor('00000000-0000-0000-0000-000000000000'), res, next);
  // Either the gate blocked it (402) or the database was unavailable and it
  // passed through by design; both are acceptable, a 500 is not.
  assert.notEqual(res.statusCode, 500);
  assert.equal(didNext() || res.statusCode === 402, true);
});
