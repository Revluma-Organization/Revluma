'use strict';

/**
 * Shopify App Store Billing service (Hybrid Managed Pricing + GraphQL Billing API).
 *
 * All paid charges run exclusively through Shopify App Billing:
 * - GraphQL `appSubscriptionCreate` initiates a recurring USD subscription with
 *   a 7-day trial window (minus any already-used workspace trial days) and
 *   returns a `confirmationUrl` for top-window merchant approval.
 * - Optional Managed Pricing mode (`SHOPIFY_BILLING_MODE=managed` +
 *   `SHOPIFY_APP_HANDLE`) redirects directly to Shopify's hosted plan selection
 *   page (`https://admin.shopify.com/store/<shop>/charges/<handle>/pricing_plans`).
 * - Partner development stores (`store_profiles.plan_partner_development` or
 *   `SHOPIFY_BILLING_TEST=true` or non-production) automatically receive
 *   `test: true` so App Review and dev store charges succeed cleanly while live
 *   merchants receive real production charges.
 * - `currentAppInstallation.activeSubscriptions` syncs accepted subscriptions
 *   immediately on callback (`?charge_id=...`) and whenever the dashboard syncs.
 * - `app_subscriptions/update` webhooks keep local status, plan, period, and
 *   invoice history synchronized idempotently via `webhookEvents.once`.
 */

const logger = require('../utils/logger');
const { shopifyGraphql } = require('./shopifyGraphql');
const webhookEvents = require('./webhookEvents');

const BILLING_CURRENCY = 'USD';
const TRIAL_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

const PLANS = {
  starter: {
    name: 'Revluma Starter',
    monthly_usd: 19 * 100,
    annual_usd: 15 * 12 * 100,
    features: [
      '1 Shopify store',
      'Core store intelligence',
      'Ranked Top Priorities',
      'Essential Rev Intelligence access',
    ],
  },
  premium: {
    name: 'Revluma Premium',
    monthly_usd: 29 * 100,
    annual_usd: 23 * 12 * 100,
    features: [
      'Everything in Starter',
      'Deeper business investigations',
      'Higher Rev Intelligence allowance',
      'Priority support',
    ],
  },
};

const PLAN_ALIASES = { growth: 'starter', scale: 'premium' };

function normalizePlan(plan) {
  if (typeof plan !== 'string') return null;
  const key = plan.trim().toLowerCase();
  const resolved = PLAN_ALIASES[key] || key;
  return Object.prototype.hasOwnProperty.call(PLANS, resolved) ? resolved : null;
}

function resolveAmount(plan, billingCycle = 'monthly', currency = BILLING_CURRENCY) {
  const canonical = normalizePlan(plan);
  const planConfig = canonical ? PLANS[canonical] : null;
  if (!planConfig) throw new Error(`Unknown plan: ${plan}`);
  if (String(currency || BILLING_CURRENCY).toUpperCase() !== BILLING_CURRENCY) {
    throw new Error(`Unsupported currency: ${currency}`);
  }
  return billingCycle === 'annual' ? planConfig.annual_usd : planConfig.monthly_usd;
}

function shopHandleFromDomain(shopDomain) {
  return String(shopDomain || '').trim().toLowerCase().replace(/\.myshopify\.com$/, '');
}

function parseChargeIdFromGid(gid) {
  const match = /\/(\d+)$/.exec(String(gid || '').trim());
  return match ? match[1] : null;
}

function isManagedPricingEnabled(env = process.env) {
  return String(env.SHOPIFY_BILLING_MODE || '').trim().toLowerCase() === 'managed'
    && Boolean(String(env.SHOPIFY_APP_HANDLE || '').trim());
}

function managedPricingUrl(shopDomain, env = process.env) {
  const shopHandle = shopHandleFromDomain(shopDomain);
  const appHandle = String(env.SHOPIFY_APP_HANDLE || '').trim();
  if (!shopHandle || !appHandle) return null;
  return `https://admin.shopify.com/store/${encodeURIComponent(shopHandle)}/charges/${encodeURIComponent(appHandle)}/pricing_plans`;
}

function shopifyBillingManageUrl(shopDomain, env = process.env) {
  return managedPricingUrl(shopDomain, env)
    || (shopHandleFromDomain(shopDomain)
      ? `https://admin.shopify.com/store/${encodeURIComponent(shopHandleFromDomain(shopDomain))}/settings/billing`
      : null);
}

