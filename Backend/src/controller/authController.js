const { resolveMembership, requireMembership, membershipContext } = require('../utils/organizationContext');
/**
 * Revluma Authentication Controller — Sprint 1 Security Hardening
 *
 * Changes from prototype:
 * - JWT tokens now include jti, iss, aud, sub, sid, type, nbf — strict validation
 * - Refresh tokens are 256-bit random values stored as SHA-256 hashes in DB
 * - Token rotation: every refresh invalidates the old token and issues a new one
 * - Reuse detection: using a revoked token revokes the entire token family
 * - Logout: deletes the refresh token from DB — stolen tokens become useless
 * - Logout all devices: deletes ALL refresh tokens for the user
 * - Account lockout: 5 failed attempts = 15 minute lockout per email
 * - All failed login attempts are logged to login_attempts table
 */

const { validationResult } = require('express-validator');
const { generateVerificationCode, getVerificationExpiry } = require('../utils/otp');
const emailService = require('../utils/emailService');
const {
  generateAccessToken,
  generateRefreshToken,
  generatePasswordResetToken,
  generateTwoFactorChallengeToken,
  verifyPasswordResetToken,
  hashRefreshToken,
} = require('../utils/tokens');
const { isPasswordPwned } = require('../utils/passwordBreach');
const bcrypt = require('bcrypt');
const { OAuth2Client } = require('google-auth-library');
const { verifyAppleIdentityToken, appleDisplayName, appleWebConfig } = require('../utils/appleIdentity');

const speakeasy = require('speakeasy');
const QRCode = require('qrcode');

const dbConfig = require('../configs/database');
const prisma = dbConfig.prisma;
const cloudinary = require("../configs/cloudinary");

const logger = require('../utils/logger');
const { buildCookieOptions } = require('../utils/cookieOptions');
const { getClientIp: resolveClientIp } = require('../utils/clientIp');
const { createIpGeolocation } = require('../utils/ipGeolocation');
const { createSessionSecurity, REVOKE_REASONS } = require('../services/sessionSecurity');

// Audit events that invalidate every password-reset token issued before them.
const RESET_SUPERSEDING_EVENTS = ['password_reset', 'password_changed', 'account_secured'];

// Sessions, devices, sign-in alerts and the security audit trail.
const sessions = createSessionSecurity({
  prisma,
  emailService,
  logger,
  geolocate: createIpGeolocation({ logger }),
  generateRefreshToken,
});

const SALT_ROUNDS = 12;
const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;
const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

// Precomputed dummy bcrypt hash so login always pays the same compare cost
// whether or not the email exists (timing equalization / F-05).
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('__revluma_dummy_not_a_user__', SALT_ROUNDS);

const REGISTER_GENERIC_MESSAGE =
  'If an account can be registered for this email, a verification code has been sent.';
const FORGOT_PASSWORD_GENERIC_MESSAGE =
  'If an account exists for this email, password reset instructions have been sent.';

async function sendVerificationEmailOr503(res, recipientEmail, userName, code) {
  const delivery = await emailService.sendVerificationEmail(recipientEmail, userName, code);
  if (delivery?.success) return true;

  logger.warn('verification_email_delivery_failed');
  res.status(503).json({
    success: false,
    code: 'VERIFICATION_EMAIL_DELIVERY_FAILED',
    error: 'We could not send your verification email right now. Please try again shortly.',
  });
  return false;
}

const PASSWORD_COMPLEXITY =
  /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&]).{8,}$/;

// Signup creates the workspace before onboarding asks about the store, so it
// starts with honest placeholders ("Unspecified", no store URL) that
// PUT /api/v1/onboarding/store replaces. Optional storeSetup values from
// older clients are still honoured.
function provisionalOrganizationData(ownerId, { storeSetup, preferences, fallbackName }) {
  const setup = storeSetup && typeof storeSetup === 'object' ? storeSetup : {};
  const text = (value, max) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);
  const firstName = text(fallbackName, 80)?.split(/\s+/)[0];
  const companyName = text(setup.brand_name, 120) || text(setup.company_name, 120) || (firstName ? `${firstName}'s store` : 'My store');
  const storeUrl = text(setup.storeUrl, 2048);
  return {
    owner_id: ownerId,
    company_name: companyName,
    website_url: storeUrl,
    store_url: storeUrl,
    industry: text(setup.storeCategory, 80) || text(setup.industry, 80) || 'Unspecified',
    country: text(setup.country, 80) || 'Unspecified',
    state_region: text(setup.state, 80),
    monthly_revenue_range: text(preferences?.monthlyRevenue, 40),
    slug: createOrganizationSlug(companyName, ownerId),
  };
}

