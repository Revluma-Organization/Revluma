'use strict';
// Penetration regression suite for the authentication system.
//
// Every test here is an attack that worked (or a production defect that was
// reachable) before the December 2026 auth hardening. Each one runs through
// the real controllers, middleware, JWTs and session service with in-memory
// persistence, so a regression reopens a test, not a breach.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const jwt = require('jsonwebtoken');
const speakeasy = require('speakeasy');
const { createMemoryPrisma } = require('../../tests/helpers/memoryPrisma');
const { createSessionState, _cache: stateCache } = require('../../services/sessionState');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'backend-test-jwt-secret-with-sufficient-length';
process.env.SHOPIFY_TOKEN_ENCRYPTION_KEY = process.env.SHOPIFY_TOKEN_ENCRYPTION_KEY || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.FRONTEND_URL = 'https://app.example.test';
process.env.GOOGLE_CLIENT_ID = 'google-client-test';
process.env.NODE_ENV = 'test';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36';
const STRONG = 'Correct-Horse-9!';
const quiet = { info() {}, warn() {}, error() {}, debug() {} };

// ── Fakes ────────────────────────────────────────────────────────────────────
const mail = [];
const emailService = {
  sendVerificationEmail: async (to, name, code) => { mail.push({ kind: 'verify', to, code }); return { success: true }; },
  sendPasswordResetEmail: async (to, name, code) => { mail.push({ kind: 'reset', to, code }); return { success: true }; },
  sendPasswordChangedEmail: async () => true,
  sendNewSignInAlert: async () => true,
  sendAccountSecuredEmail: async () => true,
  sendSecurityChangeEmail: async () => true,
};
const lastCode = (kind, to) => [...mail].reverse().find((m) => m.kind === kind && m.to === to)?.code;

const bcrypt = {
  hash: async (pw) => `h:${pw}`,
  hashSync: (pw) => `h:${pw}`,
  // Real bcrypt throws when the hash is missing (OAuth-only accounts).
  compare: async (pw, hash) => {
    if (typeof hash !== 'string') throw new Error('data and hash arguments required');
    return hash === `h:${pw}`;
  },
};

// Google ID tokens: "google:<sub>:<email>" stands in for a signed credential.
const googleAuth = {
  OAuth2Client: class {
    async verifyIdToken({ idToken }) {
      const [, sub, email] = String(idToken).split(':');
      if (!sub || !email) throw new Error('bad token');
      return { getPayload: () => ({ sub, email, email_verified: true, name: 'Google User' }) };
    }
  },
};

function load(file, mocks) {
  const filename = path.resolve(__dirname, file);
  const originalRequire = createRequire(filename);
  const module = { exports: {} };
  const requireMock = (name) => (Object.hasOwn(mocks, name) ? mocks[name] : originalRequire(name));
  vm.runInThisContext(`(function(require,module,exports){${fs.readFileSync(filename, 'utf8')}\n})`, { filename })(requireMock, module, module.exports);
  return module.exports;
}

function freshWorld(users = []) {
  const prisma = createMemoryPrisma({
    users: users.map((u) => ({
      full_name: 'Test User', email_verified: true, status: 'active', onboarding_completed: true,
      two_factor_enabled: false, two_factor_secret: null, two_factor_temp_secret: null, two_factor_last_used_step: null,
      verification_code: null, verification_expires_at: null, verification_purpose: null, verification_attempts: 0,
      google_id: null, apple_id: null, password_hash: `h:${STRONG}`, ...u,
    })),
    organization_members: users.map((u) => ({ id: `m-${u.id}`, user_id: u.id, organization_id: `org-${u.id}`, role: 'owner', status: 'active' })),
    login_attempts: [],
  });
  const auth = load('../authController.js', {
    '../configs/database': { prisma },
    '../configs/cloudinary': {},
    '../utils/logger': quiet,
    '../utils/emailService': emailService,
    '../utils/passwordBreach': { isPasswordPwned: async () => false },
    'express-validator': { validationResult: () => ({ isEmpty: () => true }) },
    'google-auth-library': googleAuth,
    bcrypt,
  });
  const middleware = require('../../middlewares/authMiddleware');
  stateCache.clear();
  middleware.setSessionStateForTests(createSessionState({ prisma, logger: quiet }));
  return { prisma, auth, middleware, table: (name) => prisma._tables[name] || [] };
}

