const jwt = require('jsonwebtoken');
const logger = require('../utils/logger');

const ALLOWED_ALGORITHMS = ['HS256'];
const JWT_ISSUER = 'revluma-api';
const JWT_AUDIENCE = 'revluma-client';

/**
 * Authenticates a request by verifying the JWT access token.
 * Accepts the token from the Authorization: Bearer header (or the legacy
 * x-access-token / x-auth-token headers). Query-string tokens are refused:
 * URLs end up in access logs, browser history and Referer headers.
 *
 * Attaches req.user = { id, email, tenantId, jti } on success.
 */
const authenticateToken = (req, res, next) => {
  try {
    let token = null;

    const authHeader = req.headers.authorization;
    const alternateHeader = req.headers['x-access-token'] || req.headers['x-auth-token'] || req.headers['authorization'];

    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    } else if (alternateHeader) {
      token = String(alternateHeader).startsWith('Bearer ') ? String(alternateHeader).split(' ')[1] : String(alternateHeader);
    } else if (req.cookies && req.cookies.access_token) {
      token = req.cookies.access_token;
    }

    if (!token) {
      logger.warn('auth_missing_token', {
        method: req.method,
        path: req.originalUrl,
        authHeader: Boolean(authHeader),
        altHeader: Boolean(alternateHeader),
        cookieAccessToken: Boolean(req.cookies?.access_token),
      });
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
        tokenSource: authHeader ? 'authorization' : alternateHeader ? 'alternate' : 'cookie',
        error: err.message,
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

    req.user = {
      id:        decoded.sub,
      email:     decoded.email,
      tenantId:  decoded.tenantId || null,
      jti:       decoded.jti,
      sessionId: decoded.sid || null,
    };

    // Session-bound tokens (sv 2) die with their session: a device signed out
    // from Active sessions loses access on its next request, not in 15 minutes.
    // Tokens minted before session binding have no `sv` and simply expire.
    if (decoded.sv === SESSION_TOKEN_VERSION && decoded.sid) {
      return verifySessionThenContinue(req, res, next, decoded);
    }

    next();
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
  const authorization = req.headers.authorization || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : null;
  if (!token) return res.status(401).json({ success: false, error: '2FA challenge token required.' });

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ALLOWED_ALGORITHMS,
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    if (!['two_factor_challenge', 'access'].includes(decoded.type)) throw new Error('Invalid challenge type');
    req.user = {
      id: decoded.sub,
      email: decoded.email,
      challenge: decoded.type === 'two_factor_challenge',
      jti: decoded.jti,
      authMethod: decoded.type === 'two_factor_challenge' ? decoded.method || 'password' : undefined,
      sessionId: decoded.type === 'access' ? decoded.sid || null : undefined,
    };
    // Confirming 2-step setup uses the access token: a revoked session must
    // not be able to do it.
    if (decoded.type === 'access' && decoded.sv === SESSION_TOKEN_VERSION && decoded.sid) {
      return verifySessionThenContinue(req, res, next, decoded);
    }
    next();
  } catch {
    return res.status(401).json({ success: false, error: 'Invalid or expired 2FA challenge.' });
  }
};

module.exports = { authenticateToken, authenticateTwoFactorChallenge, JWT_ISSUER, JWT_AUDIENCE, ALLOWED_ALGORITHMS, SESSION_TOKEN_VERSION, setSessionStateForTests };