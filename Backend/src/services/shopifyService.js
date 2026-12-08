const { requireMembership } = require('../utils/organizationContext');
const axios = require("axios");
const crypto = require('crypto');

const dbConfig = require("../configs/database");
const prisma = dbConfig.prisma;

const { encrypt, decrypt } = require("../utils/encryption");
const logger = require('../utils/logger');
const { isValidShopDomain } = require('../utils/shopify');
const { shopifyAppForShop } = require('../utils/shopifyApps');
const { usesExpiringTokens, tokenFromResponse, tokenColumns } = require('./shopifyTokens');

function createStoreTrackingKey(storeId) {
  const secret = process.env.EVENT_TRACKING_SECRET || process.env.JWT_SECRET;
  if (!secret) throw new Error('EVENT_TRACKING_SECRET or JWT_SECRET is required.');
  const signature = crypto.createHmac('sha256', secret).update(storeId).digest('hex');
  return `${storeId}.${signature}`;
}

/**
 * Exchange a Shopify authorization code for an offline access token.
 * Pilot apps (and the main app when SHOPIFY_EXPIRING_OFFLINE_TOKENS=true) ask
 * for an expiring token (expiring=1) and get a refresh token with it.
 */
const exchangeAccessToken = async (shop, code) => {
  try {
    const missingConfig = ['SHOPIFY_API_KEY', 'SHOPIFY_API_SECRET']
      .filter((name) => !String(process.env[name] || '').trim());
    if (missingConfig.length) {
      const error = new Error('Shopify OAuth credentials are not configured.');
      error.code = 'SHOPIFY_OAUTH_CREDENTIALS_MISSING';
      error.missingConfig = missingConfig;
      throw error;
    }
    if (!isValidShopDomain(shop)) {
      const error = new Error('Shopify shop domain is invalid.');
      error.code = 'SHOPIFY_SHOP_DOMAIN_INVALID';
      throw error;
    }

    const app = shopifyAppForShop(shop);
    const expiring = usesExpiringTokens(shop);
    const response = await axios.post(
      `https://${shop}/admin/oauth/access_token`,
      {
        client_id: app.apiKey,
        client_secret: app.apiSecret,
        code,
        ...(expiring ? { expiring: 1 } : {}),
      },
      {
        headers: {
          "Content-Type": "application/json",
        },
        timeout: 10000,
      }
    );

    if (!response.data?.access_token) {
      const error = new Error("Shopify did not return an access token.");
      error.code = 'SHOPIFY_ACCESS_TOKEN_MISSING';
      throw error;
    }

    logger.info('shopify_token_exchange_succeeded', {
      shop_domain: shop,
      access_token_received: true,
      pilot_app: app.pilot,
      granted_scopes_present: Boolean(response.data.scope),
      expiring_token: Boolean(response.data.refresh_token),
    });
    if (expiring && !response.data.refresh_token) {
      // Asked for an expiring token but got a permanent one: still usable.
      logger.warn('shopify_expiring_token_not_returned', { shop_domain: shop, pilot_app: app.pilot });
    }
    return tokenFromResponse(response.data);
  } catch (error) {
    logger.error('shopify_token_exchange_failed', {
      error_type: error.code || error.name || 'shopify_exchange_error',
      provider_status: error.response?.status || null,
      provider_error: typeof error.response?.data?.error === 'string'
        ? error.response.data.error
        : undefined,
      missing_config: error.missingConfig || undefined,
    });

    const exchangeError = new Error('Failed to exchange Shopify authorization code.');
    exchangeError.code = error.code || 'SHOPIFY_TOKEN_EXCHANGE_FAILED';
    exchangeError.providerStatus = error.response?.status || null;
    exchangeError.missingConfig = error.missingConfig;
    throw exchangeError;
  }
};

/**
 * Exchange a Shopify App Bridge session token (`id_token`) for an offline
 * Admin API access token using Shopify's OAuth 2.0 Token Exchange flow.
 */