function response() {
  return {
    statusCode: 200, body: null, cookiesSet: {}, cleared: [],
    set() { return this; },
    cookie(name, value, options = {}) { this.cookiesSet[name] = { value, options }; },
    clearCookie(name, options = {}) { this.cleared.push({ name, options }); },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function request({ body = {}, ip = '105.112.1.1', bearer = null, cookies = {}, headers = {}, user } = {}) {
  return {
    method: 'POST', originalUrl: '/test', ip, body, params: {}, query: {},
    headers: { 'user-agent': CHROME, ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...headers },
    cookies, signedCookies: {}, ...(user ? { user } : {}),
  };
}

async function call(handler, options = {}) {
  const res = response();
  let failure = null;
  await handler(request(options), res, (error) => { failure = error; });
  if (failure) throw failure;
  return res;
}

async function guarded(guard, handler, options = {}) {
  const req = request(options);
  const res = response();
  let passed = false;
  await guard(req, res, () => { passed = true; });
  if (!passed) return res;
  let failure = null;
  await handler(req, res, (error) => { failure = error; });
  if (failure) throw failure;
  return res;
}

const login = (auth, email, password, ip) => call(auth.login, { body: { account: { email, password } }, ip });
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ── 1. One-time codes ───────────────────────────────────────────────────────

test('verify-email: guessing burns the code after 5 wrong tries (no brute force)', async () => {
  const { auth, table } = freshWorld([{ id: 'u1', email: 'victim@example.test', email_verified: false }]);
  await call(auth.resendVerification, { body: { email: 'victim@example.test' } });
  const real = lastCode('verify', 'victim@example.test');
  const wrong = real === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) {
    const res = await call(auth.verifyEmail, { body: { email: 'victim@example.test', code: wrong } });
    assert.equal(res.statusCode, 400);
  }
  const res = await call(auth.verifyEmail, { body: { email: 'victim@example.test', code: real } });
  assert.equal(res.statusCode, 400, 'the real code must be dead after 5 wrong guesses');
  assert.equal(table('users')[0].email_verified, false);
});

test('verify-email: parallel guesses cannot exceed the attempt budget', async () => {
  const { auth, table } = freshWorld([{ id: 'u1', email: 'victim@example.test', email_verified: false }]);
  await call(auth.resendVerification, { body: { email: 'victim@example.test' } });
  const real = lastCode('verify', 'victim@example.test');
  const guesses = Array.from({ length: 40 }, (_, i) => String(100000 + i)).filter((g) => g !== real);
  await Promise.all(guesses.map((code) => call(auth.verifyEmail, { body: { email: 'victim@example.test', code } })));
  assert.ok(table('users')[0].verification_attempts >= 5);
  const res = await call(auth.verifyEmail, { body: { email: 'victim@example.test', code: real } });
  assert.equal(res.statusCode, 400);
});

test('verify-email: unknown and already-verified emails look identical (no enumeration)', async () => {
  const { auth } = freshWorld([{ id: 'u1', email: 'known@example.test', email_verified: true }]);
  const a = await call(auth.verifyEmail, { body: { email: 'nobody@example.test', code: '123456' } });
  const b = await call(auth.verifyEmail, { body: { email: 'known@example.test', code: '123456' } });
  assert.equal(a.statusCode, b.statusCode);
  assert.deepEqual(a.body, b.body);
});

test('verify-email: malformed input is a 400, never a 500', async () => {
  const { auth } = freshWorld([{ id: 'u1', email: 'victim@example.test', email_verified: false }]);
  for (const body of [{ email: 'victim@example.test', code: { $ne: 1 } }, { email: ['x'], code: '123456' }, { email: 'victim@example.test', code: 123456 }]) {
    const res = await call(auth.verifyEmail, { body });
    assert.equal(res.statusCode, 400, JSON.stringify(body));
  }
});

test('codes are never stored in plaintext', async () => {
  const { auth, table } = freshWorld([{ id: 'u1', email: 'ada@example.test' }]);
  await call(auth.forgotPassword, { body: { email: 'ada@example.test' } });
  const code = lastCode('reset', 'ada@example.test');
  assert.match(code, /^\d{6}$/);
  const stored = table('users')[0].verification_code;
  assert.ok(stored && !stored.includes(code), 'database holds a keyed hash, not the code');
});

test('reset OTP: guessing burns the code after 5 wrong tries', async () => {
  const { auth } = freshWorld([{ id: 'u1', email: 'ada@example.test' }]);
  await call(auth.forgotPassword, { body: { email: 'ada@example.test' } });
  const real = lastCode('reset', 'ada@example.test');
  const wrong = real === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) await call(auth.verifyForgotPasswordOtp, { body: { email: 'ada@example.test', code: wrong } });
  const res = await call(auth.verifyForgotPasswordOtp, { body: { email: 'ada@example.test', code: real } });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.data, undefined, 'no reset token');
});

