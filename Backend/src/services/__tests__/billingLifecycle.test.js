// Recurring billing. Before this module nothing renewed a subscription:
// `paystack_subscription_code` was never written, every charge was one-off, and
// a plan change was a 409 pointing at an endpoint that did not exist.
const { test } = require('node:test');
const assert = require('node:assert');

const {
  priceSubscription,
  addCycle,
  changePlan,
  cancelSubscription,
  quoteChange,
  startRecurringSubscription,
  cardUpdateLink,
} = require('../billingLifecycle');
const { ensurePaystackPlan, createPaystackSubscription } = require('../paystackSubscriptions');

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-06T12:00:00Z');

function sub(overrides = {}) {
  return {
    id: 'sub-1',
    organization_id: 'org-1',
    plan: 'starter',
    billing_cycle: 'monthly',
    status: 'active',
    current_period_start: new Date('2026-12-01T00:00:00Z'),
    current_period_end: new Date('2027-01-01T00:00:00Z'),
    paystack_subscription_code: 'SUB_old',
    paystack_email_token: 'tok_old',
    paystack_customer_id: 'CUS_1',
    credit_balance_minor: 0,
    ...overrides,
  };
}

function fakePrisma(initial = {}) {
  const row = sub(initial);
  const writes = [];
  return {
    row,
    writes,
    subscriptions: {
      findUnique: async ({ select } = {}) => {
        if (!select) return { ...row };
        // Honour `select`, as the real client does — a test double that returns
        // whole rows hides reads of columns the caller never asked for.
        return Object.fromEntries(Object.keys(select).filter((k) => k in row).map((k) => [k, row[k]]));
      },
      findFirst: async () => ({ organization_id: row.organization_id }),
      updateMany: async ({ data }) => { writes.push(data); Object.assign(row, data); return { count: 1 }; },
      update: async ({ data }) => { writes.push(data); Object.assign(row, data); return { ...row }; },
    },
    payment_transactions: {
      findFirst: async () => null,
      create: async ({ data }) => data,
      count: async () => 0,
      aggregate: async () => ({ _sum: { amount_kobo: 0 } }),
    },
    paystack_plans: {
      findUnique: async ({ where }) => {
        const key = where.plan_billing_cycle_currency_amount_minor;
        return row.paystack_plan_code && key.amount_minor === 1900 ? { plan_code: row.paystack_plan_code, active: true } : null;
      },
      create: async ({ data }) => data,
    },
  };
}

/** Records the order of Paystack calls, because the order is the safety property. */
function recorder(overrides = {}) {
  const calls = [];
  return {
    calls,
    client: {
      ensurePaystackPlan: async ({ plan, billingCycle, amountMinor }) => {
        calls.push('ensure_plan');
        return { planCode: `PLN_${plan}_${billingCycle}_${amountMinor}` };
      },
      createPaystackSubscription: async ({ startDate }) => {
        calls.push('create_subscription');
        return { subscriptionCode: 'SUB_new', emailToken: 'tok_new', nextPaymentAt: startDate ? new Date(startDate) : null };
      },
      disablePaystackSubscription: async () => {
        calls.push('disable_old');
        return { disabled: true };
      },
      createManageLink: async () => {
        calls.push('manage_link');
        return 'https://paystack.test/manage/abc';
      },
      ...overrides,
    },
  };
}

// ── Pricing ────────────────────────────────────────────────────────────────

test('credit is applied before tax, and capped at the charge', () => {
  const full = priceSubscription({ plan: 'starter', billingCycle: 'monthly', baseAmountMinor: 1900, creditBalanceMinor: 0, country: 'NG' });
  assert.equal(full.net_minor, 1900);
  assert.equal(full.tax_minor, 143);

  const partly = priceSubscription({ plan: 'starter', billingCycle: 'monthly', baseAmountMinor: 1900, creditBalanceMinor: 500, country: 'NG' });
  assert.equal(partly.credit_applied_minor, 500);
  assert.equal(partly.net_minor, 1400);
  // 7.5% of 1400, not of 1900: tax is on money actually taken.
  assert.equal(partly.tax_minor, 105);
  assert.equal(partly.total_minor, 1505);
});

