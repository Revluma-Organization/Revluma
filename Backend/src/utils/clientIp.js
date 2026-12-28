/**
 * The caller's IP address as seen by our own edge.
 *
 * Never read the left-most X-Forwarded-For entry: the client writes that one,
 * so it can claim any address (and any location) it likes. Express resolves
 * `req.ip` from the right using `app.set('trust proxy', <hops>)`, which takes
 * the address our hosting proxy appended. That is the only value safe to show
 * on Active sessions, put in a sign-in alert or use for rate limiting.
 *
 * Two deployments have to work here:
 *
 *   Render (today) — request arrives from Render's proxy over a public
 *   address, so `req.ip` with one trusted hop is the caller.
 *
 *   Oracle + Cloudflare Tunnel (see deploy/oracle/README.md) — the request
 *   arrives from the cloudflared container on a private Docker address
 *   (172.x), and Cloudflare sets `CF-Connecting-IP` to the caller. The tunnel
 *   is outbound-only and the API publishes no port, so a private peer can only
 *   be our own gateway. That is the one case where the header is trustworthy,
 *   and it is the case checked below.
 *
 * Precedence: a header set by our own gateway, then `req.ip` (already
 * proxy-resolved by Express), then the raw socket address.
 */

const net = require('net');

/** Header Cloudflare (and therefore cloudflared) sets to the real caller. */
const GATEWAY_IP_HEADER = 'cf-connecting-ip';

function normalizeIp(value) {
  if (typeof value !== 'string') return null;
  let ip = value.trim();
  if (!ip) return null;
  if (ip.startsWith('::ffff:') && net.isIPv4(ip.slice(7))) ip = ip.slice(7);
  return net.isIP(ip) ? ip : null;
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

/** True when the request came from our own edge (container network, loopback). */
function isGatewayPeer(address) {
  const ip = normalizeIp(address);
  if (!ip) return false;
  return !isPublicIp(ip);
}

/**
 * How many proxy hops Express may trust.
 *
 * Render/Vercel: 1 (their proxy). Cloudflare Tunnel: cloudflared is the only
 * peer that can reach the container, so 1 still resolves the caller. Raise it
 * with TRUST_PROXY_HOPS only if you add another hop in front of the tunnel.
 * 0 means "trust nothing" and is never correct in production.
 */
function resolveTrustProxyHops(env = process.env) {
  const raw = String(env.TRUST_PROXY_HOPS ?? '').trim();
  if (!raw) return 1;
  const hops = Number(raw);
  if (!Number.isInteger(hops) || hops < 0 || hops > 5) return 1;
  return hops;
}

function getClientIp(req, env = process.env) {
  if (!req) return null;
  const peer = req.socket?.remoteAddress || req.connection?.remoteAddress;
  // Only a private peer can be our own gateway; a public peer is the client
  // itself (or a proxy we do not control), and its headers prove nothing.
  if (isGatewayPeer(peer)) {
    const headerName = String(env.CLIENT_IP_HEADER || GATEWAY_IP_HEADER).toLowerCase();
    const forwarded = normalizeIp(req.headers?.[headerName]);
    if (forwarded) return forwarded;
  }
  return normalizeIp(req.ip) || normalizeIp(peer) || null;
}

module.exports = {
  getClientIp,
  normalizeIp,
  isPublicIp,
  isGatewayPeer,
  resolveTrustProxyHops,
  GATEWAY_IP_HEADER,
};
