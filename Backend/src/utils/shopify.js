const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { firstPartyApiHosts, requestHostname } = require("./publicApiHost");
const { shopifyAppForShop } = require("./shopifyApps");
const { REQUIRED_BASELINE_SCOPES } = require("../services/shopifyAuthorization");

// Dead scopes removed during 2026 Shopify App Store scope hygiene: no active
// readers or writers exist for these scopes in merged Revluma code.
const UNUSED_REMOVED_SCOPES = new Set([
  'read_analytics',
  'read_assigned_fulfillment_orders',
  'read_fulfillments',
  'read_payment_terms',
  'read_price_rules',
  'read_shopify_payments_accounts',
  'read_shopify_payments_disputes',
  'read_shopify_payments_payouts',
]);

function getShopifyApiVersion() {
  const now = new Date();
  const currentYear = now.getUTCFullYear();
  const currentMonth = Math.floor(now.getUTCMonth() / 3) * 3 + 1;
  const latestVersion = `${currentYear}-${String(currentMonth).padStart(2, '0')}`;
  const version = String(process.env.SHOPIFY_API_VERSION || latestVersion).trim();
  const match = /^(\d{4})-(01|04|07|10)$/.exec(version);
  if (!match) {
    const error = new Error('Shopify API version must use a supported YYYY-MM quarter.');
    error.code = 'SHOPIFY_API_VERSION_INVALID';
    error.configuredApiVersion = version;
    throw error;
  }

  const [year, month] = [Number(match[1]), Number(match[2])];
  const versionQuarter = year * 4 + (month - 1) / 3;
  const currentQuarter = currentYear * 4 + Math.floor(now.getUTCMonth() / 3);
  if (versionQuarter < currentQuarter - 3 || versionQuarter > currentQuarter) {
    const error = new Error('Configured Shopify API version is outside the currently supported window.');
    error.code = 'SHOPIFY_API_VERSION_UNSUPPORTED';
    error.configuredApiVersion = version;
    throw error;
  }

  return version;
}

function getShopifyOAuthConfig() {
  const missingConfig = [
    'SHOPIFY_API_KEY',
    'SHOPIFY_API_SECRET',
    'SHOPIFY_REDIRECT_URI',
    'BACKEND_URL',
    'FRONTEND_URL',
  ]
    .filter((name) => !String(process.env[name] || '').trim());
  if (missingConfig.length) {
    const error = new Error('Shopify OAuth configuration is incomplete.');
    error.code = 'SHOPIFY_OAUTH_CONFIG_MISSING';
    error.missingConfig = missingConfig;
    throw error;
  }

  let redirectUri;
  let backendUrl;
  let frontendUrl;
  try {
    redirectUri = new URL(process.env.SHOPIFY_REDIRECT_URI);
    backendUrl = new URL(process.env.BACKEND_URL);
    frontendUrl = new URL(process.env.FRONTEND_URL);
  } catch {
    const error = new Error('Shopify, backend, or frontend URL configuration is invalid.');
    error.code = 'SHOPIFY_URL_CONFIG_INVALID';
    throw error;
  }

  const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(redirectUri.hostname);
  if (
    !['https:', ...(localHost ? ['http:'] : [])].includes(redirectUri.protocol) ||
    !['/api/v1/shopify/callback', '/api/v1/shopify/callback/'].includes(redirectUri.pathname) ||
    redirectUri.username ||
    redirectUri.password ||
    redirectUri.search ||
    redirectUri.hash
  ) {
    const error = new Error('Shopify redirect URI must point to the Shopify callback endpoint.');
    error.code = 'SHOPIFY_REDIRECT_URI_INVALID';
    throw error;
  }
  if (
    backendUrl.protocol !== 'https:' ||
    backendUrl.pathname !== '/' ||
    backendUrl.search ||
    backendUrl.hash ||
    backendUrl.username ||
    backendUrl.password
  ) {
    const error = new Error('BACKEND_URL must be an HTTPS origin for Shopify webhooks.');
    error.code = 'SHOPIFY_BACKEND_URL_INVALID';
    throw error;
  }
  if (!['https:', 'http:'].includes(frontendUrl.protocol) || frontendUrl.username || frontendUrl.password) {
    const error = new Error('FRONTEND_URL must be an HTTP or HTTPS URL.');
    error.code = 'SHOPIFY_FRONTEND_URL_INVALID';
    throw error;
  }

  return {
    apiKey: process.env.SHOPIFY_API_KEY,
    redirectUri: redirectUri.toString(),
    apiVersion: getShopifyApiVersion(),
    backendHost: backendUrl.host,
    frontendUrl: frontendUrl.toString(),
  };
}

