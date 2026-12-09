'use strict';

/**
 * Revluma Subscription Controller — Shopify App Store Billing
 *
 * Security & Billing architecture:
 * - All paid plans are charged through Shopify App Billing (Hybrid Managed
 *   Pricing + GraphQL appSubscriptionCreate).
 * - Plan catalog & prices are defined strictly server-side in `shopifyBilling`.
 * - `organization_id` is always derived from the authenticated JWT/membership.
 * - No Paystack keys, card numbers, or payment-gateway credentials exist here.
 */

const { requireMembership } = require('../utils/organizationContext');
const { resolveSubscriptionState } = require('../services/subscriptionState');
const shopifyBilling = require('../services/shopifyBilling');
const logger = require('../utils/logger');
const dbConfig = require('../configs/database');

const prisma = dbConfig.prisma;

const {
  BILLING_CURRENCY,
  TRIAL_DAYS,
  PLANS,
  normalizePlan,
  resolveAmount,
  createAppSubscription,
  syncStoreSubscription,
  cancelAppSubscription,
  listBillingPlans,
  shopifyBillingManageUrl,
} = shopifyBilling;

async function getAuthenticatedOrg(userId, organizationId) {
  const member = await requireMembership(prisma, userId, organizationId);
  if (member.role !== 'owner') {
    throw Object.assign(new Error('Owner access required.'), { statusCode: 403 });
  }
  const org = await prisma.organizations.findUnique({
    where: { id: member.organization_id },
    select: { id: true, company_name: true, created_at: true },
  });
  if (!org) {
    throw Object.assign(new Error('Organization not found. Complete onboarding first.'), { statusCode: 400 });
  }
  return org;
}

exports.getPlans = async (req, res, next) => {
  try {
    return res.status(200).json({
      success: true,
      data: listBillingPlans(),
    });
  } catch (error) {
    next(error);
  }
};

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
      select: { status: true, trial_ends_at: true, plan: true, shopify_subscription_gid: true },
    });
    if (existing?.status === 'active' || existing?.shopify_subscription_gid) {
      return res.status(409).json({ success: false, error: 'Workspace already has an active subscription.' });
    }
    const now = new Date();
    const DAY_MS = 24 * 60 * 60 * 1000;
    // Reconciled with `subscriptionState.resolveSubscriptionState` and
    // `shopifyBilling.remainingTrialDays`: there is one single 7-day workspace
    // trial anchored at org creation (or existing trial_ends_at), never a
    // second 7-day reset on top of an existing or lapsed workspace trial.
    const anchorEndsAt = existing?.trial_ends_at
      ? new Date(existing.trial_ends_at)
      : org.created_at
        ? new Date(new Date(org.created_at).getTime() + TRIAL_DAYS * DAY_MS)
        : new Date(now.getTime() + TRIAL_DAYS * DAY_MS);

    if (anchorEndsAt.getTime() <= now.getTime()) {
      return res.status(409).json({
        success: false,
        code: 'TRIAL_USED',
        error: 'Your free trial has already been used. Choose a plan in Shopify Billing to continue.',
      });
    }

    const daysRemaining = Math.max(0, Math.min(TRIAL_DAYS, Math.ceil((anchorEndsAt.getTime() - now.getTime()) / DAY_MS)));
    if (existing?.status === 'trialing' && existing.trial_ends_at > now) {
      const updated = await prisma.subscriptions.update({
        where: { organization_id: org.id },
        data: { plan: requestedPlan, billing_cycle: billingCycle, updated_at: now },
        select: { plan: true, billing_cycle: true, trial_ends_at: true },
      });
      return res.status(200).json({
        success: true,
        data: {
          ...updated,
          status: 'in_trial',
          days_remaining: daysRemaining,
          billing_provider: 'shopify',
          trial_mode: 'workspace_trial',
        },
      });
    }
    const subscription = await prisma.subscriptions.upsert({
      where: { organization_id: org.id },
      create: {
        organization_id: org.id,
        billing_provider: 'shopify',
        plan: requestedPlan,
        billing_cycle: billingCycle,
        currency: BILLING_CURRENCY,
        status: 'trialing',
        trial_ends_at: anchorEndsAt,
      },
      update: {
        billing_provider: 'shopify',
        plan: requestedPlan,
        billing_cycle: billingCycle,
        status: 'trialing',
        trial_ends_at: anchorEndsAt,
        cancelled_at: null,
        updated_at: now,
      },
      select: { plan: true, billing_cycle: true, status: true, trial_ends_at: true },
    });
    return res.status(200).json({
      success: true,
      data: {
        ...subscription,
        status: 'in_trial',
        days_remaining: daysRemaining,
        billing_provider: 'shopify',
        trial_mode: 'workspace_trial',
      },
    });
  } catch (error) {
    next(error);
  }
};

