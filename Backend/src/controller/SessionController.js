/**
 * Settings > Active sessions, the security activity feed, and the public
 * "This wasn't me" endpoints behind the new sign-in email.
 *
 * Every response is `Cache-Control: no-store`: session lists and security
 * history must never be kept by a browser or shared cache.
 */

const { _sessions: sessions } = require('./authController');
const {
  REVOKE_REASONS,
  SESSION_ABSOLUTE_TTL_MS,
  SESSION_IDLE_TTL_MS,
  MAX_ACTIVE_SESSIONS,
} = require('../services/sessionSecurity');
const { buildCookieOptions } = require('../utils/cookieOptions');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DAY_MS = 24 * 60 * 60 * 1000;

function isValidUuid(value) {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

function noStore(res) {
  res.set('Cache-Control', 'no-store, max-age=0');
  res.set('Pragma', 'no-cache');
  res.set('Referrer-Policy', 'no-referrer');
}

function currentSessionOf(req) {
  const id = req.user?.sessionId || null;
  return isValidUuid(id) ? id : null;
}

/** GET /api/v1/auth/sessions */
exports.getSessions = async (req, res, next) => {
  try {
    noStore(res);
    const currentSessionId = currentSessionOf(req);
    const list = await sessions.listSessions(req.user.id, currentSessionId);
    return res.status(200).json({
      success: true,
      data: {
        sessions: list,
        currentSessionId,
        policy: {
          absoluteLifetimeDays: Math.round(SESSION_ABSOLUTE_TTL_MS / DAY_MS),
          idleTimeoutDays: Math.round(SESSION_IDLE_TTL_MS / DAY_MS),
          maxSessions: MAX_ACTIVE_SESSIONS,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

/** DELETE /api/v1/auth/sessions/:id */
exports.deleteSession = async (req, res, next) => {
  try {
    noStore(res);
    const { id } = req.params;
    if (!isValidUuid(id)) {
      return res.status(400).json({ success: false, error: 'Invalid session id.' });
    }

    const currentSessionId = currentSessionOf(req);
    if (currentSessionId && id === currentSessionId) {
      return res.status(400).json({
        success: false,
        code: 'CURRENT_SESSION',
        error: 'This is the session you are using. Use Sign out instead.',
      });
    }

    // Scoped to the caller: another user's session id behaves as not found.
    const revoked = await sessions.revokeSession(req.user.id, id, {
      reason: REVOKE_REASONS.USER,
      actorSessionId: currentSessionId,
      req,
    });
    if (!revoked) {
      return res.status(404).json({ success: false, error: 'Session not found.' });
    }

    return res.status(200).json({ success: true, message: 'Session signed out.' });
  } catch (error) {
    next(error);
  }
};

/** DELETE /api/v1/auth/sessions/others */
exports.deleteOtherSessions = async (req, res, next) => {
  try {
    noStore(res);
    const currentSessionId = currentSessionOf(req);
    if (!currentSessionId) {
      // Without knowing which session is "this one" we would sign the caller
      // out too; ask them to refresh so their token carries its session.
      return res.status(409).json({
        success: false,
        code: 'SESSION_UNKNOWN',
        error: 'Refresh the page and try again.',
      });
    }
    const count = await sessions.revokeAllSessions(req.user.id, {
      exceptSessionId: currentSessionId,
      reason: REVOKE_REASONS.OTHERS,
      req,
      event: 'sessions_revoked',
    });
    return res.status(200).json({
      success: true,
      message: count ? 'Signed out of all other sessions.' : 'No other sessions were signed in.',
      revokedSessions: count,
    });
  } catch (error) {
    next(error);
  }
};

/** GET /api/v1/auth/security/activity?limit=&before= */
exports.getSecurityActivity = async (req, res, next) => {
  try {
    noStore(res);
    const before = typeof req.query.before === 'string' ? req.query.before : null;
    const result = await sessions.listEvents(req.user.id, { limit: req.query.limit, before });
    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    next(error);
  }
};

function readToken(req) {
  const token = req.body?.token;
  return typeof token === 'string' ? token.trim() : '';
}

const LINK_ERRORS = {
  invalid: { status: 404, code: 'LINK_INVALID', error: 'This link is not valid. Open the latest email from Revluma, or sign in and review your sessions.' },
  used: { status: 410, code: 'LINK_USED', error: 'This link has already been used.' },
  expired: { status: 410, code: 'LINK_EXPIRED', error: 'This link has expired. Sign in and review your sessions, or reset your password.' },
};

/**
 * POST /api/v1/auth/security/secure-account/inspect  { token }
 * Read-only. The token travels in the body (from the URL fragment), never in
 * a query string, so it does not land in logs.
 */
exports.inspectSecureAccount = async (req, res, next) => {
  try {
    noStore(res);
    const result = await sessions.inspectSecureAccountToken(readToken(req));
    if (result.status !== 'valid') {
      const failure = LINK_ERRORS[result.status] || LINK_ERRORS.invalid;
      return res.status(failure.status).json({ success: false, code: failure.code, error: failure.error });
    }
    const { status: _status, ...data } = result;
    return res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};

/** POST /api/v1/auth/security/secure-account  { token } */
exports.secureAccount = async (req, res, next) => {
  try {
    noStore(res);
    const result = await sessions.secureAccount(readToken(req), req);
    if (result.status !== 'secured') {
      const failure = LINK_ERRORS[result.status] || LINK_ERRORS.invalid;
      return res.status(failure.status).json({ success: false, code: failure.code, error: failure.error });
    }
    // This browser may be signed in too; it was signed out with the rest.
    res.clearCookie('refresh_token', buildCookieOptions(req));
    const { status: _status, ...data } = result;
    return res.status(200).json({ success: true, data });
  } catch (error) {
    next(error);
  }
};
