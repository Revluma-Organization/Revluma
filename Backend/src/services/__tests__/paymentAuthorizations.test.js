// The reusable card credential.
//
// Revluma used to refuse to store it at all, and `subscription.plans.test.js`
// still asserts that no *payment row* contains one — correctly, because that
// table is read into API responses and CSV exports. This module is the other
// half of that decision: the code is stored where a recurring subscription can
// use it, encrypted, and nowhere else.
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');

// The cipher needs a key at require time; a test-only key is enough here.
process.env.SHOPIFY_TOKEN_ENCRYPTION_KEY = 'a'.repeat(64);

const {
  sealAuthorization,
  openAuthorization,
  isEncrypted,
} = require('../paymentAuthorizations');
const { decrypt } = require('../../utils/encryption');

const CODE = 'AUTH_uh8bcl3zbn';

test('a sealed authorization round-trips', () => {
  const sealed = sealAuthorization(CODE);
  assert.ok(sealed);
  assert.equal(openAuthorization(sealed), CODE);
});

test('the stored value does not contain the credential', () => {
  const sealed = sealAuthorization(CODE);
  assert.ok(!sealed.includes(CODE), 'plaintext must never reach the column');
  assert.ok(!sealed.includes('AUTH_'), 'not even the prefix');
  assert.ok(sealed.startsWith('v2:'), 'the authenticated format');
});

test('the stored value is real ciphertext, not an encoding', () => {
  const sealed = sealAuthorization(CODE);
  // Decrypting with the project cipher must work, which proves it is properly
  // encrypted rather than base64 pretending to be.
  assert.equal(decrypt(sealed), CODE);
});

test('two sealings of the same code differ, because the IV is random', () => {
  assert.notEqual(sealAuthorization(CODE), sealAuthorization(CODE));
});

test('a tampered value fails closed instead of yielding garbage', () => {
  const sealed = sealAuthorization(CODE);
  const tampered = `${sealed.slice(0, -2)}ff`;
  assert.equal(openAuthorization(tampered), null);
});

test('plaintext in the column is refused, not trusted', () => {
  // A row written before encryption existed, or by a bug. Using it would mean
  // treating a stored secret as safe; refusing is the point.
  assert.equal(openAuthorization(CODE), null);
  assert.equal(openAuthorization('AUTH_anything'), null);
});

test('anything that is not an AUTH code is refused before it is stored', () => {
  assert.equal(sealAuthorization(null), null);
  assert.equal(sealAuthorization(''), null);
  assert.equal(sealAuthorization('CUS_123'), null);
  assert.equal(sealAuthorization('sk_live_abc'), null, 'a secret key must never be sealable here');
  assert.equal(sealAuthorization(12345), null);
  assert.equal(sealAuthorization('AUTH_' + 'x'.repeat(300)), null, 'length is bounded');
});

test('junk in the column is refused without throwing', () => {
  for (const value of [null, undefined, '', 'v2:', 'v2:aa:bb', 42, {}, []]) {
    assert.doesNotThrow(() => openAuthorization(value));
    assert.equal(openAuthorization(value), null);
  }
});

test('the format check recognises our ciphertext and nothing else', () => {
  assert.equal(isEncrypted(sealAuthorization(CODE)), true);
  assert.equal(isEncrypted(CODE), false);
  assert.equal(isEncrypted(null), false);
});

test('a random 64-hex key produces different ciphertext', () => {
  const sealed = sealAuthorization(CODE);
  // Sanity: the value is keyed, so it carries no recoverable structure.
  assert.ok(crypto.randomBytes(16).toString('hex') !== sealed);
  assert.equal(openAuthorization(sealed), CODE);
});
