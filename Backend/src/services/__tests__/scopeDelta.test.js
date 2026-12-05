'use strict';

// The operator-facing question is not "what does this store hold?" but "why is
// it missing this capability, and who has to fix it?"
//
// These tests use the live shape of the test store and of the main app's two
// versions, because that is where the old behaviour hurt: a store pinned to
// `Revluma-v1.3` (25 scopes, no write_pixels, no read_legal_policies, no
// read_online_store_navigation) was told to reconnect indefinitely.

const test = require('node:test');
const assert = require('node:assert/strict');

const { ACTOR, STATE, scopeDelta, classifyResource } = require('../../services/scopeDelta');

// Revluma-v1.3, as read from the Dev Dashboard.
const V13 = [
  'read_orders', 'read_products', 'read_inventory', 'read_checkouts', 'read_customers',
  'read_locations', 'read_discounts', 'read_content', 'read_themes', 'read_shipping',
  'read_markets', 'read_returns', 'read_publications', 'read_price_lists', 'read_companies',
  'read_metaobjects', 'read_metaobject_definitions', 'read_draft_orders',
  'read_marketing_events', 'read_merchant_managed_fulfillment_orders',
  'read_customer_events', 'write_discounts', 'read_all_orders', 'read_translations', 'read_files',
];

// The store's actual grant: the same 25, i.e. consent was not the problem.
const GRANT = V13;

test('a store on Revluma-v1.3 is capped, not withholding consent', () => {
  const delta = scopeDelta({
    grantedScopes: GRANT,
    declaredScopes: V13,
    resources: [
      { id: 'pixel', requiredScopes: ['write_pixels', 'read_customer_events'] },
      { id: 'shop.policies', requiredScopes: ['read_legal_policies'] },
      { id: 'content.redirects', requiredScopes: ['read_online_store_navigation'] },
    ],
  });

  // write_pixels was never declared by v1.3, so it is not "consent withheld".
  // Pixel required write_pixels; the other two scopes are not in the catalog,
  // so this narrow resource list is the only place they appear.
  assert.deepEqual(delta.needs_operator, ['read_legal_policies', 'read_online_store_navigation', 'write_pixels']);
  // All three of these resources need a scope v1.3 never declared.
  assert.deepEqual(delta.version_capped.map((row) => row.id).sort(), ['content.redirects', 'pixel', 'shop.policies']);
  assert.equal(delta.version_capped[0].id, 'pixel');
  assert.equal(delta.version_capped[0].actor, ACTOR.OPERATOR);
  assert.equal(delta.version_capped[0].reconnect_helps, false);

  // read_customer_events *is* granted through the baseline, proving the grant
  // reached the store and the pixel is blocked only by the write scope.
  assert.ok(!delta.needs_operator.includes('read_customer_events'));
});

test('the three broken readers are version-capped and name the operator', () => {
  const delta = scopeDelta({ grantedScopes: GRANT, declaredScopes: V13 });
  // Derived from the authorized resource catalog, not a hand-kept list.
  const cappedIds = delta.version_capped.map((row) => row.id);
  assert.ok(cappedIds.includes('shop.policies'), 'shop.policies should be capped');
  assert.ok(cappedIds.includes('content.redirects'), 'content.redirects should be capped');
  assert.ok(cappedIds.includes('online-store.menus'), 'online-store.menus should be capped');
  // write_pixels is not in the resource catalog; it belongs to the pixel.
  assert.ok(delta.needs_operator.includes('write_pixels'));
});

test('nothing asks for a reconnect that cannot work', () => {
  const delta = scopeDelta({ grantedScopes: GRANT, declaredScopes: V13 });
  assert.deepEqual(delta.needs_merchant, []);
  for (const scope of delta.missing_scopes) {
    if (scope.state === STATE.VERSION_CAPPED) {
      assert.equal(scope.reconnect_helps, false);
    }
  }
});

test('the verdict states the remedy, not the symptom', () => {
  const delta = scopeDelta({ grantedScopes: GRANT, declaredScopes: V13 });
  assert.match(delta.verdict, /not declared by the app version/);
  assert.match(delta.verdict, /no reconnect can grant them/);
  assert.match(delta.verdict, /Update the app version/);
  // The old copy is exactly what must never appear.
  assert.doesNotMatch(delta.verdict, /Reconnect Shopify to/);
});

test('a resource needed by several resources appears once', () => {
  const delta = scopeDelta({
    grantedScopes: 'read_products',
    declaredScopes: ['read_products', 'read_orders'],
    resources: [
      { id: 'a', requiredScopes: ['read_orders'] },
      { id: 'b', requiredScopes: ['read_orders'] },
    ],
  });
  assert.equal(delta.missing_scopes.length, 1);
  assert.deepEqual(delta.missing_scopes[0].needed_by, ['a', 'b']);
  assert.equal(delta.missing_scopes[0].actor, ACTOR.MERCHANT);
});

test('declared-but-ungranted is recoverable by the merchant', () => {
  const row = classifyResource({
    id: 'orders',
    requiredScopes: ['read_orders'],
    granted: new Set(['read_products']),
    declared: new Set(['read_products', 'read_orders']),
  });
  assert.equal(row.state, STATE.RECOVERABLE);
  assert.equal(row.actor, ACTOR.MERCHANT);
  assert.equal(row.reconnect_helps, true);
});

test('unknown declared scopes are never reported as the merchant\'s fault', () => {
  // The honest answer when nobody has recorded the app version's scopes.
  const delta = scopeDelta({ grantedScopes: 'read_products', declaredScopes: null });
  assert.deepEqual(delta.needs_merchant, []);
  assert.ok(delta.undeclared.length > 0);
  assert.equal(delta.declared_scopes_recorded, null);
  assert.match(delta.verdict, /not recorded/);
  assert.match(delta.verdict, /cause is unknown/);
});

test('a fully granted store is reported as available with no actor', () => {
  const delta = scopeDelta({
    grantedScopes: 'read_products,read_orders',
    declaredScopes: ['read_products', 'read_orders'],
    resources: [{ id: 'x', requiredScopes: ['read_products', 'read_orders'] }],
  });
  assert.equal(delta.resources_available, 1);
  assert.deepEqual(delta.needs_operator, []);
  assert.deepEqual(delta.needs_merchant, []);
  assert.match(delta.verdict, /Every scope the product can use is granted/);
});

test('a write scope satisfies the matching read requirement', () => {
  const row = classifyResource({
    id: 'x',
    requiredScopes: ['read_customer_events'],
    granted: new Set(['write_customer_events']),
    declared: new Set(['read_customer_events']),
  });
  assert.equal(row.state, STATE.AVAILABLE);
  assert.equal(row.actor, ACTOR.NONE);
});

test('an empty declared list is a real answer, not an absent one', () => {
  // Recorded-as-empty means the version declares nothing; that is version-capped.
  const delta = scopeDelta({ grantedScopes: '', declaredScopes: [] });
  assert.equal(delta.declared_scopes_recorded, 0);
  assert.ok(delta.version_capped.length > 0);
  assert.deepEqual(delta.needs_merchant, []);
});
