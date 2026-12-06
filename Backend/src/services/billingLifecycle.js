/**
 * The money path: subscribe, change plan, cancel.
 *
 * This is the piece that was missing. Everything around it existed — proration
 * computed the right number, tax computed the right rate, the invoice PDF looked
 * right, dunning knew what to say — and none of it could charge anybody, because
 * nothing converted a decision into a recurring charge.
 *
 * ## Why a plan change is a migration and not an update
 *
 * Paystack cannot re-point an existing subscription at a different plan. A
 * subscription is bound to one plan code at creation. So changing plan is:
 *
 *   1. charge the prorated amount for the new plan, as a one-off
 *   2. create a new subscription on the new plan, starting when that one-off
 *      period ends
 *   3. disable the old subscription
 *
 * The order matters. Disabling first means a payment failure leaves the merchant
 * with no subscription and no access they paid for. Charging first means a
 * failure changes nothing, which is the correct outcome of a failed upgrade.
 * The old subscription is only disabled once the new one exists, so there is no
 * window without a live subscription.
 *
 * ## Why credit is applied, never refunded
 *
 * A downgrade produces a negative difference. `proration.js` has always said the
 * credit goes to the next invoice; until `credit_balance_minor` existed, that
 * sentence had nothing behind it. The balance is stored in minor units and
 * consumed by the next prorated charge. Money is never pushed back to a card
 * automatically — a refund is a deliberate act, not a side effect of a click.
 */

const logger = require('../utils/logger');
const { sealAuthorization, openAuthorization } = require('./paymentAuthorizations');
const { quotePlanChange, roundMinor } = require('./proration');
const { computeTax } = require('./tax');
const {
  ensurePaystackPlan,
  createPaystackSubscription,
  disablePaystackSubscription,
  createManageLink,
} = require('./paystackSubscriptions');

const DAY_MS = 24 * 60 * 60 * 1000;

const CYCLE_FOR_PLAN = Object.freeze({ monthly: 'monthly', annual: 'annual' });

function addCycle(date, cycle) {
  const end = new Date(date);
  if (cycle === 'annual') end.setFullYear(end.getFullYear() + 1);
  else end.setMonth(end.getMonth() + 1);
  return end;
}

function toDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Work out what a full re-subscription costs, including credit and tax.
 *
 * Pure. `creditApplied` is capped at the charge so a large credit does not
 * produce a negative amount — the remainder stays on the balance.
 */
function priceSubscription({
  plan, billingCycle, baseAmountMinor, creditBalanceMinor = 0, country = null, env = process.env,
}) {
  const creditApplied = Math.min(Math.max(roundMinor(Number(creditBalanceMinor) || 0), 0), baseAmountMinor);
  const netMinor = Math.max(baseAmountMinor - creditApplied, 0);
  const tax = computeTax(netMinor, country, env);
  return {
    base_minor: baseAmountMinor,
    credit_applied_minor: creditApplied,
    credit_remaining_minor: Math.max(roundMinor(Number(creditBalanceMinor) || 0) - creditApplied, 0),
    net_minor: netMinor,
    tax_minor: tax.tax,
    tax_label: tax.label,
    tax_rate: tax.rate,
    tax_country: tax.country,
    total_minor: tax.total,
  };
}

/**
 * Create (or re-create) the recurring subscription for a workspace after a
 * successful initial charge.
 *
 * Called once a charge has actually succeeded, because the `authorization_code`
 * needed to create a subscription only exists on a successful charge. That
 * ordering is also why cancellation-before-subscription is harmless: there is
 * nothing to disable yet.
 *
 * Failure here is deliberately non-fatal to the caller. The merchant has paid and
 * must get access even if Paystack's subscription endpoint is down; the missing
 * recurring code is recorded and reconciliation will retry it.
 */