function createOrganizationSlug(companyName, uniqueId) {
  const baseSlug = String(companyName || 'organization')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'organization';

  return `${baseSlug}-${uniqueId}`;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Check if an email is currently locked out due to too many failed attempts.
 * Returns { locked: bool, remainingMinutes: number }
 */
async function checkAccountLockout(email) {
  const since = new Date(Date.now() - LOCKOUT_MINUTES * 60 * 1000);
  const failedCount = await prisma.login_attempts.count({
    where: {
      email: email.toLowerCase(),
      success: false,
      attempted_at: { gte: since },
    },
  });
  if (failedCount >= MAX_LOGIN_ATTEMPTS) {
    return { locked: true, remainingMinutes: LOCKOUT_MINUTES };
  }
  return { locked: false, remainingMinutes: 0 };
}

/**
 * Record a login attempt (success or failure) for rate limiting and audit.
 */
async function recordLoginAttempt(email, success, ipAddress) {
  await prisma.login_attempts.create({
    data: {
      email: email.toLowerCase(),
      ip_address: ipAddress || null,
      success: success,
    },
  }).catch(() => { }); // Never let audit logging crash the auth flow
}

/**
 * The caller's IP as appended by our own proxy (req.ip with trust proxy).
 * The left-most X-Forwarded-For entry is client-controlled and is never used.
 */
function getClientIp(req) {
  return resolveClientIp(req);
}

const TWO_FACTOR_MAX_FAILURES = 5;
const TWO_FACTOR_LOCK_WINDOW_MS = 15 * 60 * 1000;

/** Wrong 2-step codes are audited; too many recent ones pause verification. */
async function twoFactorLockedOut(userId) {
  try {
    const failures = await prisma.security_events.count({
      where: { user_id: userId, type: 'two_factor_failed', created_at: { gte: new Date(Date.now() - TWO_FACTOR_LOCK_WINDOW_MS) } },
    });
    return failures >= TWO_FACTOR_MAX_FAILURES;
  } catch (error) {
    logger.warn('two_factor_lock_check_failed', { error_type: error?.code || error?.name || 'db_error' });
    return false;
  }
}

/** 2-step "remember this device" is a revocable server-side flag on the device. */
function hasTrustedDevice(req, userId) {
  return sessions.isDeviceTrustedForMfa(req, userId);
}

function setTrustedDevice(req, res, userId) {
  return sessions.trustDeviceForMfa(req, res, userId).catch((error) => {
    logger.warn('mfa_trust_write_failed', { error_type: error?.code || error?.name || 'db_error' });
  });
}

/** A 2-step challenge is required unless this device was trusted for it. */
async function twoFactorChallengeFor(req, user, method) {
  if (!user.two_factor_enabled || await hasTrustedDevice(req, user.id)) return null;
  return {
    requires_2fa: true,
    temp_token: generateTwoFactorChallengeToken({ userId: user.id, email: user.email, method }),
  };
}

async function issuePasswordSession(req, res, user, { method = 'password', mfa = false } = {}) {
  const membership = await resolveMembership(prisma, user.id, req.body?.organization_id);
  const session = await sessions.startSession(req, res, user, { method, mfa });
  const accessToken = generateAccessToken({
    userId: user.id,
    email: user.email,
    tenantId: membership?.organization_id || null,
    sessionId: session.sessionId,
  });
  const rawRefresh = session.refreshToken;
  res.cookie('refresh_token', rawRefresh, {
    ...buildCookieOptions(req),
    maxAge: session.refreshMaxAgeMs,
  });
  return {
    access_token: accessToken,
    user: { id: user.id, email: user.email, full_name: user.full_name,
      email_verified: user.email_verified, onboarding_completed: user.onboarding_completed,
      ...membershipContext(membership) },
  };
}


async function assertPasswordAllowed(password) {
  if (!PASSWORD_COMPLEXITY.test(password)) {
    return {
      ok: false,
      error:
        'Password must contain at least one uppercase letter, one lowercase letter, one number, and one special character (@$!%*?&), and be at least 8 characters.',
    };
  }
  if (await isPasswordPwned(password)) {
    return {
      ok: false,
      error: 'This password has appeared in a known data breach. Please choose a different password.',
    };
  }
  return { ok: true };
}

function normalizeTotpCode(code) {
  if (typeof code === 'number') {
    return String(code);
  }
  if (typeof code !== 'string') {
    return '';
  }
  return code.replace(/\s+/g, '').trim();
}

function verifyTotpCode(secret, code) {
  const normalizedCode = normalizeTotpCode(code);
  if (!/^\d{6}$/.test(normalizedCode)) {
    return false;
  }

  return speakeasy.totp.verify({
    secret,
    encoding: 'base32',
    token: normalizedCode,
    window: 2,
    digits: 6,
  });
}

/**
 * Find which time-step (if any) matched the provided TOTP `token`.
 * Returns the matched step (integer) or null if no match within `window`.
 */
function findMatchedTotpStep(secret, token, window = 2) {
  const normalizedToken = normalizeTotpCode(token);
  if (!/^\d{6}$/.test(normalizedToken)) return null;

  const currentStep = Math.floor(Date.now() / 1000 / 30);

  for (let delta = -window; delta <= window; delta++) {
    const time = (currentStep + delta) * 30; // seconds
    const generated = speakeasy.totp({
      secret,
      encoding: 'base32',
      digits: 6,
      time,
    });
    if (generated === normalizedToken) {
      return currentStep + delta;
    }
  }
  return null;
}

// ─── REGISTER ─────────────────────────────────────────────────────────────────

exports.register = async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array().map((err) => err.msg),
      });
    }

    const { account, storeSetup, preferences } = req.body;
    const email = String(account.email || '').trim().toLowerCase();

    const passwordCheck = await assertPasswordAllowed(account.password);
    if (!passwordCheck.ok) {
      return res.status(400).json({ success: false, error: passwordCheck.error });
    }

    // Compare case-insensitively so legacy mixed-case records cannot bypass
    // the duplicate-account check (all new registrations are stored lowercase).
    const existingUser = await prisma.users.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
    });

    if (existingUser) {
      // Any existing account, verified or not, must use the sign-in flow.
      // Do not rotate verification codes or change credentials from signup.
      logger.info('register_rejected_existing_email');
      return res.status(409).json({
        success: false,
        code: 'EMAIL_ALREADY_REGISTERED',
        error: 'An account with this email already exists. Please log in with your password.',
        action: { label: 'Go to log in', href: '/auth/login.html' },
      });
    }

    // Create new user + organization in a single transaction
    const hashedPassword = await bcrypt.hash(account.password, SALT_ROUNDS);
    const code = generateVerificationCode();
    const expiry = getVerificationExpiry();

    const result = await prisma.$transaction(async (tx) => {
      const user = await tx.users.create({
        data: {
          full_name: `${account.firstName} ${account.lastName}`.trim(),
          email,
          password_hash: hashedPassword,
          email_verified: false,
          verification_code: code,
          verification_expires_at: expiry,
          accepted_terms: account.termsAgreed,
          accepted_privacy_policy: account.termsAgreed,
        },
      });

      const organization = await tx.organizations.create({
        data: provisionalOrganizationData(user.id, { storeSetup, preferences, fallbackName: account.firstName }),
      });

      // RBAC: create the owner membership row
      await tx.organization_members.create({
        data: {
          organization_id: organization.id,
          user_id: user.id,
          role: 'owner',
          status: 'active',
          joined_at: new Date(),
        },
      });

      return { user, organization };
    });

    if (!(await sendVerificationEmailOr503(
      res,
      result.user.email,
      result.user.full_name,
      code
    ))) return;

    return res.status(201).json({
      success: true,
      message: REGISTER_GENERIC_MESSAGE,
      data: { email: result.user.email },
    });

  } catch (error) {
    // A concurrent signup can pass the pre-check and lose the unique-email race.
    // Normalize that database-level conflict to the same actionable response.
    const target = error?.meta?.target;
    const emailUniqueConflict =
      error?.code === 'P2002' &&
      (Array.isArray(target) ? target.includes('email') : String(target || '').includes('email'));

    if (emailUniqueConflict) {
      return res.status(409).json({
        success: false,
        code: 'EMAIL_ALREADY_REGISTERED',
        error: 'An account with this email already exists. Please sign in instead.',
        action: { label: 'Go to sign in', href: '/auth/login.html' },
      });
    }

    next(error);
  }
};

// ─── VERIFY EMAIL ─────────────────────────────────────────────────────────────

exports.verifyEmail = async (req, res, next) => {
  try {
    const { email, code } = req.body;

    if (!email || !code) {
      return res.status(400).json({
        success: false,
        error: 'Email and verification code are required.',
      });
    }

    const user = await prisma.users.findUnique({ where: { email } });

    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found.' });
    }
    if (user.email_verified) {
      return res.status(400).json({ success: false, error: 'Email already verified.' });
    }
    if (user.verification_code !== code.trim()) {
      return res.status(400).json({ success: false, error: 'Invalid verification code.' });
    }
    if (!user.verification_expires_at || new Date() > user.verification_expires_at) {
      return res.status(400).json({ success: false, error: 'Verification code has expired.' });
    }

    await prisma.users.update({
      where: { id: user.id },
      data: {
        email_verified: true,
        verification_code: null,
        verification_expires_at: null,
      },
    });

    return res.status(200).json({
      success: true,
      message: 'Email verified successfully.',
    });

  } catch (error) {
    next(error);
  }
};

// ─── LOGIN ────────────────────────────────────────────────────────────────────