test('credit larger than the charge leaves a remainder, never a negative total', () => {
  const r = priceSubscription({ plan: 'starter', billingCycle: 'monthly', baseAmountMinor: 2900, creditBalanceMinor: 5000, country: 'NG' });
  assert.equal(r.credit_applied_minor, 2900);
  assert.equal(r.net_minor, 0);
  assert.equal(r.total_minor, 0);
  assert.equal(r.credit_remaining_minor, 2100, 'the rest stays on the balance');
});

test('a zero-credit, zero-tax workspace is charged exactly the plan price', () => {
  const r = priceSubscription({ plan: 'premium', billingCycle: 'monthly', baseAmountMinor: 2900, creditBalanceMinor: 0, country: 'US' });
  assert.equal(r.total_minor, 2900);
});

test('cycles add the right length', () => {
  assert.equal(addCycle(new Date('2026-12-01T00:00:00Z'), 'monthly').toISOString(), '2027-01-01T00:00:00.000Z');
  assert.equal(addCycle(new Date('2026-12-01T00:00:00Z'), 'annual').toISOString(), '2027-12-01T00:00:00.000Z');
});

// ── Quoting ────────────────────────────────────────────────────────────────

test('a quote reports what is due today and what is carried', async () => {
  const prisma = fakePrisma();
  const quote = await quoteChange(prisma, { organizationId: 'org-1', toPlan: 'premium', now: NOW });
  assert.equal(quote.ok, true);
  assert.equal(quote.direction, 'upgrade');
  assert.ok(quote.due_today_minor > 0);
  // The period does not restart on an upgrade.
  assert.equal(quote.new_period_ends_at.toISOString(), '2027-01-01T00:00:00.000Z');
});

test('a downgrade quote charges nothing and credits forward', async () => {
  const prisma = fakePrisma({ plan: 'premium' });
  const quote = await quoteChange(prisma, { organizationId: 'org-1', toPlan: 'starter', now: NOW });
  assert.equal(quote.due_today_minor, 0);
  assert.ok(quote.credit_forward_minor > 0);
});

test('existing credit reduces what is due today', async () => {
  const prisma = fakePrisma({ credit_balance_minor: 400 });
  const quote = await quoteChange(prisma, { organizationId: 'org-1', toPlan: 'premium', now: NOW });
  assert.equal(quote.credit_applied_minor, 400);
  assert.equal(quote.credit_remaining_minor, 0);
});

test('a workspace with no active plan cannot be quoted', async () => {
  const prisma = fakePrisma({ status: 'cancelled' });
  const quote = await quoteChange(prisma, { organizationId: 'org-1', toPlan: 'premium', now: NOW });
  assert.equal(quote.ok, false);
  assert.equal(quote.reason, 'no_active_plan');
});

// ── Changing plan ──────────────────────────────────────────────────────────

test('an upgrade charges first, then migrates, then disables the old plan', async () => {
  const prisma = fakePrisma();
  const { client, calls } = recorder();
  let charged = null;

  const result = await changePlan(prisma, {
    organizationId: 'org-1',
    toPlan: 'premium',
    baseAmountMinor: 2900,
    customerCode: 'CUS_1',
    authorizationCode: 'AUTH_1',
    now: NOW,
    client,
    charge: async ({ amountMinor }) => { charged = amountMinor; calls.push('charge'); return { paid: true, reference: 'chg_1' }; },
  });

  assert.equal(result.changed, true);
  assert.equal(charged, result.due_today_minor);
  // The order is the safety property: money, then new subscription, then stop
  // the old one. Reversing it leaves a merchant with no plan after a decline.
  assert.deepEqual(calls, ['charge', 'ensure_plan', 'create_subscription', 'disable_old']);
  assert.equal(prisma.row.plan, 'premium');
  assert.equal(prisma.row.paystack_subscription_code, 'SUB_new');
});

