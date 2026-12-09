const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const {
  isValidShopDomain,
  generateState,
  buildInstallUrl,
  requestedScopes,
  verifyHmac,
  verifyShopifySessionToken,
  getStateContext,
  isStateAccepted,
  getShopifyOAuthConfig,
} = require('../utils/shopify');
const logger = require('../utils/logger');
const { buildCookieOptions } = require('../utils/cookieOptions');

const shopifyService = require('../services/shopifyService');
const { exchangeAccessToken, getOrganizationByUser, upsertStore, syncShopifyStore } = shopifyService;
const { prisma } = require('../configs/database');
const coordination = require('../services/coordination');

function getSessionSecurity() {
  const emailService = require('../utils/emailService');
  const { generateRefreshToken } = require('../utils/tokens');
  const { createIpGeolocation } = require('../utils/ipGeolocation');
  const { createSessionSecurity } = require('../services/sessionSecurity');
  return createSessionSecurity({
    prisma,
    emailService,
    logger,
    geolocate: createIpGeolocation({ logger }),
    generateRefreshToken,
  });
}

function frontendBaseOrigin() {
  const raw = String(process.env.FRONTEND_URL || 'https://getrevluma.com').split(',')[0].trim();
  try {
    return new URL(raw).origin;
  } catch {
    return 'https://getrevluma.com';
  }
}

function syntheticShopifyEmail(shopDomain) {
  const handle = String(shopDomain || '').toLowerCase().replace(/\.myshopify\.com$/, '').replace(/[^a-z0-9-]/g, '-');
  return `shopify+${handle}@shops.getrevluma.com`;
}

function shopDisplayName(shopDomain, apiName) {
  if (typeof apiName === 'string' && apiName.trim()) return apiName.trim().slice(0, 120);
  const handle = String(shopDomain || '').toLowerCase().replace(/\.myshopify\.com$/, '');
  return handle || 'Shopify Store';
}

function shopSlug(name, uniqueId) {
  const base = String(name || 'shopify-store')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'shopify-store';
  return `${base}-${uniqueId}`;
}

async function fetchShopDetailsBestEffort(shopDomain, tokenResult) {
  try {
    const { tokenColumns } = require('../services/shopifyTokens');
    const { shopifyGraphql } = require('../services/shopifyGraphql');
    const tempStore = {
      id: 'pending',
      shop_domain: shopDomain,
      ...tokenColumns(tokenResult),
    };
    const data = await shopifyGraphql(
      tempStore,
      `query embeddedLaunchShopInfo {
        shop {
          name
          myshopifyDomain
          primaryDomain { url }
          billingAddress { countryCodeV2 }
          plan { partnerDevelopment }
        }
      }`,
      {},
      { timeoutMs: 8000, maxAttempts: 1 },
    );
    return data?.shop || null;
  } catch {
    return null;
  }
}

async function provisionShopifyWorkspace({ shopDomain, tokenResult }) {
  const matches = typeof prisma?.stores?.findMany === 'function'
    ? await prisma.stores.findMany({
      where: {
        platform: 'shopify',
        shop_domain: shopDomain,
        status: { notIn: ['deleted', 'redacted'] },
      },
      orderBy: { updated_at: 'desc' },
    })
    : [];

  if (matches.length > 1) {
    throw Object.assign(new Error('Multiple workspaces are connected to this Shopify store.'), {
      statusCode: 409,
      code: 'SHOPIFY_STORE_AMBIGUOUS',
    });
  }

  const existingStore = matches[0] || null;
  if (existingStore) {
    const organization = await prisma.organizations.findUnique({ where: { id: existingStore.organization_id } });
    if (!organization) {
      throw Object.assign(new Error('Workspace for this store was not found.'), { statusCode: 404 });
    }
    const ownerUser = await prisma.users.findUnique({ where: { id: organization.owner_id } });
    if (!ownerUser || ownerUser.status !== 'active') {
      throw Object.assign(new Error('Workspace account is unavailable.'), { statusCode: 403 });
    }
    if (prisma.subscriptions?.upsert) {
      const trialEndsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      await prisma.subscriptions.upsert({
        where: { organization_id: organization.id },
        create: {
          organization_id: organization.id,
          billing_provider: 'shopify',
          shopify_shop_domain: shopDomain,
          plan: 'starter',
          billing_cycle: 'monthly',
          currency: 'USD',
          status: 'trialing',
          trial_ends_at: trialEndsAt,
        },
        update: {
          shopify_shop_domain: shopDomain,
        },
      }).catch(() => null);
    }
    return { organization, ownerUser, existingStore, autoProvisioned: false, shopInfo: null };
  }

  const shopInfo = await fetchShopDetailsBestEffort(shopDomain, tokenResult);
  const ownerEmail = syntheticShopifyEmail(shopDomain);
  const displayName = shopDisplayName(shopDomain, shopInfo?.name);
  const trialEndsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

  let ownerUser = await prisma.users.findUnique({ where: { email: ownerEmail } });
  if (!ownerUser) {
    ownerUser = await prisma.users.create({
      data: {
        email: ownerEmail,
        full_name: displayName,
        email_verified: true,
        onboarding_completed: true,
        status: 'active',
      },
    });
  } else if (ownerUser.status !== 'active') {
    throw Object.assign(new Error('Workspace account is unavailable.'), { statusCode: 403 });
  }

  const existingMembership = await prisma.organization_members.findFirst({
    where: { user_id: ownerUser.id, status: 'active' },
    include: { organizations: true },
  });

  let organization;
  if (existingMembership?.organizations) {
    organization = existingMembership.organizations;
  } else {
    organization = await prisma.organizations.create({
      data: {
        owner_id: ownerUser.id,
        company_name: displayName,
        website_url: shopInfo?.primaryDomain?.url || `https://${shopDomain}`,
        store_url: `https://${shopDomain}`,
        industry: 'Shopify Ecommerce',
        country: shopInfo?.billingAddress?.countryCodeV2 || 'US',
        slug: shopSlug(displayName, ownerUser.id),
      },
    });

    await prisma.organization_members.create({
      data: {
        organization_id: organization.id,
        user_id: ownerUser.id,
        role: 'owner',
        status: 'active',
      },
    });
  }

  if (prisma.subscriptions?.upsert) {
    await prisma.subscriptions.upsert({
      where: { organization_id: organization.id },
      create: {
        organization_id: organization.id,
        billing_provider: 'shopify',
        shopify_shop_domain: shopDomain,
        plan: 'starter',
        billing_cycle: 'monthly',
        currency: 'USD',
        status: 'trialing',
        trial_ends_at: trialEndsAt,
      },
      update: {
        shopify_shop_domain: shopDomain,
      },
    });
  }

  return { organization, ownerUser, existingStore: null, autoProvisioned: true, shopInfo };
}

