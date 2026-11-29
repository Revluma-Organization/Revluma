'use strict';
// Active sessions, end to end through the real controllers, auth middleware,
// JWTs and session service, with in-memory persistence:
//   sign-in -> new-device email -> list -> revoke (access dies at once)
//   refresh rotation, reuse detection, sign-out, "This wasn't me",
//   2-step step-up and lockout, single-use password reset tokens.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const jwt = require('jsonwebtoken');
const speakeasy = require('speakeasy');
const { createMemoryPrisma } = require('../../tests/helpers/memoryPrisma');
const { createSessionState, _cache: stateCache } = require('../../services/sessionState');
const tokens = require('../../utils/tokens');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'backend-test-jwt-secret-with-sufficient-length';
process.env.FRONTEND_URL = 'https://app.example.test';
process.env.NODE_ENV = 'test';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const PASSWORD = 'Correct-Horse-9!';
const TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

const prisma = createMemoryPrisma({
  users: [{
    id: 'user-1', email: 'ada@example.test', full_name: 'Ada Obi', password_hash: 'hash', email_verified: true,
    status: 'active', onboarding_completed: true, two_factor_enabled: false, two_factor_secret: null,
    two_factor_temp_secret: null, two_factor_last_used_step: null, verification_code: null,
  }],
  organization_members: [{ id: 'm1', user_id: 'user-1', organization_id: 'org-1', role: 'owner', status: 'active', organizations: { id: 'org-1', company_name: 'Ada Ltd' } }],
  login_attempts: [],
});

const mail = { alerts: [], secured: [], changes: [] };
const emailService = {
  sendNewSignInAlert: async (to, details) => { mail.alerts.push({ to, ...details }); return true; },
  sendAccountSecuredEmail: async (to, details) => { mail.secured.push({ to, ...details }); return true; },
  sendSecurityChangeEmail: async (to, details) => { mail.changes.push({ to, ...details }); return true; },
  sendPasswordChangedEmail: async () => true,
};

function load(file, mocks) {
  const filename = path.resolve(__dirname, file);
  const originalRequire = createRequire(filename);
  const module = { exports: {} };
  const requireMock = (name) => (Object.hasOwn(mocks, name) ? mocks[name] : originalRequire(name));
  vm.runInThisContext(`(function(require,module,exports){${fs.readFileSync(filename, 'utf8')}\n})`, { filename })(requireMock, module, module.exports);
  return module.exports;
}
const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const auth = load('../authController.js', {
  '../configs/database': { prisma },
  '../configs/cloudinary': {},
  '../utils/logger': quiet,
  '../utils/emailService': emailService,
  '../utils/passwordBreach': { isPasswordPwned: async () => false },
  'express-validator': { validationResult: () => ({ isEmpty: () => true }) },
  bcrypt: { compare: async (plain) => plain === PASSWORD, hash: async () => 'new-hash', hashSync: () => 'hash' },
});
const sessionController = load('../SessionController.js', { './authController': auth });
const middleware = require('../../middlewares/authMiddleware');
middleware.setSessionStateForTests(createSessionState({ prisma, logger: quiet }));

// ── Tiny HTTP-ish harness: a "browser" keeps its cookies between calls. ─────
function browser(ua, ip) {
  return { ua, ip, cookies: {}, signed: {}, accessToken: null };
}