exports.login = async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array().map((err) => err.msg),
      });
    }

    const { account } = req.body;
    const ip = getClientIp(req);
    const email = account.email.toLowerCase();

    // ── Account lockout check ─────────────────────────────────────────────────
    const lockout = await checkAccountLockout(email);
    if (lockout.locked) {
      return res.status(429).json({
        success: false,
        error: `Account temporarily locked. Try again in ${lockout.remainingMinutes} minutes.`,
      });
    }

    // ── Find user + always bcrypt.compare (timing equalization) ─────────────
    const user = await prisma.users.findUnique({ where: { email } });
    const isMatch = await bcrypt.compare(
      account.password,
      user?.password_hash || DUMMY_PASSWORD_HASH
    );

    if (!user || !isMatch) {
      await recordLoginAttempt(email, false, ip);

      if (user && !isMatch) {
        const failedCount = await prisma.login_attempts.count({
          where: {
            email: email,
            success: false,
            attempted_at: { gte: new Date(Date.now() - LOCKOUT_MINUTES * 60 * 1000) },
          },
        });
        // Visible to the account holder under Recent security activity.
        await sessions.recordEvent(user.id, failedCount >= MAX_LOGIN_ATTEMPTS ? 'account_locked' : 'sign_in_failed', {
          context: sessions.requestContext(req),
          metadata: { method: 'password', count: failedCount },
        });

        if (failedCount >= MAX_LOGIN_ATTEMPTS - 1) {
          return res.status(401).json({
            success: false,
            error: `Invalid credentials. One more failed attempt will lock your account for ${LOCKOUT_MINUTES} minutes.`,
          });
        }
      }

      return res.status(401).json({ success: false, error: 'Invalid credentials' });
    }

    // ── Email verification check ──────────────────────────────────────────────
    if (!user.email_verified) {
      return res.status(403).json({
        success: false,
        error: 'Please verify your email before logging in.',
      });
    }

    // ── Account status check ──────────────────────────────────────────────────
    if (user.status === 'suspended') {
      return res.status(403).json({ success: false, error: 'Account suspended. Contact support@getrevluma.com.' });
    }
    if (user.status === 'deleted') {
      return res.status(403).json({ success: false, error: 'Account not found.' });
    }

    const challenge = await twoFactorChallengeFor(req, user, 'password');
    if (challenge) {
      return res.status(200).json({ success: true, data: challenge });
    }

    // Record successful login
    await recordLoginAttempt(email, true, ip);
    const session = await issuePasswordSession(req, res, user, { method: 'password', mfa: false });
    return res.status(200).json({
      success: true,
      data: session,
    });

  } catch (error) {
    next(error);
  }
};

// ─── GOOGLE LOGIN ────────────────────────────────────────────────────────────

async function verifyGoogleCredential(credential) {
  if (!process.env.GOOGLE_CLIENT_ID) {
    const error = new Error('Google login is not configured.');
    error.statusCode = 503;
    throw error;
  }

  if (!credential || typeof credential !== 'string') {
    const error = new Error('Google credential is required.');
    error.statusCode = 400;
    throw error;
  }

  const ticket = await googleClient.verifyIdToken({
    idToken: credential,
    audience: process.env.GOOGLE_CLIENT_ID,
  });
  const payload = ticket.getPayload();

  if (!payload?.sub || !payload.email || payload.email_verified !== true) {
    const error = new Error('Google account email is not verified.');
    error.statusCode = 401;
    throw error;
  }

  return {
    ...payload,
    email: payload.email.trim().toLowerCase(),
  };
}

// Password and Google sessions deliberately share identical organisation rules.
async function issueGoogleSession(req, res, user) {
  return issuePasswordSession(req, res, user, { method: 'google' });
}

exports.googleLogin = async (req, res, next) => {
  try {
    const { credential, terms_agreed: termsAgreed } = req.body || {};
    let payload;
    try {
      payload = await verifyGoogleCredential(credential);
    } catch (error) {
      if (error.statusCode) {
        return res.status(error.statusCode).json({ success: false, error: error.message });
      }
      logger.warn('google_login_invalid_credential', { error: error.message });
      return res.status(401).json({ success: false, error: 'Invalid Google credential.' });
    }

    const email = payload.email;
    let user = await prisma.users.findUnique({ where: { google_id: payload.sub } });

    if (!user) {
      user = await prisma.users.findUnique({ where: { email } });
      if (user) {
        if (user.status === 'suspended' || user.status === 'deleted') {
          return res.status(403).json({ success: false, error: 'Account unavailable.' });
        }

        if (user.google_id && user.google_id !== payload.sub) {
          return res.status(409).json({
            success: false,
            code: 'GOOGLE_ACCOUNT_CONFLICT',
            error: 'This email is linked to a different Google account.',
          });
        }
        if (!user.google_id) {
          return res.status(409).json({
            success: false,
            code: 'GOOGLE_ACCOUNT_LINK_REQUIRED',
            error: 'An account already exists for this email. Log in with your password, then link Google from your account settings.',
          });
        }
        user = await prisma.users.findUnique({
          where: { id: user.id },
        });
      } else {
        if (termsAgreed !== true) {
          return res.status(400).json({
            success: false,
            error: 'terms_agreed must be true when creating a Google account.',
          });
        }


        const result = await prisma.$transaction(async (tx) => {
          const createdUser = await tx.users.create({
            data: {
              full_name: payload.name || email.split('@')[0],
              email,
              password_hash: null,
              google_id: payload.sub,
              email_verified: true,
              accepted_terms: true,
              accepted_privacy_policy: true,
              onboarding_completed: false,
            },
          });
          const createdOrganization = await tx.organizations.create({
            data: provisionalOrganizationData(createdUser.id, {
              storeSetup: req.body.organization || req.body.storeSetup,
              preferences: req.body.preferences,
              fallbackName: payload.given_name || payload.name,
            }),
          });
          await tx.organization_members.create({
            data: {
              organization_id: createdOrganization.id,
              user_id: createdUser.id,
              role: 'owner',
              status: 'active',
              joined_at: new Date(),
            },
          });
          return createdUser;
        });
        user = result;
      }
    }

    if (user.email.toLowerCase() !== email) {
      return res.status(401).json({ success: false, error: 'Invalid Google credential.' });
    }

    if (user.status === 'suspended' || user.status === 'deleted') {
      return res.status(403).json({ success: false, error: 'Account unavailable.' });
    }

    // 2-step verification applies to every sign-in method, not only passwords.
    const challenge = await twoFactorChallengeFor(req, user, 'google');
    if (challenge) {
      return res.status(200).json({ success: true, data: challenge });
    }

    return res.status(200).json({
      success: true,
      data: await issueGoogleSession(req, res, user),
    });
  } catch (error) {
    next(error);
  }
};

exports.linkGoogleAccount = async (req, res, next) => {
  try {
    let payload;
    try {
      payload = await verifyGoogleCredential(req.body?.credential);
    } catch (error) {
      if (error.statusCode) {
        return res.status(error.statusCode).json({ success: false, error: error.message });
      }
      return res.status(401).json({ success: false, error: 'Invalid Google credential.' });
    }

    const user = await prisma.users.findUnique({ where: { id: req.user.id } });
    if (!user || user.status !== 'active') {
      return res.status(401).json({ success: false, error: 'Account unavailable.' });
    }
    if (user.email.toLowerCase() !== payload.email) {
      return res.status(409).json({
        success: false,
        code: 'GOOGLE_EMAIL_MISMATCH',
        error: 'The Google email must match your Revluma account email.',
      });
    }

    const linkedUser = await prisma.users.findUnique({ where: { google_id: payload.sub } });
    if (linkedUser && linkedUser.id !== user.id) {
      return res.status(409).json({
        success: false,
        code: 'GOOGLE_ACCOUNT_CONFLICT',
        error: 'This Google account is already linked to another Revluma account.',
      });
    }

    await prisma.users.update({
      where: { id: user.id },
      data: { google_id: payload.sub, email_verified: true },
    });

    return res.status(200).json({
      success: true,
      data: { google_linked: true },
    });
  } catch (error) {
    next(error);
  }
};