function encodeState(userId) {
  const payload = Buffer.from(JSON.stringify({ userId })).toString('base64url');
  return payload;
}

function decodeState(state) {
  try {
    if (!state) return null;
    const payload = state.includes('.') ? state.split('.').slice(1).join('.') : state;
    const decoded = Buffer.from(payload, 'base64url').toString('utf8');
    return JSON.parse(decoded);
  } catch {
    return null;
  }
}

function getStateContext(state, signedCookies = {}, cookies = {}) {
  const decodedState = decodeState(state);
  const storedState = signedCookies?.shopify_state;
  const userId = signedCookies?.shopify_user ?? signedCookies?.oauth_user;

  return {
    decodedState,
    storedState,
    userId,
  };
}

function isStateAccepted(storedState, incomingState) {
  if (typeof storedState !== 'string' || typeof incomingState !== 'string' || !storedState || !incomingState) return false;
  // Constant-time: hashing first equalises lengths.
  const digest = (value) => require('crypto').createHash('sha256').update(value).digest();
  return require('crypto').timingSafeEqual(digest(storedState), digest(incomingState));
}

/*** Validate Shopify shop domain Example: mystore.myshopify.com*/
const isValidShopDomain = (shop) => {
  if (!shop) return false;
  const regex = /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/;
  return regex.test(shop);
};

/** Generate secure OAuth state*/
const generateState = (userId) => {
  const randomPart = crypto.randomBytes(16).toString("hex");
  if (!userId) return randomPart;
  return `${randomPart}.${encodeState(userId)}`;
};

/**
 * Build Shopify OAuth URL.
 *
 * `scopePlan` (optional) comes from permissionRegistry.reauthorizationScopes
 * for a capability reauthorization: `preserved` are the scopes the
 * installation already holds (kept verbatim so the grant is never reduced and
 * the merchant is shown only the delta) and `added` are the missing scopes
 * being requested. Only read scopes may ever be added here; anything else is
 * a programming error and is refused rather than sent to Shopify.
 */
/**
 * The hostnames Shopify may send a merchant back to. Every one of them must be
 * listed in the app's "Allowed redirection URL(s)":
 * - the configured SHOPIFY_REDIRECT_URI host,
 * - the BACKEND_URL host (the onrender.com name),
 * - the first-party API hosts (api.getrevluma.com).
 */
function callbackHosts(configuredRedirectUri, env = process.env) {
  const hosts = new Set(firstPartyApiHosts(env));
  for (const value of [configuredRedirectUri, env.BACKEND_URL]) {
    try {
      const url = new URL(value);
      if (url.protocol === 'https:') hosts.add(url.hostname.toLowerCase());
    } catch {
      // Unset or invalid: getShopifyOAuthConfig reports configuration errors.
    }
  }
  return hosts;
}

/**
 * Shopify must send the merchant back to the hostname that set the OAuth state
 * cookies, or the callback cannot read them. A connect returns to the host it
 * started on when that host is a known callback host; anything else uses the
 * configured SHOPIFY_REDIRECT_URI.
 */
function redirectUriForRequest(configuredRedirectUri, req, env = process.env) {
  const hostname = requestHostname(req);
  if (!hostname || !callbackHosts(configuredRedirectUri, env).has(hostname)) return configuredRedirectUri;
  const configured = new URL(configuredRedirectUri);
  if (configured.hostname.toLowerCase() === hostname && configured.protocol === 'https:') return configuredRedirectUri;
  return `https://${hostname}${configured.pathname}`;
}

// The one write scope Revluma may request: it only lets Revluma add its own
// analytics Web Pixel (webPixelCreate), which observes consented storefront and
// checkout events. It grants no access to products, orders, prices, themes or
// settings. Every other write scope stays refused for pilots and reauth.
const OBSERVATION_WRITE_SCOPES = Object.freeze(['write_pixels']);
const observationScope = (scope) => /^read_[a-z_]+$/.test(scope) || OBSERVATION_WRITE_SCOPES.includes(scope);