function planNameFor(plan, billingCycle) {
  const label = plan === 'premium' ? 'Premium' : 'Starter';
  return billingCycle === 'annual' ? `${label} Yearly` : `${label} Monthly`;
}

function inferPlanAndCycle(shopifySub) {
  const name = String(shopifySub?.name || '').toLowerCase();
  const linePlan = shopifySub?.lineItems?.[0]?.plan?.pricingDetails || {};
  const interval = String(linePlan.interval || shopifySub?.interval || '').toUpperCase();
  const amountUsd = Number(linePlan?.price?.amount);
  let billingCycle = interval === 'ANNUAL' || /\b(annual|year|yearly)\b/.test(name) ? 'annual' : 'monthly';

  let plan = null;
  if (/\bpremium\b|\bscale\b/.test(name)) plan = 'premium';
  else if (/\bstarter\b|\bgrowth\b/.test(name)) plan = 'starter';
  else if (Number.isFinite(amountUsd)) {
    const cents = Math.round(amountUsd * 100);
    if (cents === PLANS.premium.monthly_usd || cents === PLANS.premium.annual_usd) plan = 'premium';
    else if (cents === PLANS.starter.monthly_usd || cents === PLANS.starter.annual_usd) plan = 'starter';
  }
  if (!plan) plan = 'starter';

  let amountCents = resolveAmount(plan, billingCycle);
  if (Number.isFinite(amountUsd) && amountUsd >= 0) {
    amountCents = Math.round(amountUsd * 100);
    if (interval !== 'ANNUAL' && amountCents === PLANS[plan].annual_usd) billingCycle = 'annual';
  }

  return { plan, billingCycle, amountCents };
}

function remainingTrialDays(subscription, organization, now = new Date()) {
  if (!subscription) {
    if (!organization?.created_at) return TRIAL_DAYS;
    const endsAt = new Date(new Date(organization.created_at).getTime() + TRIAL_DAYS * DAY_MS);
    const left = Math.ceil((endsAt.getTime() - now.getTime()) / DAY_MS);
    return Math.max(0, Math.min(TRIAL_DAYS, left));
  }
  if (subscription.status === 'active' || subscription.shopify_subscription_gid) return 0;
  if (!subscription.trial_ends_at) return TRIAL_DAYS;
  const diff = new Date(subscription.trial_ends_at).getTime() - now.getTime();
  return Math.max(0, Math.min(TRIAL_DAYS, Math.ceil(diff / DAY_MS)));
}

function shouldUseTestCharge({ storeProfile, env = process.env }) {
  if (String(env.SHOPIFY_BILLING_TEST || '').trim().toLowerCase() === 'true') return true;
  if (String(env.SHOPIFY_BILLING_TEST || '').trim().toLowerCase() === 'false') {
    return Boolean(storeProfile?.plan_partner_development);
  }
  if (String(env.NODE_ENV || '').toLowerCase() !== 'production') return true;
  return Boolean(storeProfile?.plan_partner_development);
}

async function findActiveShopifyStore(prisma, organizationId) {
  if (!prisma?.stores?.findFirst) return null;
  return prisma.stores.findFirst({
    where: {
      organization_id: organizationId,
      platform: 'shopify',
      access_token: { not: null },
      status: { notIn: ['deleted', 'redacted', 'disconnected'] },
    },
    orderBy: { updated_at: 'desc' },
  });
}

async function resolvePartnerDevFlag(prisma, store, graphqlFn) {
  let profile = null;
  if (prisma?.store_profiles?.findUnique) {
    profile = await prisma.store_profiles.findUnique({
      where: { store_id: store.id },
      select: { plan_partner_development: true },
    }).catch(() => null);
  }
  if (typeof profile?.plan_partner_development === 'boolean') return profile;

  try {
    const data = await graphqlFn(
      store,
      `query shopPlanType { shop { plan { partnerDevelopment } } }`,
      {},
      { timeoutMs: 10000, maxAttempts: 1 },
    );
    const isPartnerDev = data?.shop?.plan?.partnerDevelopment;
    if (typeof isPartnerDev === 'boolean') {
      if (prisma?.store_profiles?.upsert) {
        await prisma.store_profiles.upsert({
          where: { store_id: store.id },
          create: { store_id: store.id, plan_partner_development: isPartnerDev },
          update: { plan_partner_development: isPartnerDev, updated_at: new Date() },
        }).catch(() => null);
      }
      return { plan_partner_development: isPartnerDev };
    }
  } catch {
    // Non-fatal: falls back to SHOPIFY_BILLING_TEST / NODE_ENV rules.
  }
  return profile;
}