// ─── SIGN IN WITH APPLE ───────────────────────────────────────────────────────
// Same account rules as Google: an Apple identity signs in to the account it is
// linked to; an email that already has a Revluma account must be linked from a
// signed-in session first (APPLE_ACCOUNT_LINK_REQUIRED), so nobody can take
// over an account just by controlling the same address at Apple.

function appleError(res, error) {
  if (error.statusCode) {
    return res.status(error.statusCode).json({ success: false, error: error.message, ...(error.code ? { code: error.code } : {}) });
  }
  logger.warn('apple_login_invalid_credential', { error: error.message });
  return res.status(401).json({ success: false, error: 'Invalid Apple credential.' });
}

// Public: lets the sign-in pages show the Apple button only when Apple is set up.
exports.appleConfig = (req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  return res.status(200).json({ success: true, data: appleWebConfig() });
};

exports.appleLogin = async (req, res, next) => {
  try {
    const { id_token: idToken, nonce, terms_agreed: termsAgreed, user: appleUser } = req.body || {};
    let identity;
    try {
      identity = await verifyAppleIdentityToken(idToken, nonce);
    } catch (error) {
      return appleError(res, error);
    }

    let user = await prisma.users.findUnique({ where: { apple_id: identity.sub } });

    if (!user) {
      if (!identity.email) {
        return res.status(400).json({
          success: false,
          code: 'APPLE_EMAIL_REQUIRED',
          error: 'Apple did not share an email address. Remove Revluma from "Sign in with Apple" in your Apple ID settings, then try again and choose to share an email.',
        });
      }

      const existing = await prisma.users.findFirst({
        where: { email: { equals: identity.email, mode: 'insensitive' } },
      });
      if (existing) {
        if (existing.status === 'suspended' || existing.status === 'deleted') {
          return res.status(403).json({ success: false, error: 'Account unavailable.' });
        }
        if (existing.apple_id && existing.apple_id !== identity.sub) {
          return res.status(409).json({
            success: false,
            code: 'APPLE_ACCOUNT_CONFLICT',
            error: 'This email is linked to a different Apple ID.',
          });
        }
        return res.status(409).json({
          success: false,
          code: 'APPLE_ACCOUNT_LINK_REQUIRED',
          error: 'An account already exists for this email. Log in with your password or Google, then we will link your Apple ID.',
        });
      }

      if (termsAgreed !== true) {
        return res.status(400).json({
          success: false,
          code: 'TERMS_REQUIRED',
          error: 'terms_agreed must be true when creating an Apple account.',
        });
      }

      const name = appleDisplayName(appleUser);
      const fullName = name.fullName || (identity.isPrivateEmail ? 'Revluma merchant' : identity.email.split('@')[0]);
      try {
        user = await prisma.$transaction(async (tx) => {
          const createdUser = await tx.users.create({
            data: {
              full_name: fullName,
              email: identity.email,
              password_hash: null,
              apple_id: identity.sub,
              email_verified: true,
              accepted_terms: true,
              accepted_privacy_policy: true,
              onboarding_completed: false,
            },
          });
          const createdOrganization = await tx.organizations.create({
            data: provisionalOrganizationData(createdUser.id, { fallbackName: name.firstName }),
          });
          await tx.organization_members.create({
            data: {
              organization_id: createdOrganization.id,
              user_id: createdUser.id,
              role: 'owner',
              status: 'active',
              joined_at: new Date(),
            },
          });
          return createdUser;
        });
        logger.info('apple_account_created', { userId: user.id, privateRelay: identity.isPrivateEmail });
      } catch (error) {
        // Two tabs finishing the same Apple sign-up at once: the loser retries.
        if (error?.code === 'P2002') {
          return res.status(409).json({ success: false, code: 'APPLE_RETRY', error: 'Your account is being set up. Please try signing in with Apple again.' });
        }
        throw error;
      }
    }

    if (user.status === 'suspended' || user.status === 'deleted') {
      return res.status(403).json({ success: false, error: 'Account unavailable.' });
    }

    const challenge = await twoFactorChallengeFor(req, user, 'apple');
    if (challenge) {
      return res.status(200).json({ success: true, data: challenge });
    }

    return res.status(200).json({ success: true, data: await issuePasswordSession(req, res, user, { method: 'apple' }) });
  } catch (error) {
    next(error);
  }
};

exports.linkAppleAccount = async (req, res, next) => {
  try {
    let identity;
    try {
      identity = await verifyAppleIdentityToken(req.body?.id_token, req.body?.nonce);
    } catch (error) {
      return appleError(res, error);
    }

    const user = await prisma.users.findUnique({ where: { id: req.user.id } });
    if (!user || user.status !== 'active') {
      return res.status(401).json({ success: false, error: 'Account unavailable.' });
    }
    if (!identity.email || user.email.toLowerCase() !== identity.email) {
      return res.status(409).json({
        success: false,
        code: 'APPLE_EMAIL_MISMATCH',
        error: 'The Apple ID email must match your Revluma account email.',
      });
    }
    if (user.apple_id && user.apple_id !== identity.sub) {
      return res.status(409).json({
        success: false,
        code: 'APPLE_ACCOUNT_CONFLICT',
        error: 'A different Apple ID is already linked to this account.',
      });
    }

    const linkedUser = await prisma.users.findUnique({ where: { apple_id: identity.sub } });
    if (linkedUser && linkedUser.id !== user.id) {
      return res.status(409).json({
        success: false,
        code: 'APPLE_ACCOUNT_CONFLICT',
        error: 'This Apple ID is already linked to another Revluma account.',
      });
    }

    await prisma.users.update({
      where: { id: user.id },
      data: { apple_id: identity.sub, email_verified: true, updated_at: new Date() },
    });
    logger.info('apple_account_linked', { userId: user.id });

    return res.status(200).json({ success: true, data: { apple_linked: true } });
  } catch (error) {
    next(error);
  }
};

function getRefreshCookieOptions(req) {
  return buildCookieOptions(req);
}

function readRefreshTokenFromRequest(req) {
  return (
    req.body?.refresh_token ||
    req.cookies?.refresh_token ||
    null
  );
}

// ─── REFRESH TOKEN ────────────────────────────────────────────────────────────

// Two tabs can refresh at the same instant with the same cookie. The loser
// presents a token that was rotated a moment ago: that is a race, not theft,
// so it gets a retryable 401 instead of ending the session.
const REFRESH_RACE_GRACE_MS = 30 * 1000;

function endRefresh(req, res, status, body) {
  res.clearCookie('refresh_token', getRefreshCookieOptions(req));
  return res.status(status).json({ success: false, ...body });
}

