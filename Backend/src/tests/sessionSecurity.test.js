'use strict';
// Session security service: sign-in, new-device alerts, revocation, the
// "This wasn't me" link, 2-step device trust, limits and housekeeping.
// Runs against an in-memory Prisma stand-in; no database, no network.
const assert = require('node:assert/strict');
const { createMemoryPrisma } = require('./helpers/memoryPrisma');
const {
  createSessionSecurity,
  maskEmail,
  REVOKE_REASONS,
  DEVICE_COOKIE,
  MAX_ACTIVE_SESSIONS,
} = require('../services/sessionSecurity');
const { createSessionState, _cache: stateCache } = require('../services/sessionState');

const CHROME_WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36';
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const FIREFOX_LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';
const DAY = 24 * 60 * 60 * 1000;

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

function setup({ seed = {}, start = Date.parse('2026-12-01T10:00:00Z'), mailFails = false } = {}) {
  let clock = start;
  const now = () => clock;
  const prisma = createMemoryPrisma({
    users: [
      { id: 'u1', email: 'ada@example.test', full_name: 'Ada Obi', verification_code: '123456', verification_expires_at: new Date(start + 600000) },
      { id: 'u2', email: 'tolu@example.test', full_name: 'Tolu' },
    ],
    ...seed,
  }, { now });
  const mail = { alerts: [], secured: [] };
  const emailService = {
    async sendNewSignInAlert(to, details) {
      if (mailFails) throw new Error('mail down');
      mail.alerts.push({ to, ...details });
      return true;
    },
    async sendAccountSecuredEmail(to, details) { mail.secured.push({ to, ...details }); return true; },
  };
  let refreshCounter = 0;
  const sessions = createSessionSecurity({
    prisma,
    emailService,
    logger: { info() {}, warn() {}, error() {} },
    geolocate: async (ip) => (ip === '105.112.1.1' ? { city: 'Lagos', region: 'Lagos', country: 'Nigeria', countryCode: 'NG' } : { city: null, region: null, country: null, countryCode: null }),
    generateRefreshToken: () => {
      refreshCounter++;
      return { raw: `raw-${refreshCounter}`, hash: `hash-${refreshCounter}`, expiresAt: new Date(clock + 7 * DAY) };
    },
    frontendUrl: 'https://app.example.test/',
    now,
    defer: (task) => { Promise.resolve().then(task); },
  });
  return { prisma, sessions, mail, advance: (ms) => { clock += ms; }, now };
}

function request({ ua = CHROME_WINDOWS, ip = '105.112.1.1', deviceCookie = null } = {}) {
  return { headers: { 'user-agent': ua }, ip, signedCookies: deviceCookie ? { [DEVICE_COOKIE]: deviceCookie } : {}, cookies: {} };
}

function response() {
  return {
    cookies: {},
    cleared: [],
    cookie(name, value, options) { this.cookies[name] = { value, options }; },
    clearCookie(name) { this.cleared.push(name); },
  };
}

async function signIn(ctx, user, options = {}) {
  const req = request(options);
  const res = response();
  const result = await ctx.sessions.startSession(req, res, user, options);
  await result.background;
  return { req, res, result, deviceCookie: req.signedCookies[DEVICE_COOKIE] };
}

const ADA = { id: 'u1', email: 'ada@example.test', full_name: 'Ada Obi' };
const TOLU = { id: 'u2', email: 'tolu@example.test', full_name: 'Tolu' };

test('first sign-in creates a session, its refresh token family and a signed device cookie; no alert', async () => {
  const ctx = setup();
  const { res, result, deviceCookie } = await signIn(ctx, ADA, { method: 'password' });
  const session = ctx.prisma._tables.user_sessions[0];
  assert.equal(session.id, result.sessionId);
  assert.equal(session.user_id, 'u1');
  assert.equal(session.browser, 'Chrome');
  assert.equal(session.os, 'Windows');
  assert.equal(session.device_type, 'desktop');
  assert.equal(session.city, 'Lagos');
  assert.equal(session.country_code, 'NG');
  assert.equal(session.expires_at.getTime() - session.created_at.getTime(), 30 * DAY);
  const token = ctx.prisma._tables.refresh_tokens[0];
  assert.equal(token.family_id, result.sessionId);
  assert.equal(token.token_hash, 'hash-1');
  assert.equal(result.refreshToken, 'raw-1');
  assert.match(deviceCookie, /^[a-f0-9]{64}$/);
  assert.equal(res.cookies[DEVICE_COOKIE].options.signed, true);
  assert.equal(res.cookies[DEVICE_COOKIE].options.httpOnly, true);
  assert.notEqual(ctx.prisma._tables.user_devices[0].device_hash, deviceCookie, 'only the hash is stored');
  assert.equal(result.newDevice, false);
  assert.equal(ctx.mail.alerts.length, 0);
  const events = ctx.prisma._tables.security_events.map((e) => e.type);
  assert.deepEqual(events, ['sign_in']);
});

