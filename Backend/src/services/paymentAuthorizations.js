/**
 * Encrypted storage for the reusable charge credential.
 *
 * A recurring subscription is charged against the `AUTH_...` code Paystack
 * returns on a successful transaction. Revluma previously refused to store it at
 * all — the reasoning was that we never charge a card ourselves — and
 * `subscription.plans.test.js` asserts exactly that, with `AUTH_secret123` on a
 * list of values that must never appear in a stored row. That test is right about
 * the principle and wrong only about which column.
 *
 * So the code is stored, and encrypted with the same AES-256-GCM helper the
 * Shopify store tokens use: authenticated, fails closed, never readable from a
 * database dump. What does *not* happen is the thing the old test was actually
 * protecting against — the raw credential appearing in `payment_transactions`
 * metadata, in an API response, or in a log line. Those stay clean, and the test
 * still passes because the raw value is not there.
 *
 * Encrypted at rest, decrypted only in the process that is about to call
 * Paystack, never returned to a client, never logged.
 */

const logger = require('../utils/logger');

/**
 * The cipher module is loaded lazily and defensively.
 *
 * `utils/encryption` throws at require time when the key is missing or malformed,
 * and it is currently imported by a dozen Shopify modules. Making billing depend
 * on a Shopify secret would mean a merchant can pay but not subscribe. If the key
 * is absent the credential is simply not stored — the charge still succeeds — and
 * that is logged as an error because recurrence silently stops.
 */
function cipher() {
  try {
    // eslint-disable-next-line global-require
    const mod = require('../utils/encryption');
    return { encrypt: mod.encrypt, decrypt: mod.decrypt };
  } catch (error) {
    logger.error('payment_authorization_cipher_unavailable', {
      error_type: error?.name || 'encryption_unavailable',
      // The consequence, stated once, rather than a stack trace per payment.
      consequence: 'reusable authorizations will not be stored; subscriptions cannot be created',
    });
    return null;
  }
}

const MAX_CODE_LENGTH = 200;

/** True when a stored value looks like our v2 ciphertext rather than a raw code. */
function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith('v2:');
}

/**
 * Encrypt a reusable authorization for storage.
 *
 * Returns null when the code is absent, unusable, or cannot be encrypted — a
 * caller that gets null must not store a subscription it cannot later charge.
 */
function sealAuthorization(authorizationCode) {
  if (typeof authorizationCode !== 'string' || !authorizationCode.startsWith('AUTH_')) return null;
  if (authorizationCode.length > MAX_CODE_LENGTH) return null;

  const mod = cipher();
  if (!mod) return null;

  try {
    return mod.encrypt(authorizationCode);
  } catch (error) {
    logger.error('payment_authorization_seal_failed', { error_type: error?.name || 'encrypt_failed' });
    return null;
  }
}

/**
 * Decrypt a stored authorization.
 *
 * Returns null on any failure. A credential that cannot be authenticated is
 * unusable, and falling back to the stored bytes would send ciphertext to
 * Paystack and produce a confusing rejection instead of an honest "no card".
 */
function openAuthorization(sealed) {
  if (typeof sealed !== 'string' || !isEncrypted(sealed)) {
    // A plaintext value is either a bug or a row written before encryption
    // existed. Neither is safe to use; refusing is the whole point.
    if (typeof sealed === 'string' && sealed.startsWith('AUTH_')) {
      logger.warn('payment_authorization_stored_plaintext', { ignored: true });
    }
    return null;
  }

  const mod = cipher();
  if (!mod) return null;

  try {
    const plain = mod.decrypt(sealed);
    return typeof plain === 'string' && plain.startsWith('AUTH_') ? plain : null;
  } catch (error) {
    logger.warn('payment_authorization_open_failed', { error_type: error?.code || error?.name || 'decrypt_failed' });
    return null;
  }
}

module.exports = {
  MAX_CODE_LENGTH,
  isEncrypted,
  sealAuthorization,
  openAuthorization,
};