exports.refresh = async (req, res, next) => {
  try {
    const refresh_token = readRefreshTokenFromRequest(req);

    if (!refresh_token) {
      return res.status(400).json({ success: false, error: 'Refresh token required.' });
    }

    const tokenHash = hashRefreshToken(refresh_token);
    const ip = getClientIp(req);

    // Look up token in DB
    const storedToken = await prisma.refresh_tokens.findUnique({
      where: { token_hash: tokenHash },
    });

    if (!storedToken) {
      return endRefresh(req, res, 401, { code: 'SESSION_ENDED', error: 'Invalid refresh token.' });
    }

    // ── Reuse detection ───────────────────────────────────────────────────────
    // A rotated token presented again (outside the race window) means the
    // token was copied. End that whole session and record it for the owner.
    if (storedToken.is_revoked) {
      const rotatedAt = storedToken.last_used_at ? new Date(storedToken.last_used_at).getTime() : 0;
      if (Date.now() - rotatedAt < REFRESH_RACE_GRACE_MS) {
        return res.status(401).json({
          success: false,
          code: 'REFRESH_ALREADY_ROTATED',
          error: 'This session was just refreshed in another tab. Retry with the latest cookie.',
        });
      }
      await sessions.revokeSession(storedToken.user_id, storedToken.family_id, {
        reason: REVOKE_REASONS.REUSE, req, event: 'refresh_token_reuse',
      }).catch(() => false);
      await prisma.refresh_tokens.deleteMany({ where: { family_id: storedToken.family_id } }).catch(() => {});
      logger.warn('refresh_token_reuse_detected', { userId: storedToken.user_id });
      return endRefresh(req, res, 401, {
        code: 'SESSION_ENDED',
        error: 'Token reuse detected. This session was signed out. Please log in again.',
      });
    }

    // ── Expiry check (idle timeout) ───────────────────────────────────────────
    if (new Date() > storedToken.expires_at) {
      await prisma.refresh_tokens.delete({ where: { id: storedToken.id } }).catch(() => {});
      return endRefresh(req, res, 401, { code: 'SESSION_ENDED', error: 'Refresh token expired.' });
    }

    // ── Get user ──────────────────────────────────────────────────────────────
    const user = await prisma.users.findUnique({ where: { id: storedToken.user_id } });

    if (!user || !user.email_verified || user.status !== 'active') {
      await prisma.refresh_tokens.delete({ where: { id: storedToken.id } }).catch(() => {});
      return endRefresh(req, res, 401, { error: 'Account unavailable.' });
    }

    // ── Session check (revoked or past its absolute lifetime) ────────────────
    const session = await sessions.sessionForRefresh(storedToken, req);
    const usable = sessions.sessionUsable(session);
    if (!usable.ok) {
      await prisma.refresh_tokens.deleteMany({ where: { family_id: storedToken.family_id } }).catch(() => {});
      return endRefresh(req, res, 401, { code: 'SESSION_ENDED', error: 'This session has ended. Please sign in again.' });
    }

    const membership = await resolveMembership(prisma, user.id, req.body?.organization_id);

    // ── Rotate tokens ─────────────────────────────────────────────────────────
    // Revoke old token, issue a new one in the same session. Its lifetime is
    // the idle timeout, capped by the session's absolute lifetime.
    const { raw: newRawRefresh, hash: newRefreshHash } = generateRefreshToken();
    const expiresAt = sessions.refreshExpiryFor(session);
    const deviceContext = sessions.requestContext(req);

    const rotationResult = await prisma.$transaction(async (tx) => {
      // Compare-and-swap prevents concurrent refreshes from issuing two successors.
      // last_used_at records the rotation time for the race window above.
      const claimed = await tx.refresh_tokens.updateMany({
        where: { id: storedToken.id, is_revoked: false, expires_at: { gt: new Date() } },
        data: { is_revoked: true, last_used_at: new Date() },
      });
      if (claimed.count !== 1) {
        const conflict = new Error('Refresh token already rotated.');
        conflict.code = 'REFRESH_ROTATION_CONFLICT';
        throw conflict;
      }

      await tx.refresh_tokens.create({
        data: {
          user_id: user.id,
          token_hash: newRefreshHash,
          family_id: storedToken.family_id,
          device_hint: deviceContext.userAgent ? deviceContext.userAgent.slice(0, 200) : null,
          ip_address: ip,
          expires_at: expiresAt,
          last_used_at: new Date(),
        },
      });

      const accessToken = generateAccessToken({
        userId: user.id,
        email: user.email,
        tenantId: membership?.organization_id || null,
        sessionId: session.id,
      });

      return { accessToken };
    }, { maxWait: 10000, timeout: 15000 });

    // Sessions from before device tracking pick up a device cookie silently.
    await sessions.adoptDevice(req, res, session);
    sessions.noteRefresh(req, session);

    // Rotate the HttpOnly cookie alongside the body token
    res.cookie('refresh_token', newRawRefresh, {
      ...getRefreshCookieOptions(req),
      maxAge: Math.max(0, expiresAt.getTime() - Date.now()),
    });

    return res.status(200).json({
      success: true,
      data: {
        access_token: rotationResult.accessToken,
        ...membershipContext(membership),
      },
    });

  } catch (error) {
    if (error.code === 'REFRESH_ROTATION_CONFLICT') {
      return res.status(401).json({ success: false, code: 'REFRESH_ALREADY_ROTATED', error: 'Refresh token already used. Please retry.' });
    }
    next(error);
  }
};

// ─── LOGOUT ───────────────────────────────────────────────────────────────────

/**
 * Logout current session.
 * Accepts refresh token from JSON body or HttpOnly cookie so logout still
 * works when the access token has already expired.
 * Always clears the refresh_token cookie and returns 200 when local cleanup
 * succeeds — clients must never see a 404 from this endpoint.
 */
exports.logout = async (req, res, next) => {
  try {
    const refresh_token = readRefreshTokenFromRequest(req);

    if (refresh_token) {
      // Ends this session everywhere it is checked: the refresh token is
      // deleted and the session is marked revoked, so this device's access
      // token stops working immediately too.
      await sessions.revokeSessionByRefreshHash(req.user?.id || null, hashRefreshToken(refresh_token), {
        reason: REVOKE_REASONS.SIGN_OUT, req,
      }).catch(() => null);
    } else if (req.user?.id && req.user.sessionId) {
      await sessions.revokeSession(req.user.id, req.user.sessionId, {
        reason: REVOKE_REASONS.SIGN_OUT, req, event: 'signed_out',
      }).catch(() => false);
    }

    res.clearCookie("refresh_token", getRefreshCookieOptions(req));

    return res.status(200).json({
      success: true,
      message: 'Logged out successfully.',
    });

  } catch (error) {
    next(error);
  }
};

/**
 * Logout from ALL devices — revokes every session for this user, including
 * this one. Used when a user suspects their account has been compromised.
 * Requires a valid access token.
 */
exports.logoutAll = async (req, res, next) => {
  try {
    await sessions.revokeAllSessions(req.user.id, {
      reason: REVOKE_REASONS.SIGN_OUT_ALL, req, event: 'sessions_revoked',
    });

    res.clearCookie("refresh_token", getRefreshCookieOptions(req));

    return res.status(200).json({
      success: true,
      message: 'Logged out from all devices.',
    });

  } catch (error) {
    next(error);
  }
};

// ─── FORGOT PASSWORD (step 1 — send OTP) ─────────────────────────────────────

