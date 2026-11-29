'use strict';
/**
 * Stand-in for services/sessionSecurity in controller tests that are about
 * something else (organisation context, Apple identity, ...). The real
 * service has its own suite in src/tests/sessionSecurity.test.js.
 *
 *   load('../authController.js', { ..., '../services/sessionSecurity': fakeSessionSecurityModule() })
 */
const real = require('../../../services/sessionSecurity');

function fakeSessionSecurityModule(overrides = {}) {
  const calls = [];
  const record = (name, value) => (...args) => { calls.push([name, ...args]); return value; };
  const liveSession = (id = 'session-test') => ({
    id, user_id: 'user', revoked_at: null, device_id: 'device', last_ip_address: null,
    expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
  });
  const service = {
    requestContext: () => ({ ip: null, userAgent: null, browser: null, browserVersion: null, os: null, osVersion: null, deviceType: 'unknown', label: 'Unknown device' }),
    readDeviceCookie: () => null,
    ensureDeviceCookie: () => 'f'.repeat(64),
    recordEvent: async (...args) => { calls.push(['recordEvent', ...args]); },
    startSession: async (req, res, user, options) => {
      calls.push(['startSession', user.id, options]);
      return { sessionId: '00000000-0000-4000-8000-000000000001', refreshToken: 'test-only-refresh', refreshMaxAgeMs: 60000, newDevice: false, background: Promise.resolve() };
    },
    adoptDevice: async () => {},
    sessionForRefresh: async (stored) => liveSession(stored.family_id),
    sessionUsable: (session) => (session && !session.revoked_at ? { ok: true } : { ok: false, reason: 'session_revoked' }),
    refreshExpiryFor: () => new Date(Date.now() + 60000),
    noteRefresh: record('noteRefresh'),
    revokeSession: async (...args) => { calls.push(['revokeSession', ...args]); return true; },
    revokeAllSessions: async (...args) => { calls.push(['revokeAllSessions', ...args]); return 0; },
    revokeSessionByRefreshHash: async (...args) => { calls.push(['revokeSessionByRefreshHash', ...args]); return null; },
    isDeviceTrustedForMfa: async () => false,
    trustDeviceForMfa: async () => {},
    revokeMfaTrust: async () => {},
    listSessions: async () => [],
    listEvents: async () => ({ events: [], nextCursor: null }),
    createActionToken: async () => 'token',
    inspectSecureAccountToken: async () => ({ status: 'invalid' }),
    secureAccount: async () => ({ status: 'invalid' }),
    housekeeping: async () => ({}),
    ...overrides,
  };
  return { ...real, createSessionSecurity: () => service, _service: service, _calls: calls };
}

module.exports = { fakeSessionSecurityModule };