function defaultReturnUrl({ plan, billingCycle, env = process.env }) {
  const frontendBase = String(env.FRONTEND_URL || 'https://getrevluma.com').split(',')[0].trim().replace(/\/+$/, '');
  const url = new URL('/dashboard/checkout', frontendBase);
  url.searchParams.set('plan', plan);
  url.searchParams.set('cycle', billingCycle);
  url.searchParams.set('billing_callback', '1');
  return url.toString();
}

const APP_SUBSCRIPTION_CREATE_MUTATION = `
mutation appSubscriptionCreate(
  $name: String!,
  $returnUrl: URL!,
  $trialDays: Int,
  $test: Boolean,
  $replacementBehavior: AppSubscriptionReplacementBehavior,
  $lineItems: [AppSubscriptionLineItemInput!]!
) {
  appSubscriptionCreate(
    name: $name,
    returnUrl: $returnUrl,
    trialDays: $trialDays,
    test: $test,
    replacementBehavior: $replacementBehavior,
    lineItems: $lineItems
  ) {
    userErrors {
      field
      message
    }
    confirmationUrl
    appSubscription {
      id
      name
      status
      test
      trialDays
      currentPeriodEnd
    }
  }
}
`;

const ACTIVE_SUBSCRIPTIONS_QUERY = `
query currentAppInstallationBilling {
  currentAppInstallation {
    activeSubscriptions {
      id
      name
      status
      test
      trialDays
      currentPeriodEnd
      createdAt
      lineItems {
        id
        plan {
          pricingDetails {
            __typename
            ... on AppRecurringPricing {
              interval
              price {
                amount
                currencyCode
              }
            }
          }
        }
      }
    }
  }
}
`;

const APP_SUBSCRIPTION_CANCEL_MUTATION = `
mutation appSubscriptionCancel($id: ID!, $prorate: Boolean) {
  appSubscriptionCancel(id: $id, prorate: $prorate) {
    userErrors {
      field
      message
    }
    appSubscription {
      id
      status
      currentPeriodEnd
    }
  }
}
`;