exports.forgotPassword = async (req, res, next) => {
  try {
    const { email } = req.body;

    if (!email || typeof email !== 'string') {
      return res.status(400).json({ success: false, error: 'Email is required.' });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const user = await prisma.users.findUnique({ where: { email: normalizedEmail } });

    // Always return the same message to prevent user enumeration
    if (!user || user.status !== 'active') {
      return res.status(200).json({ success: true, message: FORGOT_PASSWORD_GENERIC_MESSAGE });
    }

    const code = generateVerificationCode();
    const expiry = getVerificationExpiry();

    await prisma.users.update({
      where: { id: user.id },
      data: { verification_code: code, verification_expires_at: expiry },
    });

    // Fire-and-forget — don't let email failure leak timing or block response
    emailService.sendPasswordResetEmail(user.email, user.full_name, code).catch(() => {});

    return res.status(200).json({ success: true, message: FORGOT_PASSWORD_GENERIC_MESSAGE });
  } catch (error) {
    next(error);
  }
};

// ─── VERIFY FORGOT-PASSWORD OTP (step 2 — returns password-reset JWT) ────────

exports.verifyForgotPasswordOtp = async (req, res, next) => {
  try {
    const { email, code } = req.body;

    if (!email || !code) {
      return res.status(400).json({ success: false, error: 'Email and verification code are required.' });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const user = await prisma.users.findUnique({ where: { email: normalizedEmail } });

    if (!user || user.status !== 'active') {
      return res.status(400).json({ success: false, error: 'Invalid or expired code.' });
    }
    if (user.verification_code !== String(code).trim()) {
      return res.status(400).json({ success: false, error: 'Invalid or expired code.' });
    }
    if (!user.verification_expires_at || new Date() > user.verification_expires_at) {
      return res.status(400).json({ success: false, error: 'Invalid or expired code.' });
    }

    // Clear the OTP — single use
    await prisma.users.update({
      where: { id: user.id },
      data: { verification_code: null, verification_expires_at: null },
    });

    // Issue a short-lived password-reset JWT (15 min, single use)
    const resetToken = generatePasswordResetToken({ userId: user.id, email: user.email });

    return res.status(200).json({
      success: true,
      data: { reset_token: resetToken },
    });
  } catch (error) {
    next(error);
  }
};

// ─── RESET PASSWORD (step 3 — consume JWT, update password, revoke sessions) ─

exports.resetPassword = async (req, res, next) => {
  try {
    const { reset_token, password } = req.body;

    if (!reset_token || !password) {
      return res.status(400).json({ success: false, error: 'Reset token and new password are required.' });
    }

    const payload = verifyPasswordResetToken(reset_token);
    if (!payload) {
      return res.status(400).json({ success: false, error: 'Invalid or expired reset token.' });
    }

    const user = await prisma.users.findUnique({ where: { id: payload.sub } });
    if (!user || user.status !== 'active') {
      return res.status(400).json({ success: false, error: 'Invalid or expired reset token.' });
    }

    // Single use, and superseded by any later password change or "This wasn't
    // me": those write their audit event in the same transaction as the change.
    const issuedAt = new Date((Number(payload.iat) || 0) * 1000);
    const superseded = await prisma.security_events.findFirst({
      where: { user_id: user.id, type: { in: RESET_SUPERSEDING_EVENTS }, created_at: { gte: issuedAt } },
      select: { id: true },
    });
    if (superseded) {
      return res.status(400).json({ success: false, error: 'Invalid or expired reset token.' });
    }

    // A password reset must not allow the account's current password to be reused.
    // Compare against the stored hash; never compare plaintext or rely on the client.
    if (user.password_hash && await bcrypt.compare(password, user.password_hash)) {
      return res.status(400).json({
        success: false,
        code: 'PASSWORD_REUSE_NOT_ALLOWED',
        error: 'Your new password must be different from your current password. Please choose a different password.',
      });
    }

    const passwordCheck = await assertPasswordAllowed(password);
    if (!passwordCheck.ok) {
      return res.status(400).json({ success: false, error: passwordCheck.error });
    }

    const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);

    // Update password + end EVERY session (F-10 fix). Session rows are marked
    // revoked too, so access tokens already issued stop working at once.
    await prisma.$transaction(async (tx) => {
      await tx.users.update({
        where: { id: user.id },
        data: { password_hash: hashedPassword },
      });
      await sessions.revokeAllSessions(user.id, { reason: REVOKE_REASONS.PASSWORD_RESET, client: tx });
      await tx.user_devices.updateMany({ where: { user_id: user.id }, data: { mfa_trusted_until: null } });
      await sessions.recordEvent(user.id, 'password_reset', { context: sessions.requestContext(req), client: tx, strict: true });
    });

    // Non-critical confirmation email
    emailService.sendPasswordChangedEmail(user.email, user.full_name).catch(() => {});

    return res.status(200).json({
      success: true,
      message: 'Password reset successfully. Please log in with your new password.',
    });
  } catch (error) {
    next(error);
  }
};

// ─── CHANGE PASSWORD (authenticated — verify current, update, revoke others) ─

exports.changePassword = async (req, res, next) => {
  try {
    const { current_password, new_password } = req.body;

    if (!current_password || !new_password) {
      return res.status(400).json({ success: false, error: 'Current and new password are required.' });
    }

    if (current_password === new_password) {
      return res.status(400).json({ success: false, error: 'New password must be different from current password.' });
    }

    const user = await prisma.users.findUnique({ where: { id: req.user.id } });
    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found.' });
    }

    const isMatch = await bcrypt.compare(current_password, user.password_hash);
    if (!isMatch) {
      return res.status(401).json({ success: false, error: 'Current password is incorrect.' });
    }

    const passwordCheck = await assertPasswordAllowed(new_password);
    if (!passwordCheck.ok) {
      return res.status(400).json({ success: false, error: passwordCheck.error });
    }

    const hashedPassword = await bcrypt.hash(new_password, SALT_ROUNDS);

    // Update password + end every other session (the user stays signed in on
    // this device). Without a known current session, every session ends.
    const currentSessionId = req.user.sessionId || null;

    await prisma.$transaction(async (tx) => {
      await tx.users.update({
        where: { id: user.id },
        data: { password_hash: hashedPassword },
      });
      await sessions.revokeAllSessions(user.id, {
        exceptSessionId: currentSessionId,
        reason: REVOKE_REASONS.PASSWORD_CHANGED,
        client: tx,
      });
      await tx.user_devices.updateMany({ where: { user_id: user.id }, data: { mfa_trusted_until: null } });
      await sessions.recordEvent(user.id, 'password_changed', {
        sessionId: currentSessionId, context: sessions.requestContext(req), client: tx, strict: true,
      });
    });

    emailService.sendPasswordChangedEmail(user.email, user.full_name).catch(() => {});

    return res.status(200).json({
      success: true,
      message: 'Password changed successfully. Other sessions have been signed out.',
    });
  } catch (error) {
    next(error);
  }
};

// ─── RESEND VERIFICATION ──────────────────────────────────────────────────────

exports.resendVerification = async (req, res, next) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({ success: false, error: 'Email is required.' });
    }

    const user = await prisma.users.findUnique({ where: { email } });

    // Deliberately vague to prevent user enumeration
    if (!user || user.email_verified) {
      return res.status(200).json({
        success: true,
        message: 'If that email exists and is unverified, a new code has been sent.',
      });
    }

    const code = generateVerificationCode();
    const expiry = getVerificationExpiry();

    await prisma.users.update({
      where: { id: user.id },
      data: { verification_code: code, verification_expires_at: expiry },
    });

    if (!(await sendVerificationEmailOr503(res, user.email, user.full_name, code))) return;

    return res.status(200).json({
      success: true,
      message: 'If that email exists and is unverified, a new code has been sent.',
    });

  } catch (error) {
    next(error);
  }
};