test('the same device signing in again is recognised by its cookie; no alert', async () => {
  const ctx = setup();
  const first = await signIn(ctx, ADA);
  ctx.advance(DAY);
  const second = await signIn(ctx, ADA, { deviceCookie: first.deviceCookie, ip: '102.89.9.9' });
  assert.equal(second.result.newDevice, false);
  assert.equal(second.res.cookies[DEVICE_COOKIE], undefined, 'an existing cookie is not re-issued');
  assert.equal(ctx.mail.alerts.length, 0);
  assert.equal(ctx.prisma._tables.user_devices.length, 1);
});

test('a new device triggers one alert email with device, location, IP and a fragment-only secure link', async () => {
  const ctx = setup();
  await signIn(ctx, ADA);
  ctx.advance(DAY);
  const { result } = await signIn(ctx, ADA, { ua: SAFARI_IPHONE, ip: '41.58.2.2', method: 'google' });
  assert.equal(result.newDevice, true);
  assert.equal(ctx.mail.alerts.length, 1);
  const alert = ctx.mail.alerts[0];
  assert.equal(alert.to, 'ada@example.test');
  assert.equal(alert.name, 'Ada Obi');
  assert.equal(alert.device, 'Safari on iOS');
  assert.equal(alert.deviceType, 'mobile');
  assert.equal(alert.ip, '41.58.2.2');
  assert.equal(alert.method, 'google');
  assert.equal(alert.sessionsUrl, 'https://app.example.test/dashboard/settings/active-sessions');
  assert.match(alert.secureUrl, /^https:\/\/app\.example\.test\/dashboard\/secure-account#token=[A-Za-z0-9_-]{43}$/);
  const raw = alert.secureUrl.split('#token=')[1];
  const stored = ctx.prisma._tables.security_action_tokens[0];
  assert.notEqual(stored.token_hash, raw, 'link tokens are stored hashed');
  assert.equal(stored.purpose, 'secure_account');
  assert.equal(stored.session_id, result.sessionId);
  assert.equal(stored.expires_at.getTime() - ctx.now(), 7 * DAY);
  const alertEvent = ctx.prisma._tables.security_events.find((e) => e.type === 'new_device_alert');
  assert.equal(alertEvent.metadata.email_sent, true);
});

test('alerts are de-duplicated and cookieless browsers on a known network do not alert every time', async () => {
  const ctx = setup();
  await signIn(ctx, ADA);
  await signIn(ctx, ADA, { ua: FIREFOX_LINUX, ip: '41.58.2.2' });
  await signIn(ctx, ADA, { ua: FIREFOX_LINUX, ip: '41.58.2.2' }); // cookie cleared, same browser/OS/IP
  assert.equal(ctx.mail.alerts.length, 1);
  ctx.advance(91 * DAY);
  await signIn(ctx, ADA, { ua: FIREFOX_LINUX, ip: '41.58.2.2' }); // outside the 90 day memory
  assert.equal(ctx.mail.alerts.length, 2);
});

test('a mail outage never fails or delays the sign-in', async () => {
  const ctx = setup({ mailFails: true });
  await signIn(ctx, ADA);
  const { result } = await signIn(ctx, ADA, { ua: SAFARI_IPHONE, ip: '41.58.2.2' });
  assert.ok(result.sessionId);
  const alertEvent = ctx.prisma._tables.security_events.find((e) => e.type === 'new_device_alert');
  assert.equal(alertEvent.metadata.email_sent, false);
});

test('listSessions: current first, readable device and location, revoked and idled-out sessions hidden', async () => {
  const ctx = setup();
  const a = await signIn(ctx, ADA);
  ctx.advance(60000);
  const b = await signIn(ctx, ADA, { ua: SAFARI_IPHONE, ip: '41.58.2.2' });
  const c = await signIn(ctx, ADA, { ua: FIREFOX_LINUX, ip: '8.8.8.8' });
  await signIn(ctx, TOLU);
  ctx.prisma._tables.refresh_tokens = ctx.prisma._tables.refresh_tokens.filter((t) => t.family_id !== c.result.sessionId);
  const list = await ctx.sessions.listSessions('u1', a.result.sessionId);
  assert.deepEqual(list.map((s) => s.id), [a.result.sessionId, b.result.sessionId]);
  assert.equal(list[0].current, true);
  assert.equal(list[0].device.label, 'Chrome on Windows');
  assert.equal(list[0].location.label, 'Lagos, Nigeria');
  assert.equal(list[1].device.type, 'mobile');
  assert.ok(list[1].idleExpiresAt);
  assert.ok(!list.some((s) => s.id === c.result.sessionId));
});

test('revokeSession is scoped to its owner, ends the session, deletes its tokens and is audited', async () => {
  const ctx = setup();
  const a = await signIn(ctx, ADA);
  const b = await signIn(ctx, ADA, { ua: SAFARI_IPHONE, ip: '41.58.2.2' });
  const t = await signIn(ctx, TOLU);
  assert.equal(await ctx.sessions.revokeSession('u1', t.result.sessionId), false, 'another user\'s session is not found');
  assert.equal(ctx.prisma._tables.user_sessions.find((s) => s.id === t.result.sessionId).revoked_at, null);
  stateCache.set(b.result.sessionId, { userId: 'u1', revoked: false, expiresAt: Infinity, cachedUntil: Infinity });
  const ok = await ctx.sessions.revokeSession('u1', b.result.sessionId, { reason: REVOKE_REASONS.USER, actorSessionId: a.result.sessionId, req: request() });
  assert.equal(ok, true);
  const row = ctx.prisma._tables.user_sessions.find((s) => s.id === b.result.sessionId);
  assert.ok(row.revoked_at);
  assert.equal(row.revoked_reason, 'revoked_by_user');
  assert.equal(row.revoked_by, a.result.sessionId);
  assert.equal(ctx.prisma._tables.refresh_tokens.filter((x) => x.family_id === b.result.sessionId).length, 0);
  assert.equal(stateCache.get(b.result.sessionId)?.revoked, true, 'the session check cache marks it revoked at once (and keeps that through a DB outage)');
  const event = ctx.prisma._tables.security_events.find((e) => e.type === 'session_revoked');
  assert.equal(event.metadata.target_device, 'Safari on iOS');
  assert.equal(await ctx.sessions.revokeSession('u1', b.result.sessionId), false, 'already revoked');
});

test('revokeAllSessions keeps the current session and removes legacy tokens of the others', async () => {
  const ctx = setup({ seed: { refresh_tokens: [{ id: 'legacy', user_id: 'u1', token_hash: 'legacy', family_id: 'legacy-family', expires_at: new Date(Date.parse('2026-12-05T00:00:00Z')) }] } });
  const a = await signIn(ctx, ADA);
  await signIn(ctx, ADA, { ua: SAFARI_IPHONE });
  await signIn(ctx, ADA, { ua: FIREFOX_LINUX });
  await signIn(ctx, TOLU);
  const count = await ctx.sessions.revokeAllSessions('u1', { exceptSessionId: a.result.sessionId, reason: REVOKE_REASONS.OTHERS, event: 'sessions_revoked', req: request() });
  assert.equal(count, 2);
  const live = ctx.prisma._tables.user_sessions.filter((s) => !s.revoked_at).map((s) => s.user_id === 'u1' ? s.id : 'tolu');
  assert.deepEqual(live.sort(), [a.result.sessionId, 'tolu'].sort());
  assert.deepEqual(ctx.prisma._tables.refresh_tokens.filter((t) => t.user_id === 'u1').map((t) => t.family_id), [a.result.sessionId]);
  assert.equal(ctx.prisma._tables.security_events.find((e) => e.type === 'sessions_revoked').metadata.count, 2);
});

test('revokeSessionByRefreshHash signs out exactly the session holding that token', async () => {
  const ctx = setup();
  const a = await signIn(ctx, ADA);
  const b = await signIn(ctx, ADA, { ua: SAFARI_IPHONE });
  const family = await ctx.sessions.revokeSessionByRefreshHash('u1', 'hash-2', { req: request() });
  assert.equal(family, b.result.sessionId);
  assert.ok(ctx.prisma._tables.user_sessions.find((s) => s.id === b.result.sessionId).revoked_at);
  assert.equal(ctx.prisma._tables.user_sessions.find((s) => s.id === a.result.sessionId).revoked_at, null);
  assert.equal(await ctx.sessions.revokeSessionByRefreshHash('u2', 'hash-1'), null, 'a token is only matched for its owner');
});

test('the session limit signs out the least recently used sessions', async () => {
  const ctx = setup();
  const ids = [];
  for (let i = 0; i < MAX_ACTIVE_SESSIONS + 2; i++) {
    ctx.advance(1000);
    ids.push((await signIn(ctx, ADA)).result.sessionId);
  }
  const revoked = ctx.prisma._tables.user_sessions.filter((s) => s.revoked_at);
  assert.deepEqual(revoked.map((s) => s.id).sort(), ids.slice(0, 2).sort());
  assert.ok(revoked.every((s) => s.revoked_reason === 'session_limit'));
});

test('refresh helpers: idle expiry is capped by the absolute lifetime; ended sessions are unusable', async () => {
  const ctx = setup();
  const a = await signIn(ctx, ADA);
  const session = ctx.prisma._tables.user_sessions[0];
  assert.equal(ctx.sessions.refreshExpiryFor(session).getTime(), ctx.now() + 7 * DAY);
  ctx.advance(27 * DAY);
  assert.equal(ctx.sessions.refreshExpiryFor(session).getTime(), session.expires_at.getTime());
  assert.deepEqual(ctx.sessions.sessionUsable(session), { ok: true });
  ctx.advance(4 * DAY);
  assert.equal(ctx.sessions.sessionUsable(session).reason, 'session_expired');
  assert.equal(ctx.sessions.sessionUsable({ ...session, revoked_at: new Date() }).reason, 'session_revoked');
  assert.equal(ctx.sessions.sessionUsable(null).reason, 'session_not_found');
  void a;
});

test('sessionForRefresh adopts pre-upgrade refresh tokens into a session row once', async () => {
  const ctx = setup();
  const stored = { user_id: 'u1', family_id: '7d1d7c4e-2f7e-4a5b-9c1d-3e4f5a6b7c8d', ip_address: '1.2.3.4', created_at: new Date(ctx.now() - DAY) };
  const first = await ctx.sessions.sessionForRefresh(stored, request());
  const second = await ctx.sessions.sessionForRefresh(stored, request());
  assert.equal(first.id, stored.family_id);
  assert.equal(second.id, stored.family_id);
  assert.equal(ctx.prisma._tables.user_sessions.length, 1);
  assert.equal(first.browser, 'Chrome');
});

test('noteRefresh records activity and re-locates when the network changes', async () => {
  const ctx = setup();
  await signIn(ctx, ADA, { ip: '8.8.8.8' });
  const session = ctx.prisma._tables.user_sessions[0];
  assert.equal(session.city, null);
  ctx.advance(60000);
  ctx.sessions.noteRefresh(request({ ip: '105.112.1.1' }), { ...session });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.last_ip_address, '105.112.1.1');
  assert.equal(session.city, 'Lagos');
  assert.equal(session.last_seen_at.getTime(), ctx.now());
});