async function createAppSubscription(
  prisma,
  { organizationId, plan, billingCycle = 'monthly', returnUrl = null, graphql = shopifyGraphql, now = new Date() },
) {
  const canonicalPlan = normalizePlan(plan);
  if (!canonicalPlan) {
    throw Object.assign(new Error('Invalid plan. Choose: starter or premium.'), { statusCode: 400, code: 'INVALID_PLAN' });
  }
  const cycle = billingCycle === 'annual' ? 'annual' : 'monthly';
  const amountCents = resolveAmount(canonicalPlan, cycle);
  const store = await findActiveShopifyStore(prisma, organizationId);
  if (!store) {
    throw Object.assign(
      new Error('Connect your Shopify store before selecting a paid plan.'),
      { statusCode: 409, code: 'SHOPIFY_STORE_REQUIRED' },
    );
  }

  if (isManagedPricingEnabled()) {
    const confirmationUrl = managedPricingUrl(store.shop_domain);
    return {
      mode: 'managed',
      confirmationUrl,
      authorization_url: confirmationUrl,
      reference: `managed_${store.shop_domain}`,
      plan: canonicalPlan,
      billing_cycle: cycle,
      shop_domain: store.shop_domain,
      test: false,
    };
  }

  const [existingSub, orgRow, storeProfile] = await Promise.all([
    prisma.subscriptions?.findUnique
      ? prisma.subscriptions.findUnique({ where: { organization_id: organizationId } })
      : null,
    prisma.organizations?.findUnique
      ? prisma.organizations.findUnique({ where: { id: organizationId }, select: { created_at: true } })
      : null,
    resolvePartnerDevFlag(prisma, store, graphql),
  ]);

  const trialDays = remainingTrialDays(existingSub, orgRow, now);
  const test = shouldUseTestCharge({ storeProfile });
  const shopifyName = planNameFor(canonicalPlan, cycle);
  const resolvedReturnUrl = returnUrl || defaultReturnUrl({ plan: canonicalPlan, billingCycle: cycle });
  const amountDollars = Number((amountCents / 100).toFixed(2));
  const interval = cycle === 'annual' ? 'ANNUAL' : 'EVERY_30_DAYS';

  const result = await graphql(store, APP_SUBSCRIPTION_CREATE_MUTATION, {
    name: shopifyName,
    returnUrl: resolvedReturnUrl,
    trialDays,
    test,
    replacementBehavior: 'APPLY_IMMEDIATELY',
    lineItems: [
      {
        plan: {
          appRecurringPricingDetails: {
            price: { amount: amountDollars, currencyCode: BILLING_CURRENCY },
            interval,
          },
        },
      },
    ],
  });

  const payload = result?.appSubscriptionCreate || {};
  const userErrors = Array.isArray(payload.userErrors) ? payload.userErrors : [];
  if (userErrors.length) {
    const first = userErrors[0]?.message || 'Shopify rejected the subscription charge.';
    throw Object.assign(new Error(first), {
      statusCode: 422,
      code: 'SHOPIFY_BILLING_REJECTED',
      userErrors,
    });
  }

  const confirmationUrl = payload.confirmationUrl;
  const appSubscription = payload.appSubscription || {};
  if (!confirmationUrl || !appSubscription.id) {
    throw Object.assign(new Error('Shopify did not return a billing confirmation URL.'), {
      statusCode: 502,
      code: 'SHOPIFY_BILLING_INVALID_RESPONSE',
    });
  }

  if (graphql === shopifyGraphql) {
    void ensureBillingWebhookSubscription(store, { graphql }).catch(() => null);
  }

  const chargeId = parseChargeIdFromGid(appSubscription.id);
  const periodEnd = appSubscription.currentPeriodEnd ? new Date(appSubscription.currentPeriodEnd) : null;

  if (prisma?.payment_transactions?.create) {
    await prisma.payment_transactions.create({
      data: {
        organization_id: organizationId,
        external_reference: appSubscription.id,
        event_type: 'app_subscription.initialize',
        provider: 'shopify',
        plan: canonicalPlan,
        amount_cents: amountCents,
        currency: BILLING_CURRENCY,
        status: 'pending',
        metadata: {
          billing_cycle: cycle,
          shopify_plan_name: shopifyName,
          shopify_charge_id: chargeId,
          shop_domain: store.shop_domain,
          test: Boolean(appSubscription.test ?? test),
          trial_days: trialDays,
        },
      },
    }).catch((error) => {
      if (error?.code !== 'P2002') throw error;
    });
  }

  logger.info('shopify_billing_subscription_initialized', {
    organization_id: organizationId,
    store_id: store.id,
    plan: canonicalPlan,
    billing_cycle: cycle,
    test: Boolean(appSubscription.test ?? test),
    trial_days: trialDays,
  });

  return {
    mode: 'api',
    confirmationUrl,
    authorization_url: confirmationUrl,
    reference: appSubscription.id,
    subscription_gid: appSubscription.id,
    charge_id: chargeId,
    plan: canonicalPlan,
    billing_cycle: cycle,
    shop_domain: store.shop_domain,
    test: Boolean(appSubscription.test ?? test),
    trial_days: trialDays,
    period_end: periodEnd ? periodEnd.toISOString() : null,
  };
}

function addCyclePeriod(start, cycle) {
  const end = new Date(start);
  if (cycle === 'annual') end.setFullYear(end.getFullYear() + 1);
  else end.setMonth(end.getMonth() + 1);
  return end;
}

