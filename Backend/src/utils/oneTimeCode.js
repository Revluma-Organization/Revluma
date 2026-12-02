'use strict';
/**
 * Six-digit email codes (email verification and password reset).
 *
 *   - Stored as a keyed hash ("h1:<hmac>"), never the code itself: a database
 *     read, backup or log line does not hand out working codes.
 *   - Bound to a purpose: a verification code cannot be spent as a reset code.
 *   - At most MAX_CODE_ATTEMPTS guesses per code. The attempt is claimed with
 *     a conditional update BEFORE the comparison, so a burst of parallel
 *     guesses cannot exceed the budget. A 6-digit code with 5 guesses gives an
 *     attacker a 1 in 200,000 chance per code sent to the owner.
 *
 * Codes issued before this change were plaintext with no purpose; they are
 * accepted until they expire (10 minutes) so nobody is caught mid-flow.
 */
const crypto = require('crypto');
const { randomInt } = require('node:crypto');

const PURPOSES = Object.freeze({
  EMAIL_VERIFICATION: 'email_verification',
  PASSWORD_RESET: 'password_reset',
});
const MAX_CODE_ATTEMPTS = 5;
const CODE_TTL_MS = 10 * 60 * 1000;
const HASH_PREFIX = 'h1:';

function codeKey() {
  const secret = String(process.env.JWT_SECRET || '');
  if (!secret) throw new Error('JWT_SECRET is required to protect one-time codes.');
  return crypto.createHmac('sha256', secret).update('revluma-one-time-code-v1').digest();
}

function generateCode() {
  return String(randomInt(100000, 1000000));
}

function hashCode(code, purpose) {
  return HASH_PREFIX + crypto.createHmac('sha256', codeKey()).update(`${purpose}:${code}`).digest('hex');
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/** A 6-digit string, or '' for anything else (objects, numbers, padding). */
function normalizeSubmittedCode(value) {
  if (typeof value !== 'string') return '';
  const code = value.replace(/\s+/g, '');
  return /^\d{6}$/.test(code) ? code : '';
}

function storedCodeMatches(user, code, purpose) {
  const stored = user?.verification_code;
  if (!stored || !code) return false;
  if (String(stored).startsWith(HASH_PREFIX)) return safeEqual(stored, hashCode(code, purpose));
  // Legacy plaintext code (pre-hardening): no purpose was recorded.
  return /^\d{6}$/.test(stored) && safeEqual(stored, code);
}

/** Columns to write when issuing a new code. */
function issueCodeData(purpose, now = Date.now()) {
  const code = generateCode();
  return {
    code,
    data: {
      verification_code: hashCode(code, purpose),
      verification_expires_at: new Date(now + CODE_TTL_MS),
      verification_purpose: purpose,
      verification_attempts: 0,
    },
  };
}

const CLEARED = Object.freeze({
  verification_code: null,
  verification_expires_at: null,
  verification_purpose: null,
  verification_attempts: 0,
});

/**
 * Spend one guess on `user`'s pending code. Returns true only for the right,
 * live, same-purpose code, and clears it so it works once.
 */
async function consumeCode(client, user, submitted, purpose, now = Date.now()) {
  const code = normalizeSubmittedCode(submitted);
  const stored = user?.verification_code;
  if (!user || !stored || !code) return false;
  if (!user.verification_expires_at || now > new Date(user.verification_expires_at).getTime()) return false;
  if (user.verification_purpose && user.verification_purpose !== purpose) return false;

  const claimed = await client.users.updateMany({
    where: { id: user.id, verification_code: stored, verification_attempts: { lt: MAX_CODE_ATTEMPTS } },
    data: { verification_attempts: { increment: 1 } },
  });
  if (claimed.count !== 1) return false;

  if (!storedCodeMatches(user, code, purpose)) {
    if ((Number(user.verification_attempts) || 0) + 1 >= MAX_CODE_ATTEMPTS) {
      await client.users.updateMany({ where: { id: user.id, verification_code: stored }, data: { ...CLEARED } });
    }
    return false;
  }

  const spent = await client.users.updateMany({
    where: { id: user.id, verification_code: stored },
    data: { ...CLEARED },
  });
  return spent.count === 1;
}

module.exports = {
  PURPOSES,
  MAX_CODE_ATTEMPTS,
  CODE_TTL_MS,
  CLEARED_CODE: CLEARED,
  generateCode,
  hashCode,
  issueCodeData,
  consumeCode,
  normalizeSubmittedCode,
  storedCodeMatches,
};