/**
 * GET /api/v1/shopify/launch
 * Standalone Shopify App Store / Admin entry endpoint.
 * - Verifies Shopify's launch HMAC signature.
 * - Routes billing confirmation callbacks (`?charge_id=...`) directly to `/dashboard/checkout`.
 * - Immediately starts Shopify OAuth Authorization Code Grant for fresh installs or
 *   reinstalls (App Review 2.3.1–2.3.4) before showing any UI.
 * - Redirects already-connected stores straight to the standalone Dashboard.
 */
exports.launchShopify = async (req, res, next) => {
  try {
    const { shop, charge_id: chargeId } = req.query || {};
    if (!shop || typeof shop !== 'string' || !isValidShopDomain(shop)) {
      return res.status(400).json({ success: false, error: 'Valid Shopify shop domain is required.' });
    }
    if (!verifyHmac(req.query)) {
      return res.status(401).json({ success: false, error: 'Invalid Shopify launch signature.' });
    }

    const normalizedShop = shop.toLowerCase();
    const origin = frontendBaseOrigin();
    if (typeof chargeId === 'string' && /^\d+$/.test(chargeId)) {
      const checkoutUrl = new URL('/dashboard/checkout', origin);
      checkoutUrl.searchParams.set('shop', normalizedShop);
      checkoutUrl.searchParams.set('charge_id', chargeId);
      return res.redirect(checkoutUrl.toString());
    }

    let existingStore = null;
    try {
      if (typeof prisma?.stores?.findFirst === 'function') {
        existingStore = await prisma.stores.findFirst({
          where: {
            shop_domain: normalizedShop,
            platform: 'shopify',
            status: { notIn: ['inactive', 'deleted'] },
          },
          orderBy: { installed_at: 'desc' },
        });
      }
    } catch {
      existingStore = null;
    }

    let isConnected = Boolean(
      existingStore
      && existingStore.access_token
      && existingStore.status !== 'disconnected'
      && !['disconnected', 'authorization_revoked', 'authorization_required', 'authorization_expired'].includes(existingStore.integration_state),
    );

    if (isConnected && existingStore.shop_domain) {
      try {
        const { shopifyGraphql } = require('../services/shopifyGraphql');
        await shopifyGraphql(existingStore, 'query RevlumaLaunchAuthCheck { shop { id } }', {}, { timeoutMs: 3000, maxAttempts: 1 });
      } catch (launchAuthErr) {
        const errStatus = Number(launchAuthErr?.status || launchAuthErr?.response?.status || 0);
        if (errStatus === 401 || launchAuthErr?.code === 'SHOPIFY_REFRESH_TOKEN_INVALID') {
          isConnected = false;
          if (typeof prisma?.$transaction === 'function') {
            try {
              const { recordIntegrationEvent } = require('../services/integrationLifecycleStore');
              await recordIntegrationEvent({
                storeId: existingStore.id,
                type: 'authorization_revoked',
                reasonCode: 'AUTHORIZATION_REVOKED',
                source: 'shopify_launch',
              });
            } catch {
              // Best-effort revocation record; launch still falls through to OAuth.
            }
          }
        }
      }
    }

    if (isConnected) {
      // If a merchant/reviewer re-opens Revluma from Shopify Admin on a fresh
      // browser or after cookie expiry, restore the session cookie when the
      // launch HMAC timestamp is fresh and the workspace was provisioned for
      // this shop (never bypassing password/MFA for manual accounts).
      const tsSeconds = Number(req.query?.timestamp);
      const isFreshLaunchTs = Number.isFinite(tsSeconds) && Math.abs(Date.now() - tsSeconds * 1000) <= 15 * 60 * 1000;
      if (
        isFreshLaunchTs
        && existingStore?.organization_id
        && typeof res.cookie === 'function'
        && !req.cookies?.refresh_token
        && typeof prisma?.organizations?.findUnique === 'function'
        && typeof prisma?.users?.findUnique === 'function'
      ) {
        try {
          const org = await prisma.organizations.findUnique({ where: { id: existingStore.organization_id } });
          const ownerUser = org?.owner_id ? await prisma.users.findUnique({ where: { id: org.owner_id } }) : null;
          if (ownerUser && ownerUser.status === 'active' && ownerUser.email === syntheticShopifyEmail(normalizedShop)) {
            const sessions = getSessionSecurity();
            const session = await sessions.startSession(req, res, ownerUser, { method: 'shopify', mfa: false });
            res.cookie('refresh_token', session.refreshToken, {
              ...buildCookieOptions(req, { path: '/api/v1/auth' }),
              maxAge: Math.max(0, session.refreshMaxAgeMs),
            });
          }
        } catch {
          // Best-effort cookie bootstrap; dashboard will fall back to login if needed.
        }
      }
      const isEmbeddedLaunch = req.query?.embedded === '1' || (typeof req.query?.host === 'string' && req.query.host.trim().length > 0);
      const targetUrl = new URL(isEmbeddedLaunch ? '/embedded/overview' : '/dashboard', origin);
      targetUrl.searchParams.set('shop', normalizedShop);
      if (isEmbeddedLaunch) {
        targetUrl.searchParams.set('embedded', '1');
        if (typeof req.query?.host === 'string' && req.query.host.trim()) {
          targetUrl.searchParams.set('host', req.query.host.trim());
        }
      }
      return res.redirect(targetUrl.toString());
    }

    const state = generateState();
    const cookieOptions = {
      signed: true,
      ...buildCookieOptions(req),
      maxAge: OAUTH_COOKIE_MAX_AGE_MS,
    };
    if (typeof res.cookie === 'function') {
      res.cookie('shopify_state', state, cookieOptions);
      res.cookie('shopify_shop', normalizedShop, cookieOptions);
      res.cookie('shopify_launch_install', '1', cookieOptions);
    }

    return res.redirect(buildInstallUrl({ shop: normalizedShop, state, req }));
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/shopify/session-exchange
 * Exchanges a Shopify App Bridge v4 session JWT (`id_token`) for:
 *   1. An offline Shopify Admin access token (via Token Exchange), provisioning
 *      a workspace automatically on a fresh App Store install.
 *   2. A full v2 Revluma session (access token + HttpOnly refresh cookie).
 */
exports.sessionExchange = async (req, res, next) => {
  try {
    const bearerHeader = typeof req.headers?.authorization === 'string' ? req.headers.authorization : '';
    const bearerToken = bearerHeader.toLowerCase().startsWith('bearer ') ? bearerHeader.slice(7).trim() : '';
    const idToken = String(req.body?.id_token || bearerToken || '').trim();
    const expectedShop = typeof req.body?.shop === 'string' && req.body.shop.trim() ? req.body.shop.trim() : null;

    let verified;
    try {
      verified = verifyShopifySessionToken(idToken, { expectedShop });
    } catch (tokenError) {
      return res.status(tokenError.statusCode || 401).json({
        success: false,
        code: tokenError.code || 'SHOPIFY_SESSION_TOKEN_INVALID',
        error: tokenError.message,
      });
    }

    const { shopDomain } = verified;
    const matches = await prisma.stores.findMany({
      where: {
        platform: 'shopify',
        shop_domain: shopDomain,
        status: { notIn: ['deleted', 'redacted'] },
      },
      orderBy: { updated_at: 'desc' },
    });

    if (matches.length > 1) {
      return res.status(409).json({
        success: false,
        code: 'SHOPIFY_STORE_AMBIGUOUS',
        error: 'Multiple workspaces are connected to this Shopify store.',
      });
    }

    let store = matches[0] || null;
    const needsOfflineExchange = !store || !store.access_token || store.status === 'disconnected';
    let tokenResult = null;
    const exchangeFn = shopifyService.exchangeSessionTokenForOfflineToken
      || require('../services/shopifyService').exchangeSessionTokenForOfflineToken;

    if (needsOfflineExchange || req.body?.refresh_offline_token === true) {
      try {
        tokenResult = await exchangeFn(shopDomain, idToken);
      } catch (exchangeError) {
        if (needsOfflineExchange) {
          return res.status(502).json({
            success: false,
            code: exchangeError.code || 'SHOPIFY_TOKEN_EXCHANGE_FAILED',
            error: 'Could not complete Shopify authorization. Reopen the app from Shopify Admin to try again.',
          });
        }
      }
    }

    // Optional existing authenticated Revluma user linking a newly installed store.
    let callerOrg = null;
    const existingBearer = typeof req.headers?.['x-revluma-token'] === 'string'
      ? req.headers['x-revluma-token'].trim()
      : '';
    if (existingBearer) {
      try {
        const { JWT_ISSUER, JWT_AUDIENCE, ALLOWED_ALGORITHMS } = require('../middlewares/authMiddleware');
        const claims = jwt.verify(existingBearer, process.env.JWT_SECRET, {
          algorithms: ALLOWED_ALGORITHMS,
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
        });
        if (claims?.type === 'access' && claims?.sub) {
          callerOrg = await getOrganizationByUser(claims.sub, claims.tenantId);
        }
      } catch {
        callerOrg = null;
      }
    }

    let organization = null;
    let ownerUser = null;
    let autoProvisioned = false;

    if (store) {
      organization = await prisma.organizations.findUnique({ where: { id: store.organization_id } });
      if (!organization) {
        return res.status(404).json({ success: false, error: 'Workspace for this store was not found.' });
      }
      ownerUser = await prisma.users.findUnique({ where: { id: organization.owner_id } });
      if (!ownerUser || ownerUser.status !== 'active') {
        return res.status(403).json({ success: false, error: 'Workspace account is unavailable.' });
      }
      if (tokenResult?.accessToken) {
        store = await upsertStore({
          organizationId: organization.id,
          shop: shopDomain,
          accessToken: tokenResult.accessToken,
          grantedScopes: tokenResult.grantedScopes || store.granted_scopes || '',
          expiresIn: tokenResult.expiresIn,
          refreshToken: tokenResult.refreshToken,
          refreshTokenExpiresIn: tokenResult.refreshTokenExpiresIn,
        });
      }
    } else if (callerOrg) {
      organization = callerOrg;
      ownerUser = await prisma.users.findUnique({ where: { id: callerOrg.owner_id } });
      if (!ownerUser || ownerUser.status !== 'active') {
        return res.status(403).json({ success: false, error: 'Account is unavailable.' });
      }
      store = await upsertStore({
        organizationId: organization.id,
        shop: shopDomain,
        accessToken: tokenResult.accessToken,
        grantedScopes: tokenResult.grantedScopes || '',
        expiresIn: tokenResult.expiresIn,
        refreshToken: tokenResult.refreshToken,
        refreshTokenExpiresIn: tokenResult.refreshTokenExpiresIn,
      });
    } else {
      autoProvisioned = true;
      const shopInfo = await fetchShopDetailsBestEffort(shopDomain, tokenResult);
      const ownerEmail = syntheticShopifyEmail(shopDomain);
      const displayName = shopDisplayName(shopDomain, shopInfo?.name);
      const trialEndsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

      ownerUser = await prisma.users.findUnique({ where: { email: ownerEmail } });
      if (!ownerUser) {
        ownerUser = await prisma.users.create({
          data: {
            email: ownerEmail,
            full_name: displayName,
            email_verified: true,
            onboarding_completed: true,
            status: 'active',
          },
        });
      } else if (ownerUser.status !== 'active') {
        return res.status(403).json({ success: false, error: 'Workspace account is unavailable.' });
      }

      const existingMembership = await prisma.organization_members.findFirst({
        where: { user_id: ownerUser.id, status: 'active' },
        include: { organizations: true },
      });

      if (existingMembership?.organizations) {
        organization = existingMembership.organizations;
      } else {
        organization = await prisma.organizations.create({
          data: {
            owner_id: ownerUser.id,
            company_name: displayName,
            website_url: shopInfo?.primaryDomain?.url || `https://${shopDomain}`,
            store_url: `https://${shopDomain}`,
            industry: 'Shopify Ecommerce',
            country: shopInfo?.billingAddress?.countryCodeV2 || 'US',
            slug: shopSlug(displayName, ownerUser.id),
          },
        });

        await prisma.organization_members.create({
          data: {
            organization_id: organization.id,
            user_id: ownerUser.id,
            role: 'owner',
            status: 'active',
          },
        });
      }

      await prisma.subscriptions.upsert({
        where: { organization_id: organization.id },
        create: {
          organization_id: organization.id,
          billing_provider: 'shopify',
          shopify_shop_domain: shopDomain,
          plan: 'starter',
          billing_cycle: 'monthly',
          currency: 'USD',
          status: 'trialing',
          trial_ends_at: trialEndsAt,
        },
        update: {
          shopify_shop_domain: shopDomain,
        },
      });

      store = await upsertStore({
        organizationId: organization.id,
        shop: shopDomain,
        accessToken: tokenResult.accessToken,
        grantedScopes: tokenResult.grantedScopes || '',
        expiresIn: tokenResult.expiresIn,
        refreshToken: tokenResult.refreshToken,
        refreshTokenExpiresIn: tokenResult.refreshTokenExpiresIn,
      });

      if (typeof shopInfo?.plan?.partnerDevelopment === 'boolean' && prisma.store_profiles?.upsert) {
        await prisma.store_profiles.upsert({
          where: { store_id: store.id },
          create: { store_id: store.id, plan_partner_development: shopInfo.plan.partnerDevelopment },
          update: { plan_partner_development: shopInfo.plan.partnerDevelopment, updated_at: new Date() },
        }).catch(() => null);
      }
    }

    if (tokenResult?.accessToken && store) {
      // Best-effort verification, webhook reconciliation, and initial sync in background.
      setImmediate(async () => {
        try {
          const { verifyShopifyAuthorization } = require('../services/shopifyAuthorization');
          const { recordIntegrationEvent } = require('../services/integrationLifecycleStore');
          const auth = await verifyShopifyAuthorization(store);
          if (auth.verified) {
            await prisma.stores.update({
              where: { id: store.id },
              data: { granted_scopes: auth.grantedScopes.join(','), authorization_verified_at: auth.verifiedAt },
            });
            await recordIntegrationEvent({
              storeId: store.id,
              type: 'authorization_verified',
              reasonCode: 'CONNECTED',
              observedAt: auth.verifiedAt,
              source: 'shopify_token_exchange',
            });
          }
          const { reconcileShopifyWebhooks } = require('../services/shopifyWebhookService');
          await reconcileShopifyWebhooks(store).catch(() => null);
          await syncShopifyStore(store, { reconcileWebhooks: false, twoPhase: !store.last_synced_at });
        } catch (bgError) {
          logger.warn('shopify_session_exchange_background_sync_failed', {
            store_id: store.id,
            error_type: bgError?.code || bgError?.name || 'sync_error',
          });
        }
      });
    }

    const { generateAccessToken } = require('../utils/tokens');
    const sessions = getSessionSecurity();
    const session = await sessions.startSession(req, res, ownerUser, { method: 'shopify', mfa: false });
    const accessToken = generateAccessToken({
      userId: ownerUser.id,
      email: ownerUser.email,
      tenantId: organization.id,
      sessionId: session.sessionId,
    });

    const cookieBase = buildCookieOptions(req, { path: '/api/v1/auth' });
    const embeddedCookieOpts = {
      ...cookieBase,
      ...(cookieBase.secure ? { sameSite: 'none' } : {}),
      maxAge: Math.max(0, session.refreshMaxAgeMs),
    };
    if (typeof res.cookie === 'function') {
      res.cookie('refresh_token', session.refreshToken, embeddedCookieOpts);
    }

    logger.info('shopify_session_exchanged', {
      organization_id: organization.id,
      store_id: store.id,
      shop_domain: shopDomain,
      auto_provisioned: autoProvisioned,
    });

    return res.status(200).json({
      success: true,
      data: {
        access_token: accessToken,
        user: {
          id: ownerUser.id,
          email: ownerUser.email,
          full_name: ownerUser.full_name,
          email_verified: ownerUser.email_verified,
          onboarding_completed: ownerUser.onboarding_completed,
          organization_id: organization.id,
          role: 'owner',
        },
        organization_id: organization.id,
        shop_domain: shopDomain,
        store_id: store.id,
        auto_provisioned: autoProvisioned,
      },
    });
  } catch (error) {
    next(error);
  }
};

// One OAuth session (reconnect or reauthorization) per store at a time, and
// one-time consumption of each OAuth state. Both live in Postgres
// (coordination.js) so a Redis outage can no longer block merchants from
// connecting or re-authorizing a store.
const OAUTH_SESSION_TTL_SECONDS = 600;
// How long a merchant has to finish on Shopify (sign in, 2-step, approve).
// The replay claim must outlive the state cookie so a state can never be
// accepted after its consumption record has expired.
const OAUTH_COOKIE_MAX_AGE_MS = 30 * 60 * 1000;
const OAUTH_STATE_REPLAY_TTL_SECONDS = 60 * 60;
const OAUTH_COOKIES = ['shopify_state', 'shopify_user', 'shopify_shop', 'oauth_user', 'shopify_organization',
  'shopify_reconnect_store', 'shopify_reconnect_attempt', 'shopify_reauth_store', 'shopify_launch_install'];
const CAPABILITY_ID = /^[a-z][a-z0-9_]{1,40}$/;

function oauthSessionKey(storeId) {
  return `shopify:oauth:session:${storeId}`;
}

/**GET /api/v1/shopify/install, Redirect authenticated merchant to Shopify OAuth.*/

exports.installShopify = async (req, res, next) => {
  try {
    const { shop } = req.query;
    logger.info("install_request", {
      hasUser: Boolean(req.user?.id),
    });

    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({
        success: false,
        error: "Authentication required",
      });
    }

    if (!shop) {
      return res.status(400).json({
        success: false,
        error: "Shop domain is required",
      });
    }

    if (!isValidShopDomain(shop)) {
      return res.status(400).json({
        success: false,
        error: "Invalid Shopify shop domain",
      });
    }
    const normalizedShop = shop.toLowerCase();
    const reconnectAttemptId = crypto.randomUUID();
    const organization = await getOrganizationByUser(userId, req.user.tenantId);
    if (!organization) return res.status(403).json({ success: false, error: "Active organisation membership required." });

    const reconnectStoreId = req.query.store_id;
    const mode = req.query.mode === 'reauthorize' ? 'reauthorize' : (req.query.mode === 'reconnect' || reconnectStoreId !== undefined ? 'reconnect' : 'install');
    let reconnectStore = null;
    let sessionLease = null;
    let scopePlan = null;
    let authorization = null;
    if (mode !== 'install') {
      if (typeof reconnectStoreId !== 'string' || !/^[0-9a-f-]{36}$/i.test(reconnectStoreId)) {
        return res.status(400).json({ success: false, error: `A valid store_id is required to ${mode}.` });
      }
      reconnectStore = await prisma.stores.findFirst({
        where: { id: reconnectStoreId, organization_id: organization.id, platform: 'shopify', shop_domain: normalizedShop, status: { not: 'deleted' } },
      });
      if (!reconnectStore) return res.status(403).json({ success: false, error: `You cannot ${mode} this Shopify store.` });

      if (mode === 'reauthorize') {
        // Capability reauthorization: ask Shopify only for the missing read
        // scopes of the named capabilities; never for anything already granted.
        const requested = String(req.query.capabilities || '').split(',').map(item => item.trim()).filter(Boolean);
        if (!requested.length || requested.length > 12 || !requested.every(item => CAPABILITY_ID.test(item))) {
          return res.status(400).json({ success: false, error: 'capabilities must list the capabilities to authorize.' });
        }
        if (!reconnectStore.access_token) {
          return res.status(409).json({ success: false, error: 'This store must be reconnected before additional access can be granted.', code: 'RECONNECT_REQUIRED' });
        }
        const { reauthorizationScopes } = require('../services/permissionRegistry');
        const { ensureRequests } = require('../services/authorizationRequests');
        const resume = {
          surface: req.query.resume_surface === 'rev' ? 'rev' : 'integrations',
          conversation_id: typeof req.query.conversation_id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.query.conversation_id) ? req.query.conversation_id : undefined,
          question: typeof req.query.question === 'string' ? req.query.question : undefined,
        };
        authorization = await ensureRequests({
          store: reconnectStore, capabilities: requested, trigger: req.query.trigger === 'rev_investigation' ? 'rev_investigation' : 'merchant',
          requestedBy: userId, resume,
        });
        if (!authorization.requests.length) {
          // Nothing to ask Shopify for: already granted, or not grantable.
          return res.status(200).json({
            success: true, redirectUrl: null,
            data: { not_needed: authorization.not_needed, refused: authorization.refused },
          });
        }
        scopePlan = reauthorizationScopes(reconnectStore.granted_scopes, authorization.requests.map(row => row.capability));
      }

      // A merchant who abandoned an attempt (closed the Shopify tab) and clicks
      // again must not be locked out until the lease expires. The signed
      // attempt cookie proves the previous lease is theirs; release it first.
      const previousAttempt = req.signedCookies?.shopify_reconnect_attempt;
      const [previousStoreId, previousOwner] = typeof previousAttempt === 'string' ? previousAttempt.split('.') : [];
      if (previousStoreId === reconnectStore.id && previousOwner) {
        await coordination.releaseLease({ key: oauthSessionKey(reconnectStore.id), owner: previousOwner }).catch(() => false);
      }

      try {
        sessionLease = await coordination.acquireLease(oauthSessionKey(reconnectStore.id), {
          ttlSeconds: OAUTH_SESSION_TTL_SECONDS, purpose: `oauth_${mode}`, metadata: { attempt_id: reconnectAttemptId },
        });
      } catch (leaseError) {
        logger.error('shopify_oauth_session_store_unavailable', { store_id: reconnectStore.id, mode, error_type: leaseError?.code || leaseError?.name });
        return res.status(503).json({ success: false, error: `${mode === 'reconnect' ? 'Reconnect' : 'Authorization'} is temporarily unavailable.` });
      }
      if (!sessionLease) return res.status(409).json({ success: false, error: 'A Shopify authorization session is already in progress for this store.' });

      if (mode === 'reconnect') {
        const { recordIntegrationEvent } = require('../services/integrationLifecycleStore');
        const transition = await recordIntegrationEvent({ storeId: reconnectStore.id, type: 'reconnect_started', source: 'merchant_oauth', eventReference: `reconnect:${userId}:${Date.now()}` });
        if (!transition.accepted) {
          await coordination.releaseLease(sessionLease).catch(() => false);
          return res.status(409).json({ success: false, error: 'Reconnect state could not be started safely.' });
        }
      }
    }

    const state = generateState(userId);
    const cookieOptions = {
      ...buildCookieOptions(req),
      maxAge: OAUTH_COOKIE_MAX_AGE_MS,
      signed: true,
    };

    res.cookie("oauth_user", userId, cookieOptions);

    res.cookie("shopify_state", state, cookieOptions);

    res.cookie("shopify_user", userId, cookieOptions);
    res.cookie("shopify_organization", organization.id, cookieOptions);
    res.cookie("shopify_shop", normalizedShop, cookieOptions);
    if (reconnectStore && mode === 'reconnect') {
      res.cookie('shopify_reconnect_store', reconnectStore.id, cookieOptions);
    }
    if (reconnectStore && mode === 'reauthorize') {
      res.cookie('shopify_reauth_store', reconnectStore.id, cookieOptions);
    }
    if (sessionLease) {
      // The lease owner token: only this OAuth attempt can release the session.
      res.cookie('shopify_reconnect_attempt', `${reconnectStore.id}.${sessionLease.owner}`, cookieOptions);
    }

    const installUrl = buildInstallUrl({
      shop: normalizedShop,
      state,
      scopePlan,
      req,
    });
    if (mode === 'reauthorize') {
      logger.info('shopify_reauthorization_started', {
        store_id: reconnectStore.id,
        capabilities: authorization.requests.map(row => row.capability),
        added_scopes: scopePlan.added,
      });
    }

    return res.status(200).json({
      success: true,
      redirectUrl: installUrl,
      ...(mode === 'reauthorize' ? {
        data: {
          requests: authorization.requests.map(row => require('../services/authorizationRequests').publicRequest(row)),
          added_scopes: scopePlan.added,
          refused: authorization.refused,
        },
      } : {}),
    });

  } catch (error) {
    next(error);
  }
};

