const { requireMembership } = require('../utils/organizationContext');
const { resolveSubscriptionState } = require('../services/subscriptionState');
const { ownsEvent, applyReversal } = require('../services/billingReversals');
const webhookEvents = require('../services/webhookEvents');
const { guardCheckout } = require('../services/checkoutGuards');
const { computeTax } = require('../services/tax');
const lifecycle = require('../services/billingLifecycle');
const {
  ensurePaystackPlan,
  paystackPublicKey,
  disablePaystackSubscription,
  refundTransaction,
  paystackHeaders,
  describePaystackError,
} = require('../services/paystackSubscriptions');

/** Billing country for tax, read from the workspace rather than the request. */
async function billingCountryFor(organizationId) {
  const org = await prisma.organizations.findUnique({
    where: { id: organizationId },
    select: { country: true },
  });
  return org?.country || null;
}
/**
 * Revluma Subscription Controller — Production Hardened
 *
 * Security architecture:
 * - All plan amounts derived server-side from PLANS config. Client sends only plan identifier.
 * - organization_id always derived from authenticated JWT, never from request body.
 * - Webhook HMAC SHA-512 verified before any processing. Unsigned requests are rejected.
 * - All DB writes are idempotent: paystack_reference has a UNIQUE constraint.
 * - Subscription state machine enforced: only valid transitions are allowed.
 * - No card data, CVV, PIN, or OTP handled anywhere in this file.
 * - No Paystack secret key ever returned in API responses or logs.
 */

const axios   = require('axios');
const crypto  = require('crypto');
const logger  = require('../utils/logger');
const { safeCardFromAuthorization } = require('../utils/billingRecords');

const dbConfig = require('../configs/database');
const prisma   = dbConfig.prisma;

// ── Plan registry — single source of truth for pricing ───────────────────────
// Every plan is billed in US dollars. Amounts are in cents (Paystack's
// smallest USD unit; the legacy column name amount_kobo is kept). NEVER accept
// amounts from the client.
// Plans match the public pricing page: Starter $19/mo and Premium $29/mo, with
// yearly billing 20% off, rounded down ($15 and $23 per month, billed annually). Enterprise is
// sold by the team (mailto on the pricing page) and has no self-serve checkout.
const BILLING_CURRENCY = 'USD';
const PLANS = {
  starter: {
    name:         'Revluma Starter',
    monthly_usd:  19 * 100,      // $19 in cents
    annual_usd:   15 * 12 * 100, // $180 a year
    features:     ['1 Shopify store', 'Core store intelligence', 'Ranked Top Priorities', 'Essential Rev Intelligence access'],
  },
  premium: {
    name:         'Revluma Premium',
    monthly_usd:  29 * 100,      // $29 in cents
    annual_usd:   23 * 12 * 100, // $276 a year
    features:     ['Everything in Starter', 'Deeper business investigations', 'Higher Rev Intelligence allowance', 'Priority support'],
  },
};

// Older clients (dashboard checkout, cached pages) still send the previous plan
// identifiers. Map them onto the current plans instead of rejecting the request.
const PLAN_ALIASES = { growth: 'starter', scale: 'premium' };
function normalizePlan(plan) {
  if (typeof plan !== 'string') return null;
  const key = plan.trim().toLowerCase();
  const resolved = PLAN_ALIASES[key] || key;
  return Object.prototype.hasOwnProperty.call(PLANS, resolved) ? resolved : null;
}

const TRIAL_DAYS = 7;
const PAYSTACK_BASE = 'https://api.paystack.co';

// Validate env at startup — do not silently degrade
if (!process.env.PAYSTACK_SECRET_KEY) {
  logger.error('PAYSTACK_SECRET_KEY is not set. Payment endpoints will not function.');
}
if (!process.env.FRONTEND_URL) {
  logger.error('FRONTEND_URL is not set. Paystack callback URL will be malformed.');
}

// ── Paystack API helper ───────────────────────────────────────────────────────
async function paystackRequest(method, path, data = {}) {
  const secretKey = String(process.env.PAYSTACK_SECRET_KEY || '').trim();
  if (!secretKey) {
    throw new Error('Paystack not configured. PAYSTACK_SECRET_KEY is missing.');
  }
  const res = await axios({
    method,
    url:     `${PAYSTACK_BASE}${path}`,
    data:    method !== 'get' ? data : undefined,
    params:  method === 'get'  ? data : undefined,
    headers: paystackHeaders(secretKey),
    timeout: 12000,
  });
  return res.data;
}

function sendPaystackInitializeError(res, logEvent, context, paystackError) {
  const diag = describePaystackError(paystackError);
  logger.error(logEvent, {
    ...context,
    ...diag,
    error: paystackError?.message,
  });

  if (
    (diag.status === 400 || diag.status === 403 || diag.status === 422) &&
    diag.providerMessage &&
    /currency/i.test(diag.providerMessage)
  ) {
    return res.status(422).json({
      success: false,
      code: 'CURRENCY_NOT_SUPPORTED',
      error: 'USD payments are not enabled on the Paystack account yet. Enable USD in Paystack Settings → Preferences or contact support@getrevluma.com.',
    });
  }

  if (diag.status === 401 || diag.status === 403) {
    return res.status(502).json({
      success: false,
      code: 'PAYMENT_PROVIDER_REJECTED',
      error: 'Payment provider rejected this request. Check that your Paystack secret key and account permissions match Live/Test mode.',
    });
  }

  return res.status(502).json({ success: false, error: 'Payment provider unavailable. Please try again.' });
}

/** Narrow coercion: a Date, a parseable string, or null. Never a guess. */
function toDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * The reusable authorization from Paystack's live response.
 *
 * There is exactly one source: the verify/charge payload. Payment-row metadata is
 * not consulted because `paidMetadata` deliberately never writes the code there
 * — see the comment in that function. Storing it happens in one place, encrypted,
 * on the subscription row.
 */
function reusableAuthorization(charge) {
  const auth = charge?.authorization;
  if (auth && auth.reusable === true && typeof auth.authorization_code === 'string') return auth.authorization_code;
  return null;
}

// ── Amount resolver — server-side only ───────────────────────────────────────
function resolveAmount(plan, billing_cycle, currency = BILLING_CURRENCY) {
  const planConfig = PLANS[normalizePlan(plan)];
  if (!planConfig) throw new Error(`Unknown plan: ${plan}`);
  if (currency !== BILLING_CURRENCY) throw new Error(`Unsupported currency: ${currency}`);
  return billing_cycle === 'annual' ? planConfig.annual_usd : planConfig.monthly_usd;
}

// A Paystack charge only counts when it is for exactly what the server asked
// for: same amount, same currency. Anything else is logged and not honoured.
function chargeMatches(expected, charged) {
  return Boolean(expected && charged)
    && Number(charged.amount) === Number(expected.amount_kobo)
    && String(charged.currency || '').toUpperCase() === String(expected.currency || BILLING_CURRENCY).toUpperCase();
}

// Metadata saved on a successful payment row. The row is the invoice, so it
// keeps the billing period and a display-safe card summary. Raw Paystack
// fields (authorization_code, signature, bin, customer) are never copied.
function paidMetadata(previous, charge, billingCycle, periodStart, periodEnd) {
  const base = previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : {};
  const card = safeCardFromAuthorization(charge?.authorization);
  const paidAt = charge?.paid_at || charge?.paidAt;

  /**
   * The `AUTH_...` code is deliberately NOT written here.
   *
   * `subscription.plans.test.js` asserts that no stored payment row contains it,
   * alongside the card BIN and the signature — and that is correct: the invoice
   * table is read into API responses and CSV exports, so a chargeable credential
   * has no business in it. It goes to `subscriptions.paystack_authorization`,
   * encrypted, via `paymentAuthorizations.sealAuthorization`, and is decrypted
   * only in the process about to call Paystack.
   */
  return {
    ...base,
    billing_cycle: billingCycle,
    period_start:  periodStart.toISOString(),
    period_end:    periodEnd.toISOString(),
    paid_at:       paidAt && !Number.isNaN(new Date(paidAt).getTime()) ? new Date(paidAt).toISOString() : periodStart.toISOString(),
    channel:       typeof charge?.channel === 'string' ? charge.channel.slice(0, 30) : (card?.channel || null),
    ...(card ? { card } : {}),
  };
}

// ── Get authenticated org — throws if not found ───────────────────────────────
async function getAuthenticatedOrg(userId, organizationId) {
  const member = await requireMembership(prisma, userId, organizationId);
  if (member.role !== 'owner') throw Object.assign(new Error('Owner access required.'), { statusCode: 403 });
  const org = await prisma.organizations.findUnique({
    where: { id: member.organization_id },
    select: { id: true, company_name: true },
  });
  if (!org) throw Object.assign(new Error('Organization not found. Complete onboarding first.'), { statusCode: 400 });
  return org;
}

