/**
 * Session security: the whole lifecycle of a signed-in device.
 *
 *   sign in  -> a session row (stable id = refresh-token family id) + refresh token
 *   refresh  -> rotate the token inside the same session; idle and absolute limits
 *   request  -> auth middleware checks the session is still live (services/sessionState)
 *   revoke   -> session marked revoked, its refresh tokens deleted, cache evicted
 *
 * Plus the protections around it:
 *   - Device recognition with a random, signed, HttpOnly cookie (hash stored).
 *     A sign-in from an unrecognised device emails the account holder with
 *     the time, device, approximate location and IP, and a single-use
 *     "This wasn't me" link (services below: inspect / secure).
 *   - "Remember this device" for 2-step verification is a server-side flag on
 *     the device row, so it can be revoked (it used to be a stateless cookie).
 *   - A security audit trail (security_events) for the Active sessions page.
 *   - Limits: absolute session lifetime, idle timeout, max sessions per user.
 *
 * Every dependency is injected so the controller tests can run without a
 * database.
 */

const crypto = require('crypto');
const { parseUserAgent, deviceLabel } = require('../utils/userAgent');
const { getClientIp } = require('../utils/clientIp');
const { formatLocation } = require('../utils/ipGeolocation');
const { buildCookieOptions } = require('../utils/cookieOptions');
const { evictSession, evictUser } = require('./sessionState');

const DAY_MS = 24 * 60 * 60 * 1000;

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const SESSION_ABSOLUTE_TTL_MS = positiveInt(process.env.SESSION_ABSOLUTE_TTL_DAYS, 30) * DAY_MS;
const SESSION_IDLE_TTL_MS = 7 * DAY_MS; // matches the refresh-token lifetime
const MAX_ACTIVE_SESSIONS = positiveInt(process.env.MAX_ACTIVE_SESSIONS, 25);
const MFA_TRUST_TTL_MS = 30 * DAY_MS;
const ACTION_TOKEN_TTL_MS = 7 * DAY_MS;
const DEVICE_COOKIE = 'rvl_device';
const DEVICE_COOKIE_MAX_AGE_MS = 400 * DAY_MS; // the longest lifetime browsers honour
const LEGACY_TRUSTED_DEVICE_COOKIE = 'trusted_2fa_device';
const DEVICE_FALLBACK_WINDOW_MS = 90 * DAY_MS;
const ALERT_DEDUPE_WINDOW_MS = DAY_MS;
const SECURE_ACCOUNT_PURPOSE = 'secure_account';
const EVENT_RETENTION_MS = 365 * DAY_MS;
const SESSION_RETENTION_MS = 90 * DAY_MS;

const AUTH_METHODS = new Set(['password', 'google', 'apple', 'shopify']);

const REVOKE_REASONS = Object.freeze({
  USER: 'revoked_by_user',
  OTHERS: 'signed_out_other_sessions',
  SIGN_OUT: 'signed_out',
  SIGN_OUT_ALL: 'signed_out_everywhere',
  PASSWORD_CHANGED: 'password_changed',
  PASSWORD_RESET: 'password_reset',
  SECURED: 'secured_from_email',
  REUSE: 'refresh_token_reuse',
  LIMIT: 'session_limit',
  EXPIRED: 'expired',
  WORKSPACE: 'workspace_archived',
});

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function maskEmail(email) {
  const [name, domain] = String(email || '').split('@');
  if (!domain) return '';
  const visible = name.length <= 2 ? name.slice(0, 1) : name.slice(0, 2);
  return `${visible}${'*'.repeat(Math.max(1, Math.min(6, name.length - visible.length)))}@${domain}`;
}

/** First origin of FRONTEND_URL (it may be a comma list), without a trailing slash. */
function trimTrailingSlash(url) {
  return String(url || '').split(',')[0].trim().replace(/\/+$/, '');
}

