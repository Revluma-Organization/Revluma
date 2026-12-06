const { requireMembership } = require('../utils/organizationContext');
const { resolveSubscriptionState } = require('../services/subscriptionState');
const { ownsEvent, applyReversal } = require('../services/billingReversals');
const webhookEvents = require('../services/webhookEvents');
const { guardCheckout } = require('../services/checkoutGuards');
const { computeTax } = require('../services/tax');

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
  if (!process.env.PAYSTACK_SECRET_KEY) {
    throw new Error('Paystack not configured. PAYSTACK_SECRET_KEY is missing.');
  }
  const res = await axios({
    method,
    url:     `${PAYSTACK_BASE}${path}`,
    data:    method !== 'get' ? data : undefined,
    params:  method === 'get'  ? data : undefined,
    headers: {
      Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
      'Content-Type': 'application/json',
    },
    timeout: 12000,
  });
  return res.data;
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
    const tax = computeTax(baseAmount, workspaceCountry);
    const amountKobo = tax.total;

    // Check for existing active subscription — prevent accidental duplicate initialization
    const existing = await prisma.subscriptions.findUnique({
      where: { organization_id: org.id },
      select: { status: true, plan: true },
    });
    if (existing?.status === 'active') {
      return res.status(409).json({
        success: false,
        error: `Already on an active ${existing.plan} plan. Use the upgrade endpoint to change plans.`,
      });
    }

    // Generate a unique reference — org prefix + timestamp + 6 random chars
    const randomSuffix = crypto.randomBytes(3).toString('hex');
    const reference = `rev_${org.id.slice(0, 8)}_${Date.now()}_${randomSuffix}`;

    // Initialize with Paystack
    let paystackRes;
    try {
      paystackRes = await paystackRequest('post', '/transaction/initialize', {
        email:        user.email,
        amount:       amountKobo,
        currency:     currency,
        reference:    reference,
        callback_url: `${process.env.FRONTEND_URL}/auth/payment-success.html`,
        metadata: {
          organization_id: org.id,
          user_id:         user.id,
          plan:            plan,
          billing_cycle:   billing_cycle,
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
      logger.error('paystack_initialize_failed', {
        orgId: org.id,
        plan,
        error: paystackError.message,
      });
      return res.status(502).json({ success: false, error: 'Payment provider unavailable. Please try again.' });
    }

    if (!paystackRes?.status || !paystackRes?.data?.authorization_url) {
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
            subtotal_minor: tax.subtotal,
            tax_minor:      tax.tax,
            tax_rate:       tax.rate,
            tax_label:      tax.label,
            tax_country:    tax.country,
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
        authorization_url: paystackRes.data.authorization_url,
        reference:         reference,
        plan,
        billing_cycle,
        // Do NOT return amount or access_code to client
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
        data: { plan: sub?.plan || pendingTx.plan, status: 'active', already_verified: true },
      });
    }

    // Verify directly with Paystack — do NOT trust frontend redirect as proof of payment
    let paystackRes;
    try {
      paystackRes = await paystackRequest('get', `/transaction/verify/${reference}`);
    } catch (paystackError) {
      logger.error('paystack_verify_failed', { reference, error: paystackError.message });
      return res.status(502).json({ success: false, error: 'Could not reach payment provider. Try again.' });
    }

    if (!paystackRes?.status || paystackRes?.data?.status !== 'success') {
      logger.warn('payment_verification_failed', { reference, status: paystackRes?.data?.status });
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

    logger.info('payment_verified', {
      orgId:    org.id,
      plan:     expectedPlan,
      billing,
      // No card data, no secret key
    });

    return res.status(200).json({
      success: true,
      data: {
        plan:         expectedPlan,
        billing_cycle: billing,
        status:       'active',
        period_end:   periodEnd,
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
      case 'charge.success': {
        const orgId = meta.organization_id;
        if (!orgId) { logger.warn('webhook_no_org_id', { event: event.event }); break; }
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

      case 'subscription.disable':
      case 'subscription.not_renew': {
        const orgId = meta.organization_id;
        if (!orgId) break;
        await prisma.subscriptions.updateMany({
          where: { organization_id: orgId, status: 'active' },
          data:  { status: 'cancelled', cancelled_at: new Date(), updated_at: new Date() },
        });
        logger.info('subscription_cancelled_via_webhook', { orgId, event: event.event });
        break;
      }

      case 'invoice.payment_failed': {
        const orgId = meta.organization_id;
        if (!orgId) break;
        await prisma.subscriptions.updateMany({
          where: { organization_id: orgId },
          data:  { status: 'past_due', updated_at: new Date() },
        });
        logger.warn('subscription_past_due', { orgId });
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

    await prisma.subscriptions.update({
      where: { organization_id: org.id },
      data:  { status: 'cancelled', cancelled_at: new Date(), updated_at: new Date() },
    });

    logger.info('subscription_cancelled', { orgId: org.id });

    return res.status(200).json({
      success: true,
      message: 'Subscription cancelled. Your plan remains active until the end of the current billing period.',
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