function response(client) {
  return {
    statusCode: 200, body: null, headers: {}, cookiesSet: {}, cleared: [],
    set(key, value) { this.headers[key] = value; return this; },
    cookie(name, value, options = {}) {
      this.cookiesSet[name] = { value, options };
      if (client) (options.signed ? client.signed : client.cookies)[name] = value;
    },
    clearCookie(name) { this.cleared.push(name); if (client) { delete client.cookies[name]; delete client.signed[name]; } },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function request(client, { body = {}, params = {}, query = {}, bearer } = {}) {
  const token = bearer === undefined ? client.accessToken : bearer;
  return {
    method: 'POST', originalUrl: '/test', headers: { 'user-agent': client.ua, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ip: client.ip, body, params, query, cookies: { ...client.cookies }, signedCookies: { ...client.signed },
  };
}

async function run(handler, req, res) {
  let failure = null;
  await handler(req, res, (error) => { failure = error; });
  if (failure) throw failure;
  return res;
}

/** Run the auth middleware, then the handler if it let the request through. */
async function authed(client, handler, options = {}, guard = middleware.authenticateToken) {
  const req = request(client, options);
  const res = response(client);
  let passed = false;
  await guard(req, res, () => { passed = true; });
  if (!passed) return res;
  return run(handler, req, res);
}

async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

async function signIn(client) {
  const res = await run(auth.login, request(client, { body: { account: { email: 'ada@example.test', password: PASSWORD } }, bearer: null }), response(client));
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  if (res.body.data.requires_2fa) return res;
  client.accessToken = res.body.data.access_token;
  await settle();
  return res;
}

const table = (name) => prisma._tables[name] || [];
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const laptop = browser(CHROME, '105.112.1.1');
const phone = browser(IPHONE, '41.58.2.2');

test('sign-in issues a session-bound access token, a refresh cookie and a device cookie', async () => {
  const res = await signIn(laptop);
  const claims = jwt.decode(laptop.accessToken);
  assert.equal(claims.sv, 2);
  assert.match(claims.sid, /^[0-9a-f-]{36}$/);
  assert.ok(laptop.cookies.refresh_token, 'refresh cookie set');
  assert.match(laptop.signed.rvl_device, /^[a-f0-9]{64}$/);
  assert.equal(res.cookiesSet.rvl_device.options.httpOnly, true);
  assert.equal(table('user_sessions').length, 1);
  assert.equal(mail.alerts.length, 0, 'the first device on record is the baseline');
});

test('a sign-in from a new device emails the owner straight away', async () => {
  await signIn(phone);
  assert.equal(mail.alerts.length, 1);
  assert.equal(mail.alerts[0].device, 'Safari on iOS');
  assert.equal(mail.alerts[0].ip, '41.58.2.2');
  assert.match(mail.alerts[0].secureUrl, /^https:\/\/app\.example\.test\/dashboard\/secure-account#token=/);
  await signIn(laptop);
  assert.equal(mail.alerts.length, 1, 'a known device does not alert');
});

test('GET /sessions lists readable devices, current first, never cached', async () => {
  const res = await authed(laptop, sessionController.getSessions);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Cache-Control'], 'no-store, max-age=0');
  const { sessions, currentSessionId, policy } = res.body.data;
  assert.equal(sessions.length, 3);
  assert.equal(sessions[0].id, currentSessionId);
  assert.equal(sessions[0].current, true);
  assert.equal(sessions[0].device.label, 'Chrome on Windows');
  assert.ok(sessions.some((s) => s.device.label === 'Safari on iOS' && s.device.type === 'mobile'));
  assert.deepEqual(policy, { absoluteLifetimeDays: 30, idleTimeoutDays: 7, maxSessions: 25 });
});

test('revoking a device ends its access immediately, and its refresh token', async () => {
  const phoneSession = jwt.decode(phone.accessToken).sid;
  let res = await authed(laptop, sessionController.deleteSession, { params: { id: jwt.decode(laptop.accessToken).sid } });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'CURRENT_SESSION');
  res = await authed(laptop, sessionController.deleteSession, { params: { id: 'not-a-uuid' } });
  assert.equal(res.statusCode, 400);
  res = await authed(laptop, sessionController.deleteSession, { params: { id: phoneSession } });
  assert.equal(res.statusCode, 200);

  res = await authed(phone, sessionController.getSessions);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, 'SESSION_REVOKED', 'no 15 minute grace for a revoked device');

  res = await run(auth.refresh, request(phone, { bearer: null }), response(phone));
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, 'SESSION_ENDED');
  res = await authed(laptop, sessionController.deleteSession, { params: { id: phoneSession } });
  assert.equal(res.statusCode, 404, 'already gone');
});

test('refresh rotates within the session; a replayed old token ends the session', async () => {
  const sid = jwt.decode(laptop.accessToken).sid;
  const oldRefresh = laptop.cookies.refresh_token;
  let res = await run(auth.refresh, request(laptop, { bearer: null }), response(laptop));
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.notEqual(laptop.cookies.refresh_token, oldRefresh);
  assert.equal(jwt.decode(res.body.data.access_token).sid, sid, 'same session id after rotation');
  laptop.accessToken = res.body.data.access_token;

  const thief = browser(CHROME, '8.8.8.8');
  thief.cookies.refresh_token = oldRefresh;
  res = await run(auth.refresh, request(thief, { bearer: null }), response(thief));
  assert.equal(res.body.code, 'REFRESH_ALREADY_ROTATED', 'inside the race window: retry, nothing issued');
  const rotated = table('refresh_tokens').find((t) => t.is_revoked && t.family_id === sid);
  rotated.last_used_at = new Date(Date.now() - 60_000);
  res = await run(auth.refresh, request(thief, { bearer: null }), response(thief));
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, 'SESSION_ENDED');
  assert.equal(table('user_sessions').find((s) => s.id === sid).revoked_reason, 'refresh_token_reuse');
  res = await authed(laptop, sessionController.getSessions);
  assert.equal(res.body.code, 'SESSION_REVOKED', 'the copied session is dead for everyone');
  assert.ok(table('security_events').some((e) => e.type === 'refresh_token_reuse'));
});