function createSessionSecurity({
  prisma,
  emailService = null,
  logger = null,
  geolocate = async () => ({ city: null, region: null, country: null, countryCode: null }),
  generateRefreshToken,
  frontendUrl = process.env.FRONTEND_URL || 'https://getrevluma.com',
  now = () => Date.now(),
  defer = (task) => setImmediate(task),
} = {}) {
  const log = logger || { info() {}, warn() {}, error() {} };

  // ── Request context ────────────────────────────────────────────────────────

  function requestContext(req) {
    const ua = parseUserAgent(req?.headers?.['user-agent']);
    return { ip: getClientIp(req), ...ua, label: deviceLabel(ua) };
  }

  function readDeviceCookie(req) {
    const value = req?.signedCookies?.[DEVICE_COOKIE];
    return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : null;
  }

  function ensureDeviceCookie(req, res) {
    const existing = readDeviceCookie(req);
    if (existing) return existing;
    const raw = crypto.randomBytes(32).toString('hex');
    if (typeof res?.cookie === 'function') {
      res.cookie(DEVICE_COOKIE, raw, { ...buildCookieOptions(req), signed: true, maxAge: DEVICE_COOKIE_MAX_AGE_MS });
    }
    if (req) req.signedCookies = { ...(req.signedCookies || {}), [DEVICE_COOKIE]: raw };
    return raw;
  }

  // ── Audit trail ────────────────────────────────────────────────────────────

  /**
   * Append to the audit trail. Best effort by default; `strict` events are
   * part of a transaction (they invalidate reset tokens), so they throw.
   */
  async function recordEvent(userId, type, { sessionId = null, context = null, location = null, metadata = null, client = prisma, strict = false } = {}) {
    try {
      await client.security_events.create({
        data: {
          user_id: userId,
          session_id: sessionId,
          type,
          created_at: new Date(now()),
          ip_address: context?.ip || null,
          user_agent: context?.userAgent || null,
          browser: context?.browser || null,
          os: context?.os || null,
          device_type: context?.deviceType || null,
          city: location?.city || null,
          country: location?.country || null,
          metadata: metadata || undefined,
        },
      });
    } catch (error) {
      if (strict) throw error;
      // The audit trail must never break the action it records.
      log.warn('security_event_write_failed', { type, error_type: error?.code || error?.name || 'db_error' });
    }
  }

  // ── Devices ────────────────────────────────────────────────────────────────

  /**
   * Known: the device cookie matches a device on this account.
   * Baseline: the account has no device on record yet (its first sign-in, or
   *   the first since this feature shipped), so there is nothing to compare
   *   against and no alert is sent.
   * Fallback: browsers that block or clear cookies would otherwise alert on
   *   every sign-in, so the same browser, OS and device type from the same IP
   *   within 90 days also counts as known.
   */
  async function recognizeDevice(userId, deviceHash, context) {
    const at = new Date(now());
    const existing = await prisma.user_devices.findUnique({
      where: { user_id_device_hash: { user_id: userId, device_hash: deviceHash } },
    });
    if (existing) {
      const device = await prisma.user_devices.update({
        where: { id: existing.id },
        data: { last_seen_at: at, last_ip_address: context.ip, browser: context.browser, os: context.os, device_type: context.deviceType },
      });
      return { device, known: true, baseline: false };
    }

    const deviceCount = await prisma.user_devices.count({ where: { user_id: userId } });
    let known = false;
    if (deviceCount > 0 && context.ip && context.browser) {
      const similar = await prisma.user_devices.findFirst({
        where: {
          user_id: userId,
          browser: context.browser,
          os: context.os,
          device_type: context.deviceType,
          last_ip_address: context.ip,
          last_seen_at: { gte: new Date(now() - DEVICE_FALLBACK_WINDOW_MS) },
        },
        select: { id: true },
      });
      known = Boolean(similar);
    }

    const device = await prisma.user_devices.upsert({
      where: { user_id_device_hash: { user_id: userId, device_hash: deviceHash } },
      create: {
        user_id: userId, device_hash: deviceHash, browser: context.browser, os: context.os,
        device_type: context.deviceType, last_ip_address: context.ip, first_seen_at: at, last_seen_at: at,
      },
      update: { last_seen_at: at, last_ip_address: context.ip },
    });
    return { device, known, baseline: deviceCount === 0 };
  }

  /** Attach a device to a session that predates device tracking (no alert). */
  async function adoptDevice(req, res, session) {
    if (!session || session.device_id) return;
    try {
      const raw = ensureDeviceCookie(req, res);
      const context = requestContext(req);
      const at = new Date(now());
      const device = await prisma.user_devices.upsert({
        where: { user_id_device_hash: { user_id: session.user_id, device_hash: sha256(raw) } },
        create: {
          user_id: session.user_id, device_hash: sha256(raw), browser: context.browser, os: context.os,
          device_type: context.deviceType, last_ip_address: context.ip, first_seen_at: new Date(session.created_at || at), last_seen_at: at,
        },
        update: { last_seen_at: at, last_ip_address: context.ip },
      });
      await prisma.user_sessions.update({
        where: { id: session.id },
        data: {
          device_id: device.id,
          browser: session.browser || context.browser,
          browser_version: session.browser_version || context.browserVersion,
          os: session.os || context.os,
          os_version: session.os_version || context.osVersion,
          device_type: session.device_type || context.deviceType,
        },
      });
    } catch (error) {
      log.warn('session_device_adopt_failed', { error_type: error?.code || error?.name || 'db_error' });
    }
  }

  // ── 2-step "remember this device" ──────────────────────────────────────────

  async function isDeviceTrustedForMfa(req, userId) {
    const raw = readDeviceCookie(req);
    if (!raw) return false;
    try {
      const device = await prisma.user_devices.findUnique({
        where: { user_id_device_hash: { user_id: userId, device_hash: sha256(raw) } },
        select: { mfa_trusted_until: true },
      });
      return Boolean(device?.mfa_trusted_until && new Date(device.mfa_trusted_until).getTime() > now());
    } catch (error) {
      log.warn('mfa_trust_lookup_failed', { error_type: error?.code || error?.name || 'db_error' });
      return false; // fail closed: ask for the code
    }
  }

  async function trustDeviceForMfa(req, res, userId) {
    const raw = ensureDeviceCookie(req, res);
    const context = requestContext(req);
    const until = new Date(now() + MFA_TRUST_TTL_MS);
    await prisma.user_devices.upsert({
      where: { user_id_device_hash: { user_id: userId, device_hash: sha256(raw) } },
      create: {
        user_id: userId, device_hash: sha256(raw), browser: context.browser, os: context.os,
        device_type: context.deviceType, last_ip_address: context.ip, mfa_trusted_until: until,
      },
      update: { mfa_trusted_until: until },
    });
    if (typeof res?.clearCookie === 'function') res.clearCookie(LEGACY_TRUSTED_DEVICE_COOKIE, buildCookieOptions(req));
  }

  async function revokeMfaTrust(userId) {
    await prisma.user_devices.updateMany({ where: { user_id: userId }, data: { mfa_trusted_until: null } });
  }

  // ── Sessions ───────────────────────────────────────────────────────────────

  function refreshExpiryFor(session) {
    const idle = now() + SESSION_IDLE_TTL_MS;
    const absolute = new Date(session.expires_at).getTime();
    return new Date(Math.min(idle, absolute));
  }

  /**
   * Create the session and its first refresh token. Location lookup, the
   * audit event and any new-device email run after the response, so a slow
   * geolocation provider or mail outage never delays or fails a sign-in.
   */
  async function startSession(req, res, user, { method = 'password', mfa = false } = {}) {
    const context = requestContext(req);
    const authMethod = AUTH_METHODS.has(method) ? method : 'password';
    const deviceRaw = ensureDeviceCookie(req, res);

    let recognition = { device: null, known: false, baseline: false };
    try {
      recognition = await recognizeDevice(user.id, sha256(deviceRaw), context);
    } catch (error) {
      // Recognition is best effort; a failure must not lock anyone out.
      log.warn('device_recognition_failed', { error_type: error?.code || error?.name || 'db_error' });
      recognition = { device: null, known: true, baseline: false };
    }

    const sessionId = crypto.randomUUID();
    const createdAt = new Date(now());
    const expiresAt = new Date(now() + SESSION_ABSOLUTE_TTL_MS);
    const refresh = generateRefreshToken();
    const refreshExpiresAt = new Date(Math.min(new Date(refresh.expiresAt).getTime(), expiresAt.getTime()));

    await prisma.$transaction(async (tx) => {
      await tx.user_sessions.create({
        data: {
          id: sessionId,
          user_id: user.id,
          device_id: recognition.device?.id || null,
          auth_method: authMethod,
          mfa_verified: Boolean(mfa),
          user_agent: context.userAgent,
          browser: context.browser,
          browser_version: context.browserVersion,
          os: context.os,
          os_version: context.osVersion,
          device_type: context.deviceType,
          ip_address: context.ip,
          last_ip_address: context.ip,
          created_at: createdAt,
          last_seen_at: createdAt,
          expires_at: expiresAt,
        },
      });
      await tx.refresh_tokens.create({
        data: {
          user_id: user.id,
          token_hash: refresh.hash,
          family_id: sessionId,
          device_hint: context.userAgent ? context.userAgent.slice(0, 200) : null,
          ip_address: context.ip,
          expires_at: refreshExpiresAt,
          last_used_at: createdAt,
        },
      });
    });

    const newDevice = !recognition.known && !recognition.baseline;
    const background = new Promise((resolve) => {
      defer(() => {
        afterSignIn({ user, sessionId, context, authMethod, mfa, newDevice, device: recognition.device })
          .catch((error) => log.warn('post_sign_in_failed', { error_type: error?.code || error?.name || 'error' }))
          .finally(resolve);
      });
    });

    return {
      sessionId,
      refreshToken: refresh.raw,
      refreshMaxAgeMs: Math.max(0, refreshExpiresAt.getTime() - now()),
      newDevice,
      background,
    };
  }

  async function afterSignIn({ user, sessionId, context, authMethod, mfa, newDevice, device }) {
    const location = await geolocate(context.ip);
    if (location.city || location.country) {
      await prisma.user_sessions.update({
        where: { id: sessionId },
        data: { city: location.city, region: location.region, country: location.country, country_code: location.countryCode },
      }).catch(() => {});
      if (device?.id) {
        await prisma.user_devices.update({ where: { id: device.id }, data: { city: location.city, country: location.country } }).catch(() => {});
      }
    }

    await recordEvent(user.id, 'sign_in', { sessionId, context, location, metadata: { method: authMethod, mfa: Boolean(mfa), new_device: newDevice } });
    await enforceSessionLimit(user.id);

    if (newDevice) await sendNewDeviceAlert({ user, sessionId, context, location, authMethod });
  }

  async function sendNewDeviceAlert({ user, sessionId, context, location, authMethod }) {
    // One email per account, device and IP per day, however many sign-ins.
    const recent = await prisma.security_events.findFirst({
      where: {
        user_id: user.id,
        type: 'new_device_alert',
        browser: context.browser,
        os: context.os,
        ip_address: context.ip,
        created_at: { gte: new Date(now() - ALERT_DEDUPE_WINDOW_MS) },
      },
      select: { id: true },
    });
    if (recent) return;

    const token = await createActionToken(user.id, sessionId, SECURE_ACCOUNT_PURPOSE);
    const base = trimTrailingSlash(frontendUrl);
    let sent = false;
    if (emailService?.sendNewSignInAlert && base) {
      sent = await emailService.sendNewSignInAlert(user.email, {
        name: user.full_name,
        device: context.label,
        deviceType: context.deviceType,
        location: formatLocation(location),
        ip: context.ip,
        method: authMethod,
        time: new Date(now()),
        // The token rides in the URL fragment: browsers never send it to a
        // server, so it stays out of access logs and Referer headers.
        secureUrl: `${base}/dashboard/secure-account#token=${token}`,
        sessionsUrl: `${base}/dashboard/settings/active-sessions`,
      }).catch(() => false);
    }
    await recordEvent(user.id, 'new_device_alert', { sessionId, context, location, metadata: { email_sent: Boolean(sent) } });
  }

  async function enforceSessionLimit(userId) {
    const active = await prisma.user_sessions.findMany({
      where: { user_id: userId, revoked_at: null, expires_at: { gt: new Date(now()) } },
      orderBy: { last_seen_at: 'desc' },
      select: { id: true },
    });
    const excess = active.slice(MAX_ACTIVE_SESSIONS).map((row) => row.id);
    if (!excess.length) return;
    await prisma.user_sessions.updateMany({
      where: { id: { in: excess }, revoked_at: null },
      data: { revoked_at: new Date(now()), revoked_reason: REVOKE_REASONS.LIMIT },
    });
    await prisma.refresh_tokens.deleteMany({ where: { user_id: userId, family_id: { in: excess } } });
    excess.forEach(evictSession);
  }

  /** The session behind a refresh-token family, creating it for pre-upgrade tokens. */
  async function sessionForRefresh(storedToken, req) {
    const existing = await prisma.user_sessions.findUnique({ where: { id: storedToken.family_id } });
    if (existing) return existing;
    const context = requestContext(req);
    const createdAt = storedToken.created_at ? new Date(storedToken.created_at) : new Date(now());
    try {
      return await prisma.user_sessions.create({
        data: {
          id: storedToken.family_id,
          user_id: storedToken.user_id,
          user_agent: context.userAgent,
          browser: context.browser,
          browser_version: context.browserVersion,
          os: context.os,
          os_version: context.osVersion,
          device_type: context.deviceType,
          ip_address: storedToken.ip_address || context.ip,
          last_ip_address: context.ip,
          created_at: createdAt,
          last_seen_at: new Date(now()),
          expires_at: new Date(Math.max(createdAt.getTime() + SESSION_ABSOLUTE_TTL_MS, now() + DAY_MS)),
        },
      });
    } catch (error) {
      if (error?.code === 'P2002') return prisma.user_sessions.findUnique({ where: { id: storedToken.family_id } });
      throw error;
    }
  }

  function sessionUsable(session) {
    if (!session) return { ok: false, reason: 'session_not_found' };
    if (session.revoked_at) return { ok: false, reason: 'session_revoked' };
    if (new Date(session.expires_at).getTime() <= now()) return { ok: false, reason: 'session_expired' };
    return { ok: true };
  }

  /** Record activity on refresh; re-locate when the network changed. */
  function noteRefresh(req, session) {
    const context = requestContext(req);
    const ipChanged = context.ip && context.ip !== session.last_ip_address;
    defer(async () => {
      try {
        const location = ipChanged ? await geolocate(context.ip) : null;
        await prisma.user_sessions.update({
          where: { id: session.id },
          data: {
            last_seen_at: new Date(now()),
            last_ip_address: context.ip || session.last_ip_address,
            ...(location && (location.city || location.country)
              ? { city: location.city, region: location.region, country: location.country, country_code: location.countryCode }
              : {}),
          },
        });
      } catch (error) {
        log.warn('session_refresh_note_failed', { error_type: error?.code || error?.name || 'db_error' });
      }
    });
  }

  async function revokeSession(userId, sessionId, { reason = REVOKE_REASONS.USER, actorSessionId = null, req = null, event = 'session_revoked' } = {}) {
    const target = await prisma.user_sessions.findFirst({
      where: { id: sessionId, user_id: userId, revoked_at: null },
      select: { id: true, browser: true, os: true, device_type: true, city: true, country: true, last_ip_address: true },
    });
    if (!target) return false;
    await prisma.$transaction([
      prisma.user_sessions.updateMany({
        where: { id: sessionId, user_id: userId, revoked_at: null },
        data: { revoked_at: new Date(now()), revoked_reason: reason, revoked_by: actorSessionId },
      }),
      prisma.refresh_tokens.deleteMany({ where: { user_id: userId, family_id: sessionId } }),
    ]);
    evictSession(sessionId);
    if (event) {
      await recordEvent(userId, event, {
        sessionId: actorSessionId,
        context: req ? requestContext(req) : null,
        metadata: {
          reason,
          target_session_id: sessionId,
          target_device: deviceLabel(target),
          target_location: formatLocation(target),
        },
      });
    }
    return true;
  }

  /**
   * Revoke every session (optionally except one) and delete their refresh
   * tokens, including tokens from before session tracking existed.
   */
  async function revokeAllSessions(userId, { exceptSessionId = null, reason = REVOKE_REASONS.OTHERS, req = null, event = null, client = prisma } = {}) {
    const keep = exceptSessionId ? { id: { not: exceptSessionId } } : {};
    const result = await client.user_sessions.updateMany({
      where: { user_id: userId, revoked_at: null, ...keep },
      data: { revoked_at: new Date(now()), revoked_reason: reason, revoked_by: exceptSessionId },
    });
    await client.refresh_tokens.deleteMany({
      where: { user_id: userId, ...(exceptSessionId ? { family_id: { not: exceptSessionId } } : {}) },
    });
    evictUser(userId);
    if (event) {
      await recordEvent(userId, event, {
        sessionId: exceptSessionId,
        context: req ? requestContext(req) : null,
        metadata: { reason, count: result.count },
      });
    }
    return result.count;
  }

  async function revokeSessionByRefreshHash(userId, tokenHash, { reason = REVOKE_REASONS.SIGN_OUT, req = null } = {}) {
    const where = { token_hash: tokenHash, ...(userId ? { user_id: userId } : {}) };
    const token = await prisma.refresh_tokens.findFirst({ where, select: { family_id: true, user_id: true } });
    if (!token) return null;
    await prisma.$transaction([
      prisma.user_sessions.updateMany({
        where: { id: token.family_id, user_id: token.user_id, revoked_at: null },
        data: { revoked_at: new Date(now()), revoked_reason: reason },
      }),
      prisma.refresh_tokens.deleteMany({ where: { user_id: token.user_id, family_id: token.family_id } }),
    ]);
    evictSession(token.family_id);
    await recordEvent(token.user_id, 'signed_out', { sessionId: token.family_id, context: req ? requestContext(req) : null });
    return token.family_id;
  }

  // ── Reading ────────────────────────────────────────────────────────────────

  function presentSession(row, currentSessionId) {
    return {
      id: row.id,
      current: row.id === currentSessionId,
      device: {
        label: deviceLabel(row),
        browser: row.browser,
        browserVersion: row.browser_version,
        os: row.os,
        osVersion: row.os_version,
        type: row.device_type || 'unknown',
      },
      location: {
        label: formatLocation(row),
        city: row.city,
        region: row.region,
        country: row.country,
        countryCode: row.country_code,
      },
      ipAddress: row.last_ip_address || row.ip_address,
      signInIpAddress: row.ip_address,
      authMethod: row.auth_method,
      mfaVerified: row.mfa_verified,
      userAgent: row.user_agent,
      createdAt: row.created_at,
      lastActiveAt: row.last_seen_at,
      expiresAt: row.expires_at,
      idleExpiresAt: row.idle_expires_at || null,
    };
  }

  async function listSessions(userId, currentSessionId) {
    const at = new Date(now());
    const [rows, liveTokens] = await Promise.all([
      prisma.user_sessions.findMany({
        where: { user_id: userId, revoked_at: null, expires_at: { gt: at } },
        orderBy: { last_seen_at: 'desc' },
      }),
      prisma.refresh_tokens.findMany({
        where: { user_id: userId, is_revoked: false, expires_at: { gt: at } },
        select: { family_id: true, expires_at: true },
      }),
    ]);
    const idleExpiry = new Map();
    for (const token of liveTokens) {
      const previous = idleExpiry.get(token.family_id);
      if (!previous || token.expires_at > previous) idleExpiry.set(token.family_id, token.expires_at);
    }
    // A session with no live refresh token has idled out, unless it is the
    // one making this request.
    const sessions = rows
      .filter((row) => idleExpiry.has(row.id) || row.id === currentSessionId)
      .map((row) => presentSession({ ...row, idle_expires_at: idleExpiry.get(row.id) || null }, currentSessionId));
    sessions.sort((a, b) => Number(b.current) - Number(a.current));
    return sessions;
  }

  function presentEvent(row) {
    const metadata = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
    return {
      id: row.id,
      type: row.type,
      createdAt: row.created_at,
      sessionId: row.session_id,
      device: { label: row.browser || row.os ? deviceLabel(row) : null, type: row.device_type || null },
      location: formatLocation(row),
      ipAddress: row.ip_address,
      metadata: {
        method: metadata.method,
        mfa: metadata.mfa,
        newDevice: metadata.new_device,
        count: metadata.count,
        reason: metadata.reason,
        targetDevice: metadata.target_device,
        targetLocation: metadata.target_location,
        emailSent: metadata.email_sent,
      },
    };
  }

  /** Cursor = `<ISO time>_<event id>`, stable when events share a timestamp. */
  function parseEventCursor(before) {
    if (typeof before !== 'string') return null;
    const [iso, id] = before.split('_');
    const at = new Date(iso);
    if (Number.isNaN(at.getTime())) return null;
    return { at, id: /^[0-9a-f-]{36}$/i.test(id || '') ? id : null };
  }

  async function listEvents(userId, { limit = 20, before = null } = {}) {
    const take = Math.min(Math.max(Number.parseInt(limit, 10) || 20, 1), 50);
    const cursor = parseEventCursor(before);
    const page = cursor
      ? (cursor.id
        ? { OR: [{ created_at: { lt: cursor.at } }, { created_at: cursor.at, id: { lt: cursor.id } }] }
        : { created_at: { lt: cursor.at } })
      : {};
    const rows = await prisma.security_events.findMany({
      where: { user_id: userId, ...page },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      take: take + 1,
    });
    const visible = rows.slice(0, take);
    const last = visible[visible.length - 1];
    return {
      events: visible.map(presentEvent),
      nextCursor: rows.length > take ? `${new Date(last.created_at).toISOString()}_${last.id}` : null,
    };
  }

  // ── Emailed security links ("This wasn't me") ──────────────────────────────

  async function createActionToken(userId, sessionId, purpose) {
    const raw = crypto.randomBytes(32).toString('base64url');
    await prisma.security_action_tokens.create({
      data: {
        user_id: userId,
        session_id: sessionId,
        purpose,
        token_hash: sha256(raw),
        expires_at: new Date(now() + ACTION_TOKEN_TTL_MS),
      },
    });
    return raw;
  }

  async function findActionToken(raw) {
    if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{40,64}$/.test(raw)) return { error: 'invalid' };
    const token = await prisma.security_action_tokens.findUnique({ where: { token_hash: sha256(raw) } });
    if (!token || token.purpose !== SECURE_ACCOUNT_PURPOSE) return { error: 'invalid' };
    if (token.used_at) return { error: 'used', token };
    if (new Date(token.expires_at).getTime() <= now()) return { error: 'expired', token };
    return { token };
  }

  /** Read-only: what the link is about. Safe for mail scanners that open links. */
  async function inspectSecureAccountToken(raw) {
    const found = await findActionToken(raw);
    if (found.error) return { status: found.error };
    const { token } = found;
    const [user, session] = await Promise.all([
      prisma.users.findUnique({ where: { id: token.user_id }, select: { email: true } }),
      token.session_id ? prisma.user_sessions.findUnique({ where: { id: token.session_id } }) : null,
    ]);
    return {
      status: 'valid',
      email: maskEmail(user?.email),
      expiresAt: token.expires_at,
      signIn: session ? {
        device: deviceLabel(session),
        deviceType: session.device_type || 'unknown',
        location: formatLocation(session),
        ipAddress: session.ip_address,
        authMethod: session.auth_method,
        at: session.created_at,
        stillSignedIn: !session.revoked_at && new Date(session.expires_at).getTime() > now(),
      } : null,
    };
  }

  /**
   * "This wasn't me": sign out every device, drop 2-step device trust, forget
   * the suspicious device, cancel pending reset codes and other open links.
   * It never signs anyone in, locks the account or deletes data: a forwarded
   * email must not become a way to deny the owner access.
   */
  async function secureAccount(raw, req) {
    const found = await findActionToken(raw);
    if (found.error) return { status: found.error };
    const { token } = found;
    const at = new Date(now());

    const claimed = await prisma.security_action_tokens.updateMany({
      where: { id: token.id, used_at: null },
      data: { used_at: at },
    });
    if (claimed.count !== 1) return { status: 'used' };

    const session = token.session_id
      ? await prisma.user_sessions.findUnique({ where: { id: token.session_id }, select: { device_id: true } })
      : null;

    const revoked = await prisma.$transaction(async (tx) => {
      const count = await revokeAllSessions(token.user_id, { reason: REVOKE_REASONS.SECURED, client: tx });
      await tx.user_devices.updateMany({ where: { user_id: token.user_id }, data: { mfa_trusted_until: null } });
      if (session?.device_id) await tx.user_devices.deleteMany({ where: { id: session.device_id, user_id: token.user_id } });
      await tx.security_action_tokens.updateMany({ where: { user_id: token.user_id, used_at: null }, data: { used_at: at } });
      // Pending reset codes die here; reset tokens already issued are
      // invalidated by the account_secured event written below.
      await tx.users.update({ where: { id: token.user_id }, data: { verification_code: null, verification_expires_at: null } });
      await recordEvent(token.user_id, 'account_secured', {
        context: req ? requestContext(req) : null,
        metadata: { count, reason: REVOKE_REASONS.SECURED },
        client: tx,
        strict: true,
      });
      return count;
    });
    evictUser(token.user_id);

    const user = await prisma.users.findUnique({ where: { id: token.user_id }, select: { email: true, full_name: true } });

    const base = trimTrailingSlash(frontendUrl);
    const resetUrl = base && user?.email
      ? `${base}/auth/forgottenpassword.html?email=${encodeURIComponent(user.email)}`
      : null;
    if (user?.email && emailService?.sendAccountSecuredEmail) {
      emailService.sendAccountSecuredEmail(user.email, { name: user.full_name, count: revoked, resetUrl }).catch(() => {});
    }
    return { status: 'secured', email: maskEmail(user?.email), revokedSessions: revoked, resetUrl };
  }

  // ── Housekeeping ───────────────────────────────────────────────────────────

  async function housekeeping() {
    const at = now();
    const results = {};
    results.idleSessions = (await prisma.$executeRaw`
      UPDATE user_sessions s SET revoked_at = now(), revoked_reason = ${REVOKE_REASONS.EXPIRED}
      WHERE s.revoked_at IS NULL
        AND (s.expires_at <= now() OR NOT EXISTS (
          SELECT 1 FROM refresh_tokens r WHERE r.family_id = s.id AND r.is_revoked = false AND r.expires_at > now()
        ))
        AND s.last_seen_at < now() - interval '1 hour'`) || 0;
    results.refreshTokens = (await prisma.refresh_tokens.deleteMany({ where: { expires_at: { lt: new Date(at - DAY_MS) } } })).count;
    results.sessions = (await prisma.user_sessions.deleteMany({ where: { revoked_at: { lt: new Date(at - SESSION_RETENTION_MS) } } })).count;
    results.actionTokens = (await prisma.security_action_tokens.deleteMany({ where: { expires_at: { lt: new Date(at - 30 * DAY_MS) } } })).count;
    results.events = (await prisma.security_events.deleteMany({ where: { created_at: { lt: new Date(at - EVENT_RETENTION_MS) } } })).count;
    return results;
  }

  return {
    requestContext,
    readDeviceCookie,
    ensureDeviceCookie,
    recordEvent,
    startSession,
    adoptDevice,
    sessionForRefresh,
    sessionUsable,
    refreshExpiryFor,
    noteRefresh,
    revokeSession,
    revokeAllSessions,
    revokeSessionByRefreshHash,
    isDeviceTrustedForMfa,
    trustDeviceForMfa,
    revokeMfaTrust,
    listSessions,
    listEvents,
    createActionToken,
    inspectSecureAccountToken,
    secureAccount,
    housekeeping,
  };
}

module.exports = {
  createSessionSecurity,
  maskEmail,
  REVOKE_REASONS,
  DEVICE_COOKIE,
  SESSION_ABSOLUTE_TTL_MS,
  SESSION_IDLE_TTL_MS,
  MAX_ACTIVE_SESSIONS,
  SECURE_ACCOUNT_PURPOSE,
};