test('a declined upgrade changes nothing at all', async () => {
  const prisma = fakePrisma();
  const { client, calls } = recorder();

  const result = await changePlan(prisma, {
    organizationId: 'org-1',
    toPlan: 'premium',
    baseAmountMinor: 2900,
    customerCode: 'CUS_1',
    authorizationCode: 'AUTH_1',
    now: NOW,
    client,
    charge: async () => { calls.push('charge'); return { paid: false, reason: 'declined' }; },
  });

  assert.equal(result.changed, false);
  assert.equal(result.reason, 'payment_failed');
  assert.deepEqual(calls, ['charge'], 'nothing was touched after the decline');
  assert.equal(prisma.row.plan, 'starter');
  assert.equal(prisma.writes.length, 0, 'not a single write');
});

test('a plan change with no charge handler refuses rather than giving it away', async () => {
  const prisma = fakePrisma();
  const result = await changePlan(prisma, {
    organizationId: 'org-1', toPlan: 'premium', baseAmountMinor: 2900, customerCode: 'CUS_1', authorizationCode: 'AUTH_1', now: NOW,
  });
  assert.equal(result.changed, false);
  assert.equal(result.reason, 'no_charge_handler');
  assert.equal(prisma.row.plan, 'starter');
});

test('a paid downgrade records the credit it promised', async () => {
  const prisma = fakePrisma({ plan: 'premium' });
  const { client } = recorder();
  const result = await changePlan(prisma, {
    organizationId: 'org-1',
    toPlan: 'starter',
    baseAmountMinor: 1900,
    customerCode: 'CUS_1',
    authorizationCode: 'AUTH_1',
    now: NOW,
    client,
    // A downgrade owes nothing, so this must never be called.
    charge: async () => { throw new Error('a downgrade must not charge'); },
  });

  assert.equal(result.changed, true);
  assert.ok(result.credit_remaining_minor > 0, 'credit forward is persisted, not just promised');
  assert.equal(prisma.row.credit_balance_minor, result.credit_remaining_minor);
});

test('credit is consumed when it offsets a charge', async () => {
  const prisma = fakePrisma({ credit_balance_minor: 400 });
  const { client } = recorder();
  const result = await changePlan(prisma, {
    organizationId: 'org-1',
    toPlan: 'premium',
    baseAmountMinor: 2900,
    customerCode: 'CUS_1',
    authorizationCode: 'AUTH_1',
    now: NOW,
    client,
    charge: async () => ({ paid: true, reference: 'chg_1' }),
  });
  assert.equal(result.credit_remaining_minor, 0, 'the balance was spent');
  assert.equal(prisma.row.credit_balance_minor, 0);
});

test('a Paystack failure after payment still grants the plan', async () => {
  const prisma = fakePrisma();
  const { client } = recorder({
    createPaystackSubscription: async () => { throw Object.assign(new Error('502'), { code: 'PAYSTACK_REJECTED' }); },
  });

  const result = await changePlan(prisma, {
    organizationId: 'org-1',
    toPlan: 'premium',
    baseAmountMinor: 2900,
    customerCode: 'CUS_1',
    authorizationCode: 'AUTH_1',
    now: NOW,
    client,
    charge: async () => ({ paid: true, reference: 'chg_1' }),
  });

  assert.equal(result.changed, true, 'the merchant paid; they get the plan');
  assert.equal(result.recurring, false, 'but the missing recurrence is visible');
  assert.equal(prisma.row.plan, 'premium');
});

test('the old subscription is not disabled when the new one was never created', async () => {
  const prisma = fakePrisma();
  const { client, calls } = recorder({
    createPaystackSubscription: async () => { throw Object.assign(new Error('502'), { code: 'PAYSTACK_REJECTED' }); },
  });

  await changePlan(prisma, {
    organizationId: 'org-1', toPlan: 'premium', baseAmountMinor: 2900,
    customerCode: 'CUS_1', authorizationCode: 'AUTH_1', now: NOW, client,
    charge: async () => ({ paid: true, reference: 'chg_1' }),
  });

  assert.ok(!calls.includes('disable_old'), 'disabling the only working subscription would be worse than the bug');
});

