const crypto = require('crypto');
const {
  isValidShopDomain,
  generateState,
  buildInstallUrl,
  requestedScopes,
  verifyHmac,
  getStateContext,
  isStateAccepted,
  getShopifyOAuthConfig,
} = require('../utils/shopify');
const logger = require('../utils/logger');
const { buildCookieOptions } = require('../utils/cookieOptions');

const {exchangeAccessToken,getOrganizationByUser,upsertStore,syncShopifyStore,} = require("../services/shopifyService");
const { prisma } = require('../configs/database');
const coordination = require('../services/coordination');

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
  'shopify_reconnect_store', 'shopify_reconnect_attempt', 'shopify_reauth_store'];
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

    if (!storedState) {
      return rejectCallback(400, 'session_expired', { error: 'OAuth session expired' });
    }

    if (!userId || !decodedUserId || decodedUserId !== userId) {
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
    logStage('completed', { user_id_present: true });

    // Reject callbacks for accounts without an active organization before consuming the one-use code.
    stage = 'organization_lookup';
    const organization = await getOrganizationByUser(userId, req.signedCookies?.shopify_organization || undefined);
    if (!organization) {
      return rejectCallback(404, 'workspace_not_found', { error: 'Organization not found' });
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
    const { accessToken, grantedScopes, expiresIn, refreshToken, refreshTokenExpiresIn } = await exchangeAccessToken(normalizedShop, code);
    logger.info('shopify_oauth_scopes_granted', { shop_domain: normalizedShop, granted_scope_count: grantedScopes.split(',').filter(Boolean).length });
    logStage('completed', { access_token_received: Boolean(accessToken) });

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

    stage = 'sync_recovery';
    logStage('started', { store_id: store.id });
    // The response reports authorization/recovery progress, never initial-sync
    // completion. The sync owns its distributed lock and durable lifecycle.
    syncShopifyStore(store, { reconcileWebhooks: false }).catch((error) => {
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
    for (const name of ['shopify_reconnect_store', 'shopify_reconnect_attempt', 'shopify_reauth_store']) {
      res.clearCookie(name, { ...buildCookieOptions(req), path: '/' });
    }
    logStage('completed');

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
