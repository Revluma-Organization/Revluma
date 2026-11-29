/**
 * Approximate location (city, region, country) for an IP address, used only
 * to help a person recognise their own sign-ins.
 *
 * - Never blocks a sign-in: callers run it after the response, with a short
 *   timeout, and treat "unknown" as a normal answer.
 * - Never trusts client headers: the IP comes from utils/clientIp.
 * - Private, loopback and reserved addresses are never sent anywhere.
 * - Results are cached in memory for a day to keep third-party calls rare.
 *
 * Provider (IP_GEOLOCATION_PROVIDER):
 *   "geojs"  (default) https://get.geojs.io, keyless, HTTPS
 *   "ipinfo" https://ipinfo.io, needs IPINFO_TOKEN
 *   "off"    disables lookups entirely
 */

const axios = require('axios');
const { isPublicIp, normalizeIp } = require('./clientIp');

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX = 5000;
const TIMEOUT_MS = 2000;
const cache = new Map();

let regionNames = null;
try {
  regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
} catch {
  regionNames = null;
}

function text(value, max = 80) {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f<>]+/g, '').trim();
  return cleaned ? cleaned.slice(0, max) : null;
}

function countryName(code, fallback) {
  const upper = typeof code === 'string' && /^[A-Za-z]{2}$/.test(code) ? code.toUpperCase() : null;
  if (upper && regionNames) {
    try { return regionNames.of(upper) || text(fallback); } catch { /* fall through */ }
  }
  return text(fallback);
}

function emptyLocation() {
  return { city: null, region: null, country: null, countryCode: null };
}

async function lookupGeoJs(ip, http) {
  const { data } = await http.get(`https://get.geojs.io/v1/ip/geo/${encodeURIComponent(ip)}.json`, { timeout: TIMEOUT_MS });
  const code = text(data?.country_code, 2);
  return {
    city: text(data?.city),
    region: text(data?.region),
    country: countryName(code, data?.country),
    countryCode: code ? code.toUpperCase() : null,
  };
}

async function lookupIpInfo(ip, http, token) {
  const { data } = await http.get(`https://ipinfo.io/${encodeURIComponent(ip)}/json`, {
    timeout: TIMEOUT_MS,
    params: { token },
  });
  const code = text(data?.country, 2);
  return {
    city: text(data?.city),
    region: text(data?.region),
    country: countryName(code, null),
    countryCode: code ? code.toUpperCase() : null,
  };
}

function createIpGeolocation({ env = process.env, http = axios, now = () => Date.now(), logger = null } = {}) {
  const provider = String(env.IP_GEOLOCATION_PROVIDER || 'geojs').toLowerCase();

  return async function geolocate(rawIp) {
    const ip = normalizeIp(rawIp);
    if (!ip || !isPublicIp(ip) || provider === 'off' || env.NODE_ENV === 'test') return emptyLocation();

    const hit = cache.get(ip);
    if (hit && hit.expiresAt > now()) return hit.value;

    let value = emptyLocation();
    try {
      if (provider === 'ipinfo' && env.IPINFO_TOKEN) value = await lookupIpInfo(ip, http, env.IPINFO_TOKEN);
      else if (provider === 'geojs') value = await lookupGeoJs(ip, http);
    } catch (error) {
      logger?.warn?.('ip_geolocation_failed', { provider, error_type: error?.code || error?.name || 'lookup_error' });
      return emptyLocation();
    }

    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(ip, { value, expiresAt: now() + CACHE_TTL_MS });
    return value;
  };
}

/** "Maiduguri, Nigeria", "Nigeria", or null. */
function formatLocation({ city, region, country } = {}) {
  const place = city || region;
  if (place && country) return `${place}, ${country}`;
  return country || place || null;
}

module.exports = { createIpGeolocation, formatLocation, _cache: cache };
