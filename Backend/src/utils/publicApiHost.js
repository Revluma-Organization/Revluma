'use strict';

/**
 * The API's first-party hostnames (subdomains of the site the merchant uses).
 *
 * When a request arrives through one of these, the browser treats the API as
 * the same site as getrevluma.com. Its cookies are first-party, so Safari and
 * other browsers that block third-party cookies keep them, and they can use
 * SameSite=Lax. Requests through the onrender.com hostname stay cross-site.
 *
 * Override with PUBLIC_API_HOSTS (comma-separated) if the domain changes.
 */
const DEFAULT_FIRST_PARTY_API_HOSTS = ['api.getrevluma.com'];

const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

function firstPartyApiHosts(env = process.env) {
  const configured = String(env.PUBLIC_API_HOSTS || '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter((host) => HOSTNAME.test(host));
  return configured.length ? configured : DEFAULT_FIRST_PARTY_API_HOSTS;
}

/** The hostname the client connected to, lower-cased, without the port. */
function requestHostname(req) {
  const raw = req?.headers?.host;
  if (typeof raw !== 'string') return null;
  const hostname = raw.trim().toLowerCase().replace(/:\d+$/, '');
  return HOSTNAME.test(hostname) ? hostname : null;
}

function isFirstPartyApiHost(req, env = process.env) {
  const hostname = requestHostname(req);
  return Boolean(hostname) && firstPartyApiHosts(env).includes(hostname);
}

module.exports = {
  DEFAULT_FIRST_PARTY_API_HOSTS,
  firstPartyApiHosts,
  requestHostname,
  isFirstPartyApiHost,
};