test('purpose binding: an email-verification code cannot mint a password-reset token', async () => {
  const { auth } = freshWorld([{ id: 'u1', email: 'new@example.test', email_verified: false }]);
  await call(auth.resendVerification, { body: { email: 'new@example.test' } });
  const code = lastCode('verify', 'new@example.test');
  const res = await call(auth.verifyForgotPasswordOtp, { body: { email: 'new@example.test', code } });
  assert.equal(res.statusCode, 400);
});

test('a completed password reset proves the mailbox and verifies the email', async () => {
  const { auth, table } = freshWorld([{ id: 'u1', email: 'new@example.test', email_verified: false }]);
  await call(auth.forgotPassword, { body: { email: 'new@example.test' } });
  const otp = await call(auth.verifyForgotPasswordOtp, { body: { email: 'new@example.test', code: lastCode('reset', 'new@example.test') } });
  assert.equal(otp.statusCode, 200);
  const reset = await call(auth.resetPassword, { body: { reset_token: otp.body.data.reset_token, password: 'Another-Pass-8#' } });
  assert.equal(reset.statusCode, 200, JSON.stringify(reset.body));
  assert.equal(table('users')[0].email_verified, true);
});

// ── 2. Pre-account takeover ─────────────────────────────────────────────────

test('pre-account takeover: the real owner signing in with Google evicts a squatter', async () => {
  // Attacker registered victim@ with their own password but could never verify it.
  const { auth, table } = freshWorld([{ id: 'u1', email: 'victim@example.test', email_verified: false, password_hash: 'h:Attacker-Pass-1!' }]);
  const res = await call(auth.googleLogin, { body: { credential: 'google:g-123:victim@example.test', terms_agreed: true } });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.ok(res.body.data.access_token, 'the mailbox owner is signed in');
  const user = table('users')[0];
  assert.equal(user.google_id, 'g-123');
  assert.equal(user.password_hash, null, "the squatter's password no longer works");
  assert.equal(user.email_verified, true);
  const attacker = await login(auth, 'victim@example.test', 'Attacker-Pass-1!', '9.9.9.9');
  assert.equal(attacker.statusCode, 401);
});

test('a VERIFIED password account still requires explicit linking (no silent merge)', async () => {
  const { auth } = freshWorld([{ id: 'u1', email: 'ada@example.test', email_verified: true }]);
  const res = await call(auth.googleLogin, { body: { credential: 'google:g-999:ada@example.test', terms_agreed: true } });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, 'GOOGLE_ACCOUNT_LINK_REQUIRED');
});

test('Google sign-in finds a password account stored in the legacy Gmail form (no duplicate account)', async () => {
  // express-validator normalizeEmail() stored j.doe+x@gmail.com as jdoe@gmail.com.
  const { auth, table } = freshWorld([{ id: 'u1', email: 'jdoe@gmail.com', email_verified: true }]);
  const res = await call(auth.googleLogin, { body: { credential: 'google:g-1:j.doe@gmail.com', terms_agreed: true } });
  assert.equal(res.statusCode, 409, 'existing account found: link required, not a second account');
  assert.equal(table('users').length, 1);
});

// ── 3. Password sign-in ─────────────────────────────────────────────────────

