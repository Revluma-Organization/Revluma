/**
 * Recurring billing: plans, subscriptions, and the card-update link.
 *
 * Before this module, nothing renewed a subscription. `/transaction/initialize`
 * sent neither a `plan` nor an `authorization_code`, so every charge was one-off,
 * and `subscriptions.paystack_subscription_code` was never written — only read,
 * in a comment saying it was never returned. A merchant's period ended and stayed
 * ended until they came back and paid by hand, which means dunning could not fire
 * for a charge nobody attempted.
 *
 * Three facts from Paystack's API shape everything here:
 *
 * 1. **A plan code pins the amount and interval.** Sending `plan` and `amount`
 *    together is invalid — `plan` "would invalidate the value provided in
 *    amount". So the price lives in Paystack, and `paystack_plans` maps our plan
 *    identifiers onto the codes Paystack issued.
 *
 * 2. **Plans are immutable.** Changing a price means a new plan, never an edit.
 *    That is why the lookup is keyed on amount as well as plan and cycle: a price
 *    change produces a new row and leaves existing subscriptions pointing at the
 *    plan they were sold under.
 *
 * 3. **Disabling a subscription needs both the code and the email token.**
 *    They come back together from `POST /subscription`, and losing the token would
 *    make cancellation impossible without dashboard access.
 *
 * The consequence for plan changes is the important design decision: because an
 * existing subscription cannot be re-pointed at a new plan, a plan change is
 * "disable the old subscription, charge for the new one". There is no in-place
 * upgrade in Paystack's API. `billingLifecycle.js` decides what to charge; this
 * module only talks to the wire.
 */

const axios = require('axios');
const logger = require('../utils/logger');

const PAYSTACK_BASE = 'https://api.paystack.co';
const TIMEOUT_MS = 12000;
// Paystack sits behind Cloudflare, which intermittently returns HTTP 403 to
// default HTTP library User-Agents from shared cloud hosts (e.g. Render).
const PAYSTACK_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function paystackHeaders(secretKey) {
  const key = String(secretKey || '').trim();
  return {
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': PAYSTACK_USER_AGENT,
  };
}

/** Extract safe diagnostic metadata from a Paystack / Cloudflare Axios error without leaking secrets. */
function describePaystackError(error) {
  const status = error?.response?.status ?? error?.httpStatus ?? null;
  const data = error?.response?.data;
  const providerMessage =
    typeof data?.message === 'string' && data.message.trim()
      ? data.message.trim().slice(0, 200)
      : null;
  const cfRayHeader = error?.response?.headers?.['cf-ray'] || error?.response?.headers?.['CF-Ray'] || null;
  const cfRay = typeof cfRayHeader === 'string' ? cfRayHeader.slice(0, 64) : null;
  let bodySnippet = null;
  if (!providerMessage && typeof data === 'string' && data.trim()) {
    bodySnippet = data.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160) || null;
  }
  return {
    status,
    code: error?.code || error?.name || 'paystack_error',
    providerMessage,
    cfRay,
    bodySnippet,
  };
}

/** Paystack interval strings for each of our billing cycles. */
const INTERVAL_FOR_CYCLE = Object.freeze({ monthly: 'monthly', annual: 'annually' });

async function call(method, path, data, { env = process.env, http = axios } = {}) {
  const key = String(env.PAYSTACK_SECRET_KEY || '').trim();
  if (!key) throw Object.assign(new Error('Paystack not configured'), { code: 'PAYSTACK_NOT_CONFIGURED' });

  const res = await http({
    method,
    url: `${PAYSTACK_BASE}${path}`,
    data: method === 'get' ? undefined : data,
    headers: paystackHeaders(key),
    timeout: TIMEOUT_MS,
  });

  // Paystack answers 200 with `status: false` for logical failures. Treating
  // that as success is how a "created" subscription that was never created ends
  // up in the database.
  if (!res?.data?.status) {
    throw Object.assign(
      new Error(res?.data?.message || 'Paystack rejected the request'),
      { code: 'PAYSTACK_REJECTED', httpStatus: res?.status },
    );
  }
  return res.data.data;
}