async function startRecurringSubscription(prisma, {
  organizationId,
  plan,
  billingCycle,
  amountMinor,
  customerCode,
  authorizationCode,
  startDate = null,
  currency = 'USD',
  env = process.env,
  http = undefined,
  client = {},
} = {}) {
  const deps = {
    ensurePaystackPlan: client.ensurePaystackPlan || ((args) => ensurePaystackPlan(prisma, { ...args, env, http })),
    createPaystackSubscription: client.createPaystackSubscription || ((args) => createPaystackSubscription({ ...args, env, http })),
  };

  if (!customerCode || !authorizationCode) {
    // No reusable authorization means the card cannot be charged again. Access
    // still gets granted; the absence is recorded so it is visible.
    logger.warn('recurring_subscription_not_started', {
      organization_id: organizationId,
      reason: !customerCode ? 'no_customer_code' : 'no_reusable_authorization',
    });
    return { started: false, reason: !customerCode ? 'no_customer_code' : 'no_reusable_authorization' };
  }

  const { planCode } = await deps.ensurePaystackPlan({ plan, billingCycle, currency, amountMinor });
  const subscription = await deps.createPaystackSubscription({
    customer: customerCode,
    planCode,
    authorization: authorizationCode,
    startDate,
  });

  await prisma.subscriptions.updateMany({
    where: { organization_id: organizationId },
    data: {
      paystack_customer_id: customerCode,
      paystack_subscription_code: subscription.subscriptionCode,
      paystack_email_token: subscription.emailToken,
      paystack_plan_code: planCode,
      next_payment_at: subscription.nextPaymentAt,
      // Encrypted at rest. Null when the cipher key is unavailable, which is
      // logged: the subscription exists at Paystack but we cannot charge it
      // directly for a plan change or a retry.
      paystack_authorization: sealAuthorization(authorizationCode),
      updated_at: new Date(),
    },
  });

  logger.info('recurring_subscription_started', {
    organization_id: organizationId,
    plan,
    billing_cycle: billingCycle,
    // Code and token are not secret in the way a key is, but they authorise a
    // cancellation; they stay out of logs.
    has_next_payment: Boolean(subscription.nextPaymentAt),
  });

  return { started: true, subscriptionCode: subscription.subscriptionCode, nextPaymentAt: subscription.nextPaymentAt };
}

/**
 * What a plan change to `toPlan` would cost right now, and how it would work.
 *
 * The shape answers two questions the merchant page needs: how much today, and
 * whether the plan they are on keeps billing until a date.
 */
async function quoteChange(prisma, {
  organizationId,
  toPlan,
  toBillingCycle = 'monthly',
  now = new Date(),
  env = process.env,
}) {
  const sub = await prisma.subscriptions.findUnique({
    where: { organization_id: organizationId },
    select: {
      plan: true, billing_cycle: true, status: true,
      current_period_start: true, current_period_end: true,
      credit_balance_minor: true,
    },
  });

  if (!sub || !['active', 'trialing', 'past_due'].includes(sub.status)) {
    return { ok: false, reason: 'no_active_plan' };
  }

  const proration = quotePlanChange({
    fromPlan: sub.plan,
    fromCycle: sub.billing_cycle === 'annual' ? 'annual' : 'monthly',
    toPlan,
    toCycle: toBillingCycle,
    periodStart: sub.current_period_start,
    periodEnd: sub.current_period_end,
    now,
  });

  if (!proration.ok) return { ok: false, reason: proration.reason };

  const credit = Math.max(roundMinor(Number(sub.credit_balance_minor) || 0), 0);
  // Credit offsets what is owed today, not the full plan price.
  const creditApplied = Math.min(credit, proration.due);
  const netDue = Math.max(proration.due - creditApplied, 0);

  return {
    ok: true,
    direction: proration.direction,
    due_today_minor: netDue,
    credit_applied_minor: creditApplied,
    credit_remaining_minor: credit - creditApplied,
    // A downgrade creates credit rather than a charge.
    credit_forward_minor: proration.creditForward || 0,
    new_period_starts_at: proration.restartsPeriod ? now : proration.periodStart,
    new_period_ends_at: proration.restartsPeriod ? null : proration.periodEnd,
    days_remaining: proration.daysRemaining ?? null,
    from: { plan: sub.plan, billing_cycle: sub.billing_cycle },
    to: { plan: toPlan, billing_cycle: toBillingCycle },
    proration,
  };
}

