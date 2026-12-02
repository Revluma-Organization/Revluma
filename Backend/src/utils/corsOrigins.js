'use strict';
/**
 * Browser origins allowed to call the API with credentials.
 *
 * Every entry can read responses that carry the refresh cookie, including the
 * access token from POST /auth/refresh. An origin that anyone else can claim
 * is therefore a full account-takeover path. Rules:
 *
 *   - Only domains Revluma controls: getrevluma.com, www.getrevluma.com and the
 *     project's own revluma.vercel.app alias (it redirects to getrevluma.com).
 *   - Never a *.vercel.app branch alias under a team slug Revluma does not own.
 *     "revluma-git-main-revluma-organization.vercel.app" was allowed here; the
 *     project lives under the "splendor-dev01s-projects" team, so that name
 *     belonged to whoever registers a Vercel team called revluma-organization.
 *   - localhost only outside production.
 *   - FRONTEND_URL (comma list allowed) for an explicitly configured frontend.
 */
const { isProductionLikeEnvironment } = require('./cookieOptions');

const PRODUCTION_ORIGINS = Object.freeze([
  'https://getrevluma.com',
  'https://www.getrevluma.com',
  'https://revluma.vercel.app',
]);

const DEVELOPMENT_ORIGINS = Object.freeze([
  'http://localhost:8080',
  'http://localhost:3000',
  'http://localhost:5173',
]);

function originOf(value) {
  try {
    const url = new URL(String(value).trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function allowedOriginsFor(env = process.env) {
  const production = isProductionLikeEnvironment(env);
  const configured = String(env.FRONTEND_URL || '')
    .split(',')
    .map(originOf)
    .filter(Boolean)
    // Plain http is never trusted in production, wherever it came from.
    .filter((origin) => !production || origin.startsWith('https://'));
  const list = [...PRODUCTION_ORIGINS, ...configured, ...(production ? [] : DEVELOPMENT_ORIGINS)];
  return [...new Set(list)];
}

function isAllowedOrigin(origin, allowed) {
  return typeof origin === 'string' && allowed.includes(origin);
}

module.exports = { allowedOriginsFor, isAllowedOrigin, PRODUCTION_ORIGINS, DEVELOPMENT_ORIGINS };