/**
 * The scopes the OAuth request will ask Shopify for, for one shop.
 *
 * Separate from `buildInstallUrl` because the callback needs the same answer
 * after the fact: Shopify reports what it *granted*, and a grant smaller than
 * the request is a silently degraded install. Before this was a shared
 * function, nothing ever compared the two, so a store could reconnect into a
 * 25-scope read-only grant while the app believed it had asked for the pixel.
 */
function requestedScopes({ shop, scopePlan = null } = {}) {
  const { pilot } = shopifyAppForShop(String(shop || ''));
  const configuredScopes = String(process.env.SHOPIFY_SCOPES || '')
    .split(',')
    .map((scope) => scope.trim())
    .filter((scope) => scope && !UNUSED_REMOVED_SCOPES.has(scope));
  const preserved = Array.isArray(scopePlan?.preserved) ? scopePlan.preserved.map(String) : [];
  const added = Array.isArray(scopePlan?.added) ? scopePlan.added.map(String) : [];
  const invalid = added.filter((scope) => !observationScope(scope));
  if (invalid.length) {
    const error = new Error('Reauthorization may only add read scopes (and write_pixels for the Revluma analytics pixel).');
    error.code = 'SHOPIFY_REAUTH_SCOPE_REFUSED';
    error.refusedScopes = invalid;
    throw error;
  }
  // write_discounts was previously forced here although Revluma ships an
  // observation-first product that must not request mutation access it
  // cannot honestly use. It is now opt-in via SHOPIFY_SCOPES only.
  // Every scope requested below is exercised by merged code and nothing
  // write-scoped is ever forced. Optional commerce scopes remain configurable;
  // legal policies and navigation are requested because their readers are live.
  const scope = [...new Set([
    ...preserved,
    ...configuredScopes,
    ...added,
    'read_orders',
    'read_customers',
    'read_products',
    'read_inventory',
    'read_locations',
    'read_legal_policies',
    'read_online_store_navigation',
  ])].join(',');
  // Pilot (custom-distribution) apps run on live merchant stores before review:
  // they only ever ask for read access, plus write_pixels when it is configured,
  // which only allows the Revluma analytics pixel. They also always ask for
  // every scope the post-install authorization check requires, so a pilot
  // connect can never fail on a missing baseline scope when SHOPIFY_SCOPES is
  // shorter than expected.
  //
  // This filter lives here, not in buildInstallUrl, so the callback compares
  // Shopify's grant against the list that was actually sent.
  const requestedScope = pilot
    ? [...new Set([...scope.split(','), ...REQUIRED_BASELINE_SCOPES])]
      .filter(observationScope)
      .join(',')
    : scope;
  return { scope: requestedScope, pilot, configuredScopes, preserved, added };
}

const buildInstallUrl = ({ shop, state, scopePlan = null, req = null }) => {
  const { redirectUri: configuredRedirectUri } = getShopifyOAuthConfig();
  // A shop with its own custom-distribution pilot app is sent to that app.
  const { apiKey } = shopifyAppForShop(shop);
  const redirectUri = redirectUriForRequest(configuredRedirectUri, req);
  const { scope: requestedScope } = requestedScopes({ shop, scopePlan });
  const params = new URLSearchParams({
    client_id: apiKey,
    scope: requestedScope,
    redirect_uri: redirectUri,
    state,
  });

  return `https://${shop}/admin/oauth/authorize?${params.toString()}`;
};

/* Verify Shopify HMAC */
const verifyHmac = (query) => {
  // Make sure the Shopify API secret exists
  if (!process.env.SHOPIFY_API_SECRET) {
    throw new Error(
      "SHOPIFY_API_SECRET environment variable is missing."
    );
  }
  // The callback is signed by the app the shop authorized: its pilot app if
  // it has one, otherwise the main app.
  const { apiSecret } = shopifyAppForShop(typeof query?.shop === 'string' ? query.shop : '');

  const { hmac, signature, ...params } = query;
  if (typeof hmac !== 'string' || !Object.values(params).every((value) => typeof value === 'string')) {
    return false;
  }

  const message = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");

  const generatedHmac = crypto
    .createHmac("sha256", apiSecret)
    .update(message)
    .digest("hex");

  try {
    return crypto.timingSafeEqual(
      Buffer.from(generatedHmac),
      Buffer.from(hmac)
    );
  } catch {
    return false;
  }
};