test('"This wasn\'t me": inspect is read-only, confirm secures the account once', async () => {
  const ctx = setup();
  const home = await signIn(ctx, ADA);
  await ctx.sessions.trustDeviceForMfa(home.req, response(), 'u1');
  const intruder = await signIn(ctx, ADA, { ua: SAFARI_IPHONE, ip: '41.58.2.2' });
  const raw = ctx.mail.alerts[0].secureUrl.split('#token=')[1];

  const inspected = await ctx.sessions.inspectSecureAccountToken(raw);
  assert.equal(inspected.status, 'valid');
  assert.equal(inspected.email, 'ad*@example.test');
  assert.equal(inspected.signIn.device, 'Safari on iOS');
  assert.equal(inspected.signIn.stillSignedIn, true);
  assert.equal(ctx.prisma._tables.security_action_tokens[0].used_at, null, 'inspect never consumes the link');
  assert.equal((await ctx.sessions.inspectSecureAccountToken(raw)).status, 'valid', 'scanners can open it repeatedly');

  const secured = await ctx.sessions.secureAccount(raw, request({ ip: '105.112.1.1' }));
  assert.equal(secured.status, 'secured');
  assert.equal(secured.revokedSessions, 2);
  assert.equal(secured.resetUrl, 'https://app.example.test/auth/forgottenpassword.html?email=ada%40example.test');
  assert.ok(ctx.prisma._tables.user_sessions.filter((s) => s.user_id === 'u1').every((s) => s.revoked_reason === 'secured_from_email'));
  assert.equal(ctx.prisma._tables.refresh_tokens.filter((t) => t.user_id === 'u1').length, 0);
  assert.ok(ctx.prisma._tables.user_devices.every((d) => d.mfa_trusted_until === null), '2-step trust is dropped');
  const intruderDevice = ctx.prisma._tables.user_sessions.find((s) => s.id === intruder.result.sessionId).device_id;
  assert.ok(!ctx.prisma._tables.user_devices.some((d) => d.id === intruderDevice), 'the suspicious device is forgotten');
  const user = ctx.prisma._tables.users.find((u) => u.id === 'u1');
  assert.equal(user.verification_code, null, 'pending reset codes are cancelled');
  assert.ok(user.email, 'the account is not deleted or locked');
  assert.ok(ctx.prisma._tables.security_events.some((e) => e.type === 'account_secured'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ctx.mail.secured.length, 1);

  assert.equal((await ctx.sessions.secureAccount(raw, request())).status, 'used');
  assert.equal((await ctx.sessions.inspectSecureAccountToken(raw)).status, 'used');
});

test('secure-account links: malformed, unknown and expired tokens are refused', async () => {
  const ctx = setup();
  await signIn(ctx, ADA);
  await signIn(ctx, ADA, { ua: SAFARI_IPHONE, ip: '41.58.2.2' });
  const raw = ctx.mail.alerts[0].secureUrl.split('#token=')[1];
  assert.equal((await ctx.sessions.inspectSecureAccountToken('short')).status, 'invalid');
  assert.equal((await ctx.sessions.inspectSecureAccountToken({ $ne: null })).status, 'invalid');
  assert.equal((await ctx.sessions.secureAccount('A'.repeat(43), request())).status, 'invalid');
  ctx.advance(7 * DAY + 1);
  assert.equal((await ctx.sessions.secureAccount(raw, request())).status, 'expired');
  assert.ok(ctx.prisma._tables.user_sessions.every((s) => !s.revoked_at), 'an expired link changes nothing');
});

test('2-step "remember this device" is a revocable server-side flag', async () => {
  const ctx = setup();
  const home = await signIn(ctx, ADA);
  assert.equal(await ctx.sessions.isDeviceTrustedForMfa(home.req, 'u1'), false);
  const res = response();
  await ctx.sessions.trustDeviceForMfa(home.req, res, 'u1');
  assert.ok(res.cleared.includes('trusted_2fa_device'), 'the legacy stateless cookie is cleared');
  assert.equal(await ctx.sessions.isDeviceTrustedForMfa(home.req, 'u1'), true);
  assert.equal(await ctx.sessions.isDeviceTrustedForMfa(home.req, 'u2'), false, 'trust is per account');
  assert.equal(await ctx.sessions.isDeviceTrustedForMfa(request(), 'u1'), false, 'no cookie, no trust');
  await ctx.sessions.revokeMfaTrust('u1');
  assert.equal(await ctx.sessions.isDeviceTrustedForMfa(home.req, 'u1'), false);
  await ctx.sessions.trustDeviceForMfa(home.req, response(), 'u1');
  ctx.advance(31 * DAY);
  assert.equal(await ctx.sessions.isDeviceTrustedForMfa(home.req, 'u1'), false, 'trust expires after 30 days');
  const forged = request({ deviceCookie: 'not-hex' });
  assert.equal(await ctx.sessions.isDeviceTrustedForMfa(forged, 'u1'), false);
});

test('security activity is paginated newest first with a cursor', async () => {
  const ctx = setup();
  for (let i = 0; i < 5; i++) {
    ctx.advance(1000);
    await ctx.sessions.recordEvent('u1', 'sign_in_failed', { context: ctx.sessions.requestContext(request()) });
  }
  await ctx.sessions.recordEvent('u2', 'sign_in_failed', {});
  const page1 = await ctx.sessions.listEvents('u1', { limit: 3 });
  assert.equal(page1.events.length, 3);
  assert.ok(page1.nextCursor);
  assert.equal(page1.events[0].device.label, 'Chrome on Windows');
  const page2 = await ctx.sessions.listEvents('u1', { limit: 3, before: page1.nextCursor });
  assert.equal(page2.events.length, 2);
  assert.equal(page2.nextCursor, null);
  // Events sharing one timestamp are neither skipped nor repeated.
  for (let i = 0; i < 4; i++) await ctx.sessions.recordEvent('u1', 'signed_out', {});
  const seen = [];
  let cursor = null;
  do {
    const page = await ctx.sessions.listEvents('u1', { limit: 2, before: cursor });
    seen.push(...page.events.map((e) => e.id));
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(seen.length, 9);
  assert.equal(new Set(seen).size, 9);
  assert.equal((await ctx.sessions.listEvents('u1', { limit: 500 })).events.length, 9, 'limit is capped, other users never leak');
});

test('strict audit events throw so the surrounding transaction rolls back', async () => {
  const ctx = setup();
  const broken = { security_events: { create: async () => { throw new Error('db down'); } } };
  await ctx.sessions.recordEvent('u1', 'sign_in', { client: broken }); // best effort: swallowed
  await assert.rejects(ctx.sessions.recordEvent('u1', 'password_reset', { client: broken, strict: true }));
});

test('housekeeping closes idle sessions and prunes old rows', async () => {
  const ctx = setup();
  const a = await signIn(ctx, ADA);
  const b = await signIn(ctx, ADA, { ua: SAFARI_IPHONE });
  ctx.prisma._tables.refresh_tokens = ctx.prisma._tables.refresh_tokens.filter((t) => t.family_id !== b.result.sessionId);
  ctx.advance(2 * 60 * 60 * 1000);
  const result = await ctx.sessions.housekeeping();
  assert.equal(result.idleSessions, 1);
  assert.equal(ctx.prisma._tables.user_sessions.find((s) => s.id === a.result.sessionId).revoked_at, null);
  ctx.advance(100 * DAY);
  const later = await ctx.sessions.housekeeping();
  assert.ok(later.refreshTokens >= 1);
  assert.ok(later.sessions >= 1);
});

test('maskEmail', () => {
  assert.equal(maskEmail('ada@example.test'), 'ad*@example.test');
  assert.equal(maskEmail('a@x.io'), 'a*@x.io');
  assert.equal(maskEmail('averyveryverylongname@x.io'), 'av******@x.io');
  assert.equal(maskEmail(''), '');
});

test('sessionState: revoked, expired, wrong user and missing sessions are refused; outages fail open', async () => {
  let clock = 1_000_000;
  const rows = {
    live: { id: 'live', user_id: 'u1', revoked_at: null, expires_at: new Date(clock + DAY) },
    gone: { id: 'gone', user_id: 'u1', revoked_at: new Date(clock), expires_at: new Date(clock + DAY) },
    old: { id: 'old', user_id: 'u1', revoked_at: null, expires_at: new Date(clock - 1) },
  };
  let reads = 0;
  let failing = false;
  const touches = [];
  const prisma = {
    user_sessions: {
      findUnique: async ({ where }) => { reads++; if (failing) throw new Error('db down'); return rows[where.id] || null; },
      updateMany: async (args) => { touches.push(args); return { count: 1 }; },
    },
  };
  stateCache.clear();
  const state = createSessionState({ prisma, now: () => clock });
  assert.deepEqual(await state.check('live', 'u1'), { ok: true });
  assert.equal((await state.check('live', 'u2')).reason, 'session_user_mismatch');
  assert.equal((await state.check('gone', 'u1')).reason, 'session_revoked');
  assert.equal((await state.check('old', 'u1')).reason, 'session_expired');
  assert.equal((await state.check('missing', 'u1')).reason, 'session_not_found');
  const before = reads;
  await state.check('live', 'u1');
  assert.equal(reads, before, 'cached for a few seconds');
  clock += 11_000;
  rows.live.revoked_at = new Date(clock);
  assert.equal((await state.check('live', 'u1')).reason, 'session_revoked', 'other instances see revocation within the cache TTL');
  failing = true;
  stateCache.clear();
  assert.deepEqual(await state.check('live', 'u1'), { ok: true, degraded: true });
  state.touch('s1');
  state.touch('s1');
  assert.equal(touches.length, 1, 'last-active writes are throttled');
  clock += 5 * 60 * 1000;
  state.touch('s1');
  assert.equal(touches.length, 2);
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      stateCache.clear();
      await fn();
      console.log(`PASS ${name}`);
    } catch (error) {
      failed++;
      console.error(`FAIL ${name}\n`, error);
    }
  }
  console.log(`sessionSecurity.test.js: ${tests.length - failed}/${tests.length} passed`);
  if (failed) process.exitCode = 1;
})();