// ── Cancelling ─────────────────────────────────────────────────────────────

test('cancel disables the recurring charge at Paystack', async () => {
  const prisma = fakePrisma();
  const { client, calls } = recorder();
  const result = await cancelSubscription(prisma, { organizationId: 'org-1', now: NOW, client });

  assert.equal(result.cancelled, true);
  assert.equal(result.paystack_disabled, true);
  assert.deepEqual(calls, ['disable_old']);
  assert.equal(prisma.row.status, 'cancelled');
  assert.equal(prisma.row.next_payment_at, null, 'no future debit is expected');
});

test('cancel keeps access until the period ends', async () => {
  const prisma = fakePrisma();
  const { client } = recorder();
  const result = await cancelSubscription(prisma, { organizationId: 'org-1', now: NOW, client });
  // The state resolver reads current_period_end; cancelling must not zero it.
  assert.equal(result.period_end.toISOString(), '2027-01-01T00:00:00.000Z');
  assert.equal(prisma.row.current_period_end.toISOString(), '2027-01-01T00:00:00.000Z');
});

test('cancel is idempotent', async () => {
  const prisma = fakePrisma({ status: 'cancelled' });
  const { client, calls } = recorder();
  const result = await cancelSubscription(prisma, { organizationId: 'org-1', now: NOW, client });
  assert.equal(result.cancelled, true);
  assert.equal(result.already, true);
  assert.deepEqual(calls, []);
});

test('cancelling before recurring billing existed still works', async () => {
  const prisma = fakePrisma({ paystack_subscription_code: null });
  const { client, calls } = recorder();
  const result = await cancelSubscription(prisma, { organizationId: 'org-1', now: NOW, client });
  assert.equal(result.cancelled, true);
  assert.equal(result.reason, 'no_recurring_subscription');
  assert.deepEqual(calls, [], 'there is nothing at Paystack to disable');
});

test('a Paystack failure during cancel is recorded, not hidden', async () => {
  const prisma = fakePrisma();
  const { client } = recorder({
    disablePaystackSubscription: async () => { throw Object.assign(new Error('502'), { code: 'PAYSTACK_REJECTED' }); },
  });
  const result = await cancelSubscription(prisma, { organizationId: 'org-1', now: NOW, client, logger: silent() });

  // The merchant is not told the cancel failed when the intent is recorded...
  assert.equal(result.cancelled, true);
  // ...but the card is still chargeable, and that must be visible.
  assert.equal(result.needs_attention, true);
  assert.equal(result.paystack_disabled, false);
});

test('an unknown subscription cannot be cancelled', async () => {
  const prisma = { subscriptions: { findUnique: async () => null } };
  const result = await cancelSubscription(prisma, { organizationId: 'org-x', now: NOW });
  assert.equal(result.cancelled, false);
  assert.equal(result.reason, 'no_subscription');
});

// ── Starting recurrence ────────────────────────────────────────────────────

test('starting recurrence stores the subscription code and token', async () => {
  const prisma = fakePrisma({ paystack_subscription_code: null });
  const { client, calls } = recorder();

  const result = await startRecurringSubscription(prisma, {
    organizationId: 'org-1',
    plan: 'starter',
    billingCycle: 'monthly',
    amountMinor: 1900,
    customerCode: 'CUS_1',
    authorizationCode: 'AUTH_1',
    startDate: new Date('2027-01-01T00:00:00Z'),
    client,
  });

  assert.equal(result.started, true);
  assert.deepEqual(calls, ['ensure_plan', 'create_subscription']);
  assert.equal(prisma.row.paystack_subscription_code, 'SUB_new');
  assert.equal(prisma.row.paystack_email_token, 'tok_new', 'without the token the subscription can never be disabled');
  assert.equal(new Date(prisma.row.next_payment_at).toISOString(), '2027-01-01T00:00:00.000Z');
});

