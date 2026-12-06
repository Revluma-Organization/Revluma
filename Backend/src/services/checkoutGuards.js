/**
 * Checkout abuse controls and spend caps.
 *
 * `subscriptionRoute` already rate-limits by IP: five initializations per
 * fifteen minutes. That stops a script from one address. It does not stop what
 * actually happens here:
 *
 * 1. **One workspace, many tabs.** Opening checkout in several tabs creates a
 *    Paystack session per tab. Three of them succeed and the merchant has paid
 *    three times. The IP limiter sees three requests from one address and allows
 *    all of them, correctly, because three per fifteen minutes is not abuse.
 *
 * 2. **One workspace, rotating addresses.** A merchant on the dashboard behind a
 *    mobile network gets a new IP every few minutes. Per-IP limits are
 *    meaningless.
 *
 * 3. **Rapid plan flapping.** Start a checkout, cancel deliberately, start again.
 *    Each abandoned session leaves a `pending` row that reconciliation then has
 *    to chase, and each one is a small blast of noise in Paystack.
 *
 * 4. **Spend caps.** Not fraud exactly: a runaway client loop that calls
 *    Paystack for real money. There is a hard ceiling per workspace per day, and
 *    crossing it is an alert, not a 500.
 *
 * Everything here is a *guard*, never a payment path. It answers "should this
 * checkout be allowed to start" and "has this workspace hit its ceiling", and the
 * controller decides what to do with that.
 */

const logger = require('../utils/logger');
const { raiseAlert } = require('../utils/engineeringAlert');

/** How long a checkout session may sit unused before a new one is allowed. */
const OPEN_CHECKOUT_TTL_MS = 30 * 60 * 1000;

/** Per workspace, per rolling window. Generous for a human, tight for a loop. */
const LIMITS = Object.freeze({
  checkoutsPerHour: 5,
  checkoutsPerDay: 12,
});

/** Spend ceilings per workspace per UTC day, in minor units. */
const SPEND_CAPS = Object.freeze({
  dailyChargeMinor: 20000,   // $200: enough for a year of Premium plus an upgrade.
  dailyAttempts: 20,
});