// Body (optional): { plan: "starter"|"premium", billing_cycle: "monthly"|"annual" }
// The trial is of the plan the merchant picked, so checkout and billing show
// the right plan when it ends. Defaults to Starter. Nothing is charged.
exports.startTrial = async (req, res, next) => {
  try {
    const body = req.body || {};
    const requestedPlan = body.plan == null || body.plan === '' ? 'starter' : normalizePlan(body.plan);
    if (!requestedPlan) {
      return res.status(400).json({ success: false, error: 'Invalid plan. Choose starter or premium.' });
    }
    const billingCycle = body.billing_cycle === 'annual' ? 'annual' : 'monthly';
    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);
    const existing = await prisma.subscriptions.findUnique({
      where: { organization_id: org.id },
      select: { status: true, trial_ends_at: true, plan: true },
    });
    if (existing?.status === 'active') {
      return res.status(409).json({ success: false, error: 'Workspace already has an active subscription.' });
    }
    if (existing?.status === 'trialing' && existing.trial_ends_at > new Date()) {
      // Already trialing: switching plan during the trial is allowed; the end date is not extended.
      const updated = await prisma.subscriptions.update({
        where: { organization_id: org.id },
        data: { plan: requestedPlan, billing_cycle: billingCycle, updated_at: new Date() },
        select: { plan: true, billing_cycle: true, trial_ends_at: true },
      });
      return res.status(200).json({ success: true, data: { ...updated, status: 'in_trial' } });
    }
    // One free trial per workspace.
    if (existing?.trial_ends_at) {
      return res.status(409).json({ success: false, code: 'TRIAL_USED', error: 'Your free trial has already been used. Choose a plan to continue.' });
    }
    const trialEndsAt = new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
    const subscription = await prisma.subscriptions.upsert({
      where: { organization_id: org.id },
      create: { organization_id: org.id, plan: requestedPlan, billing_cycle: billingCycle, currency: BILLING_CURRENCY, status: 'trialing', trial_ends_at: trialEndsAt },
      update: { plan: requestedPlan, billing_cycle: billingCycle, status: 'trialing', trial_ends_at: trialEndsAt, cancelled_at: null, updated_at: new Date() },
      select: { plan: true, billing_cycle: true, status: true, trial_ends_at: true },
    });
    return res.status(200).json({ success: true, data: { ...subscription, status: 'in_trial' } });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/subscriptions/initialize
// Requires: authenticateToken
// Body: { plan: "starter"|"premium", billing_cycle: "monthly"|"annual" }
// Charged in USD. An explicit currency other than USD is rejected.
// (legacy "growth"/"scale" are accepted and mapped to starter/premium)
// Returns: { authorization_url, reference }
// ─────────────────────────────────────────────────────────────────────────────
exports.initialize = async (req, res, next) => {
  try {
    const { billing_cycle = 'monthly' } = req.body;
    const currency = req.body.currency == null ? BILLING_CURRENCY : String(req.body.currency).toUpperCase();
    const plan = normalizePlan(req.body.plan);

    // Validate plan — server determines amount, not client
    if (!plan) {
      return res.status(400).json({ success: false, error: 'Invalid plan. Choose: starter or premium.' });
    }
    if (!['monthly', 'annual'].includes(billing_cycle)) {
      return res.status(400).json({ success: false, error: 'Invalid billing_cycle. Choose: monthly or annual.' });
    }
    if (currency !== BILLING_CURRENCY) {
      return res.status(400).json({ success: false, error: 'All plans are billed in USD.' });
    }

    // Always resolve amount server-side — ignore any amount from request body
    const baseAmount = resolveAmount(plan, billing_cycle, currency);

    const user = await prisma.users.findUnique({
      where: { id: req.user.id },
      select: { id: true, email: true },
    });
    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found.' });
    }

    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);

    /**
     * Abuse and spend controls, before anything costs money.
     *
     * The route-level limiter counts requests per IP, which does not see two
     * tabs in the same browser, and does not see a workspace rotating mobile
     * IPs. These guards are per workspace and read from the durable payment
     * record, so they survive deploys and hold behind a shared connection.
     */
    const gate = await guardCheckout(prisma, { organizationId: org.id });
    if (!gate.ok) {
      return res.status(gate.status).json(gate.body);
    }

    /**
     * Tax, on the price the merchant was quoted.
     *
     * Quoted prices are tax-exclusive, so this is what makes the total on the
     * card form correct for a Nigerian merchant and a German one alike. A
     * country we have no rate for yields zero and a note on the invoice, which
     * is the honest outcome — better than inventing a percentage.
     */
    const workspaceCountry = await billingCountryFor(org.id);

    /**
     * Credit from a previous downgrade is spent here, before tax.
     *
     * `proration.js` has always said the credit goes to the next invoice. Until
     * `credit_balance_minor` existed that was a sentence with nothing behind it.
     * Tax is computed on the net amount, because tax on money that is not being
     * taken would be a liability charged twice.
     */
    const existingRow = await prisma.subscriptions.findUnique({
      where: { organization_id: org.id },
      select: { credit_balance_minor: true },
    });
    const pricing = lifecycle.priceSubscription({
      plan,
      billingCycle: billing_cycle,
      baseAmountMinor: baseAmount,
      creditBalanceMinor: existingRow?.credit_balance_minor || 0,
      country: workspaceCountry,
    });
    const tax = {
      subtotal: pricing.net_minor,
      tax: pricing.tax_minor,
      total: pricing.total_minor,
      rate: pricing.tax_rate,
      label: pricing.tax_label,
      country: pricing.tax_country,
    };
    const amountKobo = pricing.total_minor;

    // Check for existing active subscription — prevent accidental duplicate initialization
    const existing = await prisma.subscriptions.findUnique({
      where: { organization_id: org.id },
      select: { status: true, plan: true },
    });
    if (existing?.status === 'active') {
      return res.status(409).json({
        success: false,
        error: `Already on an active ${existing.plan} plan. Change plans from Settings → Billing.`,
      });
    }

    /**
     * The Paystack plan code, which is what makes the charge recurring.
     *
     * A plan code pins an amount and an interval, and sending both `plan` and
     * `amount` is invalid — `plan` wins. Crucially, **every renewal re-bills the
     * plan's amount**, with no tax, no credit, and no discount applied. Passing
     * the total this particular checkout happened to cost would therefore hard-
     * code it: a merchant who paid with a $5 credit would renew at $5 off
     * forever, and a UAE merchant would renew tax-inclusive, so their VAT would
     * quietly stop being collected after the first cycle.
     *
     * So the plan is created at the *base* price for the (plan, cycle, currency),
     * and tax and credit stay where they belong — per charge, on the first one
     * and on every renewal handled in the `charge.success` branch.
     *
     * Creating a plan is a one-time cost per (plan, cycle, price). If Paystack is
     * unreachable here the checkout still proceeds as a one-off charge: a
     * merchant who can pay today is better served than one blocked because a
     * registry write failed. `recurring` tells the client which it got.
     */
    let paystackPlanCode = null;
    try {
      const ensured = await ensurePaystackPlan(prisma, {
        plan,
        billingCycle: billing_cycle,
        currency,
        amountMinor: baseAmount,
        name: `${PLANS[plan].name} (${billing_cycle})`,
      });
      paystackPlanCode = ensured.planCode;
    } catch (planError) {
      logger.error('paystack_plan_unavailable', {
        orgId: org.id,
        plan,
        ...describePaystackError(planError),
      });
    }

    // Generate a unique reference — org prefix + timestamp + 6 random chars
    const randomSuffix = crypto.randomBytes(3).toString('hex');
    const reference = `rev_${org.id.slice(0, 8)}_${Date.now()}_${randomSuffix}`;
    const frontendBase = String(process.env.FRONTEND_URL || '').trim().replace(/\/+$/, '');

    // Initialize with Paystack
    let paystackRes;
    try {
      paystackRes = await paystackRequest('post', '/transaction/initialize', {
        email:        user.email,
        // Always charge the server-computed first-period amount (includes tax
        // and any workspace credit) and keep all Paystack-supported channels
        // enabled (card, Apple Pay, Google Pay, bank, USSD, bank transfer,
        // mobile money). Attaching `plan` here would bypass tax/credit and
        // hide one-off channels; recurring subscriptions are created on verify
        // via `lifecycle.startRecurringSubscription` when the authorization
        // is reusable.
        amount:       amountKobo,
        currency:     currency,
        reference:    reference,
        ...(frontendBase ? { callback_url: `${frontendBase}/auth/payment-success.html` } : {}),
        metadata: {
          organization_id: org.id,
          user_id:         user.id,
          plan:            plan,
          billing_cycle:   billing_cycle,
          paystack_plan_code: paystackPlanCode,
          credit_applied_minor: pricing.credit_applied_minor,
          subtotal_minor:  tax.subtotal,
          tax_minor:       tax.tax,
          tax_rate:        tax.rate,
          tax_label:       tax.label,
          tax_country:     tax.country,
          custom_fields: [
            { display_name: 'Plan',    variable_name: 'plan',    value: PLANS[plan].name },
            { display_name: 'Billing', variable_name: 'billing', value: billing_cycle },
          ],
        },
      });
    } catch (paystackError) {
      return sendPaystackInitializeError(res, 'paystack_initialize_failed', { orgId: org.id, plan }, paystackError);
    }

    if (!paystackRes?.status || (!paystackRes?.data?.authorization_url && !paystackRes?.data?.access_code)) {
      logger.error('paystack_bad_response', { orgId: org.id, response: paystackRes?.message });
      return res.status(502).json({ success: false, error: 'Could not initialize payment. Try again.' });
    }

    // Log pending transaction — idempotent via unique reference constraint
    try {
      await prisma.payment_transactions.create({
        data: {
          organization_id:    org.id,
          paystack_reference: reference,
          paystack_event:     'initialize',
          plan:               plan,
          amount_kobo:        amountKobo,
          currency:           currency,
          status:             'pending',
          metadata:           {
            billing_cycle,
            subtotal_minor:        pricing.net_minor,
            tax_minor:             pricing.tax_minor,
            tax_rate:              pricing.tax_rate,
            tax_label:             pricing.tax_label,
            tax_country:           pricing.tax_country,
            credit_applied_minor:  pricing.credit_applied_minor,
            credit_remaining_minor: pricing.credit_remaining_minor,
            paystack_plan_code:    paystackPlanCode,
            base_minor:            pricing.base_minor,
          },
        },
      });
    } catch (dbError) {
      if (dbError.code === 'P2002') {
        // Duplicate reference — impossible by construction but handle gracefully
        logger.warn('duplicate_reference_on_initialize', { reference });
      } else {
        throw dbError;
      }
    }

    logger.info('payment_initialized', {
      orgId:    org.id,
      plan,
      billing:  billing_cycle,
      currency,
      // Amount logged in kobo — never log secret key
    });

    return res.status(200).json({
      success: true,
      data: {
        // `authorization_url` is the hosted-page fallback. `access_code` opens
        // the same transaction in the in-app Paystack Inline form, so the
        // merchant never leaves Revluma. The amount stays server-controlled:
        // it was fixed at initialize time and the client cannot change it.
        authorization_url: paystackRes.data.authorization_url || null,
        access_code:       paystackRes.data.access_code || null,
        public_key:        paystackPublicKey(),
        reference:         reference,
        plan,
        billing_cycle,
        // The secret key and the amount are never returned.
      },
    });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/v1/subscriptions/verify/:reference
// Requires: authenticateToken
// Verifies payment directly with Paystack. Frontend redirect is NOT trusted.
// ─────────────────────────────────────────────────────────────────────────────
exports.verify = async (req, res, next) => {
  try {
    const { reference } = req.params;
    if (!reference || typeof reference !== 'string' || reference.length > 100) {
      return res.status(400).json({ success: false, error: 'Invalid payment reference.' });
    }

    // Verify that this reference belongs to this authenticated user's org
    // before calling Paystack — prevents probing other merchants' references
    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);

    const pendingTx = await prisma.payment_transactions.findUnique({
      where: { paystack_reference: reference },
      select: { organization_id: true, status: true, plan: true, amount_kobo: true, currency: true, metadata: true },
    });

    if (!pendingTx) {
      return res.status(404).json({ success: false, error: 'Payment reference not found.' });
    }

    // Authorization check: reference must belong to this organization
    if (pendingTx.organization_id !== org.id) {
      logger.warn('unauthorized_verify_attempt', {
        requestorOrgId: org.id,
        referenceOrgId: pendingTx.organization_id,
        reference,
      });
      return res.status(403).json({ success: false, error: 'Not authorized to verify this payment.' });
    }

    // If already verified and successful, return idempotently
    if (pendingTx.status === 'success') {
      const sub = await prisma.subscriptions.findUnique({ where: { organization_id: org.id } });
      return res.status(200).json({
        success: true,
        data: {
          plan: sub?.plan || pendingTx.plan,
          billing_cycle: sub?.billing_cycle || pendingTx.metadata?.billing_cycle || 'monthly',
          status: 'active',
          already_verified: true,
          recurring: Boolean(sub?.paystack_subscription_code),
        },
      });
    }

    // Verify directly with Paystack — do NOT trust frontend redirect as proof of payment
    let paystackRes;
    try {
      paystackRes = await paystackRequest('get', `/transaction/verify/${encodeURIComponent(reference)}`);
    } catch (paystackError) {
      logger.error('paystack_verify_failed', { reference, error: paystackError.message });
      return res.status(502).json({ success: false, error: 'Could not reach payment provider. Try again.' });
    }

    const txStatus = paystackRes?.data?.status;
    if (paystackRes?.status && (txStatus === 'pending' || txStatus === 'ongoing')) {
      return res.status(202).json({
        success: false,
        pending: true,
        status: txStatus,
        error: 'Payment is awaiting bank confirmation. This usually takes a few seconds.',
      });
    }

    if (!paystackRes?.status || txStatus !== 'success') {
      logger.warn('payment_verification_failed', { reference, status: txStatus });
      await prisma.payment_transactions.updateMany({
        where: { paystack_reference: reference },
        data:  { status: 'failed' },
      });
      return res.status(402).json({ success: false, error: 'Payment not confirmed by Paystack.' });
    }

    const txData  = paystackRes.data;
    const meta    = txData.metadata || {};

    if (!chargeMatches(pendingTx, txData)) {
      logger.error('payment_amount_mismatch', {
        reference,
        expected: { amount: pendingTx.amount_kobo, currency: pendingTx.currency },
        charged:  { amount: txData.amount, currency: txData.currency },
      });
      await prisma.payment_transactions.updateMany({
        where: { paystack_reference: reference },
        data:  { status: 'failed', paystack_event: 'amount_mismatch' },
      });
      return res.status(402).json({ success: false, error: 'The payment did not match your plan. Email support@getrevluma.com and we will sort it out.' });
    }

    // Re-validate the metadata against server state — do not trust client-supplied metadata
    const expectedPlan = pendingTx.plan;
    const billing      = meta.billing_cycle || 'monthly';

    const now       = new Date();
    const periodEnd = new Date(now);
    billing === 'annual'
      ? periodEnd.setFullYear(periodEnd.getFullYear() + 1)
      : periodEnd.setMonth(periodEnd.getMonth() + 1);

    // Upsert subscription atomically
    await prisma.subscriptions.upsert({
      where:  { organization_id: org.id },
      create: {
        organization_id:      org.id,
        plan:                 expectedPlan,
        billing_cycle:        billing,
        status:               'active',
        paystack_customer_id: txData.customer?.customer_code || null,
        amount_kobo:          txData.amount,
        currency:             txData.currency || BILLING_CURRENCY,
        current_period_start: now,
        current_period_end:   periodEnd,
      },
      update: {
        plan:                 expectedPlan,
        billing_cycle:        billing,
        status:               'active',
        paystack_customer_id: txData.customer?.customer_code || null,
        amount_kobo:          txData.amount,
        currency:             txData.currency || BILLING_CURRENCY,
        current_period_start: now,
        current_period_end:   periodEnd,
        cancelled_at:         null,
        updated_at:           now,
      },
    });

    // Mark transaction as successful — idempotent. The row doubles as the
    // invoice, so keep the billing period and display-safe card details
    // (brand, last 4, expiry). The reusable authorization_code is never stored.
    await prisma.payment_transactions.updateMany({
      where: { paystack_reference: reference },
      data:  {
        status:         'success',
        paystack_event: 'charge.success',
        metadata:       paidMetadata(pendingTx.metadata, txData, billing, now, periodEnd),
      },
    });

    /**
     * Now that the card has been charged once, it has a reusable authorization
     * — which is the only thing that can start a recurring subscription. Doing
     * this after the grant is deliberate: the merchant has paid, so a Paystack
     * failure here must not cost them their access.
     */
    const recurring = await lifecycle.startRecurringSubscription(prisma, {
      organizationId: org.id,
      plan: expectedPlan,
      billingCycle: billing,
      amountMinor: resolveAmount(expectedPlan, billing),
      customerCode: txData.customer?.customer_code || null,
      authorizationCode: reusableAuthorization(txData),
      // The period just paid for runs to `periodEnd`; recurring debits start
      // when it ends, so the merchant is never charged twice for the same days.
      startDate: periodEnd,
    }).catch((recurringError) => {
      logger.error('recurring_start_failed', {
        orgId: org.id,
        error_type: recurringError?.code || recurringError?.name || 'recurring_error',
      });
      return { started: false, reason: 'error' };
    });

    logger.info('payment_verified', {
      orgId:    org.id,
      plan:     expectedPlan,
      billing,
      recurring: recurring.started,
      // No card data, no secret key
    });

    return res.status(200).json({
      success: true,
      data: {
        plan:         expectedPlan,
        billing_cycle: billing,
        status:       'active',
        period_end:   periodEnd,
        // False means the card cannot be charged again and nothing will renew;
        // the dashboard shows that rather than implying a subscription exists.
        recurring:    recurring.started === true,
        message:      `Welcome to Revluma ${expectedPlan.charAt(0).toUpperCase() + expectedPlan.slice(1)}!`,
      },
    });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/subscriptions/webhook
// No auth — uses HMAC SHA-512 signature to verify Paystack origin
// Raw body required (configured in subscriptionRoute.js)
// Idempotent: duplicate events are safely ignored via unique reference constraint
// ─────────────────────────────────────────────────────────────────────────────
exports.webhook = async (req, res) => {
  /** Declared outside the try so the catch block can settle a failed claim. */
  let delivery = null;
  try {
    const signature = req.headers['x-paystack-signature'];

    // Reject immediately if signature header is missing
    if (!signature) {
      logger.warn('webhook_missing_signature', { ip: req.ip });
      return res.status(401).send('Signature required');
    }

    if (!process.env.PAYSTACK_SECRET_KEY) {
      logger.error('webhook_no_secret_key');
      return res.status(500).send('Configuration error');
    }

    // Compute HMAC over raw body — constant-time comparison prevents timing attacks
    const rawBody = req.body; // express.raw() middleware gives us a Buffer
    const expectedHash = crypto
      .createHmac('sha512', process.env.PAYSTACK_SECRET_KEY)
      .update(rawBody)
      .digest('hex');

    // Constant-time comparison
    if (!crypto.timingSafeEqual(Buffer.from(expectedHash, 'hex'), Buffer.from(signature, 'hex'))) {
      logger.warn('webhook_invalid_signature', { ip: req.ip });
      return res.status(401).send('Invalid signature');
    }

    // Parse validated body
    let event;
    try {
      event = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return res.status(400).send('Malformed JSON');
    }

    const data = event?.data || {};
    const meta = data?.metadata || {};

    logger.info('webhook_received', {
      event: event.event,
      reference: data.reference || data?.transaction?.reference,
      id: event?.data?.id,
    });

    /**
     * Claim this delivery before any side effect.
     *
     * The old idempotency was a side effect of `paystack_reference` being
     * unique, which only ever covered `charge.success`. Every other event — a
     * subscription disable, a failed invoice, a dispute — re-ran its write on
     * each Paystack retry, and nothing recorded that it had.
     *
     * That was survivable while the handlers were `updateMany` to a constant.
     * It stops being survivable the moment a handler sends an email or moves
     * money, which dunning and reconciliation do. So the claim happens here, and
     * a duplicate is answered with 200 at once: Paystack treats a non-2xx as a
     * delivery failure and will keep retrying something we already did.
     */
    const delivery = await webhookEvents.claim(prisma, {
      eventName: event.event,
      eventId: event?.data?.id != null ? String(event.data.id) : null,
      data,
    }).catch((claimError) => {
      // A dedupe table that is down must not stop billing from working. Losing
      // idempotency for one delivery is survivable; losing the event is not.
      logger.error('webhook_claim_failed', {
        event: event.event,
        error_type: claimError?.code || claimError?.name || 'claim_error',
      });
      return { claimed: false, degraded: true };
    });

    if (delivery.degraded) {
      // Fall through and process, unclaimed.
    } else if (!delivery.claimed) {
      logger.info('webhook_duplicate_ignored', { event: event.event, reason: delivery.reason });
      return res.status(200).send('OK');
    }

    /**
     * Refunds and chargebacks, before anything else.
     *
     * Both were previously unhandled: they fell to `webhook_unhandled_event`, so
     * a refunded workspace kept write access forever and a chargeback arrived as
     * an email nobody was watching. Neither event carries our metadata, so they
     * are routed by transaction reference instead.
     *
     * Routed ahead of the switch so a `refund.processed` can never be mistaken
     * for a fresh charge and re-grant access the refund just took away.
     */
    if (ownsEvent(event.event)) {
      await applyReversal(prisma, event.event, data);
      return res.status(200).send('OK');
    }

    switch (event.event) {
      /**
       * A successful charge is either a first payment or a renewal, and the two
       * need different handling — which is why the renewal case gets its own
       * branch instead of falling through to the checkout logic.
       *
       * A renewal is identified by carrying Paystack's `plan` object without a
       * reference we initiated. Paystack also emits `invoice.update` alongside
       * `charge.success` for a renewal; the dedupe key is per event name, so both
       * are recorded without either being treated as an upgrade.
       */
      case 'charge.success': {
        const orgId = meta.organization_id;
        if (!orgId) { logger.warn('webhook_no_org_id', { event: event.event }); break; }

        const isRenewal = Boolean(data?.plan?.plan_code) && !data?.reference?.startsWith?.('rev_');
        if (isRenewal) {
          /**
           * A renewal arrives with no reference we created, so there is no
           * pending row to settle. Record it as its own paid invoice and extend
           * the period by one cycle.
           *
           * Without this branch a renewal fell through to the checkout path,
           * which does `create` with a generated reference — producing an
           * invoice that did not match the money, or a silent skip when metadata
           * was missing. Since recurring billing is now real, this is the path
           * every customer takes once a month.
           */
          const now = new Date();
          const subscription = await prisma.subscriptions.findUnique({
            where: { organization_id: orgId },
            select: { plan: true, billing_cycle: true, current_period_end: true, paystack_plan_code: true },
          });
          const cycle = subscription?.billing_cycle === 'annual' ? 'annual' : 'monthly';
          const periodStart = toDate(subscription?.current_period_end) || now;
          const periodEnd = new Date(periodStart);
          cycle === 'annual'
            ? periodEnd.setFullYear(periodEnd.getFullYear() + 1)
            : periodEnd.setMonth(periodEnd.getMonth() + 1);

          const renewalReference = data.reference
            || `renew_${orgId.slice(0, 8)}_${data.id || Date.now()}`;

          try {
            await prisma.payment_transactions.create({
              data: {
                organization_id:    orgId,
                paystack_reference: renewalReference,
                paystack_event:     'charge.success',
                plan:               subscription?.plan || null,
                amount_kobo:        Number(data.amount) || 0,
                currency:           String(data.currency || BILLING_CURRENCY).toUpperCase(),
                status:             'success',
                metadata: {
                  billing_cycle: cycle,
                  period_start:  periodStart.toISOString(),
                  period_end:    periodEnd.toISOString(),
                  paid_at:       toDate(data.paid_at)?.toISOString() || now.toISOString(),
                  renewal:       true,
                  ...(safeCardFromAuthorization(data.authorization) ? { card: safeCardFromAuthorization(data.authorization) } : {}),
                },
              },
            });
          } catch (renewalError) {
            // Duplicate reference: the same renewal delivered twice. The claim
            // above should have caught it; if it did not, the row already exists
            // and the period must not be extended a second time.
            if (renewalError?.code === 'P2002') {
              logger.info('renewal_duplicate_ignored', { orgId });
              break;
            }
            throw renewalError;
          }

          await prisma.subscriptions.updateMany({
            where: { organization_id: orgId },
            data: {
              status: 'active',
              current_period_start: periodStart,
              current_period_end: periodEnd,
              next_payment_at: periodEnd,
              // A renewal is the merchant proving the card works; any past_due
              // flag or dunning history is stale from here on.
              cancelled_at: null,
              updated_at: now,
            },
          });

          logger.info('subscription_renewed', { orgId, cycle, amount: data.amount });
          break;
        }

        let checkoutTx = null;

        // When the charge started from our checkout, it must match what we asked for.
        if (data.reference) {
          const initiated = await prisma.payment_transactions.findUnique({
            where: { paystack_reference: data.reference },
            select: { organization_id: true, amount_kobo: true, currency: true, status: true, metadata: true },
          });
          if (initiated && (initiated.organization_id !== orgId || !chargeMatches(initiated, data))) {
            logger.error('webhook_charge_mismatch', {
              reference: data.reference,
              expected: { amount: initiated.amount_kobo, currency: initiated.currency },
              charged:  { amount: data.amount, currency: data.currency },
            });
            break;
          }
          checkoutTx = initiated;
        }

        // Card-update verification charges ($1) tokenize a replacement card;
        // they must never grant/extend subscription dates or emit a $1 invoice.
        const isCardUpdateCharge = checkoutTx?.metadata?.purpose === 'card_update' || meta?.purpose === 'card_update';
        if (isCardUpdateCharge) {
          const cardSummary = safeCardFromAuthorization(data.authorization);
          if (checkoutTx && !['card_updated', 'card_update_refunded'].includes(checkoutTx.status)) {
            await prisma.payment_transactions.updateMany({
              where: {
                paystack_reference: data.reference,
                status: { notIn: ['card_updated', 'card_update_refunded'] },
              },
              data: {
                status: 'card_verify_paid',
                paystack_event: 'charge.success',
                metadata: {
                  ...(checkoutTx.metadata && typeof checkoutTx.metadata === 'object' ? checkoutTx.metadata : {}),
                  purpose: 'card_update',
                  webhook_confirmed: true,
                  ...(cardSummary ? { card: cardSummary } : {}),
                },
              },
            });
          }
          break;
        }

        const now     = new Date();
        const billing = meta.billing_cycle || 'monthly';
        const end     = new Date(now);
        billing === 'annual'
          ? end.setFullYear(end.getFullYear() + 1)
          : end.setMonth(end.getMonth() + 1);

        await prisma.subscriptions.updateMany({
          where: { organization_id: orgId },
          data:  { status: 'active', current_period_start: now, current_period_end: end, updated_at: now },
        });

        // A charge that started from our checkout already has a pending row:
        // settle it (the merchant may never come back to the verify page).
        // Renewals and other charges get a new row. Duplicate events are
        // rejected by the unique reference constraint.
        if (checkoutTx) {
          if (checkoutTx.status !== 'success') {
            await prisma.payment_transactions.updateMany({
              where: { paystack_reference: data.reference, status: { not: 'success' } },
              data:  {
                status:         'success',
                paystack_event: 'charge.success',
                metadata:       paidMetadata(checkoutTx.metadata, data, billing, now, end),
              },
            });
          }
          // If the webhook settled the initial checkout before /verify ran (or
          // the merchant closed the tab), still attach recurring billing when
          // the payment returned a reusable authorization.
          const authCode = reusableAuthorization(data);
          if (authCode) {
            const existingSub = await prisma.subscriptions.findUnique({
              where: { organization_id: orgId },
              select: { paystack_subscription_code: true, plan: true, billing_cycle: true },
            });
            if (existingSub && !existingSub.paystack_subscription_code) {
              const targetPlan = existingSub.plan || meta.plan || 'starter';
              const targetCycle = existingSub.billing_cycle || billing;
              await lifecycle.startRecurringSubscription(prisma, {
                organizationId: orgId,
                plan: targetPlan,
                billingCycle: targetCycle,
                amountMinor: resolveAmount(targetPlan, targetCycle),
                customerCode: data.customer?.customer_code || null,
                authorizationCode: authCode,
                startDate: end,
              }).catch((err) => {
                logger.warn('webhook_recurring_start_failed', { orgId, error_type: err?.code || 'recurring_error' });
              });
            }
          }
          break;
        }
        await prisma.payment_transactions.create({
          data: {
            organization_id:    orgId,
            paystack_reference: data.reference || `wh_${Date.now()}`,
            paystack_event:     'charge.success',
            plan:               meta.plan || 'unknown',
            amount_kobo:        data.amount || 0,
            currency:           data.currency || BILLING_CURRENCY,
            status:             'success',
            metadata:           paidMetadata(meta, data, billing, now, end),
          },
        }).catch(err => {
          if (err.code === 'P2002') {
            // Duplicate event — already processed. Safe to ignore.
            logger.info('webhook_duplicate_ignored', { reference: data.reference });
          } else {
            throw err;
          }
        });
        break;
      }

      /**
       * The subscription is not going to renew.
       *
       * `not_renew` arrives the moment it is cancelled; `disable` arrives at what
       * would have been the next payment date. Both carry the *subscription
       * code*, not our metadata — the old handler read `meta.organization_id`
       * only and so did nothing at all, which meant a merchant who cancelled in
       * Paystack's own portal stayed "active" in Revluma until their period
       * lapsed, and a plan switched off at Paystack looked healthy here.
       *
       * Two statuses because they mean different things to the merchant:
       *
       *   - `not_renew` → `cancelled`. The plan is paid through the period end
       *     and simply will not renew. Access is unchanged.
       *   - `disable` → `cancelled` at the boundary, but if the period has
       *     already ended there is nothing left to use, so it is `expired`.
       *
       * Neither touches `past_due`: a failed payment has its own handler, and
       * overwriting it here would clear a dunning sequence that is still running.
       */
      case 'subscription.disable':
      case 'subscription.not_renew': {
        const subscriptionCode = data?.subscription_code
          || data?.subscription?.subscription_code
          || meta.subscription_code
          || null;
        const orgId = meta.organization_id || null;

        const where = {};
        // Prefer the code: it identifies the exact subscription even if the
        // workspace has since been through a plan change.
        if (subscriptionCode) where.paystack_subscription_code = subscriptionCode;
        else if (orgId) where.organization_id = orgId;
        else break;

        const row = await prisma.subscriptions.findFirst({
          where,
          select: { id: true, organization_id: true, current_period_end: true, status: true },
        });
        if (!row) {
          logger.warn('subscription_cancel_webhook_unmatched', {
            event: event.event,
            has_code: Boolean(subscriptionCode),
          });
          break;
        }

        // `past_due` is a live dunning sequence; a cancel event does not settle it.
        if (row.status === 'past_due') {
          logger.info('subscription_cancel_webhook_ignored_past_due', { orgId: row.organization_id });
          break;
        }

        const periodEnd = row.current_period_end ? new Date(row.current_period_end) : null;
        const lapsed = event.event === 'subscription.disable' && periodEnd ? periodEnd <= new Date() : false;

        await prisma.subscriptions.updateMany({
          where: { id: row.id, status: { in: ['active', 'trialing'] } },
          data: {
            status: lapsed ? 'expired' : 'cancelled',
            cancelled_at: new Date(),
            updated_at: new Date(),
          },
        });
        logger.info('subscription_cancelled_via_webhook', {
          orgId: row.organization_id,
          event: event.event,
          lapsed,
        });
        break;
      }

      /**
       * A failed renewal.
       *
       * This used to read `data.metadata.organization_id` and nothing else, so
       * when Paystack sent an invoice whose metadata sat on the nested plan (as
       * it does for subscription invoices) the lookup produced `undefined`, the
       * handler broke, `past_due` was never written, and dunning never fired.
       *
       * The org is resolved from every place it can legitimately be — our
       * metadata, the nested plan/customer metadata, then the subscription code
       * we stored when the subscription was created — and the event is only
       * dropped when all of them miss.
       */
      case 'invoice.payment_failed': {
        const orgId = meta.organization_id
          || data?.plan?.metadata?.organization_id
          || data?.customer?.metadata?.organization_id
          || (data?.subscription?.subscription_code
            ? (await prisma.subscriptions.findFirst({
              where: { paystack_subscription_code: data.subscription.subscription_code },
              select: { organization_id: true },
            }))?.organization_id
            : null);

        if (!orgId) {
          logger.warn('invoice_payment_failed_no_org', {
            event: event.event,
            has_subscription_code: Boolean(data?.subscription?.subscription_code),
          });
          break;
        }

        const failedAt = new Date();
        await prisma.subscriptions.updateMany({
          // Only a live plan goes past due. A cancellation or refund that
          // Paystack then tries to bill must not resurrect the row.
          where: { organization_id: orgId, status: { in: ['active', 'trialing'] } },
          data:  { status: 'past_due', next_payment_at: null, updated_at: failedAt },
        });
        logger.warn('subscription_past_due', { orgId, invoice: data?.invoice_number || null });

        // Dunning reads the grace window off `updated_at`, so the hour pass
        // picks this up without a separate notification path.
        break;
      }

      default:
        logger.info('webhook_unhandled_event', { event: event.event });
    }

    // Settle the claim so a retry of this same delivery is skipped outright.
    if (delivery.claimed) {
      await webhookEvents.settle(prisma, delivery.record.id, { ok: true });
    }

    // Always return 200 to Paystack so it does not retry indefinitely
    return res.status(200).send('OK');
  } catch (error) {
    logger.error('webhook_processing_error', {
      error_type: error.code || error.name || 'paystack_webhook_error',
    });

    // Record the failure against the claim. The row is what tells an operator
    // which event we could not process; marking it failed also lets a genuine
    // Paystack retry take the claim over and try again, which is the behaviour
    // we want for a transient database error.
    if (delivery?.claimed) {
      await webhookEvents.settle(prisma, delivery.record.id, { ok: false, error });
    }

    // Return 200 even on internal errors so Paystack does not flood with retries
    // Log internally for reconciliation
    return res.status(200).send('OK');
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/v1/subscriptions/current
// Requires: authenticateToken
// ─────────────────────────────────────────────────────────────────────────────
exports.getCurrent = async (req, res, next) => {
  try {
    // Read-only *state* is not an owner privilege. A teammate who can use the
    // workspace needs to know it went read-only, or they hit the 402 gate with
    // no explanation. Billing *administration* (invoices, card on file) stays
    // owner-only through getAuthenticatedOrg below.
    const member = await requireMembership(prisma, req.user.id, req.user.tenantId);
    const org = { id: member.organization_id };

    // A membership pointing at a deleted organization is a data fault, not an
    // entitlement. Answering 200 with a blank plan would leave the banner with
    // nothing to say and the merchant with no way to notice until a write fails.
    const orgRow = await prisma.organizations.findUnique({ where: { id: org.id }, select: { id: true } });
    if (!orgRow) {
      throw Object.assign(new Error('Organization not found. Complete onboarding first.'), { statusCode: 400 });
    }

    const sub = await prisma.subscriptions.findUnique({
      where: { organization_id: org.id },
      select: {
        plan:                true,
        billing_cycle:       true,
        status:              true,
        current_period_end:  true,
        trial_ends_at:       true,
        cancelled_at:        true,
        created_at:          true,
        // Never return: paystack_customer_id, paystack_subscription_code, amount_kobo
      },
    });

    // Report the *computed* state, not just the stored row.
    //
    // This used to answer `status: 'active'` when there was no subscription at
    // all, which told the dashboard that every merchant who never visited the
    // billing page was a paying customer. Combined with nothing ever expiring a
    // trial, that made the product free forever in a way nothing reported.
    //
    // `resolveSubscriptionState` derives the real state from `trial_ends_at`,
    // or from the organization's creation date when no row exists, so a
    // signup-and-use merchant gets a genuine 7-day window instead of either an
    // instant lockout or unlimited access.
    const state = await resolveSubscriptionState(prisma, org.id);

    return res.status(200).json({
      success: true,
      data: {
        // Keep the stored row's shape so existing clients do not break.
        ...(sub || { plan: 'free', billing_cycle: null, current_period_end: null, trial_ends_at: null }),
        status: state.state,
        read_only: !state.writable,
        days_remaining: state.days_remaining,
        trial_ends_at: state.trial_ends_at || sub?.trial_ends_at || null,
        // Why, not just whether. `expired` covers a lapsed trial, an unpaid
        // renewal and an exhausted past_due grace window; the dashboard needs
        // to name the right one, and inferring it from dates in the browser is
        // exactly the kind of guess that hid this bug for a week.
        reason: state.reason || null,
      },
    });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/subscriptions/cancel
// Requires: authenticateToken
// Only cancels the authenticated user's own subscription
// ─────────────────────────────────────────────────────────────────────────────
exports.cancel = async (req, res, next) => {
  try {
    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);

    const sub = await prisma.subscriptions.findUnique({
      where: { organization_id: org.id },
      select: { status: true, paystack_subscription_code: true },
    });

    if (!sub) {
      return res.status(404).json({ success: false, error: 'No active subscription found.' });
    }

    // State machine: only active subscriptions can be cancelled
    if (!['active', 'trialing', 'past_due'].includes(sub.status)) {
      return res.status(409).json({
        success: false,
        error: `Cannot cancel a subscription with status: ${sub.status}`,
      });
    }

    // Idempotent: if already cancelled, return success
    if (sub.status === 'cancelled') {
      return res.status(200).json({
        success: true,
        message: 'Subscription is already cancelled.',
      });
    }

    /**
     * Cancel at the source, not just locally.
     *
     * This used to flip a database row and make no Paystack call at all — so a
     * subscription Paystack was actually billing kept charging the card after
     * the merchant had been told it was cancelled. `cancelled` here means "no
     * more recurring debits"; access runs to `current_period_end`, which the
     * state resolver already understands.
     */
    const result = await lifecycle.cancelSubscription(prisma, { organizationId: org.id });

    if (!result.cancelled) {
      return res.status(result.reason === 'no_subscription' ? 404 : 409).json({
        success: false,
        error: result.reason === 'no_subscription'
          ? 'No active subscription found.'
          : 'This subscription cannot be cancelled in its current state.',
      });
    }

    logger.info('subscription_cancelled', {
      orgId: org.id,
      paystack_disabled: result.paystack_disabled,
      needs_attention: Boolean(result.needs_attention),
    });

    return res.status(200).json({
      success: true,
      data: {
        cancel_at_period_end: true,
        paystack_disabled: result.paystack_disabled,
        period_end: result.period_end || null,
        // True means the card may still be chargeable; the dashboard shows this
        // rather than implying a clean cancel.
        needs_attention: Boolean(result.needs_attention),
      },
      message: 'Subscription cancelled. Your plan remains active until the end of the current billing period.',
    });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/subscriptions/plan-change
// Requires: authenticateToken
// Body: { plan: "starter"|"premium", billing_cycle: "monthly"|"annual" }
//
// The upgrade endpoint the 409 in `initialize` has been pointing at since the
// beginning without it existing. Charges the prorated difference, moves the
// recurring subscription to the new plan, and disables the old one.
// ─────────────────────────────────────────────────────────────────────────────
exports.planChange = async (req, res, next) => {
  try {
    const body = req.body || {};
    const toPlan = normalizePlan(body.plan);
    const toCycle = body.billing_cycle == null ? 'monthly' : String(body.billing_cycle);

    if (!toPlan) {
      return res.status(400).json({ success: false, error: 'Invalid plan. Choose: starter or premium.' });
    }
    if (!['monthly', 'annual'].includes(toCycle)) {
      return res.status(400).json({ success: false, error: 'Invalid billing_cycle. Choose: monthly or annual.' });
    }

    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);
    const gate = await guardCheckout(prisma, { organizationId: org.id });
    if (!gate.ok) return res.status(gate.status).json(gate.body);

    const sub = await prisma.subscriptions.findUnique({
      where: { organization_id: org.id },
      select: { plan: true, billing_cycle: true, status: true },
    });
    if (!sub) {
      return res.status(409).json({ success: false, error: 'No active plan. Start a subscription first.', code: 'NO_ACTIVE_PLAN' });
    }
    if (sub.plan === toPlan && sub.billing_cycle === toCycle) {
      return res.status(409).json({ success: false, error: `Already on ${toPlan} (${toCycle}).`, code: 'ALREADY_ON_PLAN' });
    }

    // The card that will be charged again, decrypted from the subscription row.
    // Absent for a workspace that has never paid — the lifecycle then grants the
    // plan without recurrence rather than failing a change they paid for.
    const authorizationCode = await lifecycle.authorizationFor(prisma, org.id);
    const customerCode = await customerCodeFor(org.id);

    const result = await lifecycle.changePlan(prisma, {
      organizationId: org.id,
      toPlan,
      toBillingCycle: toCycle,
      baseAmountMinor: resolveAmount(toPlan, toCycle),
      customerCode,
      authorizationCode,
      charge: async ({ amountMinor }) => {
        /**
         * Charge the card that is already on file, without a browser round-trip.
         *
         * `POST /transaction/charge_authorization` takes the reusable auth code
         * and the amount and settles synchronously — which is what makes an
         * upgrade feel like a plan change rather than a second checkout. It is
         * also the only way to charge the *difference*: sending `plan` to
         * /transaction/initialize would override the amount with the full price.
         *
         * Anything other than an outright success is reported honestly. Some
         * cards require 3-D Secure on a repeat charge, and that case returns an
         * authorization URL instead of a paid transaction; the caller turns that
         * into a 402 with the URL rather than claiming the plan changed.
         */
        if (!authorizationCode) {
          return { paid: false, reason: 'no_reusable_authorization' };
        }

        const reference = `chg_${org.id.slice(0, 8)}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
        let chargeRes;
        try {
          chargeRes = await paystackRequest('post', '/transaction/charge_authorization', {
            email: req.user.email,
            amount: amountMinor,
            currency: BILLING_CURRENCY,
            authorization_code: authorizationCode,
            reference,
            metadata: {
              organization_id: org.id,
              user_id: req.user.id,
              plan: toPlan,
              billing_cycle: toCycle,
              change: 'plan_change',
            },
          });
        } catch (chargeError) {
          logger.error('plan_change_charge_failed', {
            orgId: org.id,
            error_type: chargeError?.code || chargeError?.name || 'charge_error',
          });
          return { paid: false, reason: 'charge_request_failed', reference };
        }

        const tx = chargeRes?.data || {};
        if (String(tx.status) === 'success') {
          return { paid: true, reference: tx.reference || reference };
        }

        // 3-D Secure or a pending status: hand back the URL so the merchant can
        // finish. `pay_offline` and `send_otp` behave the same way.
        if (tx.authorization_url) {
          return {
            paid: false,
            reason: 'payment_required',
            reference: tx.reference || reference,
            authorization_url: tx.authorization_url,
          };
        }

        return {
          paid: false,
          reason: tx.gateway_response ? String(tx.gateway_response).slice(0, 120) : 'declined',
          reference: tx.reference || reference,
        };
      },
    });

    if (!result.changed) {
      if (result.reason === 'payment_required' || result.reason === 'payment_failed') {
        return res.status(402).json({
          success: false,
          code: 'PAYMENT_REQUIRED',
          error: 'Complete the payment to finish changing your plan.',
          data: {
            reference: result.reference,
            authorization_url: result.authorization_url || null,
            due_today_minor: result.quote?.due_today_minor ?? null,
          },
        });
      }
      return res.status(409).json({ success: false, code: 'PLAN_CHANGE_FAILED', error: 'Could not change plan.', reason: result.reason });
    }

    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
};

/**
 * The Paystack customer code for a workspace.
 *
 * Held on the subscription row because it is created by the first charge; the
 * payment rows deliberately never carried it.
 */
async function customerCodeFor(organizationId) {
  const sub = await prisma.subscriptions.findUnique({
    where: { organization_id: organizationId },
    select: { paystack_customer_id: true },
  });
  return sub?.paystack_customer_id || null;
}

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/v1/subscriptions/card-update-link
// Requires: authenticateToken
//
// The one place a card on a live subscription can actually be replaced.
// Dunning emails say "update your payment method"; before this there was nowhere
// to send them — `payment-methods` only reads, and a fresh checkout is blocked
// by the active-subscription guard.
// ─────────────────────────────────────────────────────────────────────────────
exports.cardUpdateLink = async (req, res, next) => {
  try {
    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);
    const result = await lifecycle.cardUpdateLink(prisma, { organizationId: org.id });
    if (!result.link) {
      return res.status(409).json({
        success: false,
        code: 'NO_RECURRING_SUBSCRIPTION',
        error: 'There is no recurring subscription to update yet.',
        reason: result.reason,
      });
    }
    return res.status(200).json({ success: true, data: { url: result.link } });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/subscriptions/card-update-initialize
 *
 * Start an in-app card replacement. The merchant pays a small verification
 * amount ($1) with their new card inside the Paystack Inline form; that charge
 * tokenizes the card and yields a reusable authorization. `cardUpdateComplete`
 * then moves the subscription onto it.
 *
 * This is the in-app equivalent of the hosted manage link, which does the same
 * $1 tokenization internally. The amount is fixed here, server-side.
 */
exports.cardUpdateInitialize = async (req, res, next) => {
  try {
    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);

    const sub = await prisma.subscriptions.findUnique({
      where: { organization_id: org.id },
      select: { plan: true, paystack_subscription_code: true, status: true },
    });
    if (!sub?.paystack_subscription_code) {
      return res.status(409).json({
        success: false,
        code: 'NO_RECURRING_SUBSCRIPTION',
        error: 'There is no recurring subscription to update yet.',
      });
    }

    const user = await prisma.users.findUnique({
      where: { id: req.user.id },
      select: { id: true, email: true },
    });
    if (!user) return res.status(404).json({ success: false, error: 'User not found.' });

    // $2 — Paystack's documented USD transaction minimum in Nigeria/Kenya to
    // tokenize a card reliably across brands and banks. Refunded once the new
    // card is on the subscription.
    const VERIFICATION_MINOR = 200;
    const randomSuffix = crypto.randomBytes(3).toString('hex');
    const reference = `rev_card_${org.id.slice(0, 8)}_${Date.now()}_${randomSuffix}`;
    const frontendBase = String(process.env.FRONTEND_URL || '').trim().replace(/\/+$/, '');

    let paystackRes;
    try {
      paystackRes = await paystackRequest('post', '/transaction/initialize', {
        email:    user.email,
        amount:   VERIFICATION_MINOR,
        currency: BILLING_CURRENCY,
        reference,
        // Card-backed tokenization only: a subscription cannot renew on
        // one-off channels (bank transfer, USSD, mobile money). InlineJS
        // `checkout()` surfaces Apple Pay / Google Pay inside the card view.
        channels: ['card'],
        ...(frontendBase ? { callback_url: `${frontendBase}/dashboard/settings/payment-methods?card_update=1` } : {}),
        metadata: {
          organization_id: org.id,
          user_id: user.id,
          purpose: 'card_update',
        },
      });
    } catch (paystackError) {
      return sendPaystackInitializeError(res, 'card_update_initialize_failed', { orgId: org.id }, paystackError);
    }

    if (!paystackRes?.status || (!paystackRes?.data?.access_code && !paystackRes?.data?.authorization_url)) {
      return res.status(502).json({ success: false, error: 'Could not start card update. Try again.' });
    }

    await prisma.payment_transactions.create({
      data: {
        organization_id: org.id,
        paystack_reference: reference,
        paystack_event: 'card_update.initialize',
        plan: sub.plan || 'card_update',
        amount_kobo: VERIFICATION_MINOR,
        currency: BILLING_CURRENCY,
        status: 'pending',
        metadata: { purpose: 'card_update' },
      },
    }).catch((dbError) => {
      if (dbError.code !== 'P2002') throw dbError;
    });

    return res.status(200).json({
      success: true,
      data: {
        access_code: paystackRes.data.access_code || null,
        public_key: paystackPublicKey(),
        reference,
        // Hosted fallback, mirroring checkout.
        authorization_url: paystackRes.data.authorization_url || null,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/subscriptions/card-update-complete
 *
 * Finish an in-app card replacement. Paystack cannot re-point an existing
 * subscription at a new card, so the move is: create a new subscription on the
 * same plan carrying the new authorization, starting on the next payment date,
 * then disable the old one. Billing continues on the same date; only the card
 * changes. The $2 verification charge is refunded.
 */
exports.cardUpdateComplete = async (req, res, next) => {
  try {
    const { reference } = req.body || {};
    if (!reference || typeof reference !== 'string' || reference.length > 100) {
      return res.status(400).json({ success: false, error: 'Invalid payment reference.' });
    }

    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);

    const pendingTx = await prisma.payment_transactions.findUnique({
      where: { paystack_reference: reference },
      select: { organization_id: true, status: true, amount_kobo: true, currency: true, metadata: true },
    });
    if (!pendingTx) return res.status(404).json({ success: false, error: 'Payment reference not found.' });
    if (pendingTx.organization_id !== org.id) {
      return res.status(403).json({ success: false, error: 'Not authorized to update this card.' });
    }
    if (pendingTx.metadata?.purpose !== 'card_update') {
      return res.status(400).json({ success: false, error: 'This reference is not a card update.' });
    }

    // Idempotent replay: if this reference has already migrated the card,
    // return the stored summary instead of creating a duplicate subscription.
    if (
      pendingTx.status === 'card_updated' ||
      pendingTx.status === 'card_update_refunded' ||
      pendingTx.metadata?.completed === true
    ) {
      return res.status(200).json({
        success: true,
        data: {
          updated: true,
          already_completed: true,
          card: pendingTx.metadata?.card || null,
          old_subscription_disabled: Boolean(pendingTx.metadata?.old_subscription_disabled),
          refunded: Boolean(pendingTx.metadata?.refunded),
        },
      });
    }

    const sub = await prisma.subscriptions.findUnique({
      where: { organization_id: org.id },
      select: {
        plan: true, billing_cycle: true, status: true,
        paystack_customer_id: true, paystack_subscription_code: true, paystack_email_token: true,
        next_payment_at: true, current_period_end: true,
      },
    });
    if (!sub?.paystack_subscription_code) {
      return res.status(409).json({ success: false, code: 'NO_RECURRING_SUBSCRIPTION', error: 'There is no recurring subscription to update.' });
    }

    // Verify the verification charge with Paystack — never trust the popup.
    let paystackRes;
    try {
      paystackRes = await paystackRequest('get', `/transaction/verify/${encodeURIComponent(reference)}`);
    } catch (paystackError) {
      logger.error('card_update_verify_failed', { orgId: org.id, error_type: paystackError?.code || 'paystack_error' });
      return res.status(502).json({ success: false, error: 'Could not reach payment provider. Try again.' });
    }
    if (!paystackRes?.status || paystackRes?.data?.status !== 'success') {
      await prisma.payment_transactions.updateMany({ where: { paystack_reference: reference }, data: { status: 'failed' } });
      return res.status(402).json({ success: false, error: 'Card verification was not confirmed.' });
    }

    const txData = paystackRes.data;
    if (!chargeMatches(pendingTx, txData)) {
      logger.error('card_update_charge_mismatch', {
        orgId: org.id,
        reference,
        expected: { amount: pendingTx.amount_kobo, currency: pendingTx.currency },
        charged: { amount: txData.amount, currency: txData.currency },
      });
      await prisma.payment_transactions.updateMany({ where: { paystack_reference: reference }, data: { status: 'failed' } });
      return res.status(402).json({ success: false, error: 'Verification payment amount did not match.' });
    }

    const newAuthorization = reusableAuthorization(txData);
    if (!newAuthorization) {
      // Refund the verification charge immediately so the merchant is never out $1.
      await refundTransaction({ reference }).catch((refundError) => {
        logger.warn('card_update_nonreusable_refund_failed', { orgId: org.id, error_type: refundError?.code || 'refund_error' });
      });
      await prisma.payment_transactions.updateMany({
        where: { paystack_reference: reference },
        data: { status: 'card_update_failed' },
      });
      // A card that cannot be charged again cannot carry a subscription.
      return res.status(422).json({
        success: false,
        code: 'CARD_NOT_REUSABLE',
        error: 'That card cannot be used for recurring billing. Try a different card.',
      });
    }

    const oldSubscriptionCode = sub.paystack_subscription_code;
    const oldEmailToken = sub.paystack_email_token;
    const now = new Date();
    const rawNextPayment = sub.next_payment_at || sub.current_period_end || null;
    const parsedNextPayment = rawNextPayment ? new Date(rawNextPayment) : null;
    // Paystack rejects past `start_date` values (e.g. past_due workspaces);
    // omit `startDate` when the renewal date is already in the past.
    const startDate = parsedNextPayment && !Number.isNaN(parsedNextPayment.getTime()) && parsedNextPayment > now
      ? parsedNextPayment
      : null;

    // Create the replacement subscription on the new card, starting where the
    // old one would next have charged. This also rewrites our local records to
    // point at the new subscription and the new (encrypted) authorization.
    const recurring = await lifecycle.startRecurringSubscription(prisma, {
      organizationId: org.id,
      plan: sub.plan,
      billingCycle: sub.billing_cycle,
      amountMinor: resolveAmount(sub.plan, sub.billing_cycle),
      customerCode: txData.customer?.customer_code || sub.paystack_customer_id || null,
      authorizationCode: newAuthorization,
      startDate,
    });
    if (!recurring.started) {
      return res.status(502).json({ success: false, error: 'Could not move your subscription to the new card. Try again.' });
    }

    // Stop the old subscription so the old card is never charged again. If this
    // fails the merchant could be charged on both; it is logged at error level
    // and retried by reconciliation, but it must not fail the update — the new
    // card is already live.
    const disabled = await disablePaystackSubscription({
      subscriptionCode: oldSubscriptionCode,
      emailToken: oldEmailToken,
    }).catch((disableError) => {
      logger.error('card_update_disable_old_failed', {
        orgId: org.id,
        error_type: disableError?.code || 'disable_error',
      });
      return { disabled: false };
    });

    // Return the verification charge, and record the new card's display details.
    const refundRes = await refundTransaction({ reference }).catch((refundError) => {
      logger.warn('card_update_refund_failed', { orgId: org.id, error_type: refundError?.code || 'refund_error' });
      return { refunded: false };
    });

    const card = safeCardFromAuthorization(txData.authorization);
    await prisma.payment_transactions.updateMany({
      where: { paystack_reference: reference },
      data: {
        status: 'card_updated',
        paystack_event: 'card.updated',
        metadata: {
          ...(pendingTx.metadata && typeof pendingTx.metadata === 'object' ? pendingTx.metadata : {}),
          purpose: 'card_update',
          completed: true,
          refunded: Boolean(refundRes?.refunded),
          old_subscription_disabled: disabled.disabled,
          ...(card ? { card } : {}),
        },
      },
    });

    logger.info('card_updated_in_app', { orgId: org.id, old_disabled: disabled.disabled, refunded: Boolean(refundRes?.refunded) });

    return res.status(200).json({
      success: true,
      data: {
        updated: true,
        // Display-safe details of the card now on file.
        card,
        old_subscription_disabled: disabled.disabled,
        refunded: Boolean(refundRes?.refunded),
      },
    });
  } catch (error) {
    next(error);
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/v1/subscriptions/retry-payment
// Requires: authenticateToken
//
// Paystack does not retry a failed subscription charge — it waits for the next
// payment date, a month away. This is the retry: an explicit charge against the
// saved card, initiated by the merchant because they have fixed whatever was
// wrong. Deliberately not automatic: repeatedly charging a declining card earns
// bank fees for the merchant and flags the integration.
// ─────────────────────────────────────────────────────────────────────────────
exports.retryPayment = async (req, res, next) => {
  try {
    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);
    const gate = await guardCheckout(prisma, { organizationId: org.id });
    if (!gate.ok) return res.status(gate.status).json(gate.body);

    const sub = await prisma.subscriptions.findUnique({
      where: { organization_id: org.id },
      select: { plan: true, billing_cycle: true, status: true },
    });
    if (!sub) {
      return res.status(404).json({ success: false, error: 'No subscription found.' });
    }
    if (sub.status !== 'past_due') {
      return res.status(409).json({ success: false, code: 'NOT_PAST_DUE', error: 'There is no failed payment to retry.' });
    }

    const cycle = sub.billing_cycle === 'annual' ? 'annual' : 'monthly';
    const baseAmount = resolveAmount(sub.plan, cycle);
    const country = await billingCountryFor(org.id);
    const pricing = lifecycle.priceSubscription({
      plan: sub.plan,
      billingCycle: cycle,
      baseAmountMinor: baseAmount,
      country,
    });

    const result = await lifecycle.retryDueCharge(prisma, {
      organizationId: org.id,
      amountMinor: pricing.total_minor,
      charge: async ({ amountMinor, authorizationCode }) => {
        const reference = `rty_${org.id.slice(0, 8)}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
        try {
          const chargeRes = await paystackRequest('post', '/transaction/charge_authorization', {
            email: req.user.email,
            amount: amountMinor,
            currency: BILLING_CURRENCY,
            authorization_code: authorizationCode,
            reference,
            metadata: { organization_id: org.id, user_id: req.user.id, plan: sub.plan, billing_cycle: cycle, retry: true },
          });
          const tx = chargeRes?.data || {};
          if (String(tx.status) === 'success') return { paid: true, reference: tx.reference || reference };
          if (tx.authorization_url) {
            return { paid: false, reason: 'payment_required', reference: tx.reference || reference, authorization_url: tx.authorization_url };
          }
          return { paid: false, reason: tx.gateway_response ? String(tx.gateway_response).slice(0, 120) : 'declined', reference };
        } catch (chargeError) {
          logger.error('past_due_retry_charge_failed', {
            orgId: org.id,
            error_type: chargeError?.code || chargeError?.name || 'charge_error',
          });
          return { paid: false, reason: 'charge_request_failed', reference };
        }
      },
    });

    if (!result.retried) {
      if (result.reason === 'payment_required') {
        return res.status(402).json({
          success: false,
          code: 'PAYMENT_REQUIRED',
          error: 'This charge needs to be confirmed in your browser.',
          data: { authorization_url: result.authorization_url || null, reference: result.reference },
        });
      }
      return res.status(402).json({
        success: false,
        code: 'RETRY_FAILED',
        error: 'The payment could not be completed.',
        reason: result.reason,
      });
    }

    return res.status(200).json({
      success: true,
      data: { status: 'active', plan: sub.plan, period_end: result.period_end, reference: result.reference },
      message: 'Payment received. Your workspace is active again.',
    });
  } catch (error) {
    next(error);
  }
};

exports.getAuthenticatedOrg = getAuthenticatedOrg;

// Exposed for tests.
exports.paidMetadata = paidMetadata;
exports.PLANS = PLANS;
exports.normalizePlan = normalizePlan;
exports.resolveAmount = resolveAmount;
exports.chargeMatches = chargeMatches;
exports.BILLING_CURRENCY = BILLING_CURRENCY;