const exchangeSessionTokenForOfflineToken = async (shop, idToken) => {
  try {
    if (!isValidShopDomain(shop)) {
      const error = new Error('Shopify shop domain is invalid.');
      error.code = 'SHOPIFY_SHOP_DOMAIN_INVALID';
      throw error;
    }

    const app = shopifyAppForShop(shop);
    if (!app.apiKey || !app.apiSecret) {
      const error = new Error('Shopify OAuth credentials are not configured.');
      error.code = 'SHOPIFY_OAUTH_CREDENTIALS_MISSING';
      throw error;
    }

    const expiring = usesExpiringTokens(shop);
    const body = new URLSearchParams({
      client_id: app.apiKey,
      client_secret: app.apiSecret,
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token: idToken,
      subject_token_type: 'urn:ietf:params:oauth:token-type:id_token',
      requested_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token',
      ...(expiring ? { expiring: '1' } : {}),
    });

    const response = await axios.post(
      `https://${shop}/admin/oauth/access_token`,
      body.toString(),
      {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        timeout: 10000,
        maxRedirects: 0,
      }
    );

    if (!response.data?.access_token) {
      const error = new Error('Shopify did not return an offline access token.');
      error.code = 'SHOPIFY_ACCESS_TOKEN_MISSING';
      throw error;
    }

    return tokenFromResponse(response.data);
  } catch (error) {
    logger.error('shopify_session_token_exchange_failed', {
      shop_domain: shop,
      error_type: error.code || error.name || 'token_exchange_error',
      provider_status: error.response?.status || null,
    });
    const exchangeError = new Error('Failed to exchange Shopify session token.');
    exchangeError.code = error.code || 'SHOPIFY_SESSION_TOKEN_EXCHANGE_FAILED';
    exchangeError.providerStatus = error.response?.status || null;
    throw exchangeError;
  }
};

/**Get organization that belongs to the authenticated user.*/
const getOrganizationByUser = async (userId, organizationId) => {
  const member = await requireMembership(prisma, userId, organizationId);
  return prisma.organizations.findUnique({ where: { id: member.organization_id } });
};

/**Create or update a Shopify store.*/
const upsertStore = async ({
  organizationId,
  shop,
  accessToken,
  grantedScopes = '',
  expiresIn = null,
  refreshToken = null,
  refreshTokenExpiresIn = null,
}) => {
  // Expiring tokens store their refresh token and expiry times; a permanent
  // token clears them, so a store never refreshes with a stale pair.
  const tokens = tokenColumns({ accessToken, expiresIn, refreshToken, refreshTokenExpiresIn });
  const store = await prisma.stores.upsert({
    where: {
      organization_id_shop_domain: {
        organization_id: organizationId,
        shop_domain: shop,
      },
    },

    update: {
      platform: "shopify",
      ...tokens,
      granted_scopes: grantedScopes,
      status: "active",
      integration_state: "reconnecting",
      integration_reason_code: "AUTHORIZATION_REQUIRED",
      integration_changed_at: new Date(),
      integration_version: { increment: 1 },
      initial_sync_status: "queued",
      recovery_status: "recovering",
      sync_error_code: null,
      sync_consecutive_failures: 0,
      sync_next_attempt_at: null,
      sync_last_failure_class: null,
      updated_at: new Date(),
    },

    create: {
      organization_id: organizationId,
      platform: "shopify",
      shop_domain: shop,
      ...tokens,
      granted_scopes: grantedScopes,
      status: "active",
      integration_state: "reconnecting",
      integration_reason_code: "AUTHORIZATION_REQUIRED",
      integration_changed_at: new Date(),
      initial_sync_status: "queued",
      recovery_status: "recovering",
      installed_at: new Date(),
    },
  });

  if (!store.public_tracking_key) {
    return prisma.stores.update({
      where: { id: store.id },
      data: { public_tracking_key: createStoreTrackingKey(store.id) },
    });
  }
  return store;
};

/**Retrieve decrypted Shopify access token. Use this whenever making Shopify API requests.*/
const getStoreAccessToken = (store) => {
  if (!store.access_token) {
    throw new Error("Store does not have an access token.");
  }

  return decrypt(store.access_token);
};

/*Fire-and-forget background synchronization.*/
const syncShopifyStore = async (store, options = {}) => {
  try {
    logger.info('shopify_sync_started', { shop_domain: store.shop_domain });
    const { syncShopifyStore: runSync } = require('./shopifySync');
    return await runSync(store, options);
  } catch (error) {
    logger.error('shopify_sync_failed', {
      store_id: store.id,
      error_type: error.code || error.name || 'shopify_sync_error',
    });
    throw error;
  }
};

module.exports = {
  exchangeAccessToken,
  exchangeSessionTokenForOfflineToken,
  getOrganizationByUser,
  upsertStore,
  getStoreAccessToken,
  syncShopifyStore,
};