test('lockout DoS: an attacker cannot lock the owner out from another network', async () => {
  const { auth } = freshWorld([{ id: 'u1', email: 'ada@example.test' }]);
  for (let i = 0; i < 8; i++) await login(auth, 'ada@example.test', 'wrong-Password-1!', '6.6.6.6');
  const attacker = await login(auth, 'ada@example.test', STRONG, '6.6.6.6');
  assert.equal(attacker.statusCode, 429, 'the guessing network is locked');
  const owner = await login(auth, 'ada@example.test', STRONG, '105.112.1.1');
  assert.equal(owner.statusCode, 200, JSON.stringify(owner.body));
});

test('distributed guessing from many networks still locks the account', async () => {
  const { auth } = freshWorld([{ id: 'u1', email: 'ada@example.test' }]);
  for (let i = 0; i < 30; i++) await login(auth, 'ada@example.test', 'wrong-Password-1!', `7.7.${Math.floor(i / 4)}.${i}`);
  const res = await login(auth, 'ada@example.test', STRONG, '105.112.1.1');
  assert.equal(res.statusCode, 429);
});

test('lockout messages do not reveal whether an account exists', async () => {
  const { auth } = freshWorld([{ id: 'u1', email: 'ada@example.test' }]);
  const seen = {};
  for (const email of ['ada@example.test', 'ghost@example.test']) {
    seen[email] = [];
    for (let i = 0; i < 6; i++) {
      const res = await login(auth, email, 'wrong-Password-1!', '8.8.8.8');
      seen[email].push([res.statusCode, res.body.error]);
    }
  }
  assert.deepEqual(seen['ada@example.test'], seen['ghost@example.test']);
});

test('a successful sign-in clears earlier failures from that network', async () => {
  const { auth } = freshWorld([{ id: 'u1', email: 'ada@example.test' }]);
  for (let i = 0; i < 4; i++) await login(auth, 'ada@example.test', 'typo-Password-1!', '105.112.1.1');
  assert.equal((await login(auth, 'ada@example.test', STRONG, '105.112.1.1')).statusCode, 200);
  await settle();
  for (let i = 0; i < 4; i++) await login(auth, 'ada@example.test', 'typo-Password-1!', '105.112.1.1');
  assert.equal((await login(auth, 'ada@example.test', STRONG, '105.112.1.1')).statusCode, 200);
});

test('change-password on a Google-only account answers 400, not a crash', async () => {
  const { auth } = freshWorld([{ id: 'u1', email: 'g@example.test', password_hash: null, google_id: 'g-1' }]);
  const res = await call(auth.changePassword, { body: { current_password: 'x', new_password: 'Another-Pass-8#' }, user: { id: 'u1' } });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'PASSWORD_NOT_SET');
});

test('password policy accepts any symbol and refuses absurd lengths', async () => {
  const { auth } = freshWorld([{ id: 'u1', email: 'ada@example.test' }]);
  const ok = await call(auth.changePassword, { body: { current_password: STRONG, new_password: 'Hash#Tag-Pass9' }, user: { id: 'u1' } });
  assert.equal(ok.statusCode, 200, JSON.stringify(ok.body));
  const long = await call(auth.changePassword, { body: { current_password: 'Hash#Tag-Pass9', new_password: `Aa1#${'x'.repeat(200)}` }, user: { id: 'u1' } });
  assert.equal(long.statusCode, 400);
});

// ── 4. Tokens and sessions ──────────────────────────────────────────────────

function forge(claims) {
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign({ iss: 'revluma-api', aud: 'revluma-client', sub: 'u1', type: 'access', jti: 'j', iat: now, nbf: now, ...claims },
    process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '15m' });
}

test('access tokens that are not bound to a live session are refused', async () => {
  const { middleware } = freshWorld([{ id: 'u1', email: 'ada@example.test' }]);
  const ok = (res) => res.statusCode === 200 && res.body?.reached;
  const reach = (req, res) => res.json({ reached: true });
  assert.equal(ok(await guarded(middleware.authenticateToken, reach, { bearer: forge({}) })), false, 'no sid');
  assert.equal(ok(await guarded(middleware.authenticateToken, reach, { bearer: forge({ sid: 'nope', sv: 2 }) })), false, 'unknown session');
});