// ─── GET PROFILE ──────────────────────────────────────────────────────────────

exports.getProfile = async (req, res) => {
  try {
    const user = await prisma.users.findUnique({
      where: { id: req.user.id },
      select: {
        id: true,
        full_name: true,
        email: true,
        email_verified: true,
        profile_picture_url: true,
        two_factor_enabled: true,
        onboarding_completed: true,
        status: true,
        created_at: true,
        organizations: {
          select: {
            id: true,
            company_name: true,
            website_url: true,
            store_url: true,
            industry: true,
            country: true,
          },
        },
        organization_members: {
          where: { status: 'active' },
          orderBy: { created_at: 'asc' },
          select: {
            id: true,
            role: true,
            organization_id: true,
            joined_at: true,
            organizations: {
              select: { id: true, company_name: true },
            },
          },
        },
      },
    });

    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found.' });
    }

    const membership = await resolveMembership(prisma, user.id, req.user.tenantId);
    return res.status(200).json({ success: true, data: { ...user, ...membershipContext(membership) } });

  } catch (error) {
    return res.status(error.statusCode || 500).json({ success: false, error: error.statusCode ? error.message : 'Failed to fetch profile.' });
  }
};

//UPdate Profile Picture
exports.updateProfilePicture = async (req, res, next) => {
  try {
    const userId = req.user.id;
    // Make sure an image was uploaded
    if (!req.file) {
      return res.status(400).json({
        success: false,
        error: "Profile picture is required.",
      });
    }

    // Confirm the authenticated user exists
    const user = await prisma.users.findUnique({
      where: {
        id: userId,
      },
      select: {
        id: true,
        profile_picture_url: true,
      },
    });

    if (!user) {
      return res.status(404).json({
        success: false,
        error: "User not found.",
      });
    }

    // Upload image to Cloudinary
    const uploadResult = await new Promise((resolve, reject) => {
      const uploadStream = cloudinary.uploader.upload_stream(
        {
          folder: "revluma/profile-pictures",
          resource_type: "image",
          public_id: `user_${userId}`,
          overwrite: true,
          invalidate: true,
        },
        (error, result) => {
          if (error) {
            return reject(error);
          }

          resolve(result);
        }
      );

      uploadStream.end(req.file.buffer);
    });

    // Save Cloudinary URL in database
    const updatedUser = await prisma.users.update({
      where: {
        id: userId,
      },
      data: {
        profile_picture_url: uploadResult.secure_url,
        updated_at: new Date(),
      },
      select: {
        id: true,
        full_name: true,
        email: true,
        profile_picture_url: true,
      },
    });

    return res.status(200).json({
      success: true,
      message: "Profile picture updated successfully.",
      data: updatedUser,
    });
  } catch (error) {
    next(error);
  }
};

// Remove Profile Picture: clears the stored URL first (the source of truth for
// every avatar surface), then best-effort deletes the Cloudinary asset. A CDN
// failure never resurrects the photo or fails the request.
exports.removeProfilePicture = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const user = await prisma.users.findUnique({
      where: { id: userId },
      select: { id: true, profile_picture_url: true },
    });

    if (!user) {
      return res.status(404).json({ success: false, error: "User not found." });
    }

    const updatedUser = await prisma.users.update({
      where: { id: userId },
      data: { profile_picture_url: null, updated_at: new Date() },
      select: { id: true, full_name: true, email: true, profile_picture_url: true },
    });

    if (user.profile_picture_url && typeof cloudinary?.uploader?.destroy === "function") {
      try {
        await cloudinary.uploader.destroy(`revluma/profile-pictures/user_${userId}`, { invalidate: true, resource_type: "image" });
      } catch (error) {
        logger.warn("profile_picture_cdn_delete_failed", { error_type: error?.name || "cdn_error" });
      }
    }

    return res.status(200).json({
      success: true,
      message: "Profile picture removed.",
      data: updatedUser,
    });
  } catch (error) {
    next(error);
  }
};

//Update Profile (First Name, Last Name)
exports.updateProfile = async (req, res) => {
  try {
    const userId = req.user.id;

    const { firstName, lastName } = req.body;

    if (
      typeof firstName !== "string" ||
      typeof lastName !== "string"
    ) {
      return res.status(400).json({
        success: false,
        error: "First name and last name must be strings.",
      });
    }

    const trimmedFirstName = firstName.trim();
    const trimmedLastName = lastName.trim();

    if (!trimmedFirstName || !trimmedLastName) {
      return res.status(400).json({
        success: false,
        error: "First name and last name are required.",
      });
    }

    if (
      trimmedFirstName.length > 100 ||
      trimmedLastName.length > 100
    ) {
      return res.status(400).json({
        success: false,
        error: "Name is too long.",
      });
    }

    const fullName = `${trimmedFirstName} ${trimmedLastName}`;

    const user = await prisma.users.update({
      where: { id: userId },
      data: {
        full_name: fullName,
        updated_at: new Date(),
      },
      select: {
        id: true,
        full_name: true,
        email: true,
        email_verified: true,
        profile_picture_url: true,
      },
    });

    return res.status(200).json({
      success: true,
      message: "Profile updated successfully.",
      data: user,
    });
  } catch (error) {
    logger.error("update_profile_failed", {
      error_type: error.code || error.name || "profile_update_error",
    });

    return res.status(500).json({
      success: false,
      error: "Failed to update profile.",
    });
  }
};

//SetupTwoFactor
exports.normalizeTotpCode = normalizeTotpCode;
exports.verifyTotpCode = verifyTotpCode;

exports.setupTwoFactor = async (req, res, next) => {
  try {

    const userId = req.user.id;

    const user = await prisma.users.findUnique({
      where: {
        id: userId,
      },
    });


    if (!user) {
      logger.warn('2fa_setup_user_not_found', { userId, ip: getClientIp(req) });
      return res.status(404).json({ success: false, error: 'User not found' });
    }

    // A live second factor can only be replaced after it is turned off (which
    // needs a current code). Otherwise a hijacked session could swap in its own
    // authenticator and lock the owner out.
    if (user.two_factor_enabled) {
      return res.status(409).json({
        success: false,
        code: 'TWO_FACTOR_ALREADY_ENABLED',
        error: 'Two-factor authentication is already on. Turn it off first to set up a new authenticator.',
      });
    }


    const secret = speakeasy.generateSecret({
      name: `Revluma:${user.email}`,
    });


    // Store the generated secret in a temporary column until the user verifies it.
    // This prevents setup-spam from overwriting an already-verified secret.
    await prisma.users.update({
      where: {
        id: userId,
      },
      data: {
        two_factor_temp_secret: secret.base32,
      },
    });

    logger.info('2fa_setup_generated', { userId, ip: getClientIp(req) });

    const qrCode = await QRCode.toDataURL(secret.otpauth_url);


    return res.status(200).json({
      success: true,
      qrCode,
      secret: secret.base32,
    });


  } catch (error) {
    next(error);
  }
};