/**
 * Switch a workspace to a different plan.
 *
 * `charge` is injected rather than imported so the whole sequence is testable
 * without a Paystack key, and so the caller can pass the same charge helper the
 * checkout uses. It must resolve to `{ reference, paid: boolean }`.
 *
 * Returns a result rather than throwing for expected outcomes — a declined card
 * is not an exception, it is an answer.
 */
async function changePlan(prisma, {
  organizationId,
  toPlan,
  toBillingCycle = 'monthly',
  baseAmountMinor,
  customerCode = null,
  authorizationCode = null,
  charge = null,
  now = new Date(),
  env = process.env,
  client = {},
  logger: log = logger,
} = {}) {
  const quote = await quoteChange(prisma, { organizationId, toPlan, toBillingCycle, now, env });
  if (!quote.ok) return { changed: false, reason: quote.reason, quote };

  const deps = {
    ensurePaystackPlan: client.ensurePaystackPlan || ((args) => ensurePaystackPlan(prisma, { ...args, env })),
    createPaystackSubscription: client.createPaystackSubscription || ((args) => createPaystackSubscription({ ...args, env })),
    disablePaystackSubscription: client.disablePaystackSubscription || ((args) => disablePaystackSubscription({ ...args, env })),
  };

  const sub = await prisma.subscriptions.findUnique({
    where: { organization_id: organizationId },
    select: { paystack_subscription_code: true, paystack_email_token: true, credit_balance_minor: true },
  });

  // ── Step 1: take the money, and only the money ──────────────────────────
  let reference = null;
  if (quote.due_today_minor > 0) {
    if (typeof charge !== 'function') {
      return { changed: false, reason: 'no_charge_handler', quote };
    }
    const result = await charge({ amountMinor: quote.due_today_minor, plan: toPlan, billingCycle: toBillingCycle });
    if (!result?.paid) {
      // Nothing has changed yet, which is the point of charging first.
      return { changed: false, reason: 'payment_failed', quote, reference: result?.reference || null };
    }
    reference = result.reference || null;
  }

  // ── Step 2: point future billing at the new plan ────────────────────────
  const newPeriodEnd = quote.new_period_ends_at || addCycle(now, toBillingCycle);
  let subscription = { started: false, reason: 'no_authorization' };

  if (customerCode && authorizationCode) {
    try {
      const { planCode } = await deps.ensurePaystackPlan({
        plan: toPlan, billingCycle: toBillingCycle, currency: 'USD', amountMinor: baseAmountMinor,
      });
      // The new subscription begins when the period just paid for ends, so the
      // merchant is never double-charged for the days they already own.
      const result = await deps.createPaystackSubscription({
        customer: customerCode,
        planCode,
        authorization: authorizationCode,
        startDate: toDate(quote.new_period_ends_at) || newPeriodEnd,
      });
      subscription = {
        started: true,
        subscriptionCode: result.subscriptionCode,
        emailToken: result.emailToken,
        planCode,
        nextPaymentAt: result.nextPaymentAt,
      };
    } catch (error) {
      // The merchant has paid. Grant the plan and let reconciliation attach the
      // recurring code rather than failing a change they already paid for.
      log.error('plan_change_subscription_failed', {
        organization_id: organizationId,
        error_type: error?.code || error?.name || 'paystack_error',
      });
      subscription = { started: false, reason: 'paystack_error' };
    }
  }

  // ── Step 3: stop the old debits, now that the new ones exist ────────────
  let oldDisabled = { disabled: false, reason: 'none' };
  if (sub?.paystack_subscription_code && subscription.started
      && sub.paystack_subscription_code !== subscription.subscriptionCode) {
    try {
      oldDisabled = await deps.disablePaystackSubscription({
        subscriptionCode: sub.paystack_subscription_code,
        emailToken: sub.paystack_email_token,
      });
    } catch (error) {
      // Two live subscriptions means the card gets charged twice at period end.
      // Loud, because only a human can fix it.
      log.error('plan_change_old_subscription_not_disabled', {
        organization_id: organizationId,
        error_type: error?.code || error?.name || 'paystack_error',
      });
      oldDisabled = { disabled: false, reason: 'paystack_error' };
    }
  }

  // ── Step 4: write the outcome ───────────────────────────────────────────
  const creditRemaining = Math.max(
    roundMinor(Number(sub?.credit_balance_minor) || 0) + (quote.credit_forward_minor || 0) - quote.credit_applied_minor,
    0,
  );

  await prisma.subscriptions.updateMany({
    where: { organization_id: organizationId },
    data: {
      plan: toPlan,
      billing_cycle: toBillingCycle,
      status: 'active',
      current_period_start: quote.new_period_starts_at || now,
      current_period_end: newPeriodEnd,
      credit_balance_minor: creditRemaining,
      ...(subscription.started
        ? {
          paystack_subscription_code: subscription.subscriptionCode,
          paystack_email_token: subscription.emailToken,
          paystack_plan_code: subscription.planCode,
          next_payment_at: subscription.nextPaymentAt,
        }
        : {}),
      updated_at: now,
    },
  });

  log.info('plan_changed', {
    organization_id: organizationId,
    to_plan: toPlan,
    direction: quote.direction,
    due_today: quote.due_today_minor,
    credit_remaining: creditRemaining,
    recurring: subscription.started,
  });

  return {
    changed: true,
    direction: quote.direction,
    plan: toPlan,
    billing_cycle: toBillingCycle,
    due_today_minor: quote.due_today_minor,
    credit_remaining_minor: creditRemaining,
    period_end: newPeriodEnd,
    reference,
    recurring: subscription.started,
    old_subscription_disabled: oldDisabled.disabled,
    quote,
  };
}