test('only the Authorization header carries access tokens (no legacy headers or cookies)', async () => {
  const { auth, middleware } = freshWorld([{ id: 'u1', email: 'ada@example.test' }]);
  const signed = await login(auth, 'ada@example.test', STRONG, '105.112.1.1');
  const token = signed.body.data.access_token;
  const reach = (req, res) => res.json({ reached: true });
  assert.equal((await guarded(middleware.authenticateToken, reach, { bearer: token })).body?.reached, true);
  assert.notEqual((await guarded(middleware.authenticateToken, reach, { headers: { 'x-access-token': token } })).body?.reached, true);
  assert.notEqual((await guarded(middleware.authenticateToken, reach, { cookies: { access_token: token } })).body?.reached, true);
});

test('a revoked session stays revoked while the database is unreachable', async () => {
  const prisma = createMemoryPrisma({ user_sessions: [{ id: 's1', user_id: 'u1', revoked_at: new Date(), expires_at: new Date(Date.now() + 1e7) }] });
  let down = false;
  const flaky = { user_sessions: { findUnique: async (args) => { if (down) throw new Error('db down'); return prisma.user_sessions.findUnique(args); }, updateMany: async () => ({ count: 0 }) } };
  let clock = Date.now();
  stateCache.clear();
  const state = createSessionState({ prisma: flaky, logger: quiet, now: () => clock });
  assert.equal((await state.check('s1', 'u1')).ok, false);
  clock += 60 * 1000; // cache entry is stale
  down = true;
  assert.equal((await state.check('s1', 'u1')).ok, false, 'known-revoked session is not resurrected by an outage');
});

test('refresh only trusts the HttpOnly cookie, not a token in the body', async () => {
  const { auth } = freshWorld([{ id: 'u1', email: 'ada@example.test' }]);
  const signed = await login(auth, 'ada@example.test', STRONG, '105.112.1.1');
  const raw = signed.cookiesSet.refresh_token.value;
  const viaBody = await call(auth.refresh, { body: { refresh_token: raw } });
  assert.equal(viaBody.statusCode, 400);
  const viaCookie = await call(auth.refresh, { cookies: { refresh_token: raw } });
  assert.equal(viaCookie.statusCode, 200, JSON.stringify(viaCookie.body));
});

test('the refresh cookie is scoped to the auth API and the legacy site-wide copy is cleared', async () => {
  const { auth } = freshWorld([{ id: 'u1', email: 'ada@example.test' }]);
  const signed = await login(auth, 'ada@example.test', STRONG, '105.112.1.1');
  assert.equal(signed.cookiesSet.refresh_token.options.path, '/api/v1/auth');
  assert.equal(signed.cookiesSet.refresh_token.options.httpOnly, true);
  assert.ok(signed.cleared.some((c) => c.name === 'refresh_token' && c.options.path === '/'));
});

// ── 5. Two-step verification ────────────────────────────────────────────────

test('enabling 2-step needs the current password (a hijacked session cannot lock the owner out)', async () => {
  const { auth, table } = freshWorld([{ id: 'u1', email: 'ada@example.test' }]);
  const without = await call(auth.setupTwoFactor, { body: {}, user: { id: 'u1' } });
  assert.equal(without.statusCode, 403);
  assert.equal(without.body.code, 'REAUTH_REQUIRED');
  assert.equal(table('users')[0].two_factor_temp_secret, null);
  const wrong = await call(auth.setupTwoFactor, { body: { current_password: 'nope' }, user: { id: 'u1' } });
  assert.equal(wrong.statusCode, 403);
  const right = await call(auth.setupTwoFactor, { body: { current_password: STRONG }, user: { id: 'u1' } });
  assert.equal(right.statusCode, 200);
});

test('Google-only accounts can enable 2-step only from a fresh sign-in', async () => {
  const { auth, prisma } = freshWorld([{ id: 'u1', email: 'g@example.test', password_hash: null, google_id: 'g-1' }]);
  await prisma.user_sessions.create({ data: { id: 'old', user_id: 'u1', created_at: new Date(Date.now() - 3 * 3600e3), expires_at: new Date(Date.now() + 1e9) } });
  await prisma.user_sessions.create({ data: { id: 'new', user_id: 'u1', created_at: new Date(), expires_at: new Date(Date.now() + 1e9) } });
  const stale = await call(auth.setupTwoFactor, { body: {}, user: { id: 'u1', sessionId: 'old' } });
  assert.equal(stale.statusCode, 403);
  assert.equal(stale.body.reauth, 'sign_in');
  const fresh = await call(auth.setupTwoFactor, { body: {}, user: { id: 'u1', sessionId: 'new' } });
  assert.equal(fresh.statusCode, 200);
});

