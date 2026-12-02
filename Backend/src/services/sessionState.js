/**
 * Is this session still allowed to act? Asked by the auth middleware on every
 * request that carries a session-bound access token (`sv: 2`).
 *
 * Revoking a session (Active sessions, "sign out everywhere", a password
 * change, the "This wasn't me" email link) must stop that device straight
 * away, not when its 15 minute access token runs out. A short in-process cache
 * keeps this to roughly one indexed primary-key read per session every few
 * seconds. Revocations made by this instance evict the entry immediately;
 * other instances see the change within CACHE_TTL_MS.
 *
 * Failure policy: if the database cannot answer, a session this instance
 * already knows to be revoked, missing, expired or owned by someone else stays
 * refused (those states are terminal; an outage must never resurrect a
 * signed-out device). A session not known to be dead is allowed (the signed
 * access token is still valid and at most 15 minutes old) and the error is
 * logged. Failing closed for everyone would sign every user out during a
 * database blip, because the refresh that follows would fail as well.
 */

const CACHE_TTL_MS = 10 * 1000;
const CACHE_MAX = 20000;
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

const cache = new Map();
const lastTouched = new Map();

function createSessionState({ prisma, logger = null, now = () => Date.now() } = {}) {
  async function load(sessionId) {
    const row = await prisma.user_sessions.findUnique({
      where: { id: sessionId },
      select: { id: true, user_id: true, revoked_at: true, expires_at: true },
    });
    return row
      ? { userId: row.user_id, revoked: Boolean(row.revoked_at), expiresAt: new Date(row.expires_at).getTime() }
      : { userId: null, revoked: true, expiresAt: 0, missing: true };
  }

  /**
   * Returns { ok: true } or { ok: false, reason }. `reason` is one of
   * session_revoked, session_expired, session_not_found, session_user_mismatch.
   */
  function verdictFor(entry, userId) {
    if (entry.missing) return { ok: false, reason: 'session_not_found' };
    if (entry.revoked) return { ok: false, reason: 'session_revoked' };
    if (entry.userId !== userId) return { ok: false, reason: 'session_user_mismatch' };
    if (entry.expiresAt <= now()) return { ok: false, reason: 'session_expired' };
    return { ok: true };
  }

  async function check(sessionId, userId) {
    if (typeof sessionId !== 'string' || !sessionId) return { ok: false, reason: 'session_not_found' };
    let entry = cache.get(sessionId);
    if (!entry || entry.cachedUntil <= now()) {
      try {
        const state = await load(sessionId);
        entry = { ...state, cachedUntil: now() + CACHE_TTL_MS };
        if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
        cache.set(sessionId, entry);
      } catch (error) {
        logger?.error?.('session_state_unavailable', { error_type: error?.code || error?.name || 'db_error' });
        if (entry) {
          const known = verdictFor(entry, userId);
          if (!known.ok) return known;
        }
        return { ok: true, degraded: true };
      }
    }
    return verdictFor(entry, userId);
  }

  /**
   * Keep "Last active" honest without a write per request. The IP address and
   * its location are updated together on token refresh (sessionSecurity
   * noteRefresh), so the page never pairs a new IP with an old city.
   */
  function touch(sessionId) {
    const at = now();
    const previous = lastTouched.get(sessionId);
    if (previous && at - previous < TOUCH_INTERVAL_MS) return;
    if (lastTouched.size >= CACHE_MAX) lastTouched.delete(lastTouched.keys().next().value);
    lastTouched.set(sessionId, at);
    prisma.user_sessions.updateMany({
      where: { id: sessionId, revoked_at: null },
      data: { last_seen_at: new Date(at) },
    }).catch((error) => {
      logger?.warn?.('session_touch_failed', { error_type: error?.code || error?.name || 'db_error' });
    });
  }

  return { check, touch };
}

/**
 * Called after this instance revokes a session. A revoked tombstone replaces
 * the entry (instead of deleting it) so the session stays refused even if the
 * database becomes unreachable before the next successful read.
 */
function evictSession(sessionId) {
  const previous = cache.get(sessionId);
  cache.delete(sessionId);
  cache.set(sessionId, { userId: previous?.userId ?? null, revoked: true, expiresAt: 0, cachedUntil: 0 });
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  lastTouched.delete(sessionId);
}

function evictUser(userId) {
  for (const [sessionId, entry] of cache) {
    if (entry.userId === userId) cache.delete(sessionId);
  }
}

module.exports = { createSessionState, evictSession, evictUser, CACHE_TTL_MS, _cache: cache };