exports.startShopify = async (req, res, next) => {
  try {
    res.cookie("oauth_user", req.user.id, {
      signed: true,
      ...buildCookieOptions(req),
      maxAge: OAUTH_COOKIE_MAX_AGE_MS,
    });

    return res.status(200).json({
      success: true,
    });
  } catch (error) {
    next(error);
  }
};

exports.retryShopifySetup = async (req, res, next) => {
  try {
    const requestedStoreId = req.body?.store_id;
    if (requestedStoreId !== undefined &&
      (typeof requestedStoreId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestedStoreId))) {
      return res.status(400).json({ success: false, error: 'Invalid Shopify store ID' });
    }

    const organization = await getOrganizationByUser(req.user.id, req.user.tenantId);
    if (!organization) {
      return res.status(404).json({ success: false, error: 'Organization not found' });
    }

    const store = await prisma.stores.findFirst({
      where: {
        ...(requestedStoreId ? { id: requestedStoreId } : {}),
        organization_id: organization.id,
        platform: 'shopify',
        access_token: { not: null },
        status: { notIn: ['inactive', 'deleted'] },
      },
      orderBy: { installed_at: 'desc' },
    });
    if (!store) {
      return res.status(404).json({ success: false, error: 'Connected Shopify store not found' });
    }
    if (store.status === 'syncing' && store.updated_at &&
      Date.now() - store.updated_at.getTime() < 15 * 60 * 1000) {
      return res.status(409).json({ success: false, error: 'Shopify setup is already in progress' });
    }

    logger.info('shopify_setup_retry_accepted', { store_id: store.id });
    syncShopifyStore(store).catch((error) => {
      logger.error('shopify_setup_retry_failed', {
        store_id: store.id,
        error_type: error.code || error.name || 'sync_error',
        http_status: error.status || error.response?.status || null,
        network_code: error.networkCode || error.code || null,
        shopify_errors: error.shopifyErrors || [],
      });
    });
    return res.status(202).json({
      success: true,
      data: { store_id: store.id, setup_status: 'in_progress' },
    });
  } catch (error) {
    next(error);
  }
};