test('sign out of all other sessions keeps this one', async () => {
  await signIn(laptop);
  await signIn(phone);
  const extra = browser(CHROME, '105.112.1.1');
  extra.signed = { ...laptop.signed };
  await signIn(extra);
  const res = await authed(laptop, sessionController.deleteOtherSessions);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.revokedSessions, table('user_sessions').filter((s) => s.revoked_reason === 'signed_out_other_sessions').length);
  assert.ok(res.body.revokedSessions >= 2);
  assert.equal((await authed(laptop, sessionController.getSessions)).body.data.sessions.length, 1);
  assert.equal((await authed(phone, sessionController.getSessions)).statusCode, 401);
});

test('sign out ends the session server-side, not just the cookie', async () => {
  const other = browser(CHROME, '105.112.1.1');
  other.signed = { ...laptop.signed };
  await signIn(other);
  const sid = jwt.decode(other.accessToken).sid;
  const res = await run(auth.logout, request(other), response(other));
  assert.equal(res.statusCode, 200);
  assert.ok(res.cleared.includes('refresh_token'));
  assert.equal(table('user_sessions').find((s) => s.id === sid).revoked_reason, 'signed_out');
  assert.equal((await authed(other, sessionController.getSessions)).statusCode, 401);
});

test('security activity lists what happened to the account', async () => {
  const res = await authed(laptop, sessionController.getSecurityActivity, { query: { limit: '50' } });
  assert.equal(res.statusCode, 200);
  const types = new Set(res.body.data.events.map((e) => e.type));
  for (const type of ['sign_in', 'new_device_alert', 'session_revoked', 'refresh_token_reuse', 'sessions_revoked', 'signed_out']) {
    assert.ok(types.has(type), `missing ${type}`);
  }
});

test('"This wasn\'t me": public inspect is read-only; confirm signs every device out', async () => {
  await signIn(phone);
  const fresh = browser(IPHONE, '197.210.5.5');
  await signIn(fresh);
  const raw = mail.alerts[mail.alerts.length - 1].secureUrl.split('#token=')[1];
  const visitor = browser(CHROME, '102.1.1.1');

  let res = await run(sessionController.inspectSecureAccount, request(visitor, { body: { token: raw }, bearer: null }), response(visitor));
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Referrer-Policy'], 'no-referrer');
  assert.equal(res.body.data.email, 'ad*@example.test');
  assert.equal(res.body.data.signIn.ipAddress, '197.210.5.5');
  assert.equal((await authed(laptop, sessionController.getSessions)).statusCode, 200, 'inspect changes nothing');

  res = await run(sessionController.secureAccount, request(visitor, { body: { token: raw }, bearer: null }), response(visitor));
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.data.revokedSessions >= 3);
  assert.equal(res.body.data.resetUrl, 'https://app.example.test/auth/forgottenpassword.html?email=ada%40example.test');
  assert.equal((await authed(laptop, sessionController.getSessions)).statusCode, 401);
  assert.equal((await authed(fresh, sessionController.getSessions)).statusCode, 401);

  res = await run(sessionController.secureAccount, request(visitor, { body: { token: raw }, bearer: null }), response(visitor));
  assert.equal(res.statusCode, 410);
  assert.equal(res.body.code, 'LINK_USED');
  res = await run(sessionController.inspectSecureAccount, request(visitor, { body: { token: 'x'.repeat(43) }, bearer: null }), response(visitor));
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.code, 'LINK_INVALID');
});