async function persistActiveShopifySubscription(prisma, {
  organizationId,
  store,
  shopifySub,
  now = new Date(),
  sourceEvent = 'app_subscription.sync',
}) {
  const { plan, billingCycle, amountCents } = inferPlanAndCycle(shopifySub);
  const gid = shopifySub.id || shopifySub.admin_graphql_api_id;
  const chargeId = parseChargeIdFromGid(gid);
  const periodStart = shopifySub.createdAt ? new Date(shopifySub.createdAt) : now;
  const periodEnd = shopifySub.currentPeriodEnd
    ? new Date(shopifySub.currentPeriodEnd)
    : addCyclePeriod(periodStart, billingCycle);
  const currency = String(
    shopifySub?.lineItems?.[0]?.plan?.pricingDetails?.price?.currencyCode
    || shopifySub?.currency
    || BILLING_CURRENCY,
  ).toUpperCase();

  await prisma.subscriptions.upsert({
    where: { organization_id: organizationId },
    create: {
      organization_id: organizationId,
      billing_provider: 'shopify',
      shopify_subscription_gid: gid || null,
      shopify_charge_id: chargeId,
      shopify_shop_domain: store.shop_domain,
      shopify_plan_name: shopifySub.name || planNameFor(plan, billingCycle),
      test: Boolean(shopifySub.test),
      plan,
      billing_cycle: billingCycle,
      amount_cents: amountCents,
      currency,
      status: 'active',
      current_period_start: periodStart,
      current_period_end: periodEnd,
      cancelled_at: null,
    },
    update: {
      billing_provider: 'shopify',
      shopify_subscription_gid: gid || undefined,
      shopify_charge_id: chargeId || undefined,
      shopify_shop_domain: store.shop_domain,
      shopify_plan_name: shopifySub.name || planNameFor(plan, billingCycle),
      test: Boolean(shopifySub.test),
      plan,
      billing_cycle: billingCycle,
      amount_cents: amountCents,
      currency,
      status: 'active',
      current_period_start: periodStart,
      current_period_end: periodEnd,
      cancelled_at: null,
      updated_at: now,
    },
  });

  if (gid && prisma?.payment_transactions) {
    const txMeta = {
      billing_cycle: billingCycle,
      shopify_plan_name: shopifySub.name || planNameFor(plan, billingCycle),
      shopify_charge_id: chargeId,
      shop_domain: store.shop_domain,
      test: Boolean(shopifySub.test),
      period_start: periodStart.toISOString(),
      period_end: periodEnd.toISOString(),
      paid_at: now.toISOString(),
      channel: 'shopify_billing',
    };

    const existing = prisma.payment_transactions.findUnique
      ? await prisma.payment_transactions.findUnique({
        where: { external_reference: gid },
        select: { id: true, status: true },
      }).catch(() => null)
      : null;

    if (existing) {
      if (existing.status !== 'success' && prisma.payment_transactions.updateMany) {
        await prisma.payment_transactions.updateMany({
          where: { external_reference: gid },
          data: {
            status: 'success',
            event_type: sourceEvent,
            plan,
            amount_cents: amountCents,
            currency,
            metadata: txMeta,
          },
        });
      }
    } else if (prisma.payment_transactions.create) {
      await prisma.payment_transactions.create({
        data: {
          organization_id: organizationId,
          external_reference: gid,
          event_type: sourceEvent,
          provider: 'shopify',
          plan,
          amount_cents: amountCents,
          currency,
          status: 'success',
          metadata: txMeta,
        },
      }).catch((err) => {
        if (err?.code !== 'P2002') throw err;
      });
    }
  }

  return {
    status: 'active',
    plan,
    billing_cycle: billingCycle,
    amount_cents: amountCents,
    currency,
    period_end: periodEnd.toISOString(),
    subscription_gid: gid || null,
    charge_id: chargeId,
    shop_domain: store.shop_domain,
    test: Boolean(shopifySub.test),
    recurring: true,
  };
}

