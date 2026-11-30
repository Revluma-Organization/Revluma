'use strict';

/**
 * HTTPS GET for public websites only (used by the admin store leak check).
 *
 * The URL comes from an admin, but the server still must never be steered at
 * private infrastructure, so every hop is checked:
 *   - https only, default port, a real hostname (no IP literals, no .local);
 *   - the DNS answer is checked at connect time (guardedLookup), so a public
 *     name that resolves to a private address, or rebinds to one, is refused;
 *   - redirects are followed by hand (max 3), re-checking each target;
 *   - responses are capped in size and time.
 */

const https = require('https');
const dns = require('dns');
const net = require('net');

const MAX_REDIRECTS = 3;
const DEFAULT_TIMEOUT_MS = 10000;
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
const USER_AGENT = 'RevlumaStoreCheck/1.0 (+https://getrevluma.com)';

// IPv4 ranges that are private, loopback, link-local, shared, reserved or
// documentation space. [base, prefix length]
const BLOCKED_V4 = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];

function v4ToInt(ip) {
  return ip.split('.').reduce((acc, octet) => ((acc << 8) + Number(octet)) >>> 0, 0);
}

function isBlockedIPv4(ip) {
  const value = v4ToInt(ip);
  return BLOCKED_V4.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (value & mask) === (v4ToInt(base) & mask);
  });
}

function isBlockedAddress(ip) {
  const address = String(ip || '').toLowerCase();
  if (net.isIPv4(address)) return isBlockedIPv4(address);
  if (net.isIPv6(address)) {
    if (address === '::' || address === '::1') return true;
    const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isBlockedIPv4(mapped[1]);
    if (/^f[cd]/.test(address)) return true; // unique local fc00::/7
    if (/^fe[89ab]/.test(address)) return true; // link-local fe80::/10
    if (/^ff/.test(address)) return true; // multicast
    if (address.startsWith('2001:db8')) return true; // documentation
    if (address.startsWith('64:ff9b')) return true; // NAT64, may map to private v4
    return false;
  }
  return true;
}

function blocked(message, code) {
  return Object.assign(new Error(message), { code });
}

/** dns.lookup replacement that refuses private answers. Works with all:true. */
function guardedLookup(hostname, options, callback) {
  const opts = typeof options === 'object' && options !== null ? options : {};
  dns.lookup(hostname, { ...opts, all: true }, (error, addresses) => {
    if (error) return callback(error);
    const list = Array.isArray(addresses) ? addresses : [];
    if (list.length === 0 || list.some((entry) => isBlockedAddress(entry.address))) {
      return callback(blocked('blocked_private_address', 'BLOCKED_ADDRESS'));
    }
    if (opts.all) return callback(null, list);
    return callback(null, list[0].address, list[0].family);
  });
}

function assertPublicUrl(url) {
  if (url.protocol !== 'https:') throw blocked('https_only', 'BLOCKED_URL');
  if (url.port && url.port !== '443') throw blocked('default_port_only', 'BLOCKED_URL');
  if (url.username || url.password) throw blocked('no_credentials', 'BLOCKED_URL');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(host)) throw blocked('ip_literal_not_allowed', 'BLOCKED_URL');
  if (!host.includes('.') || host === 'localhost'
    || /\.(localhost|local|internal|lan|home|corp|intranet)$/.test(host)) {
    throw blocked('not_a_public_hostname', 'BLOCKED_URL');
  }
}

function getOnce(url, { timeoutMs, maxBytes, accept }) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      lookup: guardedLookup,
      timeout: timeoutMs,
      headers: {
        'user-agent': USER_AGENT,
        accept: accept || '*/*',
        'accept-encoding': 'identity',
      },
    }, (response) => {
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          request.destroy(blocked('response_too_large', 'TOO_LARGE'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(blocked('timeout', 'TIMEOUT')));
    request.on('error', reject);
  });
}

/**
 * GET a public https URL. Resolves { status, headers, body, url } where url is
 * the final address after redirects. Rejects with code BLOCKED_URL,
 * BLOCKED_ADDRESS, TIMEOUT, TOO_LARGE, TOO_MANY_REDIRECTS or a DNS/network code.
 */
async function publicGet(rawUrl, options = {}) {
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes || DEFAULT_MAX_BYTES;
  let current = new URL(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    assertPublicUrl(current);
    const response = await getOnce(current.toString(), { timeoutMs, maxBytes, accept: options.accept });
    if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.location) {
      current = new URL(response.headers.location, current);
      continue;
    }
    return { ...response, url: current.toString() };
  }
  throw blocked('too_many_redirects', 'TOO_MANY_REDIRECTS');
}

module.exports = { publicGet, isBlockedAddress, assertPublicUrl, guardedLookup, USER_AGENT };