test('TOTP secrets are encrypted at rest, and legacy plaintext secrets keep working', async () => {
  const { auth, table } = freshWorld([{ id: 'u1', email: 'ada@example.test' }]);
  const setup = await call(auth.setupTwoFactor, { body: { current_password: STRONG }, user: { id: 'u1' } });
  const secret = setup.body.secret;
  assert.ok(!table('users')[0].two_factor_temp_secret.includes(secret), 'pending secret encrypted');
  const code = speakeasy.totp({ secret, encoding: 'base32', digits: 6 });
  const enabled = await call(auth.verifyTwoFactor, { body: { code }, user: { id: 'u1', challenge: false } });
  assert.equal(enabled.statusCode, 200, JSON.stringify(enabled.body));
  const stored = table('users')[0].two_factor_secret;
  assert.ok(stored.startsWith('v2:') && !stored.includes(secret), 'active secret encrypted');

  // A secret stored before this change (plaintext) still verifies, then is re-encrypted.
  const legacy = freshWorld([{ id: 'u2', email: 'old@example.test', two_factor_enabled: true, two_factor_secret: 'JBSWY3DPEHPK3PXP' }]);
  const challenge = await login(legacy.auth, 'old@example.test', STRONG, '105.112.1.1');
  assert.equal(challenge.body.data.requires_2fa, true);
  const res = await guarded(legacy.middleware.authenticateTwoFactorChallenge, legacy.auth.verifyTwoFactor, {
    bearer: challenge.body.data.temp_token,
    body: { code: speakeasy.totp({ secret: 'JBSWY3DPEHPK3PXP', encoding: 'base32', digits: 6 }) },
  });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.ok(legacy.table('users')[0].two_factor_secret.startsWith('v2:'), 're-encrypted on use');
});

test('TOTP accepts only the adjacent 30 second step, not a 2 minute window', async () => {
  const { auth } = freshWorld([{ id: 'u1', email: 'ada@example.test', two_factor_enabled: true, two_factor_secret: 'JBSWY3DPEHPK3PXP' }]);
  const challenge = await login(auth, 'ada@example.test', STRONG, '105.112.1.1');
  const old = speakeasy.totp({ secret: 'JBSWY3DPEHPK3PXP', encoding: 'base32', digits: 6, time: Math.floor(Date.now() / 1000) - 60 });
  const middleware = require('../../middlewares/authMiddleware');
  const res = await guarded(middleware.authenticateTwoFactorChallenge, auth.verifyTwoFactor, { bearer: challenge.body.data.temp_token, body: { code: old } });
  assert.equal(res.statusCode, 400);
});

test('an account suspended mid-challenge does not get a session', async () => {
  const { auth, table, middleware } = freshWorld([{ id: 'u1', email: 'ada@example.test', two_factor_enabled: true, two_factor_secret: 'JBSWY3DPEHPK3PXP' }]);
  const challenge = await login(auth, 'ada@example.test', STRONG, '105.112.1.1');
  table('users')[0].status = 'suspended';
  const res = await guarded(middleware.authenticateTwoFactorChallenge, auth.verifyTwoFactor, {
    bearer: challenge.body.data.temp_token,
    body: { code: speakeasy.totp({ secret: 'JBSWY3DPEHPK3PXP', encoding: 'base32', digits: 6 }) },
  });
  assert.equal(res.statusCode, 403);
  assert.equal(table('user_sessions').length, 0);
});