/**
 * Turn auto-renewal off, at Paystack and locally.
 *
 * The local row is written first and Paystack second, deliberately. If Paystack
 * is down, the merchant's intent is recorded and the job that retries is the
 * same one that would otherwise let a payment through — far better than telling
 * them "try again later" while the card remains chargeable.
 *
 * Access is not revoked here. They paid through the end of the period, so the
 * subscription stays `cancelled` but writable until `current_period_end`; the
 * state resolver already handles that distinction.
 */
async function cancelSubscription(prisma, {
  organizationId,
  now = new Date(),
  env = process.env,
  client = {},
  logger: log = logger,
} = {}) {
  const sub = await prisma.subscriptions.findUnique({
    where: { organization_id: organizationId },
    select: {
      status: true, plan: true,
      paystack_subscription_code: true,
      paystack_email_token: true,
      current_period_end: true,
    },
  });

  if (!sub) return { cancelled: false, reason: 'no_subscription' };
  if (sub.status === 'cancelled') return { cancelled: true, already: true, period_end: sub.current_period_end };

  if (!['active', 'trialing', 'past_due'].includes(sub.status)) {
    return { cancelled: false, reason: `cannot_cancel_${sub.status}` };
  }

  await prisma.subscriptions.updateMany({
    where: { organization_id: organizationId },
    data: { status: 'cancelled', cancelled_at: now, next_payment_at: null, updated_at: now },
  });

  // Nothing to disable for a subscription that never existed — the common case
  // for trialing workspaces and for every row created before recurring billing.
  if (!sub.paystack_subscription_code) {
    return { cancelled: true, paystack_disabled: false, period_end: sub.current_period_end, reason: 'no_recurring_subscription' };
  }

  const disable = client.disablePaystackSubscription
    || ((args) => disablePaystackSubscription({ ...args, env }));

  try {
    const result = await disable({
      subscriptionCode: sub.paystack_subscription_code,
      emailToken: sub.paystack_email_token,
    });
    return { cancelled: true, paystack_disabled: Boolean(result?.disabled), period_end: sub.current_period_end };
  } catch (error) {
    log.error('cancel_paystack_disable_failed', {
      organization_id: organizationId,
      error_type: error?.code || error?.name || 'paystack_error',
    });
    // Recorded as cancelled locally so the merchant is not left believing the
    // cancellation failed. The card is still chargeable until someone retries,
    // which is why this is an error rather than a warning.
    return {
      cancelled: true,
      paystack_disabled: false,
      needs_attention: true,
      period_end: sub.current_period_end,
    };
  }
}