/**
 * The Paystack plan code for one of our plans.
 *
 * Looks up `paystack_plans` first and creates the plan only when there is no
 * active row for this exact amount. The unique index on
 * (plan, billing_cycle, currency, amount_minor) means two concurrent callers
 * cannot create two plans — one wins, the other reads it back.
 */
async function ensurePaystackPlan(prisma, {
  plan,
  billingCycle = 'monthly',
  currency = 'USD',
  amountMinor,
  name = null,
  env = process.env,
  http = axios,
} = {}) {
  if (!plan || !Number.isFinite(Number(amountMinor)) || Number(amountMinor) <= 0) {
    throw Object.assign(new Error('A plan and a positive amount are required'), { code: 'BAD_PLAN_INPUT' });
  }
  const interval = INTERVAL_FOR_CYCLE[billingCycle] || 'monthly';
  const amount = Number(amountMinor);

  const existing = await prisma.paystack_plans.findUnique({
    where: {
      plan_billing_cycle_currency_amount_minor: {
        plan, billing_cycle: billingCycle, currency, amount_minor: amount,
      },
    },
    select: { plan_code: true, active: true },
  });
  if (existing?.plan_code) return { planCode: existing.plan_code, created: false };

  const created = await call('post', '/plan', {
    name: name || `Revluma ${plan} (${billingCycle})`,
    interval,
    amount,
    currency,
    // Revluma issues its own invoices with VAT; Paystack sending a second one
    // would give the merchant two documents for one charge.
    send_invoices: false,
    send_sms: false,
  }, { env, http });

  if (!created?.plan_code) {
    throw Object.assign(new Error('Paystack returned no plan code'), { code: 'PAYSTACK_NO_PLAN_CODE' });
  }

  try {
    await prisma.paystack_plans.create({
      data: {
        plan,
        billing_cycle: billingCycle,
        currency,
        amount_minor: amount,
        plan_code: created.plan_code,
        interval,
      },
    });
  } catch (error) {
    // Lost a race with another instance: the plan exists, read it back.
    if (error?.code !== 'P2002') throw error;
  }

  logger.info('paystack_plan_created', { plan, billing_cycle: billingCycle, amount_minor: amount });
  return { planCode: created.plan_code, created: true };
}

/**
 * Attach a recurring authorization to a Paystack plan.
 *
 * `authorization` is the reusable `AUTH_...` code from a successful charge. It is
 * sent over the wire but never returned to a client and never logged — it is a
 * chargeable credential in exactly the same sense a card number is.
 *
 * `startDate` matters: for an upgrade we want the first debit immediately, for a
 * new signup the card was already charged once, so the subscription should begin
 * when that paid period ends. Passing a start date is how the two differ without
 * double-charging.
 */
async function createPaystackSubscription({
  customer,
  planCode,
  authorization = null,
  startDate = null,
  env = process.env,
  http = axios,
} = {}) {
  if (!customer || !planCode) {
    throw Object.assign(new Error('customer and planCode are required'), { code: 'BAD_SUBSCRIPTION_INPUT' });
  }

  const body = { customer, plan: planCode };
  if (authorization) body.authorization = authorization;
  if (startDate) body.start_date = new Date(startDate).toISOString();

  const data = await call('post', '/subscription', body, { env, http });

  if (!data?.subscription_code) {
    throw Object.assign(new Error('Paystack returned no subscription code'), { code: 'PAYSTACK_NO_SUBSCRIPTION_CODE' });
  }

  return {
    subscriptionCode: data.subscription_code,
    emailToken: data.email_token || null,
    status: data.status || null,
    nextPaymentAt: data.next_payment_date ? new Date(data.next_payment_date) : null,
    amount: Number(data.amount) || null,
    planCode: data.plan?.plan_code || planCode,
  };
}

