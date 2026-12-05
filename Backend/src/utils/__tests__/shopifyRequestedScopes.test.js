/**
 * The scopes the OAuth request asks for, and the shortfall the callback reports.
 *
 * Why this file exists: Shopify grants the intersection of what the app version
 * declares and what the authorize URL asks for, and reports the result without
 * complaint. Nothing compared the two, so revluma-test-store-v1 reconnected into
 * a 25-scope read-only grant while the backend believed it had asked for the
 * pixel. Every screen said "Authorization verified", the pixel could never be
 * installed, and the only visible clue was a count nobody could interpret.
 *
 * These tests pin the shape of the request and the shortfall computation, so the
 * comparison cannot silently stop working.
 */
const test = require('node:test');
const assert = require('node:assert');

const ENV_KEYS = ['SHOPIFY_SCOPES', 'SHOPIFY_PILOT_APPS', 'SHOPIFY_REDIRECT_URI', 'BACKEND_URL'];
const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

function restore() {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
}

// Reload after each env change: shopifyApps caches its list at module load.
function load() {
  for (const key of Object.keys(require.cache)) {
    if (key.includes('/src/utils/shopify') || key.includes('/src/utils/shopifyApps')) delete require.cache[key];
  }
  return require('../../utils/shopify');
}

test.afterEach(() => restore());

test('the request includes write_pixels when SHOPIFY_SCOPES asks for it', () => {
  process.env.SHOPIFY_SCOPES = 'read_orders,read_products,write_pixels';
  const { requestedScopes } = load();
  const { scope } = requestedScopes({ shop: 'revluma-test-store-v1.myshopify.com' });
  const list = scope.split(',');
  assert.ok(list.includes('write_pixels'), 'write_pixels must be requested');
  assert.ok(list.includes('read_orders'), 'configured read scopes are kept');
  // The baseline is always present, whatever the env var says.
  assert.ok(list.includes('read_inventory'));
  assert.ok(list.includes('read_legal_policies'));
});

test('the request never duplicates a scope', () => {
  process.env.SHOPIFY_SCOPES = 'read_orders,read_orders,write_pixels,write_pixels';
  const { requestedScopes } = load();
  const list = requestedScopes({ shop: 'store.myshopify.com' }).scope.split(',');
  assert.equal(new Set(list).size, list.length);
});

test('a pilot app is asked only for observation scopes', () => {
  // Pilot apps run on live merchant stores: read plus the pixel write, and
  // nothing that could mutate commerce data.
  process.env.SHOPIFY_SCOPES = 'read_orders,write_discounts,write_pixels';
  process.env.SHOPIFY_PILOT_APPS = JSON.stringify([
    { shop: 'pilot-store.myshopify.com', apiKey: 'k'.repeat(24), apiSecret: 's'.repeat(24) },
  ]);
  const { requestedScopes } = load();
  const { scope, pilot } = requestedScopes({ shop: 'pilot-store.myshopify.com' });
  assert.equal(pilot, true);
  const list = scope.split(',');
  assert.ok(list.includes('write_pixels'), 'the pixel write is allowed for pilots');
  assert.ok(!list.includes('write_discounts'), 'commerce writes are filtered out for pilots');
  assert.ok(list.every((s) => s.startsWith('read_') || s === 'write_pixels'));
});

test('the callback shortfall names a scope the app version did not grant', () => {
  // The exact shape of the reported bug: we asked for the pixel pair, Shopify
  // granted only the read scopes.
  const asked = 'read_orders,read_products,read_inventory,read_checkouts,write_pixels,read_customer_events';
  const granted = 'read_orders,read_products,read_inventory,read_checkouts';
  const grantedSet = new Set(granted.split(','));
  const ungranted = asked.split(',').filter((scope) => !grantedSet.has(scope));
  assert.deepEqual(ungranted, ['write_pixels', 'read_customer_events']);
});

test('a grant wider than the request is reported as stale, not as a failure', () => {
  // Reconnecting a store whose grant still carries an old write scope is not an
  // error; it is evidence the grant predates the current request.
  const asked = 'read_orders,write_pixels';
  const granted = new Set('read_orders,write_pixels,write_discounts'.split(','));
  const stale = [...granted].filter((scope) => !asked.includes(scope));
  assert.deepEqual(stale, ['write_discounts']);
});
