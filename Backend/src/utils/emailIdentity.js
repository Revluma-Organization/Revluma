'use strict';
/**
 * One email, one account lookup.
 *
 * New accounts store the address as typed, trimmed and lower-cased. Accounts
 * created before December 2026 were stored through express-validator's
 * normalizeEmail(), which also strips Gmail dots and "+tags" (and similar
 * provider rules): "J.Doe+shop@gmail.com" was saved as "jdoe@gmail.com".
 * Google and Apple sign-in always used the plain lower-cased address, so the
 * same mailbox could resolve to two different rows.
 *
 * Every lookup by email goes through `findUserByEmail`, which tries the exact
 * address first and then the legacy normalised form, so both generations of
 * rows are found and no second account is created for one mailbox.
 */
const { normalizeEmail } = require('validator');

const MAX_EMAIL_LENGTH = 254;

/** Trimmed, lower-cased address, or '' when the input is not a plausible email. */
function canonicalEmail(value) {
  if (typeof value !== 'string') return '';
  const email = value.trim().toLowerCase();
  if (!email || email.length > MAX_EMAIL_LENGTH || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return '';
  return email;
}

/** The forms an existing row may be stored under, most exact first. */
function emailCandidates(value) {
  const email = canonicalEmail(value);
  if (!email) return [];
  const legacy = normalizeEmail(email);
  return legacy && legacy !== email ? [email, legacy] : [email];
}

/**
 * The account for this email, or null. The exact address wins over the
 * legacy normalised one when both rows exist. Every writer stores emails
 * lower-cased (verified in production: no mixed-case rows), so these are
 * exact lookups on the unique email index.
 */
async function findUserByEmail(client, value, { select } = {}) {
  for (const candidate of emailCandidates(value)) {
    const row = await client.users.findUnique({
      where: { email: candidate },
      ...(select ? { select: { ...select, email: true } } : {}),
    });
    if (row) return row;
  }
  return null;
}

module.exports = { canonicalEmail, emailCandidates, findUserByEmail, MAX_EMAIL_LENGTH };