async function syncStoreSubscription(
  prisma,
  { organizationId, chargeId = null, reference = null, graphql = shopifyGraphql, now = new Date() },
) {
  const store = await findActiveShopifyStore(prisma, organizationId);
  if (!store) {
    return { synced: false, active: false, reason: 'no_shopify_store' };
  }

  const data = await graphql(store, ACTIVE_SUBSCRIPTIONS_QUERY, {});
  const list = data?.currentAppInstallation?.activeSubscriptions || [];
  const activeList = list.filter((item) => ['ACTIVE', 'ACCEPTED'].includes(String(item?.status || '').toUpperCase()));

  let matched = null;
  const targetRef = reference ? String(reference).trim() : null;
  const targetCharge = chargeId ? String(chargeId).trim() : null;
  if (targetRef) {
    matched = activeList.find((item) => item.id === targetRef) || null;
  } else if (targetCharge) {
    matched = activeList.find((item) => parseChargeIdFromGid(item.id) === targetCharge) || null;
  }
  if (!matched && activeList.length) {
    matched = [...activeList].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))[0];
  }

  if (matched) {
    const persisted = await persistActiveShopifySubscription(prisma, {
      organizationId,
      store,
      shopifySub: matched,
      now,
      sourceEvent: 'app_subscription.active',
    });
    return { synced: true, active: true, ...persisted };
  }

  // No active subscription in Shopify: if our row claimed active via Shopify, sync truthfully.
  const currentRow = await prisma.subscriptions.findUnique({
    where: { organization_id: organizationId },
    select: { status: true, billing_provider: true, trial_ends_at: true, plan: true, billing_cycle: true },
  });
  if (currentRow?.status === 'active' && currentRow?.billing_provider === 'shopify') {
    await prisma.subscriptions.updateMany({
      where: { organization_id: organizationId, status: 'active' },
      data: { status: 'cancelled', cancelled_at: now, updated_at: now },
    });
  }
  if (targetRef && prisma?.payment_transactions?.updateMany) {
    await prisma.payment_transactions.updateMany({
      where: { external_reference: targetRef, status: 'pending' },
      data: { status: 'declined', event_type: 'app_subscription.not_accepted' },
    }).catch(() => null);
  }

  return {
    synced: true,
    active: false,
    status: currentRow?.status || 'trialing',
    plan: currentRow?.plan || 'free',
    billing_cycle: currentRow?.billing_cycle || null,
  };
}

async function cancelAppSubscription(prisma, { organizationId, graphql = shopifyGraphql, now = new Date() }) {
  const sub = await prisma.subscriptions.findUnique({
    where: { organization_id: organizationId },
    select: {
      id: true,
      status: true,
      shopify_subscription_gid: true,
      shopify_shop_domain: true,
      current_period_end: true,
    },
  });
  if (!sub) return { cancelled: false, reason: 'no_subscription' };
  if (sub.status === 'cancelled') {
    return { cancelled: true, shopify_cancelled: true, period_end: sub.current_period_end || null };
  }
  if (!['active', 'trialing', 'past_due'].includes(sub.status)) {
    return { cancelled: false, reason: 'invalid_state' };
  }

  let shopifyCancelled = false;
  let needsAttention = false;
  if (sub.shopify_subscription_gid) {
    const store = await findActiveShopifyStore(prisma, organizationId);
    if (store) {
      try {
        const res = await graphql(store, APP_SUBSCRIPTION_CANCEL_MUTATION, {
          id: sub.shopify_subscription_gid,
          prorate: false,
        });
        const errs = res?.appSubscriptionCancel?.userErrors || [];
        if (errs.length === 0) shopifyCancelled = true;
        else needsAttention = true;
      } catch (err) {
        logger.warn('shopify_app_subscription_cancel_failed', {
          organization_id: organizationId,
          error_type: err?.code || err?.name || 'graphql_error',
        });
        needsAttention = true;
      }
    } else {
      needsAttention = true;
    }
  }

  await prisma.subscriptions.updateMany({
    where: { organization_id: organizationId, status: { in: ['active', 'trialing', 'past_due'] } },
    data: { status: 'cancelled', cancelled_at: now, updated_at: now },
  });

  return {
    cancelled: true,
    shopify_cancelled: shopifyCancelled,
    needs_attention: needsAttention,
    period_end: sub.current_period_end || null,
  };
}