test('no reusable authorization means no recurrence, and no lie about it', async () => {
  const prisma = fakePrisma();
  const result = await startRecurringSubscription(prisma, {
    organizationId: 'org-1', plan: 'starter', billingCycle: 'monthly', amountMinor: 1900,
    customerCode: 'CUS_1', authorizationCode: null,
  });
  assert.equal(result.started, false);
  assert.equal(result.reason, 'no_reusable_authorization');
  assert.equal(prisma.writes.length, 0);
});

// ── Card update link ───────────────────────────────────────────────────────

test('a live subscription yields a card update link', async () => {
  const prisma = fakePrisma();
  const { client } = recorder();
  const result = await cardUpdateLink(prisma, { organizationId: 'org-1', client });
  assert.equal(result.link, 'https://paystack.test/manage/abc');
});

test('a workspace with no recurring subscription has no link', async () => {
  const prisma = fakePrisma({ paystack_subscription_code: null });
  const result = await cardUpdateLink(prisma, { organizationId: 'org-1' });
  assert.equal(result.link, null);
  assert.equal(result.reason, 'no_recurring_subscription');
});

test('a link failure does not throw at the caller', async () => {
  const prisma = fakePrisma();
  const { client } = recorder({ createManageLink: async () => { throw new Error('502'); } });
  const result = await cardUpdateLink(prisma, { organizationId: 'org-1', client });
  assert.equal(result.link, null);
  assert.equal(result.reason, 'paystack_error');
});

// ── Paystack plan registry ─────────────────────────────────────────────────

test('an existing plan code is reused rather than creating a duplicate', async () => {
  const prisma = fakePrisma({ paystack_plan_code: 'PLN_existing' });
  let created = false;
  const plan = await ensurePaystackPlan(prisma, {
    plan: 'starter', billingCycle: 'monthly', currency: 'USD', amountMinor: 1900,
    http: async () => { created = true; return { data: { status: true, data: { plan_code: 'PLN_new' } } }; },
    env: { PAYSTACK_SECRET_KEY: 'sk_test' },
  });
  assert.equal(plan.planCode, 'PLN_existing');
  assert.equal(created, false, 'Paystack was not called');
});

test('a new plan is created and recorded', async () => {
  const prisma = fakePrisma();
  let sent = null;
  const plan = await ensurePaystackPlan(prisma, {
    plan: 'premium', billingCycle: 'annual', currency: 'USD', amountMinor: 27600,
    http: async (req) => { sent = req.data; return { data: { status: true, data: { plan_code: 'PLN_premium_annual' } } }; },
    env: { PAYSTACK_SECRET_KEY: 'sk_test' },
  });
  assert.equal(plan.planCode, 'PLN_premium_annual');
  assert.equal(plan.created, true);
  assert.equal(sent.interval, 'annually', 'Paystack calls a yearly plan "annually"');
  assert.equal(sent.amount, 27600);
  assert.equal(sent.send_invoices, false, 'Revluma issues the invoice, not Paystack');
});

test('an amount change produces a new plan, because Paystack plans are immutable', async () => {
  const prisma = fakePrisma({ paystack_plan_code: 'PLN_1900' });
  let called = false;
  const plan = await ensurePaystackPlan(prisma, {
    plan: 'starter', billingCycle: 'monthly', currency: 'USD', amountMinor: 2100,
    http: async () => { called = true; return { data: { status: true, data: { plan_code: 'PLN_2100' } } }; },
    env: { PAYSTACK_SECRET_KEY: 'sk_test' },
  });
  assert.equal(called, true);
  assert.equal(plan.planCode, 'PLN_2100');
});

test('a Paystack logical failure is an error, not a plan', async () => {
  const prisma = fakePrisma();
  await assert.rejects(
    () => ensurePaystackPlan(prisma, {
      plan: 'starter', billingCycle: 'monthly', currency: 'USD', amountMinor: 1900,
      // 200 with status:false — treating this as success creates a subscription
      // against a plan that does not exist.
      http: async () => ({ status: 200, data: { status: false, message: 'Plan already exists' } }),
      env: { PAYSTACK_SECRET_KEY: 'sk_test' },
    }),
    /Plan already exists/,
  );
});