exports.disconnectShopify = async (req, res, next) => {
  try {
    const storeId = req.body?.store_id;
    if (typeof storeId !== 'string' || !/^[0-9a-f-]{36}$/i.test(storeId)) {
      return res.status(400).json({ success: false, error: 'A valid store_id is required.' });
    }
    const organization = await getOrganizationByUser(req.user.id, req.user.tenantId);
    if (!organization) return res.status(403).json({ success: false, error: 'Active organisation membership required.' });
    const store = await prisma.stores.findFirst({ where: { id: storeId, organization_id: organization.id, platform: 'shopify' } });
    if (!store) return res.status(404).json({ success: false, error: 'Shopify store not found.' });
    const { recordIntegrationEvent } = require('../services/integrationLifecycleStore');
    const result = await recordIntegrationEvent({ storeId, type: 'merchant_disconnected', reasonCode: 'MERCHANT_DISCONNECTED', source: 'merchant_api', eventReference: `disconnect:${req.user.id}:${Date.now()}` });
    if (!result.accepted) return res.status(409).json({ success: false, error: 'The integration state changed; refresh before disconnecting.' });
    return res.status(200).json({ success: true, data: { store_id: storeId, connection_state: 'disconnected', reason_code: 'MERCHANT_DISCONNECTED' } });
  } catch (error) { next(error); }
};