async function handleAppSubscriptionWebhook(
  prisma,
  { store, payload, occurredAt = null, eventId = null, graphql = shopifyGraphql },
) {
  const sub = payload?.app_subscription || payload || {};
  const gid = sub.admin_graphql_api_id || sub.id || null;
  const rawStatus = String(sub.status || '').toUpperCase();
  const updatedAt = sub.updated_at || occurredAt || new Date().toISOString();

  const dedupeResult = await webhookEvents.once(
    prisma,
    {
      provider: 'shopify',
      eventName: 'app_subscriptions/update',
      eventId: eventId || (gid ? `${gid}:${rawStatus}:${updatedAt}` : null),
      data: {
        app_subscription: { admin_graphql_api_id: gid, status: rawStatus, updated_at: updatedAt },
        metadata: { organization_id: store.organization_id },
      },
    },
    async () => {
      const now = occurredAt ? new Date(occurredAt) : new Date();
      if (['ACTIVE', 'ACCEPTED'].includes(rawStatus)) {
        // Query activeSubscriptions best-effort so currentPeriodEnd + interval + price are accurate.
        let enriched = {
          id: gid,
          name: sub.name,
          status: rawStatus,
          test: Boolean(sub.test),
          currency: sub.currency || BILLING_CURRENCY,
          createdAt: sub.created_at || now.toISOString(),
        };
        try {
          if (store.access_token) {
            const live = await graphql(store, ACTIVE_SUBSCRIPTIONS_QUERY, {});
            const found = (live?.currentAppInstallation?.activeSubscriptions || [])
              .find((item) => !gid || item.id === gid);
            if (found) enriched = { ...enriched, ...found };
          }
        } catch {
          // Webhook payload alone is still persisted cleanly.
        }
        await persistActiveShopifySubscription(prisma, {
          organizationId: store.organization_id,
          store,
          shopifySub: enriched,
          now,
          sourceEvent: 'app_subscriptions/update',
        });
        return { action: 'shopify_subscription_activated', status: 'active' };
      }

      if (['CANCELLED', 'DECLINED'].includes(rawStatus)) {
        await prisma.subscriptions.updateMany({
          where: {
            organization_id: store.organization_id,
            ...(gid ? { OR: [{ shopify_subscription_gid: gid }, { shopify_subscription_gid: null }] } : {}),
            status: { in: ['active', 'trialing', 'past_due'] },
          },
          data: { status: 'cancelled', cancelled_at: now, updated_at: now },
        });
        if (gid && prisma.payment_transactions?.updateMany) {
          await prisma.payment_transactions.updateMany({
            where: { external_reference: gid, status: 'pending' },
            data: { status: rawStatus === 'DECLINED' ? 'declined' : 'cancelled', event_type: 'app_subscriptions/update' },
          }).catch(() => null);
        }
        return { action: 'shopify_subscription_cancelled', status: 'cancelled' };
      }

      if (rawStatus === 'EXPIRED') {
        await prisma.subscriptions.updateMany({
          where: { organization_id: store.organization_id },
          data: { status: 'expired', updated_at: now },
        });
        return { action: 'shopify_subscription_expired', status: 'expired' };
      }

      if (rawStatus === 'FROZEN') {
        await prisma.subscriptions.updateMany({
          where: { organization_id: store.organization_id, status: { in: ['active', 'trialing'] } },
          data: { status: 'past_due', updated_at: now },
        });
        return { action: 'shopify_subscription_frozen', status: 'past_due' };
      }

      return { action: 'shopify_subscription_ignored', status: rawStatus || 'UNKNOWN' };
    },
  );

  if (!dedupeResult.ran) {
    return { action: 'shopify_subscription_duplicate_ignored', reason: dedupeResult.reason };
  }
  return dedupeResult.result;
}

const LIST_WEBHOOK_SUBSCRIPTIONS_QUERY = `
query BillingWebhookSubscriptions {
  webhookSubscriptions(first: 250) {
    nodes {
      id
      topic
      uri
    }
  }
}
`;

const CREATE_BILLING_WEBHOOK_MUTATION = `
mutation CreateBillingWebhook($topic: WebhookSubscriptionTopic!, $subscription: WebhookSubscriptionInput!) {
  webhookSubscriptionCreate(topic: $topic, webhookSubscription: $subscription) {
    webhookSubscription {
      id
      topic
      uri
    }
    userErrors {
      field
      message
    }
  }
}
`;

const UPDATE_BILLING_WEBHOOK_MUTATION = `
mutation UpdateBillingWebhook($id: ID!, $subscription: WebhookSubscriptionInput!) {
  webhookSubscriptionUpdate(id: $id, webhookSubscription: $subscription) {
    webhookSubscription {
      id
      topic
      uri
    }
    userErrors {
      field
      message
    }
  }
}
`;

