'use strict';

// Migration of stored non-expiring Shopify offline tokens to expiring ones
// (Shopify "Option 2": token exchange with the stored token as subject).

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SHOPIFY_TOKEN_ENCRYPTION_KEY = process.env.SHOPIFY_TOKEN_ENCRYPTION_KEY
  || '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.SHOPIFY_API_KEY = 'mainclientid0000000000000000000a';
process.env.SHOPIFY_API_SECRET = 'mainsecret000000000000000000000a';
const PILOT_SHOP = 'pilot-merchant.myshopify.com';
process.env.SHOPIFY_PILOT_APPS = JSON.stringify([
  { shop: PILOT_SHOP, apiKey: 'pilotclientid000000000000000000b', apiSecret: 'pilotsecret00000000000000000000b' },
]);

const { encrypt, decrypt } = require('../../utils/encryption');
const migration = require('../shopifyTokenMigration');

const NOW = new Date('2026-12-04T12:00:00Z');

function store(id, shop, overrides = {}) {
  return {
    id, shop_domain: shop, platform: 'shopify', status: 'active',
    access_token: encrypt(`shpat_permanent_${id}`), refresh_token: null,
    access_token_expires_at: null, refresh_token_expires_at: null, ...overrides,
  };
}

function fakePrisma(rows) {
  const writes = [];
  const matches = (row, where) => Object.entries(where).every(([key, value]) => {
    if (value && typeof value === 'object' && 'not' in value) return row[key] !== value.not;
    if (value && typeof value === 'object' && 'notIn' in value) return !value.notIn.includes(row[key]);
    return row[key] === value;
  });
  return {
    rows, writes,
    stores: {
      async findMany({ where }) {
        return rows.filter(row => matches(row, where)).map(row => ({ id: row.id, shop_domain: row.shop_domain }));
      },
      async findUnique({ where }) {
        const row = rows.find(candidate => candidate.id === where.id);
        return row ? { ...row } : null;
      },
      async updateMany({ where, data }) {
        const targets = rows.filter(row => matches(row, where));
        for (const row of targets) Object.assign(row, data);
        writes.push({ where, data, count: targets.length });
        return { count: targets.length };
      },
    },
  };
}

function fakeHttp(handler) {
  const calls = [];
  return {
    calls,
    async post(url, body, config) {
      calls.push({ url, body: Object.fromEntries(new URLSearchParams(body)), config });
      return handler(url, calls.length);
    },
  };
}

const EXPIRING_PAIR = {
  data: { access_token: 'shpat_expiring', refresh_token: 'shprt_refresh', expires_in: 3600, refresh_token_expires_in: 7776000, scope: 'read_orders' },
};
const enabled = { SHOPIFY_EXPIRING_OFFLINE_TOKENS: 'true' };

test('does nothing unless expiring tokens are switched on for the main app', async () => {
  const prisma = fakePrisma([store('s1', 'one.myshopify.com')]);
  const http = fakeHttp(() => { throw new Error('must not call Shopify'); });
  const result = await migration.runTokenMigrationPass(prisma, { env: {}, http });
  assert.deepEqual(result, { status: 'disabled' });
  assert.equal(http.calls.length, 0);
});

test('exchanges the stored token exactly as Shopify documents and stores the expiring pair', async () => {
  const prisma = fakePrisma([store('s1', 'one.myshopify.com')]);
  const http = fakeHttp(() => EXPIRING_PAIR);
  const result = await migration.runTokenMigrationPass(prisma, { env: enabled, http, now: () => NOW });

  assert.equal(result.migrated, 1);
  const [call] = http.calls;
  assert.equal(call.url, 'https://one.myshopify.com/admin/oauth/access_token');
  assert.deepEqual(call.body, {
    grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
    client_id: 'mainclientid0000000000000000000a',
    client_secret: 'mainsecret000000000000000000000a',
    subject_token: 'shpat_permanent_s1',
    subject_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token',
    requested_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token',
    expiring: '1',
  });
  assert.equal(call.config.maxRedirects, 0);

  const [row] = prisma.rows;
  assert.equal(decrypt(row.access_token), 'shpat_expiring');
  assert.equal(decrypt(row.refresh_token), 'shprt_refresh');
  assert.equal(row.access_token_expires_at.toISOString(), '2026-12-04T13:00:00.000Z');
  assert.equal(row.refresh_token_expires_at.toISOString(), '2027-03-04T12:00:00.000Z');
});

test('the write is a compare-and-set on the exact token that was exchanged', async () => {
  const original = store('s1', 'one.myshopify.com');
  const prisma = fakePrisma([original]);
  const exchanged = original.access_token;
  const http = fakeHttp(() => {
    // A reconnect lands while the exchange is in flight.
    original.access_token = encrypt('shpat_from_reconnect');
    return EXPIRING_PAIR;
  });
  const result = await migration.runTokenMigrationPass(prisma, { env: enabled, http, now: () => NOW });

  assert.equal(result.superseded, 1);
  assert.equal(prisma.writes[0].where.access_token, exchanged);
  assert.equal(decrypt(prisma.rows[0].access_token), 'shpat_from_reconnect', 'the newer token is never overwritten');
});

