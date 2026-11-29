/**
 * The caller's IP address as seen by our own edge.
 *
 * Never read the left-most X-Forwarded-For entry: the client writes that one,
 * so it can claim any address (and any location) it likes. Express resolves
 * `req.ip` from the right using `app.set('trust proxy', 1)`, which takes the
 * address our hosting proxy (Render) appended. That is the only value safe to
 * show on Active sessions, put in a sign-in alert or use for rate limiting.
 */

const net = require('net');

function normalizeIp(value) {
  if (typeof value !== 'string') return null;
  let ip = value.trim();
  if (!ip) return null;
  if (ip.startsWith('::ffff:') && net.isIPv4(ip.slice(7))) ip = ip.slice(7);
  return net.isIP(ip) ? ip : null;
}

function getClientIp(req) {
  return normalizeIp(req?.ip) || normalizeIp(req?.socket?.remoteAddress) || null;
}

/** Loopback, private, link-local, CGNAT and documentation ranges never geolocate. */
function isPublicIp(ip) {
  const value = normalizeIp(ip);
  if (!value) return false;
  if (net.isIPv4(value)) {
    const [a, b] = value.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a >= 224) return false;
    return true;
  }
  const lower = value.toLowerCase();
  if (lower === '::1' || lower === '::') return false;
  if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) return false;
  if (lower.startsWith('2001:db8')) return false;
  return true;
}

module.exports = { getClientIp, normalizeIp, isPublicIp };