/**
 * Verify a Shopify App Bridge v4 session token (`id_token`).
 *
 * Extracts the candidate shop domain from `dest`, resolves that shop's app
 * credentials via `shopifyAppForShop`, verifies the HS256 JWT signature and
 * `aud === apiKey`, and checks `iss` / `dest` / `exp` / `nbf`.
 */
function verifyShopifySessionToken(idToken, { expectedShop = null } = {}) {
  if (typeof idToken !== 'string' || !idToken.trim()) {
    throw Object.assign(new Error('Shopify session token is required.'), {
      statusCode: 401,
      code: 'SHOPIFY_SESSION_TOKEN_MISSING',
    });
  }

  const decodedUnverified = jwt.decode(idToken, { complete: true });
  if (!decodedUnverified || decodedUnverified.header?.alg !== 'HS256') {
    throw Object.assign(new Error('Invalid Shopify session token header.'), {
      statusCode: 401,
      code: 'SHOPIFY_SESSION_TOKEN_INVALID',
    });
  }

  let destUrl;
  let issUrl;
  try {
    destUrl = new URL(String(decodedUnverified.payload?.dest || ''));
    issUrl = new URL(String(decodedUnverified.payload?.iss || ''));
  } catch {
    throw Object.assign(new Error('Invalid Shopify session token claims.'), {
      statusCode: 401,
      code: 'SHOPIFY_SESSION_TOKEN_INVALID',
    });
  }

  const shopDomain = destUrl.hostname.toLowerCase();
  if (destUrl.protocol !== 'https:' || !isValidShopDomain(shopDomain)) {
    throw Object.assign(new Error('Invalid Shopify shop destination in session token.'), {
      statusCode: 401,
      code: 'SHOPIFY_SESSION_TOKEN_INVALID',
    });
  }

  if (issUrl.protocol !== 'https:' || issUrl.hostname.toLowerCase() !== shopDomain) {
    throw Object.assign(new Error('Shopify session token issuer mismatch.'), {
      statusCode: 401,
      code: 'SHOPIFY_SESSION_TOKEN_INVALID',
    });
  }

  if (expectedShop && String(expectedShop).trim().toLowerCase() !== shopDomain) {
    throw Object.assign(new Error('Shopify session token shop mismatch.'), {
      statusCode: 401,
      code: 'SHOPIFY_SESSION_TOKEN_SHOP_MISMATCH',
    });
  }

  const app = shopifyAppForShop(shopDomain);
  if (!app.apiKey || !app.apiSecret) {
    throw Object.assign(new Error('Shopify app credentials are not configured.'), {
      statusCode: 503,
      code: 'SHOPIFY_OAUTH_CONFIG_MISSING',
    });
  }

  let verified;
  try {
    verified = jwt.verify(idToken, app.apiSecret, {
      algorithms: ['HS256'],
      audience: app.apiKey,
      clockTolerance: 10,
    });
  } catch (err) {
    throw Object.assign(new Error('Shopify session token verification failed.'), {
      statusCode: 401,
      code: err?.name === 'TokenExpiredError' ? 'SHOPIFY_SESSION_TOKEN_EXPIRED' : 'SHOPIFY_SESSION_TOKEN_INVALID',
    });
  }

  return {
    shopDomain,
    shopifyUserId: verified?.sub ? String(verified.sub) : null,
    payload: verified,
  };
}

module.exports = {
  isValidShopDomain,
  generateState,
  encodeState,
  decodeState,
  getStateContext,
  isStateAccepted,
  getShopifyApiVersion,
  getShopifyOAuthConfig,
  buildInstallUrl,
  OBSERVATION_WRITE_SCOPES,
  UNUSED_REMOVED_SCOPES,
  requestedScopes,
  redirectUriForRequest,
  callbackHosts,
  verifyHmac,
  verifyShopifySessionToken,
};