test('a shop held by two store rows is skipped, never migrated', async () => {
  const prisma = fakePrisma([
    store('a', 'shared.myshopify.com'), store('b', 'shared.myshopify.com'), store('c', 'solo.myshopify.com'),
  ]);
  const http = fakeHttp(() => EXPIRING_PAIR);
  const result = await migration.runTokenMigrationPass(prisma, { env: enabled, http, now: () => NOW });

  assert.equal(http.calls.length, 1);
  assert.equal(http.calls[0].url, 'https://solo.myshopify.com/admin/oauth/access_token');
  assert.deepEqual(result.skipped.map(item => [item.store_id, item.reason]), [
    ['a', 'shop_shared_by_multiple_stores'], ['b', 'shop_shared_by_multiple_stores'],
  ]);
  assert.equal(prisma.rows[0].refresh_token, null);
});

test('only active Shopify stores with a permanent token and a real shop domain are candidates', async () => {
  const prisma = fakePrisma([
    store('done', 'done.myshopify.com', { refresh_token: encrypt('shprt_existing') }),
    store('woo', 'https://shop.example', { platform: 'woocommerce' }),
    store('gone', 'gone.myshopify.com', { status: 'disconnected' }),
    store('odd', 'not-a-shop.example.com'),
    store('pilot', PILOT_SHOP),
    store('ok', 'ok.myshopify.com'),
  ]);
  const { eligible, skipped } = await migration.findMigrationCandidates(prisma);
  assert.deepEqual(eligible, [{ id: 'ok', shop_domain: 'ok.myshopify.com' }]);
  assert.deepEqual(skipped.map(item => [item.store_id, item.reason]).sort(), [
    ['odd', 'invalid_shop_domain'], ['pilot', 'pilot_app_reconnect_required'],
  ]);
});

test('a rejected token changes nothing and is reported', async () => {
  const prisma = fakePrisma([store('s1', 'one.myshopify.com')]);
  const before = prisma.rows[0].access_token;
  const http = fakeHttp(() => { throw Object.assign(new Error('bad'), { response: { status: 400, data: { error: 'invalid_subject_token' } } }); });
  const result = await migration.runTokenMigrationPass(prisma, { env: enabled, http, now: () => NOW });

  assert.equal(result.rejected, 1);
  assert.equal(result.results[0].provider_error, 'invalid_subject_token');
  assert.equal(prisma.rows[0].access_token, before);
  assert.equal(prisma.writes.length, 0);
});

test('a timeout or 5xx is retried on a later pass with the original token still in place', async () => {
  const prisma = fakePrisma([store('s1', 'one.myshopify.com')]);
  let attempt = 0;
  const http = fakeHttp(() => {
    attempt += 1;
    if (attempt === 1) throw Object.assign(new Error('timeout'), { code: 'ECONNABORTED' });
    return EXPIRING_PAIR;
  });
  const first = await migration.runTokenMigrationPass(prisma, { env: enabled, http, now: () => NOW });
  assert.equal(first.retry_later, 1);
  assert.equal(decrypt(prisma.rows[0].access_token), 'shpat_permanent_s1');

  // Shopify returns the same pair for the original token within seven days.
  const second = await migration.runTokenMigrationPass(prisma, { env: enabled, http, now: () => NOW });
  assert.equal(second.migrated, 1);
  assert.equal(http.calls[1].body.subject_token, 'shpat_permanent_s1');
});

test('a database failure after a successful exchange is retried with the original token', async () => {
  const prisma = fakePrisma([store('s1', 'one.myshopify.com')]);
  const realUpdate = prisma.stores.updateMany;
  let failNext = true;
  prisma.stores.updateMany = async args => {
    if (failNext) { failNext = false; throw Object.assign(new Error('pool timeout'), { code: 'P2024' }); }
    return realUpdate(args);
  };
  const http = fakeHttp(() => EXPIRING_PAIR);

  const first = await migration.runTokenMigrationPass(prisma, { env: enabled, http, now: () => NOW });
  assert.equal(first.retry_later, 1);
  assert.equal(decrypt(prisma.rows[0].access_token), 'shpat_permanent_s1');

  const second = await migration.runTokenMigrationPass(prisma, { env: enabled, http, now: () => NOW });
  assert.equal(second.migrated, 1);
  assert.equal(http.calls[1].body.subject_token, 'shpat_permanent_s1');
});

test('a response without an expiring pair leaves the permanent token in place', async () => {
  const prisma = fakePrisma([store('s1', 'one.myshopify.com')]);
  const http = fakeHttp(() => ({ data: { access_token: 'shpat_still_permanent', scope: 'read_orders' } }));
  const result = await migration.runTokenMigrationPass(prisma, { env: enabled, http, now: () => NOW });
  assert.equal(result.retry_later, 1);
  assert.equal(decrypt(prisma.rows[0].access_token), 'shpat_permanent_s1');
});

test('an unreadable stored credential is skipped without calling Shopify', async () => {
  const prisma = fakePrisma([store('s1', 'one.myshopify.com', { access_token: 'not-an-encrypted-value' })]);
  const http = fakeHttp(() => { throw new Error('must not call Shopify'); });
  const result = await migration.runTokenMigrationPass(prisma, { env: enabled, http, now: () => NOW });
  assert.deepEqual(result.skipped, [{ store_id: 's1', reason: 'credential_unreadable' }]);
  assert.equal(http.calls.length, 0);
});

test('results carry store ids and outcomes only, never token material', async () => {
  const prisma = fakePrisma([store('s1', 'one.myshopify.com')]);
  const http = fakeHttp(() => EXPIRING_PAIR);
  const result = await migration.runTokenMigrationPass(prisma, { env: enabled, http, now: () => NOW });
  const serialized = JSON.stringify(result);
  for (const secret of ['shpat_', 'shprt_', 'mainsecret']) assert.equal(serialized.includes(secret), false, secret);
});