async function ensureBillingWebhookSubscription(store, { graphql = shopifyGraphql, env = process.env } = {}) {
  const baseUrl = String(env.BACKEND_URL || '').trim().replace(/\/+$/, '');
  if (!store?.access_token || !/^https:\/\//i.test(baseUrl)) {
    return { skipped: true, reason: !store?.access_token ? 'missing_token' : 'backend_url_not_https' };
  }
  const targetUri = `${baseUrl}/api/v1/webhooks/shopify/app_subscriptions/update`;
  try {
    const existingData = await graphql(store, LIST_WEBHOOK_SUBSCRIPTIONS_QUERY, {});
    const nodes = Array.isArray(existingData?.webhookSubscriptions?.nodes)
      ? existingData.webhookSubscriptions.nodes
      : [];
    const existing = nodes.find((node) => node?.topic === 'APP_SUBSCRIPTIONS_UPDATE');
    if (existing) {
      if (existing.uri === targetUri || !existing.id) {
        return { ok: true, alreadyRegistered: true, uri: existing.uri || targetUri };
      }
      const updatedData = await graphql(store, UPDATE_BILLING_WEBHOOK_MUTATION, {
        id: existing.id,
        subscription: { uri: targetUri, format: 'JSON' },
      });
      const updateResult = updatedData?.webhookSubscriptionUpdate;
      if (updateResult?.userErrors?.length || !updateResult?.webhookSubscription) {
        logger.warn('shopify_billing_webhook_migration_rejected', {
          store_id: store.id,
          errors: (updateResult?.userErrors || []).slice(0, 3),
        });
        return { ok: false, reason: 'user_error' };
      }
      logger.info('shopify_billing_webhook_migrated', {
        store_id: store.id,
        from_uri: existing.uri || null,
        to_uri: updateResult.webhookSubscription.uri || targetUri,
      });
      return { ok: true, alreadyRegistered: false, migrated: true, uri: updateResult.webhookSubscription.uri || targetUri };
    }
    const createdData = await graphql(store, CREATE_BILLING_WEBHOOK_MUTATION, {
      topic: 'APP_SUBSCRIPTIONS_UPDATE',
      subscription: { uri: targetUri, format: 'JSON' },
    });
    const result = createdData?.webhookSubscriptionCreate;
    if (result?.userErrors?.length || !result?.webhookSubscription) {
      logger.warn('shopify_billing_webhook_registration_rejected', {
        store_id: store.id,
        errors: (result?.userErrors || []).slice(0, 3),
      });
      return { ok: false, reason: 'user_error' };
    }
    logger.info('shopify_billing_webhook_registered', {
      store_id: store.id,
      uri: result.webhookSubscription.uri || targetUri,
    });
    return { ok: true, alreadyRegistered: false, uri: result.webhookSubscription.uri || targetUri };
  } catch (error) {
    logger.warn('shopify_billing_webhook_registration_failed', {
      store_id: store.id,
      error_type: error?.code || error?.name || 'graphql_error',
    });
    return { ok: false, reason: error?.code || error?.name || 'graphql_error' };
  }
}

function listBillingPlans(env = process.env) {
  return {
    billing_provider: 'shopify',
    mode: isManagedPricingEnabled(env) ? 'managed' : 'api',
    currency: BILLING_CURRENCY,
    trial_days: TRIAL_DAYS,
    plans: Object.entries(PLANS).map(([id, config]) => ({
      id,
      name: config.name,
      monthly_cents: config.monthly_usd,
      annual_cents: config.annual_usd,
      features: config.features,
    })),
  };
}

module.exports = {
  BILLING_CURRENCY,
  TRIAL_DAYS,
  PLANS,
  PLAN_ALIASES,
  normalizePlan,
  resolveAmount,
  shopHandleFromDomain,
  parseChargeIdFromGid,
  isManagedPricingEnabled,
  managedPricingUrl,
  shopifyBillingManageUrl,
  planNameFor,
  inferPlanAndCycle,
  remainingTrialDays,
  shouldUseTestCharge,
  findActiveShopifyStore,
  createAppSubscription,
  syncStoreSubscription,
  cancelAppSubscription,
  handleAppSubscriptionWebhook,
  ensureBillingWebhookSubscription,
  listBillingPlans,
};