/**GET /api/v1/shopify/callback, Handle Shopify OAuth callback.*/
exports.shopifyCallback = async (req, res, next) => {
  const requestId = crypto.randomUUID();
  let stage = 'oauth_configuration';
  let frontendOrigin = null;
  const logStage = (outcome, details = {}) => {
    logger.info('shopify_callback_stage', {
      request_id: requestId,
      stage,
      outcome,
      ...details,
    });
  };

  // A rejected callback sends the merchant back to the Dashboard with a reason
  // instead of leaving them on a raw JSON page. Nothing is exchanged or saved
  // on these paths, and the Dashboard first checks whether the store is in
  // fact connected (for example a reloaded success page) before showing the
  // reason with a way to try again.
  const rejectCallback = (status, reason, body) => {
    logStage('failed', { reason });
    if (!frontendOrigin) return res.status(status).json({ success: false, ...body, stage, reference: requestId });
    const frontendUrl = new URL('/dashboard/integrations', frontendOrigin);
    frontendUrl.searchParams.set('shopify', 'error');
    frontendUrl.searchParams.set('reason', reason);
    frontendUrl.searchParams.set('stage', stage);
    frontendUrl.searchParams.set('reference', requestId);
    if (typeof req.query?.shop === 'string' && isValidShopDomain(req.query.shop)) {
      frontendUrl.searchParams.set('shop', req.query.shop.toLowerCase());
    }
    return res.redirect(frontendUrl.toString());
  };

  try {
    logStage('started');
    const { redirectUri, apiVersion, backendHost, frontendUrl: configuredFrontendUrl } = getShopifyOAuthConfig();
    frontendOrigin = configuredFrontendUrl;
    logStage('completed', {
      redirect_host: new URL(redirectUri).host,
      redirect_path: new URL(redirectUri).pathname,
      backend_host: backendHost,
      frontend_host: new URL(configuredFrontendUrl).host,
      api_version: apiVersion,
    });

    const {
      code,
      shop,
      state,
      hmac,
      error: authorizationError,
    } = req.query;

    if (authorizationError === 'access_denied') {
      const reconnectStoreId = req.signedCookies?.shopify_reconnect_store;
      if (reconnectStoreId) {
        const { recordIntegrationEvent } = require('../services/integrationLifecycleStore');
        await recordIntegrationEvent({ storeId: reconnectStoreId, type: 'reconnect_failed', reasonCode: 'OAUTH_CANCELLED', source: 'merchant_oauth' }).catch(() => null);
      }
      const reauthStoreId = req.signedCookies?.shopify_reauth_store;
      if (reauthStoreId) {
        // The merchant declined additional access. The existing connection is
        // untouched; the request is closed so it is not re-asked automatically.
        const { declinePending } = require('../services/authorizationRequests');
        await declinePending({ storeId: reauthStoreId, reason: 'merchant_cancelled' }).catch(() => 0);
      }
      for (const name of OAUTH_COOKIES) {
        res.clearCookie(name, { ...buildCookieOptions(req), path: '/' });
      }
      const frontendUrl = new URL('/dashboard/integrations?shopify=cancelled', configuredFrontendUrl);
      if (reauthStoreId) frontendUrl.searchParams.set('authorization', 'declined');
      return res.redirect(frontendUrl.toString());
    }

    // Validate required parameters
    stage = 'callback_parameters';
    logStage('started', { query_keys: Object.keys(req.query || {}) });
    if (!code || !shop || !state || !hmac) {
      return rejectCallback(400, 'invalid_callback', { error: 'Missing required Shopify callback parameters' });
    }
    logStage('completed');

    // Validate shop domain
    stage = 'shop_domain_validation';
    logStage('started');
    if (!isValidShopDomain(shop)) {
      return rejectCallback(400, 'invalid_callback', { error: 'Invalid Shopify shop domain' });
    }
    const normalizedShop = shop.toLowerCase();
    logStage('completed', { shop_domain: normalizedShop });

    // Verify Shopify HMAC
    stage = 'hmac_validation';
    logStage('started', { api_secret_configured: Boolean(process.env.SHOPIFY_API_SECRET) });
    if (!verifyHmac(req.query)) {
      return rejectCallback(400, 'invalid_callback', { error: 'Invalid Shopify HMAC' });
    }
    logStage('completed');

    stage = 'oauth_state_validation';
    logStage('started');
    const stateContext = getStateContext(state, req.signedCookies, req.cookies);
    const { storedState, userId } = stateContext;
    const decodedUserId = stateContext.decodedState?.userId;
    const isLaunchInstall = req.signedCookies?.shopify_launch_install === '1' && !userId;

    if (!storedState) {
      return rejectCallback(400, 'session_expired', { error: 'OAuth session expired' });
    }

    if (isLaunchInstall) {
      if (decodedUserId) {
        return rejectCallback(400, 'session_expired', { error: 'OAuth session expired' });
      }
    } else if (!userId || !decodedUserId || decodedUserId !== userId) {
      return rejectCallback(400, 'session_expired', { error: 'OAuth session expired' });
    }

    // Bind this authorization attempt to the exact shop that initiated it.
    if (req.signedCookies?.shopify_shop !== normalizedShop) {
      return rejectCallback(400, 'shop_mismatch', { error: 'Invalid OAuth shop' });
    }

    // Verify OAuth state (a newer attempt in another tab replaces the cookie).
    if (!isStateAccepted(storedState, state)) {
      return rejectCallback(400, 'session_replaced', { error: 'Invalid OAuth state' });
    }
    logStage('completed', { user_id_present: Boolean(userId), launch_install: isLaunchInstall });

    // Reject callbacks for accounts without an active organization before consuming the one-use code.
    stage = 'organization_lookup';
    let organization = null;
    let launchOwnerUser = null;
    if (!isLaunchInstall) {
      organization = await getOrganizationByUser(userId, req.signedCookies?.shopify_organization || undefined);
      if (!organization) {
        return rejectCallback(404, 'workspace_not_found', { error: 'Organization not found' });
      }
    }

    // Atomically consume OAuth state across backend instances (one Postgres
    // row per state digest). Fail closed: if the replay store cannot answer,
    // the one-use code is never exchanged.
    stage = 'oauth_replay_guard';
    const stateDigest = crypto.createHash('sha256').update(state).digest('hex');
    let replayClaim;
    try {
      replayClaim = await coordination.claimOnce(`shopify:oauth:consumed:${stateDigest}`, {
        ttlSeconds: OAUTH_STATE_REPLAY_TTL_SECONDS, purpose: 'oauth_state', metadata: { request_id: requestId },
      });
    } catch (replayStoreError) {
      logger.warn('shopify_oauth_replay_store_unavailable', { request_id: requestId, error_type: replayStoreError?.code || replayStoreError?.name });
      return rejectCallback(503, 'verification_unavailable', { error: 'OAuth verification temporarily unavailable' });
    }
    if (!replayClaim) {
      return rejectCallback(409, 'already_processed', { error: 'OAuth authorization already processed' });
    }

    // Exchange authorization code for access token
    stage = 'access_token_exchange';
    logStage('started', { shop_domain: normalizedShop });
    const tokenResult = await exchangeAccessToken(normalizedShop, code);
    const { accessToken, grantedScopes, expiresIn, refreshToken, refreshTokenExpiresIn } = tokenResult;
    logger.info('shopify_oauth_scopes_granted', { shop_domain: normalizedShop, granted_scope_count: grantedScopes.split(',').filter(Boolean).length });
    logStage('completed', { access_token_received: Boolean(accessToken) });

    let launchShopInfo = null;
    if (isLaunchInstall) {
      stage = 'workspace_provisioning';
      const provisioned = await provisionShopifyWorkspace({ shopDomain: normalizedShop, tokenResult });
      organization = provisioned.organization;
      launchOwnerUser = provisioned.ownerUser;
      launchShopInfo = provisioned.shopInfo;
    }

    // Shopify grants the intersection of what the app version declares and what
    // the authorize URL asked for, and it reports the result without complaint.
    // Nothing compared the two, so a store could reconnect into a narrower grant
    // than requested and every screen would report success: the grant was simply
    // read-only, the pixel could never be installed, and no log said why. Compare
    // them here, record the delta on the store, and say it out loud.
    const grantedSet = new Set(String(grantedScopes || '').split(',').map(scope => scope.trim()).filter(Boolean));
    // `scopePlan` belongs to the install handler, not here: the callback only
    // knows the shop. Comparing against the shop's base request still catches
    // the failure that mattered (a configured scope the grant never received),
    // and a capability reauthorization tracks its own added scopes separately.
    const { scope: askedScope } = requestedScopes({ shop: normalizedShop });
    const askedScopes = String(askedScope || '').split(',').map(scope => scope.trim()).filter(Boolean);
    const ungrantedScopes = askedScopes.filter(scope => !grantedSet.has(scope));
    // Only write scopes are interesting here. A read scope the request no longer
    // asks for is noise; a write scope nobody currently requests is the residue
    // of an older grant and is exactly what produced this bug report.
    const grantedButNotAsked = [...grantedSet].filter(scope => scope.startsWith('write_') && !askedScopes.includes(scope));
    if (ungrantedScopes.length) {
      logger.warn('shopify_oauth_scopes_shortfall', {
        shop_domain: normalizedShop,
        ungranted_scopes: ungrantedScopes,
        // The usual causes, named so an operator does not have to guess: the app
        // version does not declare the scope, or the running build predates the
        // env var that asks for it.
        hint: 'Approve the scopes on this store\'s app version and redeploy the backend that requests them.',
      });
    }
    if (grantedButNotAsked.length) {
      // A grant wider than the current request is a stale grant, not an error:
      // the merchant approved scopes the requests no longer ask for. Record it so
      // "why does this store have write_discounts" has an answer.
      logger.info('shopify_oauth_scopes_stale', { shop_domain: normalizedShop, granted_but_not_asked: grantedButNotAsked });
    }


    // Create or update connected store
    stage = 'store_persistence';
    logStage('started', { shop_domain: shop });
    const store = await upsertStore({
      organizationId: organization.id,
      shop: normalizedShop,
      accessToken,
      grantedScopes,
      expiresIn,
      refreshToken,
      refreshTokenExpiresIn,
    });
    if (typeof launchShopInfo?.plan?.partnerDevelopment === 'boolean' && prisma.store_profiles?.upsert) {
      await prisma.store_profiles.upsert({
        where: { store_id: store.id },
        create: { store_id: store.id, plan_partner_development: launchShopInfo.plan.partnerDevelopment },
        update: { plan_partner_development: launchShopInfo.plan.partnerDevelopment, updated_at: new Date() },
      }).catch(() => null);
    }
    logStage('completed', { store_id: store.id });

    stage = 'authorization_verification';
    const { verifyShopifyAuthorization } = require('../services/shopifyAuthorization');
    const { recordIntegrationEvent } = require('../services/integrationLifecycleStore');
    const authorization = await verifyShopifyAuthorization(store);
    if (!authorization.verified) {
      const eventType = authorization.reasonCode === 'PERMISSIONS_MISSING' ? 'permissions_missing'
        : authorization.reasonCode === 'AUTHORIZATION_EXPIRED' ? 'authorization_expired'
          : authorization.reasonCode === 'AUTHORIZATION_REQUIRED' ? 'authorization_required' : 'reconnect_failed';
      await recordIntegrationEvent({ storeId: store.id, type: eventType, reasonCode: authorization.reasonCode, source: 'shopify_oauth', eventReference: `oauth:${requestId}:authorization` });
      const frontendUrl = new URL('/dashboard/integrations', configuredFrontendUrl);
      frontendUrl.searchParams.set('shopify', 'reconnect_failed');
      frontendUrl.searchParams.set('reason', authorization.reasonCode);
      frontendUrl.searchParams.set('shop', normalizedShop);
      return res.redirect(frontendUrl.toString());
    }
    await prisma.stores.update({
      where: { id: store.id },
      data: { granted_scopes: authorization.grantedScopes.join(','), authorization_verified_at: authorization.verifiedAt },
    });
    await recordIntegrationEvent({ storeId: store.id, type: 'authorization_verified', reasonCode: 'CONNECTED', observedAt: authorization.verifiedAt, source: 'shopify_oauth', eventReference: `oauth:${requestId}:verified` });

    // Resolve capability requests from Shopify's verified scopes — not from
    // the redirect. Approved capabilities resume through the sync started
    // below, which re-evaluates every blocked domain against live scopes.
    stage = 'authorization_request_resolution';
    let authorizationOutcome = { approved: [], declined: [] };
    try {
      const { resolveWithGrantedScopes } = require('../services/authorizationRequests');
      authorizationOutcome = await resolveWithGrantedScopes({ storeId: store.id, grantedScopes: authorization.grantedScopes, viaOAuth: true });
    } catch (resolutionError) {
      logger.warn('shopify_authorization_requests_unresolved', { store_id: store.id, error_type: resolutionError?.code || resolutionError?.name });
    }

    stage = 'webhook_reconciliation';
    let webhookSetupComplete = false;
    try {
      const { reconcileShopifyWebhooks } = require('../services/shopifyWebhookService');
      await reconcileShopifyWebhooks(store);
      webhookSetupComplete = true;
    } catch (webhookError) {
      logger.warn('shopify_reconnect_webhooks_incomplete', { store_id: store.id, error_type: webhookError.code || webhookError.name || 'webhook_error' });
      await recordIntegrationEvent({ storeId: store.id, type: 'webhook_failed', reasonCode: 'WEBHOOK_REGISTRATION_FAILED', source: 'shopify_oauth', eventReference: `oauth:${requestId}:webhooks` });
    }
    try {
      const { ensureBillingWebhookSubscription } = require('../services/shopifyBilling');
      if (typeof ensureBillingWebhookSubscription === 'function') {
        await ensureBillingWebhookSubscription(store).catch(() => null);
      }
    } catch {
      // Non-fatal: billing sync & scheduler still keep subscriptions updated.
    }
    try {
      const { reconcilePixelState } = require('../services/pixelConnectionService');
      if (typeof reconcilePixelState === 'function') {
        await reconcilePixelState(prisma, store).catch(() => null);
      }
    } catch {
      // Non-fatal: pixel state is reconciled best-effort on reconnect.
    }

    stage = 'sync_recovery';
    logStage('started', { store_id: store.id });
    // The response reports authorization/recovery progress, never initial-sync
    // completion. The sync owns its distributed lock and durable lifecycle.
    syncShopifyStore(store, { reconcileWebhooks: false, twoPhase: !store.last_synced_at }).catch((error) => {
      logger.error('shopify_sync_failed', {
        store_id: store?.id,
        error_type: error?.code || error?.name || 'sync_error',
      });
    });

    // Clear OAuth cookies
    stage = 'oauth_cookie_cleanup';
    logStage('started');
    res.clearCookie("shopify_state", {
      ...buildCookieOptions(req),
      path: "/",
    });

    res.clearCookie("shopify_organization", { ...buildCookieOptions(req), path: "/" });
    res.clearCookie("shopify_shop", { ...buildCookieOptions(req), path: "/" });

    res.clearCookie("shopify_user", {
      ...buildCookieOptions(req),
      path: "/",
    });

    res.clearCookie("oauth_user", {
     ...buildCookieOptions(req),
      path: "/",
     });
    for (const name of ['shopify_reconnect_store', 'shopify_reconnect_attempt', 'shopify_reauth_store', 'shopify_launch_install']) {
      res.clearCookie(name, { ...buildCookieOptions(req), path: '/' });
    }
    logStage('completed');

    if (isLaunchInstall && launchOwnerUser) {
      stage = 'launch_session_bootstrap';
      const sessions = getSessionSecurity();
      const session = await sessions.startSession(req, res, launchOwnerUser, { method: 'shopify', mfa: false });
      const cookieOpts = {
        ...buildCookieOptions(req, { path: '/api/v1/auth' }),
        maxAge: Math.max(0, session.refreshMaxAgeMs),
      };
      if (typeof res.cookie === 'function') {
        res.cookie('refresh_token', session.refreshToken, cookieOpts);
      }
      const launchUrl = new URL('/dashboard', configuredFrontendUrl);
      launchUrl.searchParams.set('shopify', 'connected');
      launchUrl.searchParams.set('shop', normalizedShop);
      logStage('completed', { redirect_host: launchUrl.host, launch_install: true });
      return res.redirect(launchUrl.toString());
    }

    // Redirect merchant back to frontend. A Rev-initiated authorization
    // returns to the conversation that needed it so the investigation resumes.
    stage = 'frontend_redirect';
    logStage('started', { frontend_url_configured: Boolean(process.env.FRONTEND_URL) });
    const revResume = authorizationOutcome.approved.find(request => request.resume?.surface === 'rev');
    const frontendUrl = revResume
      ? new URL(/^[0-9a-f-]{36}$/i.test(String(revResume.resume.conversation_id || '')) ? `/dashboard/rev-intell/${revResume.resume.conversation_id}` : '/dashboard/rev-intell', configuredFrontendUrl)
      : new URL('/dashboard/integrations', configuredFrontendUrl);
    frontendUrl.searchParams.set('shopify', webhookSetupComplete ? 'authorized' : 'recovery_pending');
    frontendUrl.searchParams.set('shop', normalizedShop);
    if (authorizationOutcome.approved.length || authorizationOutcome.declined.length) {
      frontendUrl.searchParams.set('authorization', authorizationOutcome.declined.length ? 'partially_granted' : 'approved');
      frontendUrl.searchParams.set('capabilities', authorizationOutcome.approved.map(request => request.capability).join(','));
      if (revResume) frontendUrl.searchParams.set('authorization_request', revResume.id);
    }
    if (!['http:', 'https:'].includes(frontendUrl.protocol)) {
      const error = new Error('Frontend URL must use HTTP or HTTPS.');
      error.code = 'SHOPIFY_FRONTEND_URL_INVALID';
      throw error;
    }
    logStage('completed', { redirect_host: frontendUrl.host });
    return res.redirect(frontendUrl.toString());
  } catch (error) {
    const reconnectStoreId = req.signedCookies?.shopify_reconnect_store;
    if (reconnectStoreId) {
      const { recordIntegrationEvent } = require('../services/integrationLifecycleStore');
      await recordIntegrationEvent({ storeId: reconnectStoreId, type: 'reconnect_failed', reasonCode: stage === 'store_persistence' ? 'BACKEND_FAILURE' : 'TOKEN_EXCHANGE_FAILED', source: 'shopify_oauth', eventReference: `oauth:${requestId}:failed` }).catch(() => null);
    }
    const errorType = error.code || error.name || 'shopify_callback_error';
    logStage('failed', { error_type: errorType });
    logger.error('shopify_callback_failed', {
      request_id: requestId,
      stage,
      shop_domain: typeof req.query?.shop === 'string' ? req.query.shop : null,
      error_type: errorType,
      prisma_code: typeof error.code === 'string' && error.code.startsWith('P') ? error.code : null,
      prisma_model: typeof error.meta?.modelName === 'string' ? error.meta.modelName : undefined,
      prisma_table: typeof error.meta?.table === 'string' ? error.meta.table : undefined,
      prisma_field: typeof error.meta?.field_name === 'string' ? error.meta.field_name : undefined,
      prisma_target: Array.isArray(error.meta?.target) || typeof error.meta?.target === 'string'
        ? error.meta.target
        : undefined,
      provider_status: error.providerStatus || error.response?.status || null,
      missing_config: error.missingConfig || undefined,
      configured_api_version: error.configuredApiVersion || undefined,
    });
    if (frontendOrigin) {
      for (const name of OAUTH_COOKIES) {
        res.clearCookie(name, { ...buildCookieOptions(req), path: '/' });
      }
      const frontendUrl = new URL('/dashboard/integrations', frontendOrigin);
      frontendUrl.searchParams.set('shopify', 'error');
      frontendUrl.searchParams.set('reason', 'connection_failed');
      frontendUrl.searchParams.set('stage', stage);
      frontendUrl.searchParams.set('reference', requestId);
      if (typeof req.query?.shop === 'string' && isValidShopDomain(req.query.shop)) {
        frontendUrl.searchParams.set('shop', req.query.shop.toLowerCase());
      }
      return res.redirect(frontendUrl.toString());
    }
    return res.status(error.statusCode || 500).json({
      success: false,
      error: 'Shopify installation could not be completed',
      stage,
      reference: requestId,
    });
  } finally {
    // Release the per-store OAuth session lease, only if this attempt owns it.
    const attempt = req.signedCookies?.shopify_reconnect_attempt;
    const [sessionStoreId, sessionOwner] = typeof attempt === 'string' ? attempt.split('.') : [];
    if (sessionStoreId && sessionOwner && /^[0-9a-f-]{36}$/i.test(sessionStoreId)) {
      try {
        await coordination.releaseLease({ key: oauthSessionKey(sessionStoreId), owner: sessionOwner });
      } catch (lockError) {
        logger.warn('shopify_oauth_session_release_failed', { store_id: sessionStoreId, error_type: lockError.code || lockError.name });
      }
    }
  }
};