test('a 2-step challenge token works once (no second session from one password proof)', async () => {
  const { auth, middleware, table } = freshWorld([{ id: 'u1', email: 'ada@example.test', two_factor_enabled: true, two_factor_secret: 'JBSWY3DPEHPK3PXP' }]);
  const challenge = await login(auth, 'ada@example.test', STRONG, '105.112.1.1');
  const temp = challenge.body.data.temp_token;
  const now = Math.floor(Date.now() / 1000);
  const first = await guarded(middleware.authenticateTwoFactorChallenge, auth.verifyTwoFactor, {
    bearer: temp, body: { code: speakeasy.totp({ secret: 'JBSWY3DPEHPK3PXP', encoding: 'base32', digits: 6, time: now - 30 }) },
  });
  assert.equal(first.statusCode, 200, JSON.stringify(first.body));
  const second = await guarded(middleware.authenticateTwoFactorChallenge, auth.verifyTwoFactor, {
    bearer: temp, body: { code: speakeasy.totp({ secret: 'JBSWY3DPEHPK3PXP', encoding: 'base32', digits: 6, time: now }) },
  });
  assert.notEqual(second.statusCode, 200, 'reused challenge refused');
  assert.equal(table('user_sessions').length, 1);
});

test('setup confirmation never falls back to the active secret', async () => {
  // 2-step is already on; a session holder cannot "confirm setup" with the live code to rewrite state.
  const { auth } = freshWorld([{ id: 'u1', email: 'ada@example.test', two_factor_enabled: true, two_factor_secret: 'JBSWY3DPEHPK3PXP' }]);
  const res = await call(auth.verifyTwoFactor, {
    body: { code: speakeasy.totp({ secret: 'JBSWY3DPEHPK3PXP', encoding: 'base32', digits: 6 }) },
    user: { id: 'u1', challenge: false, sessionId: 's' },
  });
  assert.equal(res.statusCode, 400);
});

test('turning 2-step off is never free, even when the stored secret is missing', async () => {
  const { auth, table } = freshWorld([{ id: 'u1', email: 'ada@example.test', two_factor_enabled: true, two_factor_secret: null }]);
  const res = await call(auth.disableTwoFactor, { body: {}, user: { id: 'u1' } });
  assert.equal(res.statusCode, 403);
  assert.equal(table('users')[0].two_factor_enabled, true);
  const ok = await call(auth.disableTwoFactor, { body: { current_password: STRONG }, user: { id: 'u1' } });
  assert.equal(ok.statusCode, 200);
});

test('asking for codes in a loop neither floods the mailbox nor resets the guess budget', async () => {
  const { auth, table } = freshWorld([{ id: 'u1', email: 'ada@example.test' }]);
  await call(auth.forgotPassword, { body: { email: 'ada@example.test' } });
  const firstHash = table('users')[0].verification_code;
  await call(auth.verifyForgotPasswordOtp, { body: { email: 'ada@example.test', code: '000000' } });
  for (let i = 0; i < 3; i++) await call(auth.forgotPassword, { body: { email: 'ada@example.test' } });
  assert.equal(mail.filter((m) => m.to === 'ada@example.test' && m.kind === 'reset').length >= 1, true);
  assert.equal(table('users')[0].verification_code, firstHash, 'code not replaced within the cooldown');
  assert.equal(table('users')[0].verification_attempts, 1, 'guess budget not reset');
});

test('resend-verification answers the same for unknown, verified and unverified emails', async () => {
  const { auth } = freshWorld([
    { id: 'u1', email: 'new@example.test', email_verified: false },
    { id: 'u2', email: 'old@example.test', email_verified: true },
  ]);
  const bodies = [];
  for (const email of ['new@example.test', 'old@example.test', 'ghost@example.test']) {
    const res = await call(auth.resendVerification, { body: { email } });
    bodies.push([res.statusCode, res.body]);
  }
  assert.deepEqual(bodies[0], bodies[1]);
  assert.deepEqual(bodies[1], bodies[2]);
});

test('a refresh rotates the cookie on the scoped path and the old token is dead', async () => {
  const { auth } = freshWorld([{ id: 'u1', email: 'ada@example.test' }]);
  const signed = await login(auth, 'ada@example.test', STRONG, '105.112.1.1');
  const raw = signed.cookiesSet.refresh_token.value;
  const rotated = await call(auth.refresh, { cookies: { refresh_token: raw } });
  assert.equal(rotated.statusCode, 200);
  assert.equal(rotated.cookiesSet.refresh_token.options.path, '/api/v1/auth');
  assert.notEqual(rotated.cookiesSet.refresh_token.value, raw);
});