/**
 * A link where the merchant can replace the card on a live subscription.
 *
 * This closes dunning's dead end: the email asks them to update their payment
 * method, and until now there was nowhere to do it.
 */
async function cardUpdateLink(prisma, { organizationId, env = process.env, client = {} } = {}) {
  const sub = await prisma.subscriptions.findUnique({
    where: { organization_id: organizationId },
    select: { paystack_subscription_code: true, status: true },
  });

  if (!sub?.paystack_subscription_code) return { link: null, reason: 'no_recurring_subscription' };

  const generate = client.createManageLink || ((args) => createManageLink({ ...args, env }));
  try {
    const link = await generate({ subscriptionCode: sub.paystack_subscription_code });
    return { link, reason: link ? null : 'no_link_returned' };
  } catch (error) {
    logger.warn('card_update_link_failed', {
      organization_id: organizationId,
      error_type: error?.code || error?.name || 'paystack_error',
    });
    return { link: null, reason: 'paystack_error' };
  }
}

/** The decrypted reusable authorization for a workspace, or null. */
async function authorizationFor(prisma, organizationId) {
  const sub = await prisma.subscriptions.findUnique({
    where: { organization_id: organizationId },
    select: { paystack_authorization: true },
  });
  return openAuthorization(sub?.paystack_authorization);
}

/**
 * Charge a past-due workspace's saved card again, on request.
 *
 * This exists because **Paystack does not retry a failed subscription charge**.
 * It attempts the debit once on the payment date, sets the subscription to
 * `attention`, and waits for the next one — a month. Without this, `past_due` is
 * a month of read-only for any merchant whose card hiccuped once.
 *
 * `charge` is injected so the caller owns the Paystack call and the tests do not
 * need a key. It must resolve to `{ paid, reason?, reference? }`.
 */
async function retryDueCharge(prisma, {
  organizationId,
  amountMinor,
  charge,
  now = new Date(),
  logger: log = logger,
} = {}) {
  const sub = await prisma.subscriptions.findUnique({
    where: { organization_id: organizationId },
    select: {
      status: true, plan: true, billing_cycle: true,
      paystack_authorization: true, current_period_end: true,
    },
  });

  if (!sub) return { retried: false, reason: 'no_subscription' };
  if (sub.status !== 'past_due') return { retried: false, reason: `not_past_due_${sub.status}` };

  const authorization = openAuthorization(sub.paystack_authorization);
  if (!authorization) return { retried: false, reason: 'no_stored_card' };
  if (typeof charge !== 'function') return { retried: false, reason: 'no_charge_handler' };

  const result = await charge({ amountMinor, authorizationCode: authorization });
  if (!result?.paid) {
    return { retried: false, reason: result?.reason || 'declined', reference: result?.reference || null };
  }

  const cycle = sub.billing_cycle === 'annual' ? 'annual' : 'monthly';
  const periodEnd = addCycle(now, cycle);
  await prisma.subscriptions.updateMany({
    where: { organization_id: organizationId, status: 'past_due' },
    data: {
      status: 'active',
      current_period_start: now,
      current_period_end: periodEnd,
      next_payment_at: periodEnd,
      updated_at: now,
    },
  });

  log.info('past_due_retry_succeeded', { organization_id: organizationId, plan: sub.plan });
  return { retried: true, period_end: periodEnd, reference: result.reference || null };
}

module.exports = {
  DAY_MS,
  CYCLE_FOR_PLAN,
  addCycle,
  priceSubscription,
  startRecurringSubscription,
  quoteChange,
  changePlan,
  cancelSubscription,
  cardUpdateLink,
  authorizationFor,
  retryDueCharge,
};