function sanitizeReturnUrl(rawUrl, plan, billingCycle) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl);
    if (!['https:', 'http:'].includes(parsed.protocol)) return null;
    const frontendBase = String(process.env.FRONTEND_URL || '').split(',')[0].trim();
    if (frontendBase) {
      const configured = new URL(frontendBase);
      if (parsed.origin !== configured.origin) return null;
    }
    if (!parsed.searchParams.has('plan')) parsed.searchParams.set('plan', plan);
    if (!parsed.searchParams.has('cycle')) parsed.searchParams.set('cycle', billingCycle);
    return parsed.toString();
  } catch {
    return null;
  }
}

exports.initialize = async (req, res, next) => {
  try {
    const body = req.body || {};
    const billingCycle = body.billing_cycle || 'monthly';
    const currency = body.currency == null ? BILLING_CURRENCY : String(body.currency).toUpperCase();
    const plan = normalizePlan(body.plan);

    if (!plan) {
      return res.status(400).json({ success: false, error: 'Invalid plan. Choose: starter or premium.' });
    }
    if (!['monthly', 'annual'].includes(billingCycle)) {
      return res.status(400).json({ success: false, error: 'Invalid billing_cycle. Choose: monthly or annual.' });
    }
    if (currency !== BILLING_CURRENCY) {
      return res.status(400).json({ success: false, error: 'All plans are billed in USD.' });
    }

    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);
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

    const returnUrl = sanitizeReturnUrl(body.return_url, plan, billingCycle);
    const created = await createAppSubscription(prisma, {
      organizationId: org.id,
      plan,
      billingCycle,
      returnUrl,
    });

    return res.status(200).json({
      success: true,
      data: {
        mode: created.mode,
        confirmation_url: created.confirmationUrl,
        authorization_url: created.confirmationUrl,
        reference: created.reference,
        subscription_gid: created.subscription_gid || null,
        charge_id: created.charge_id || null,
        plan: created.plan,
        billing_cycle: created.billing_cycle,
        shop_domain: created.shop_domain,
        test: Boolean(created.test),
        trial_days: created.trial_days ?? 0,
      },
    });
  } catch (error) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code || 'BILLING_ERROR',
        error: error.message,
      });
    }
    next(error);
  }
};

exports.verify = async (req, res, next) => {
  try {
    const rawRef = String(req.params?.reference || req.query?.charge_id || '').trim();
    if (!rawRef || rawRef.length > 150) {
      return res.status(400).json({ success: false, error: 'Invalid Shopify billing reference.' });
    }
    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);

    const isGid = rawRef.startsWith('gid://');
    const synced = await syncStoreSubscription(prisma, {
      organizationId: org.id,
      chargeId: isGid ? null : (/^\d+$/.test(rawRef) ? rawRef : null),
      reference: isGid ? rawRef : null,
    });

    if (!synced.synced) {
      return res.status(409).json({
        success: false,
        code: 'SHOPIFY_STORE_REQUIRED',
        error: 'Connect your Shopify store to confirm your subscription.',
      });
    }

    if (!synced.active) {
      return res.status(402).json({
        success: false,
        code: 'SHOPIFY_CHARGE_NOT_ACTIVE',
        error: 'Shopify has not confirmed an active subscription yet.',
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        plan: synced.plan,
        billing_cycle: synced.billing_cycle,
        status: 'active',
        period_end: synced.period_end,
        recurring: true,
        subscription_gid: synced.subscription_gid,
        charge_id: synced.charge_id,
        test: synced.test,
        message: `Welcome to Revluma ${synced.plan.charAt(0).toUpperCase() + synced.plan.slice(1)}!`,
      },
    });
  } catch (error) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code || 'BILLING_SYNC_ERROR',
        error: error.message,
      });
    }
    next(error);
  }
};

exports.syncBilling = async (req, res, next) => {
  try {
    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);
    const chargeId = req.body?.charge_id || req.query?.charge_id || null;
    const reference = req.body?.reference || req.query?.reference || null;

    const synced = await syncStoreSubscription(prisma, {
      organizationId: org.id,
      chargeId: chargeId ? String(chargeId) : null,
      reference: reference ? String(reference) : null,
    });

    if (!synced.synced) {
      return res.status(409).json({
        success: false,
        code: 'SHOPIFY_STORE_REQUIRED',
        error: 'Connect your Shopify store before syncing Shopify Billing.',
      });
    }

    return res.status(200).json({
      success: true,
      data: synced,
    });
  } catch (error) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code || 'BILLING_SYNC_ERROR',
        error: error.message,
      });
    }
    next(error);
  }
};

