'use strict';

// The pixel grant has one failure mode a merchant cannot fix, and for a while
// the product did not distinguish it from the one they can.
//
// Shopify grants the intersection of what an app version declares and what the
// install asked for. The test store sits on a version that never declared
// `write_pixels`; its grant is 25 read-ish scopes and reconnecting returns the
// same 25 every time. The old card still said "Reconnect Shopify to approve
// pixel access", so the merchant retried an action that could not succeed.
//
// These tests pin the distinction: which missing scope means "ask the operator"
// versus "ask the merchant", and that the two questions stay separate.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ACCESS_REASON,
  REQUIRED_SCOPES,
  missingScopes,
  pixelAccess,
} = require('../../services/pixelAccess');

const store = (granted) => ({ granted_scopes: granted });

test('a store with both scopes can install', () => {
  const access = pixelAccess(store('read_customer_events,write_pixels'));
  assert.equal(access.can_install, true);
  assert.deepEqual(access.missing_scopes, []);
  assert.equal(access.reason, undefined);
});

test('a grant is read regardless of spacing and order', () => {
  const access = pixelAccess(store(' write_pixels , read_customer_events '));
  assert.equal(access.can_install, true);
});

test('an app version missing a baseline scope cannot be fixed by reconnecting', () => {
  // The live shape of the test store: write_discounts present, write_pixels and
  // read_customer_events absent. read_customer_events is requested on every
  // install, so its absence proves the version is the ceiling.
  const access = pixelAccess(store('read_products,write_discounts,read_orders'));
  assert.equal(access.can_install, false);
  assert.equal(access.reconnect_helps, false);
  assert.equal(access.reason, ACCESS_REASON.APP_VERSION_MISSING_SCOPE);
  assert.deepEqual(access.missing_scopes, ['write_pixels', 'read_customer_events']);
});

test('a merchant who withheld consent is offered the reconnect', () => {
  // Baseline scope present, only the optional write scope absent: the version
  // does declare it, so a fresh authorize screen can grant it.
  const access = pixelAccess(store('read_customer_events,read_orders'));
  assert.equal(access.can_install, false);
  assert.equal(access.reconnect_helps, true);
  assert.equal(access.reason, ACCESS_REASON.CONSENT_WITHHELD);
  assert.deepEqual(access.missing_scopes, ['write_pixels']);
});

test('a write scope satisfies the matching read requirement', () => {
  // Shopify folds some read scopes into their write counterpart. A store with
  // write_pixels can read consent signals through it.
  assert.deepEqual(missingScopes(store('write_customer_events,write_pixels')), []);
});

test('an empty or missing grant is treated as version-capped, not as consent', () => {
  for (const value of [undefined, null, '']) {
    const access = pixelAccess({ granted_scopes: value });
    assert.equal(access.can_install, false);
    assert.equal(access.reason, ACCESS_REASON.APP_VERSION_MISSING_SCOPE);
  }
});

test('the requirement list is exactly what the pixel needs', () => {
  assert.deepEqual([...REQUIRED_SCOPES], ['write_pixels', 'read_customer_events']);
});
