'use strict';

// Client IP resolution across both deployments:
//   Render  — public peer, Express resolves req.ip from the appended XFF hop.
//   Oracle  — private peer (cloudflared on the compose network), caller is in
//             CF-Connecting-IP. See deploy/oracle/README.md §10.
//
// The property that matters for security: an address the *client* can write is
// never returned. req.ip is proxy-resolved from the right; CF-Connecting-IP is
// only trusted when the direct peer is our own gateway.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getClientIp,
  isGatewayPeer,
  resolveTrustProxyHops,
  GATEWAY_IP_HEADER,
} = require('../clientIp');

/** A minimal Express-shaped request. */
function req({ peer, ip, headers = {} }) {
  return { socket: { remoteAddress: peer }, ip, headers };
}

test('Render-shaped request: uses the proxy-resolved req.ip', () => {
  const request = req({
    peer: '74.220.48.10', // Render's proxy, a public address
    ip: '203.0.113.7', // what Express resolved from the appended XFF entry
    headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.7' },
  });
  assert.equal(getClientIp(request), '203.0.113.7');
});

test('Render-shaped request: a client-supplied XFF is not used when req.ip is absent', () => {
  const request = req({
    peer: '74.220.48.10',
    ip: undefined,
    headers: { 'x-forwarded-for': '1.2.3.4' },
  });
  // Falls back to the socket peer (the proxy), never the forged left-most value.
  assert.equal(getClientIp(request), '74.220.48.10');
});

test('Tunnel-shaped request: a private peer plus CF-Connecting-IP yields the caller', () => {
  const request = req({
    peer: '172.18.0.4', // cloudflared container, private
    ip: '172.18.0.4',
    headers: { [GATEWAY_IP_HEADER]: '203.0.113.7' },
  });
  assert.equal(getClientIp(request), '203.0.113.7');
});

test('A forged CF-Connecting-IP from a public peer is ignored', () => {
  const request = req({
    peer: '198.51.100.9', // someone connecting directly, not through our gateway
    ip: '198.51.100.9',
    headers: { [GATEWAY_IP_HEADER]: '1.1.1.1' },
  });
  assert.equal(getClientIp(request), '198.51.100.9');
});

test('A malformed gateway header falls back instead of trusting it', () => {
  const request = req({
    peer: '172.18.0.4',
    ip: '172.18.0.4',
    headers: { [GATEWAY_IP_HEADER]: 'not-an-ip' },
  });
  assert.equal(getClientIp(request), '172.18.0.4');
});

test('IPv4-mapped IPv6 addresses are normalised', () => {
  const request = req({
    peer: '::ffff:172.18.0.4',
    ip: '::ffff:203.0.113.7',
  });
  assert.equal(getClientIp(request), '203.0.113.7');
});

test('A request with nothing usable returns null rather than guessing', () => {
  assert.equal(getClientIp(req({ peer: undefined, ip: undefined })), null);
  assert.equal(getClientIp(null), null);
});

test('isGatewayPeer: private and loopback are gateway, public is not', () => {
  assert.equal(isGatewayPeer('172.18.0.4'), true);
  assert.equal(isGatewayPeer('127.0.0.1'), true);
  assert.equal(isGatewayPeer('10.1.2.3'), true);
  assert.equal(isGatewayPeer('::1'), true);
  assert.equal(isGatewayPeer('203.0.113.7'), false);
  assert.equal(isGatewayPeer(''), false);
  assert.equal(isGatewayPeer(undefined), false);
});

test('trust proxy hops: defaults to 1 and refuses nonsense', () => {
  assert.equal(resolveTrustProxyHops({}), 1);
  assert.equal(resolveTrustProxyHops({ TRUST_PROXY_HOPS: '' }), 1);
  assert.equal(resolveTrustProxyHops({ TRUST_PROXY_HOPS: '2' }), 2);
  assert.equal(resolveTrustProxyHops({ TRUST_PROXY_HOPS: '0' }), 0);
  assert.equal(resolveTrustProxyHops({ TRUST_PROXY_HOPS: '9' }), 1);
  assert.equal(resolveTrustProxyHops({ TRUST_PROXY_HOPS: '-1' }), 1);
  assert.equal(resolveTrustProxyHops({ TRUST_PROXY_HOPS: 'two' }), 1);
});