exports.getCurrent = async (req, res, next) => {
  try {
    const member = await requireMembership(prisma, req.user.id, req.user.tenantId);
    const org = { id: member.organization_id };

    const orgRow = await prisma.organizations.findUnique({ where: { id: org.id }, select: { id: true } });
    if (!orgRow) {
      throw Object.assign(new Error('Organization not found. Complete onboarding first.'), { statusCode: 400 });
    }

    const sub = await prisma.subscriptions.findUnique({
      where: { organization_id: org.id },
      select: {
        billing_provider: true,
        plan: true,
        billing_cycle: true,
        status: true,
        current_period_end: true,
        trial_ends_at: true,
        cancelled_at: true,
        created_at: true,
        shopify_shop_domain: true,
        shopify_plan_name: true,
        shopify_subscription_gid: true,
        test: true,
      },
    });

    const state = await resolveSubscriptionState(prisma, org.id);
    const manageUrl = sub?.shopify_shop_domain
      ? shopifyBillingManageUrl(sub.shopify_shop_domain)
      : null;

    const { shopify_subscription_gid: shopifySubGid, ...publicSub } = sub || {};

    return res.status(200).json({
      success: true,
      data: {
        ...(sub ? publicSub : { plan: 'free', billing_cycle: null, current_period_end: null, trial_ends_at: null }),
        billing_provider: sub?.billing_provider || 'shopify',
        manage_url: manageUrl,
        status: state.state,
        read_only: !state.writable,
        days_remaining: state.days_remaining,
        trial_days_remaining: state.state === 'trialing' ? state.days_remaining : 0,
        shopify_billing_active: Boolean(shopifySubGid && state.state === 'active'),
        trial_ends_at: state.trial_ends_at || sub?.trial_ends_at || null,
        reason: state.reason || null,
      },
    });
  } catch (error) {
    next(error);
  }
};

exports.cancel = async (req, res, next) => {
  try {
    const org = await getAuthenticatedOrg(req.user.id, req.user.tenantId);

    const sub = await prisma.subscriptions.findUnique({
      where: { organization_id: org.id },
      select: { status: true, shopify_subscription_gid: true },
    });

    if (!sub) {
      return res.status(404).json({ success: false, error: 'No active subscription found.' });
    }

    if (!['active', 'trialing', 'past_due'].includes(sub.status)) {
      return res.status(409).json({
        success: false,
        error: `Cannot cancel a subscription with status: ${sub.status}`,
      });
    }

    const result = await cancelAppSubscription(prisma, { organizationId: org.id });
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
      shopify_cancelled: result.shopify_cancelled,
      needs_attention: Boolean(result.needs_attention),
    });

    return res.status(200).json({
      success: true,
      data: {
        cancel_at_period_end: true,
        shopify_cancelled: result.shopify_cancelled,
        period_end: result.period_end || null,
        needs_attention: Boolean(result.needs_attention),
      },
      message: 'Subscription cancelled. Your plan remains active until the end of the current billing period.',
    });
  } catch (error) {
    next(error);
  }
};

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
    const sub = await prisma.subscriptions.findUnique({
      where: { organization_id: org.id },
      select: { plan: true, billing_cycle: true, status: true },
    });
    if (sub && sub.status === 'active' && sub.plan === toPlan && sub.billing_cycle === toCycle) {
      return res.status(409).json({
        success: false,
        error: `Already on ${toPlan} (${toCycle}).`,
        code: 'ALREADY_ON_PLAN',
      });
    }

    const returnUrl = sanitizeReturnUrl(body.return_url, toPlan, toCycle);
    const created = await createAppSubscription(prisma, {
      organizationId: org.id,
      plan: toPlan,
      billingCycle: toCycle,
      returnUrl,
    });

    return res.status(200).json({
      success: true,
      data: {
        requires_confirmation: true,
        mode: created.mode,
        confirmation_url: created.confirmationUrl,
        authorization_url: created.confirmationUrl,
        reference: created.reference,
        subscription_gid: created.subscription_gid || null,
        plan: created.plan,
        billing_cycle: created.billing_cycle,
        shop_domain: created.shop_domain,
        test: Boolean(created.test),
        trial_days: created.trial_days ?? 0,
      },
    });
  } catch (error) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        code: error.code || 'PLAN_CHANGE_FAILED',
        error: error.message,
      });
    }
    next(error);
  }
};

exports.getAuthenticatedOrg = getAuthenticatedOrg;
exports.PLANS = PLANS;
exports.normalizePlan = normalizePlan;
exports.resolveAmount = resolveAmount;
exports.BILLING_CURRENCY = BILLING_CURRENCY;