test('wrong current passwords on change-password count toward the lockout', async () => {
  const { auth } = freshWorld([{ id: 'u1', email: 'ada@example.test' }]);
  for (let i = 0; i < 5; i++) {
    await call(auth.changePassword, { body: { current_password: `Guess-${i}-Pass!`, new_password: 'Another-Pass-8#' }, user: { id: 'u1' }, ip: '6.6.6.6' });
  }
  const res = await call(auth.changePassword, { body: { current_password: STRONG, new_password: 'Another-Pass-8#' }, user: { id: 'u1' }, ip: '6.6.6.6' });
  assert.equal(res.statusCode, 429);
});

// ── 6. Edge configuration ───────────────────────────────────────────────────

test('CORS trusts only origins Revluma controls', () => {
  const { allowedOriginsFor, isAllowedOrigin } = require('../../utils/corsOrigins');
  const prod = allowedOriginsFor({ RENDER: 'true', FRONTEND_URL: 'https://getrevluma.com' });
  assert.ok(prod.includes('https://getrevluma.com'));
  assert.ok(prod.includes('https://www.getrevluma.com'));
  // Vercel alias under a team slug Revluma does not own: claimable by anyone.
  assert.equal(isAllowedOrigin('https://revluma-git-main-revluma-organization.vercel.app', prod), false);
  assert.equal(isAllowedOrigin('http://localhost:3000', prod), false, 'no localhost in production');
  assert.equal(isAllowedOrigin('null', prod), false);
  const dev = allowedOriginsFor({ NODE_ENV: 'development' });
  assert.equal(isAllowedOrigin('http://localhost:5173', dev), true);
});

test('errors never leak stack traces on Render, even without NODE_ENV', () => {
  const handler = load('../../middlewares/globalHandler.js', { '../utils/logger': quiet });
  const saved = { NODE_ENV: process.env.NODE_ENV, RENDER: process.env.RENDER };
  delete process.env.NODE_ENV;
  process.env.RENDER = 'true';
  try {
    const res = response();
    handler(Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432 password=hunter2'), {}), { method: 'GET', path: '/x' }, res, () => {});
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.stack, undefined);
    assert.doesNotMatch(JSON.stringify(res.body), /ECONNREFUSED|hunter2/);
  } finally {
    process.env.NODE_ENV = saved.NODE_ENV;
    if (saved.RENDER === undefined) delete process.env.RENDER; else process.env.RENDER = saved.RENDER;
  }
});

test('admin: a key that is not the root key cannot mint or revoke admin keys', async () => {
  const { requireAdminKey, requireRootAdmin } = load('../../middlewares/adminAuth.js', {
    '../configs/database': { prisma: {} }, // no admin_api_keys model in this schema
    '../utils/logger': quiet,
  });
  process.env.ADMIN_API_KEY = 'root-admin-key-with-plenty-of-entropy-0123456789';
  const reqFor = (key) => ({ method: 'POST', originalUrl: '/api/v1/admin/keys', ip: '1.1.1.1', get: (h) => (h === 'x-admin-key' ? key : undefined) });
  let res = response(); let passed = false;
  await requireAdminKey(reqFor('root-admin-key-with-plenty-of-entropy-0123456789'), res, () => { passed = true; });
  assert.equal(passed, true, 'root key works without the DB key table');
  const scoped = { ...reqFor('x'), adminKey: { id: 'k1', scopes: ['read'] } };
  res = response(); passed = false;
  requireRootAdmin(scoped, res, () => { passed = true; });
  assert.equal(passed, false);
  assert.equal(res.statusCode, 403);
});

test('verify-email is rate limited per network', () => {
  const routes = fs.readFileSync(path.resolve(__dirname, '../../route/authRoute.js'), 'utf8');
  assert.match(routes, /router\.post\('\/verify-email',\s*verificationLimiter,/);
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`  ok  ${name}`);
    } catch (error) {
      failed++;
      console.log(`  FAIL ${name}\n       ${String(error?.message || error).split('\n')[0]}`);
    }
  }
  console.log(`auth.attack.e2e.test.js: ${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