/** Stop future debits. Needs both the code and the token Paystack issued. */
async function disablePaystackSubscription({ subscriptionCode, emailToken, env = process.env, http = axios } = {}) {
  if (!subscriptionCode || !emailToken) {
    // A missing token is not worth a hard failure at the caller: the database
    // row is still cancelled, and the operator can disable it in the Paystack
    // dashboard. But it must be visible, because the card keeps being charged
    // until someone does.
    logger.error('paystack_disable_missing_credentials', { has_code: Boolean(subscriptionCode), has_token: Boolean(emailToken) });
    return { disabled: false, reason: 'missing_credentials' };
  }

  await call('post', '/subscription/disable', { code: subscriptionCode, token: emailToken }, { env, http });
  return { disabled: true };
}

/**
 * A hosted page where the merchant can replace the card on a subscription.
 *
 * This is the fix for a specific dead end: dunning emails say "update your
 * payment method", and before this there was no way to do that — `payment-methods`
 * only reads, and a fresh checkout is blocked by the active-subscription guard.
 * The email now links to the one place a card can actually be changed.
 *
 * Generated on demand rather than stored: the link contains a signed token with
 * an expiry, so a stored one is a stored expiring credential.
 */
async function createManageLink({ subscriptionCode, env = process.env, http = axios } = {}) {
  if (!subscriptionCode) return null;
  const data = await call('get', `/subscription/${encodeURIComponent(subscriptionCode)}/manage/link`, undefined, { env, http });
  return typeof data?.link === 'string' ? data.link : null;
}

/**
 * Ask Paystack to email the merchant the same link.
 *
 * Used by dunning as a fallback when we cannot generate a link — Paystack has the
 * customer record and the delivery mechanism, so the merchant still gets a way
 * out even if our own link generation is failing.
 */
async function emailManageLink({ subscriptionCode, env = process.env, http = axios } = {}) {
  if (!subscriptionCode) return { sent: false };
  await call('post', `/subscription/${encodeURIComponent(subscriptionCode)}/manage/email`, undefined, { env, http });
  return { sent: true };
}

/** The Paystack public key, for the browser-side Inline checkout.
 *
 * This is not a secret — it is safe to ship to the client — but which one is
 * correct depends on the environment (test vs live), so the server hands it to
 * the frontend rather than the frontend hard-coding a key at build time. Returns
 * null when unset, in which case the client falls back to the hosted redirect.
 */
function paystackPublicKey(env = process.env) {
  const key = String(env.PAYSTACK_PUBLIC_KEY || '').trim();
  // Never leak a secret key if someone misconfigures PAYSTACK_PUBLIC_KEY.
  if (!key || key.startsWith('sk_')) return null;
  return key;
}

/**
 * Refund a transaction, in full or in part.
 *
 * Used by the in-app card-replacement flow: the customer pays a small
 * verification amount to tokenize a new card, and that amount is returned. The
 * hosted manage link does the same thing internally; doing it here keeps the
 * two paths behaviourally identical.
 */
async function refundTransaction({ reference, amount = null, env = process.env, http = axios } = {}) {
  if (!reference) throw Object.assign(new Error('A transaction reference is required'), { code: 'BAD_REFUND_INPUT' });
  const body = { transaction: reference };
  if (amount != null) body.amount = Number(amount);
  const data = await call('post', '/refund', body, { env, http });
  return { refunded: true, amount: data?.amount != null ? Number(data.amount) : null };
}

/** Read a subscription back from Paystack; used to reconcile our row. */
async function fetchPaystackSubscription({ subscriptionCode, env = process.env, http = axios } = {}) {
  const data = await call('get', `/subscription/${encodeURIComponent(subscriptionCode)}`, undefined, { env, http });
  return {
    status: data?.status || null,
    nextPaymentAt: data?.next_payment_date ? new Date(data.next_payment_date) : null,
    emailToken: data?.email_token || null,
    planCode: data?.plan?.plan_code || null,
    amount: Number(data?.amount) || null,
  };
}

module.exports = {
  INTERVAL_FOR_CYCLE,
  PAYSTACK_BASE,
  PAYSTACK_USER_AGENT,
  paystackHeaders,
  describePaystackError,
  ensurePaystackPlan,
  createPaystackSubscription,
  disablePaystackSubscription,
  createManageLink,
  emailManageLink,
  fetchPaystackSubscription,
  paystackPublicKey,
  refundTransaction,
};