test('a missing secret key fails loudly instead of sending an unauthenticated call', async () => {
  const prisma = fakePrisma();
  await assert.rejects(
    () => ensurePaystackPlan(prisma, { plan: 'starter', billingCycle: 'monthly', currency: 'USD', amountMinor: 1900, env: {} }),
    /not configured/,
  );
});

test('creating a subscription requires a customer and a plan', async () => {
  await assert.rejects(() => createPaystackSubscription({ customer: null, planCode: 'PLN_1' }), /required/);
  await assert.rejects(() => createPaystackSubscription({ customer: 'CUS_1', planCode: null }), /required/);
});

function silent() {
  return { info() {}, warn() {}, error() {} };
}

// ── Past-due retry ─────────────────────────────────────────────────────────
//
// Paystack does not retry a failed subscription charge: it attempts once on the
// payment date, sets the subscription to `attention`, and waits for the next one
// a month away. Without an explicit retry, `past_due` is a month of read-only for
// a merchant whose card hiccuped once.

process.env.SHOPIFY_TOKEN_ENCRYPTION_KEY = 'a'.repeat(64);
const { sealAuthorization } = require('../paymentAuthorizations');
const { retryDueCharge, authorizationFor } = require('../billingLifecycle');

test('a retry charges the saved card and restores the plan', async () => {
  const sealed = sealAuthorization('AUTH_stored');
  const prisma = fakePrisma({ status: 'past_due', paystack_authorization: sealed });
  let chargedWith = null;

  const result = await retryDueCharge(prisma, {
    organizationId: 'org-1',
    amountMinor: 1900,
    now: NOW,
    charge: async ({ authorizationCode }) => { chargedWith = authorizationCode; return { paid: true, reference: 'rty_1' }; },
  });

  assert.equal(result.retried, true);
  assert.equal(chargedWith, 'AUTH_stored', 'the stored credential is decrypted for the charge, and only then');
  assert.equal(prisma.row.status, 'active');
  assert.ok(prisma.row.current_period_end > NOW, 'a new period starts now, not from the lapsed date');
});

test('a declined retry leaves the plan past due', async () => {
  const prisma = fakePrisma({ status: 'past_due', paystack_authorization: sealAuthorization('AUTH_stored') });
  const result = await retryDueCharge(prisma, {
    organizationId: 'org-1',
    amountMinor: 1900,
    now: NOW,
    charge: async () => ({ paid: false, reason: 'insufficient funds' }),
  });

  assert.equal(result.retried, false);
  assert.equal(result.reason, 'insufficient funds');
  assert.equal(prisma.row.status, 'past_due', 'a failure must not grant anything');
});

test('a retry with no stored card is refused, not attempted', async () => {
  const prisma = fakePrisma({ status: 'past_due', paystack_authorization: null });
  let called = false;
  const result = await retryDueCharge(prisma, {
    organizationId: 'org-1', amountMinor: 1900, now: NOW,
    charge: async () => { called = true; return { paid: true }; },
  });
  assert.equal(result.reason, 'no_stored_card');
  assert.equal(called, false);
});

test('only a past-due plan can be retried', async () => {
  const prisma = fakePrisma({ status: 'active', paystack_authorization: sealAuthorization('AUTH_x') });
  const result = await retryDueCharge(prisma, {
    organizationId: 'org-1', amountMinor: 1900, now: NOW, charge: async () => ({ paid: true }),
  });
  assert.equal(result.retried, false);
  assert.match(result.reason, /not_past_due/);
});

test('the credential is readable for a charge and absent when there is none', async () => {
  const prisma = fakePrisma({ paystack_authorization: sealAuthorization('AUTH_x') });
  assert.equal(await authorizationFor(prisma, 'org-1'), 'AUTH_x');

  const empty = fakePrisma({ paystack_authorization: null });
  assert.equal(await authorizationFor(empty, 'org-1'), null);
});