//VerifyTwoFactor
exports.verifyTwoFactor = async (req, res, next) => {
  try {

    const { code, trust_device: trustDevice } = req.body;
    const normalizedCode = normalizeTotpCode(code);

    const userId = req.user.id;

    const user = await prisma.users.findUnique({
      where: {
        id: userId,
      },
    });
    // Prefer the temp secret created during setup; fall back to the permanent
    // secret for other verification flows. If neither exists, return error.
    const secretToVerify = user?.two_factor_temp_secret || user?.two_factor_secret;
    if (!user || !secretToVerify) {
      logger.warn('2fa_verify_no_secret', { userId, ip: getClientIp(req) });
      return res.status(400).json({
        success: false,
        error: '2FA setup has not been completed',
      });
    }

    // Per-account brake on code guessing, on top of the per-IP limiter: five
    // wrong codes in 15 minutes pause 2-step verification for this account.
    if (await twoFactorLockedOut(user.id)) {
      return res.status(429).json({
        success: false,
        code: 'TWO_FACTOR_LOCKED',
        error: 'Too many incorrect codes. Wait 15 minutes, then try again.',
      });
    }

    if (!/^\d{6}$/.test(normalizedCode)) {
      logger.warn('2fa_verify_invalid_format', { userId, ip: getClientIp(req) });
      return res.status(400).json({
        success: false,
        error: 'Verification code must be a 6-digit number',
      });
    }

    // Determine which time-step matched so we can prevent replay attacks.
    const matchedStep = findMatchedTotpStep(secretToVerify, normalizedCode, 2);
    if (matchedStep === null) {
      logger.warn('2fa_verify_failed', { userId, ip: getClientIp(req) });
      await sessions.recordEvent(user.id, 'two_factor_failed', {
        sessionId: req.user.sessionId || null,
        context: sessions.requestContext(req),
        metadata: { method: req.user.challenge ? 'sign_in' : 'setup' },
      });
      return res.status(400).json({
        success: false,
        error: 'Invalid verification code',
      });
    }

    if (req.user.challenge) {
      // A sign-in code is single use: the same (or an older) time step cannot
      // be replayed by someone who watched it being typed.
      const replay = user.two_factor_last_used_step && matchedStep <= user.two_factor_last_used_step;
      const claimed = replay ? { count: 0 } : await prisma.users.updateMany({
        where: {
          id: user.id,
          OR: [{ two_factor_last_used_step: null }, { two_factor_last_used_step: { lt: matchedStep } }],
        },
        data: { two_factor_last_used_step: matchedStep },
      });
      if (claimed.count !== 1) {
        logger.warn('2fa_challenge_replay_detected', { userId, ip: getClientIp(req) });
        return res.status(400).json({ success: false, error: 'This code was already used. Wait for the next code.' });
      }
      const session = await issuePasswordSession(req, res, user, { method: req.user.authMethod || 'password', mfa: true });
      if (trustDevice === true) await setTrustedDevice(req, res, user.id);
      await recordLoginAttempt(user.email, true, getClientIp(req));
      return res.status(200).json({
        success: true,
        data: session,
      });
    }

    // Prevent token reuse: require matchedStep to be greater than last recorded step.
    if (user.two_factor_last_used_step && matchedStep <= user.two_factor_last_used_step) {
      logger.warn('2fa_verify_replay_detected', { userId, ip: getClientIp(req) });
      return res.status(400).json({ success: false, error: 'Verification code already used' });
    }

    // Persist the verified secret as the permanent secret if it was a temp setup,
    // clear the temp field, enable 2FA, and record the last-used step.
    await prisma.users.update({
      where: {
        id: userId,
      },
      data: {
        two_factor_enabled: true,
        two_factor_secret: user.two_factor_temp_secret || user.two_factor_secret,
        two_factor_temp_secret: null,
        two_factor_last_used_step: matchedStep,
      },
    });

    logger.info('2fa_enabled', { userId, ip: getClientIp(req) });
    await sessions.recordEvent(userId, 'two_factor_enabled', { sessionId: req.user.sessionId || null, context: sessions.requestContext(req) });
    if (emailService.sendSecurityChangeEmail) {
      emailService.sendSecurityChangeEmail(user.email, {
        name: user.full_name,
        change: 'two_factor_enabled',
        device: sessions.requestContext(req).label,
        ip: getClientIp(req),
      }).catch(() => {});
    }

    return res.status(200).json({
      success: true,
      message: 'Two-factor authentication enabled successfully.',
      enabled: true,
    });


  } catch(error) {
    next(error);
  }
};

//DisableTwoFactor
exports.disableTwoFactor = async (req, res, next) => {
  try {
    // Step-up: removing the second factor needs a current code from it, so a
    // stolen session alone cannot weaken the account.
    const user = await prisma.users.findUnique({ where: { id: req.user.id } });
    if (!user) return res.status(404).json({ success: false, error: 'User not found' });
    if (user.two_factor_enabled && user.two_factor_secret) {
      if (await twoFactorLockedOut(user.id)) {
        return res.status(429).json({
          success: false,
          code: 'TWO_FACTOR_LOCKED',
          error: 'Too many incorrect codes. Wait 15 minutes, then try again.',
        });
      }
      const code = normalizeTotpCode(req.body?.code);
      if (!/^\d{6}$/.test(code)) {
        return res.status(400).json({
          success: false,
          code: 'TWO_FACTOR_CODE_REQUIRED',
          error: 'Enter the 6-digit code from your authenticator app to turn this off.',
        });
      }
      const step = findMatchedTotpStep(user.two_factor_secret, code, 1);
      if (step === null || (user.two_factor_last_used_step && step <= user.two_factor_last_used_step)) {
        await sessions.recordEvent(user.id, 'two_factor_failed', { sessionId: req.user.sessionId || null, context: sessions.requestContext(req) });
        return res.status(400).json({ success: false, code: 'TWO_FACTOR_CODE_INVALID', error: 'That code did not work. Check your app and try again.' });
      }
    }

    await prisma.users.update({
      where: {
        id: req.user.id,
      },
      data: {
        two_factor_enabled: false,
        two_factor_secret: null,
        two_factor_temp_secret: null,
        two_factor_last_used_step: null,
      },
    });

    logger.info('2fa_disabled', { userId: req.user.id, ip: getClientIp(req) });
    // Devices remembered for 2-step verification lose that trust.
    await sessions.revokeMfaTrust(req.user.id).catch(() => {});
    await sessions.recordEvent(req.user.id, 'two_factor_disabled', { sessionId: req.user.sessionId || null, context: sessions.requestContext(req) });
    if (emailService.sendSecurityChangeEmail) {
      emailService.sendSecurityChangeEmail(user.email, {
        name: user.full_name,
        change: 'two_factor_disabled',
        device: sessions.requestContext(req).label,
        ip: getClientIp(req),
      }).catch(() => {});
    }

    return res.status(200).json({
      success: true,
      message: 'Two-factor authentication disabled',
    });


  } catch(error) {
    next(error);
  }
};

// Workspace selection changes session context only; membership rows are untouched.
exports.selectWorkspace = async (req, res, next) => {
  try {
    if (typeof req.body?.organization_id !== 'string' || !req.body.organization_id.trim()) {
      return res.status(400).json({ success: false, error: 'Organisation selection required.' });
    }
    const membership = await requireMembership(prisma, req.user.id, req.body.organization_id);
    return res.json({ success: true, data: {
      access_token: generateAccessToken({ userId: req.user.id, email: req.user.email, tenantId: membership.organization_id, sessionId: req.user.sessionId }),
      ...membershipContext(membership),
    } });
  } catch (error) { next(error); }
};

// Shared with the session routes so both use one configuration.
exports._sessions = sessions;
