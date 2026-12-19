'use strict';

// The Cloudflare router (cloudflare/worker.js) may hand the container an
// internal Host header, so it always sends the real hostname in
// x-forwarded-host. Cookies (SameSite=Lax) and the Shopify callback host
// depend on requestHostname getting this right.

const test = require('node:test');
const assert = require('node:assert/strict');
const { requestHostname, isFirstPartyApiHost, firstPartyApiHosts } = require('../publicApiHost');

const NO_ENV = {};

test('the hostname comes from the Host header', () => {
  assert.equal(requestHostname({ headers: { host: 'api.getrevluma.com' } }), 'api.getrevluma.com');
  assert.equal(requestHostname({ headers: { host: 'api.getrevluma.com:443' } }), 'api.getrevluma.com');
  assert.equal(requestHostname({ headers: { host: 'API.getrevluma.com' } }), 'api.getrevluma.com');
  assert.equal(requestHostname({ headers: {} }), null);
  assert.equal(requestHostname({}), null);
});

test('x-forwarded-host wins over an internal Host (Cloudflare router)', () => {
  const req = { headers: { host: 'container:8080', 'x-forwarded-host': 'api.getrevluma.com' } };
  assert.equal(requestHostname(req), 'api.getrevluma.com');
  assert.equal(isFirstPartyApiHost(req, NO_ENV), true);
});

test('an unusable x-forwarded-host falls back to Host', () => {
  const req = { headers: { host: 'api.getrevluma.com', 'x-forwarded-host': 'not a host' } };
  assert.equal(requestHostname(req), 'api.getrevluma.com');
});

test('only the first entry of a forwarded chain counts', () => {
  const req = { headers: { 'x-forwarded-host': 'api.getrevluma.com, internal.corp' } };
  assert.equal(requestHostname(req), 'api.getrevluma.com');
});

test('a foreign hostname stays cross-site', () => {
  assert.equal(isFirstPartyApiHost({ headers: { host: 'revluma-backend-lqve.onrender.com' } }, NO_ENV), false);
  const forwarded = { headers: { host: 'container', 'x-forwarded-host': 'revluma-backend-lqve.onrender.com' } };
  assert.equal(isFirstPartyApiHost(forwarded, NO_ENV), false);
});

test('PUBLIC_API_HOSTS overrides the default list', () => {
  assert.deepEqual(firstPartyApiHosts(NO_ENV), ['api.getrevluma.com']);
  assert.deepEqual(
    firstPartyApiHosts({ PUBLIC_API_HOSTS: ' api.example.com ,API.getrevluma.com ' }),
    ['api.example.com', 'api.getrevluma.com'],
  );
});