function startOfUtcDay(now = new Date()) {
  const d = new Date(now);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

function intOr(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

/** Caps are env-overridable: a real merchant outgrowing them should not need a deploy. */
function limitsFromEnv(env = process.env) {
  return {
    checkoutsPerHour: intOr(env.CHECKOUT_LIMIT_PER_HOUR, LIMITS.checkoutsPerHour),
    checkoutsPerDay: intOr(env.CHECKOUT_LIMIT_PER_DAY, LIMITS.checkoutsPerDay),
    dailyChargeMinor: intOr(env.CHECKOUT_DAILY_CAP_MINOR, SPEND_CAPS.dailyChargeMinor),
    dailyAttempts: intOr(env.CHECKOUT_DAILY_ATTEMPTS, SPEND_CAPS.dailyAttempts),
  };
}

/**
 * Should this checkout start?
 *
 * Two questions, cheapest first:
 *
 * **Is a live session already open?** Any `pending` row for this workspace
 * younger than the TTL means the merchant has a checkout in another tab or has
 * just clicked twice. Hand back the existing reference instead of making a second
 * one — that is the single most effective duplicate-payment guard, because the
 * merchant ends up paying the session they already have.
 *
 * **Is this workspace over its limit?** Counted from `payment_transactions`,
 * which is the durable record; no in-memory counter that resets on deploy.
 *
 * Returns `{ allowed, reason, existingReference?, retryAfterSeconds? }`.
 */
async function checkCheckoutAllowed(prisma, { organizationId, now = new Date(), env = process.env }) {
  if (!organizationId) return { allowed: false, reason: 'no_organization' };
  const limits = limitsFromEnv(env);

  const openCutoff = new Date(now.getTime() - OPEN_CHECKOUT_TTL_MS);
  const open = await prisma.payment_transactions.findFirst({
    where: { organization_id: organizationId, status: 'pending', created_at: { gte: openCutoff } },
    select: { paystack_reference: true, created_at: true, amount_kobo: true, metadata: true },
    orderBy: { created_at: 'desc' },
  });

  if (open?.paystack_reference) {
    // A real open session is resumed, not fought. This is also what a
    // double-clicked button gets, and it is the correct answer for it.
    return {
      allowed: false,
      reason: 'checkout_in_progress',
      existingReference: open.paystack_reference,
      retryAfterSeconds: Math.max(
        0,
        Math.ceil((OPEN_CHECKOUT_TTL_MS - (now.getTime() - new Date(open.created_at).getTime())) / 1000),
      ),
    };
  }

  const hourAgo = new Date(now.getTime() - 60 * 60 * 1000);
  const lastHour = await prisma.payment_transactions.count({
    where: {
      organization_id: organizationId,
      paystack_event: 'initialize',
      created_at: { gte: hourAgo },
    },
  });
  if (lastHour >= limits.checkoutsPerHour) {
    return { allowed: false, reason: 'too_many_checkouts_hour', retryAfterSeconds: 900 };
  }

  const dayStart = startOfUtcDay(now);
  const today = await prisma.payment_transactions.count({
    where: { organization_id: organizationId, paystack_event: 'initialize', created_at: { gte: dayStart } },
  });
  if (today >= limits.checkoutsPerDay) {
    return { allowed: false, reason: 'too_many_checkouts_day', retryAfterSeconds: 3600 };
  }

  return { allowed: true, reason: null, limits };
}

/**
 * Has this workspace hit its daily spend ceiling?
 *
 * Counts successfully charged amounts, not pending ones, because a ceiling on
 * intent means nothing — what costs money is a charge that went through. Pending
 * attempts are counted separately and capped, so a loop that never completes a
 * payment still gets stopped.
 */
async function checkSpendCaps(prisma, { organizationId, now = new Date(), env = process.env }) {
  if (!organizationId) return { allowed: false, reason: 'no_organization' };
  const limits = limitsFromEnv(env);
  const dayStart = startOfUtcDay(now);

  const [charged, attempts] = await Promise.all([
    prisma.payment_transactions.aggregate({
      where: { organization_id: organizationId, status: 'success', created_at: { gte: dayStart } },
      _sum: { amount_kobo: true },
    }),
    prisma.payment_transactions.count({
      where: { organization_id: organizationId, paystack_event: 'initialize', created_at: { gte: dayStart } },
    }),
  ]);

  const chargedMinor = Number(charged?._sum?.amount_kobo) || 0;

  if (chargedMinor >= limits.dailyChargeMinor) {
    return { allowed: false, reason: 'daily_charge_cap', chargedMinor, cap: limits.dailyChargeMinor };
  }
  if (attempts >= limits.dailyAttempts) {
    return { allowed: false, reason: 'daily_attempt_cap', attempts, cap: limits.dailyAttempts };
  }

  return { allowed: true, chargedMinor, remainingMinor: limits.dailyChargeMinor - chargedMinor };
}

/**
 * The combined gate the controller calls before creating a Paystack session.
 *
 * Returns either `{ ok: true }` or `{ ok: false, status, body }` where `body` is
 * already the JSON the client should see. Alerts are raised here rather than in
 * the controller so every caller gets the same behaviour.
 */
async function guardCheckout(prisma, { organizationId, now = new Date(), env = process.env, log = logger }) {
  const checkout = await checkCheckoutAllowed(prisma, { organizationId, now, env });
  if (!checkout.allowed) {
    // Resuming a live session is a normal thing, not an incident.
    if (checkout.reason === 'checkout_in_progress') {
      return {
        ok: false,
        status: 409,
        body: {
          success: false,
          error: 'A checkout for this workspace is already open. Finish it, or wait 30 minutes.',
          code: 'CHECKOUT_IN_PROGRESS',
          reference: checkout.existingReference,
        },
      };
    }
    log.warn('checkout_rate_limited', { reason: checkout.reason });
    return {
      ok: false,
      status: 429,
      body: {
        success: false,
        error: 'Too many checkout attempts for this workspace. Please try again later.',
        code: 'CHECKOUT_RATE_LIMITED',
        retry_after_seconds: checkout.retryAfterSeconds || 900,
      },
    };
  }

  const spend = await checkSpendCaps(prisma, { organizationId, now, env });
  if (!spend.allowed) {
    raiseAlert('checkout_spend_cap_reached', {
      severity: 'warning',
      subject: organizationId,
      reason: spend.reason,
      charged: spend.chargedMinor,
      attempts: spend.attempts,
    });
    return {
      ok: false,
      status: 429,
      body: {
        success: false,
        error: 'This workspace has reached its daily billing limit. Contact support if this is unexpected.',
        code: 'CHECKOUT_SPEND_CAP',
      },
    };
  }

  return { ok: true };
}

module.exports = {
  OPEN_CHECKOUT_TTL_MS,
  LIMITS,
  SPEND_CAPS,
  limitsFromEnv,
  startOfUtcDay,
  checkCheckoutAllowed,
  checkSpendCaps,
  guardCheckout,
};
