const jwt = require('jsonwebtoken');
const logger = require('../utils/logger');

const ALLOWED_ALGORITHMS = ['HS256'];
const JWT_ISSUER = 'revluma-api';
const JWT_AUDIENCE = 'revluma-client';

/** The token from "Authorization: Bearer <token>", or null. */
function bearerToken(req) {
  const header = req.headers?.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token || null;
}

/**
 * Authenticates a request by verifying the JWT access token.
 *
 * Only "Authorization: Bearer" is accepted. The legacy x-access-token /
 * x-auth-token headers and the access_token cookie are refused: no client
 * sends them, and a cookie credential would make every GET forgeable from
 * another site (cookies here are SameSite=None for the cross-site API).
 *
 * Every access token must be bound to a live session (sid + sv 2). Tokens
 * without a session could not be revoked by sign-out, "sign out everywhere",
 * a password change or the "This wasn't me" link, so they are refused.
 *
 * Attaches req.user = { id, email, tenantId, jti, sessionId } on success.
 */
const authenticateToken = (req, res, next) => {
  try {
    const token = bearerToken(req);

    if (!token) {
      logger.warn('auth_missing_token', { method: req.method, path: req.originalUrl });
      return res.status(401).json({
        success: false,
        error: 'Authentication required',
      });
    }

    // Strict verification — enforce algorithm, issuer, audience
    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET, {
        algorithms: ALLOWED_ALGORITHMS,
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      });
    } catch (err) {
      logger.warn('auth_invalid_token', {
        method: req.method,
        path: req.originalUrl,
        error: err.name,
      });
      return res.status(401).json({
        success: false,
        error: 'Invalid or expired token',
      });
    }

    // Enforce token type — only access tokens are valid here
    if (decoded.type !== 'access') {
      return res.status(401).json({
        success: false,
        error: 'Invalid token type',
      });
    }

    if (decoded.sv !== SESSION_TOKEN_VERSION || typeof decoded.sid !== 'string' || !decoded.sid) {
      logger.warn('auth_unbound_token', { method: req.method, path: req.originalUrl });
      return res.status(401).json({
        success: false,
        code: 'SESSION_REVOKED',
        error: 'This session has ended. Please sign in again.',
      });
    }

    req.user = {
      id:        decoded.sub,
      email:     decoded.email,
      tenantId:  decoded.tenantId || null,
      jti:       decoded.jti,
      sessionId: decoded.sid,
    };

    // The token dies with its session: a device signed out from Active
    // sessions loses access on its next request, not in 15 minutes.
    return verifySessionThenContinue(req, res, next, decoded);
  } catch (error) {
    return res.status(401).json({
      success: false,
      error: 'Invalid or expired token',
    });
  }
};

const SESSION_TOKEN_VERSION = 2;
let sessionState = null;

// Loaded on first use so modules (and tests) that never see a session-bound
// token do not open a database client.
function getSessionState() {
  if (!sessionState) {
    const { prisma } = require('../configs/database');
    const { createSessionState } = require('../services/sessionState');
    sessionState = createSessionState({ prisma, logger });
  }
  return sessionState;
}

function setSessionStateForTests(state) {
  sessionState = state;
}

async function verifySessionThenContinue(req, res, next, decoded) {
  let verdict;
  try {
    verdict = await getSessionState().check(decoded.sid, decoded.sub);
  } catch (error) {
    logger.error('session_check_failed', { error: error?.message });
    verdict = { ok: true, degraded: true };
  }
  if (!verdict.ok) {
    logger.warn('auth_session_rejected', { method: req.method, path: req.originalUrl, reason: verdict.reason });
    return res.status(401).json({
      success: false,
      code: 'SESSION_REVOKED',
      error: 'This session has ended. Please sign in again.',
    });
  }
  if (!verdict.degraded) getSessionState().touch(decoded.sid);
  return next();
}

const authenticateTwoFactorChallenge = (req, res, next) => {
  const token = bearerToken(req);
  if (!token) return res.status(401).json({ success: false, error: '2FA challenge token required.' });

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ALLOWED_ALGORITHMS,
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    if (!['two_factor_challenge', 'access'].includes(decoded.type)) throw new Error('Invalid challenge type');
    // Confirming 2-step setup uses the access token, which must be session-bound.
    if (decoded.type === 'access' && (decoded.sv !== SESSION_TOKEN_VERSION || !decoded.sid)) throw new Error('Unbound access token');
    req.user = {
      id: decoded.sub,
      email: decoded.email,
      challenge: decoded.type === 'two_factor_challenge',
      jti: decoded.jti,
      exp: decoded.exp,
      authMethod: decoded.type === 'two_factor_challenge' ? decoded.method || 'password' : undefined,
      sessionId: decoded.type === 'access' ? decoded.sid || null : undefined,
    };
    // Confirming 2-step setup uses the access token: a revoked session must
    // not be able to do it.
    if (decoded.type === 'access') {
      return verifySessionThenContinue(req, res, next, decoded);
    }
    next();
  } catch {
    return res.status(401).json({ success: false, error: 'Invalid or expired 2FA challenge.' });
  }
};

module.exports = { authenticateToken, authenticateTwoFactorChallenge, JWT_ISSUER, JWT_AUDIENCE, ALLOWED_ALGORITHMS, SESSION_TOKEN_VERSION, setSessionStateForTests };