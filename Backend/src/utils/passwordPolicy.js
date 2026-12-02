'use strict';
/**
 * One password rule for every endpoint (register, reset, change) and the
 * request validators.
 *
 *   - 8 to 128 characters. The cap stops multi-megabyte "passwords" being
 *     hashed; bcrypt only reads the first 72 bytes, which 128 ASCII characters
 *     comfortably exceed for any real passphrase.
 *   - An uppercase letter, a lowercase letter, a number and a symbol. Any
 *     symbol counts (it used to be only @$!%*?&, which refused "#" and "-").
 *   - Breached passwords are refused separately (passwordBreach.js).
 */
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;
const PASSWORD_POLICY = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,128}$/s;
const PASSWORD_POLICY_MESSAGE =
  'Use 8 to 128 characters with at least one uppercase letter, one lowercase letter, one number and one symbol.';

function meetsPasswordPolicy(password) {
  return typeof password === 'string' && PASSWORD_POLICY.test(password);
}

module.exports = { PASSWORD_MIN, PASSWORD_MAX, PASSWORD_POLICY, PASSWORD_POLICY_MESSAGE, meetsPasswordPolicy };