test('password reset tokens are single use and die when the account is secured', async () => {
  // Issued in the same second as the account_secured event above: superseded.
  const resetToken = tokens.generatePasswordResetToken({ userId: 'user-1', email: 'ada@example.test' });
  // JWT iat has one-second resolution; a token from a later second is valid once.
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const fresh = tokens.generatePasswordResetToken({ userId: 'user-1', email: 'ada@example.test' });
  let res = await run(auth.resetPassword, request(laptop, { body: { reset_token: fresh, password: 'Brand-New-Pass1!' }, bearer: null }), response());
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  res = await run(auth.resetPassword, request(laptop, { body: { reset_token: fresh, password: 'Another-Pass2!' }, bearer: null }), response());
  assert.equal(res.statusCode, 400, 'a reset token works once');
  res = await run(auth.resetPassword, request(laptop, { body: { reset_token: resetToken, password: 'Another-Pass2!' }, bearer: null }), response());
  assert.equal(res.statusCode, 400, 'an older token is superseded');
});

test('2-step: sign-in challenge, single-use codes, step-up to turn it off, per-account lockout', async () => {
  const user = table('users')[0];
  Object.assign(user, { two_factor_enabled: true, two_factor_secret: TOTP_SECRET, two_factor_last_used_step: null });
  stateCache.clear();
  const desk = browser(CHROME, '105.112.1.1');
  const challenge = await signIn(desk);
  assert.equal(challenge.body.data.requires_2fa, true);
  const temp = challenge.body.data.temp_token;
  const code = speakeasy.totp({ secret: TOTP_SECRET, encoding: 'base32' });
  let res = await authed(desk, auth.verifyTwoFactor, { body: { code, trust_device: true }, bearer: temp }, middleware.authenticateTwoFactorChallenge);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  desk.accessToken = res.body.data.access_token;
  assert.equal(table('user_sessions').find((s) => s.id === jwt.decode(desk.accessToken).sid).mfa_verified, true);
  res = await authed(desk, auth.verifyTwoFactor, { body: { code }, bearer: temp }, middleware.authenticateTwoFactorChallenge);
  assert.equal(res.statusCode, 400, 'a code cannot be replayed');

  const remembered = await signIn(desk);
  assert.equal(remembered.body.data.requires_2fa, undefined, 'a remembered device skips the code');

  res = await authed(desk, auth.disableTwoFactor, { body: {} });
  assert.equal(res.body.code, 'TWO_FACTOR_CODE_REQUIRED');
  for (let i = 0; i < 5; i++) {
    res = await authed(desk, auth.disableTwoFactor, { body: { code: '000000' } });
    assert.equal(res.body.code, 'TWO_FACTOR_CODE_INVALID');
  }
  res = await authed(desk, auth.disableTwoFactor, { body: { code: '000000' } });
  assert.equal(res.statusCode, 429);
  assert.equal(res.body.code, 'TWO_FACTOR_LOCKED');
  assert.equal(user.two_factor_enabled, true, 'still on');

  table('security_events').filter((e) => e.type === 'two_factor_failed').forEach((e) => { e.created_at = new Date(Date.now() - 20 * 60_000); });
  user.two_factor_last_used_step = null;
  res = await authed(desk, auth.disableTwoFactor, { body: { code: speakeasy.totp({ secret: TOTP_SECRET, encoding: 'base32' }) } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(user.two_factor_enabled, false);
  assert.ok(table('user_devices').every((d) => d.mfa_trusted_until === null), 'remembered devices lose 2-step trust');
  assert.ok(mail.changes.some((m) => m.change === 'two_factor_disabled'));
});

test('a revoked session cannot confirm 2-step setup with its access token', async () => {
  const sid = jwt.decode(laptop.accessToken).sid;
  assert.ok(table('user_sessions').find((s) => s.id === sid).revoked_at);
  const res = await authed(laptop, auth.verifyTwoFactor, { body: { code: '123456' } }, middleware.authenticateTwoFactorChallenge);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, 'SESSION_REVOKED');
});

test('query-string access tokens are refused', async () => {
  const desk = browser(CHROME, '105.112.1.1');
  await signIn(desk);
  const req = request(desk, { bearer: null, query: { token: desk.accessToken } });
  const res = response();
  let passed = false;
  await middleware.authenticateToken(req, res, () => { passed = true; });
  assert.equal(passed, false);
  assert.equal(res.statusCode, 401);
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`PASS ${name}`);
    } catch (error) {
      failed++;
      console.error(`FAIL ${name}\n`, error);
    }
  }
  console.log(`sessions.e2e.test.js: ${tests.length - failed}/${tests.length} passed`);
  if (failed) process.exitCode = 1;
  setImmediate(() => process.exit());
})();
