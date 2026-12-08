'use strict';

process.env.JWT_SECRET ||= 'backend-test-jwt-secret-with-sufficient-length';

const test = require('node:test');
const assert = require('node:assert/strict');

function withMockedDatabase(fn) {
  const dbPath = require.resolve('../../configs/database');
  const prevDb = require.cache[dbPath];
  const eventPath = require.resolve('../../controller/eventController');
  const prevEvent = require.cache[eventPath];
  const svcPath = require.resolve('../pixelConnectionService');
  const prevSvc = require.cache[svcPath];

  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { prisma: {} } };
  delete require.cache[eventPath];
  delete require.cache[svcPath];

  const restore = () => {
    if (prevDb) require.cache[dbPath] = prevDb;
    else delete require.cache[dbPath];
    if (prevEvent) require.cache[eventPath] = prevEvent;
    else delete require.cache[eventPath];
    if (prevSvc) require.cache[svcPath] = prevSvc;
    else delete require.cache[svcPath];
  };

  return Promise.resolve().then(() => fn(require('../pixelConnectionService'))).finally(restore);
}

test('connectPixel falls back to webPixelCreate when stored web_pixel_id was wiped on Shopify uninstall', async () => {
  await withMockedDatabase(async (pixel) => {
    const row = { store_id: 'store-1', organization_id: 'org-1', web_pixel_id: 'gid://shopify/WebPixel/stale-1', status: 'active' };
    const prisma = {
      store_pixel_connections: {
        findUnique: async () => row,
        upsert: async ({ create, update }) => Object.assign(row, row.store_id ? update : create),
      },
    };
    const recorder = { recordSuccess: async () => {}, recordFailure: async () => {}, recordBlocked: async () => {} };
    const calls = [];
    const graphql = async (_store, query) => {
      calls.push(query);
      if (/webPixelUpdate/.test(query)) return { webPixelUpdate: { userErrors: [{ field: ['id'], message: 'Web pixel not found' }], webPixel: null } };
      if (/webPixel \{ id \} \}$/.test(query.trim()) && !/mutation/.test(query)) return { webPixel: null };
      if (/webPixelCreate/.test(query)) return { webPixelCreate: { userErrors: [], webPixel: { id: 'gid://shopify/WebPixel/new-2' } } };
      return {};
    };

    const result = await pixel.connectPixel(
      prisma,
      { id: 'store-1', organization_id: 'org-1', granted_scopes: 'write_pixels,read_customer_events' },
      { graphql, env: { PIXEL_COLLECT_BASE_URL: 'https://api.getrevluma.com' }, recorder },
    );

    assert.equal(result.status, 'connected');
    assert.equal(result.web_pixel_id, 'gid://shopify/WebPixel/new-2');
    assert.equal(row.web_pixel_id, 'gid://shopify/WebPixel/new-2');
    assert.equal(row.status, 'awaiting_events');
    assert.ok(calls.some((q) => /webPixelCreate/.test(q)));
  });
});

test('reconcilePixelState clears stale active web_pixel_id when Shopify confirms pixel no longer exists', async () => {
  await withMockedDatabase(async (pixel) => {
    const row = { store_id: 'store-2', organization_id: 'org-1', web_pixel_id: 'gid://shopify/WebPixel/old-9', status: 'active' };
    const prisma = {
      store_pixel_connections: {
        findUnique: async () => row,
        upsert: async ({ update }) => Object.assign(row, update),
      },
    };
    const graphql = async () => ({ webPixel: null });

    await pixel.reconcilePixelState(prisma, { id: 'store-2', organization_id: 'org-1', access_token: 'enc' }, { graphql });

    assert.equal(row.status, 'not_installed');
    assert.equal(row.web_pixel_id, null);
  });
});

test('disconnectPixel treats an already-deleted Shopify web pixel as removed', async () => {
  await withMockedDatabase(async (pixel) => {
    const row = { store_id: 'store-3', organization_id: 'org-1', web_pixel_id: 'gid://shopify/WebPixel/gone', status: 'active' };
    const prisma = {
      store_pixel_connections: {
        findUnique: async () => row,
        upsert: async ({ update }) => Object.assign(row, update),
      },
    };
    const graphql = async (_store, query) => {
      if (/webPixelDelete/.test(query)) return { webPixelDelete: { userErrors: [{ field: ['id'], message: 'Not found' }] } };
      return { webPixel: null };
    };

    const result = await pixel.disconnectPixel(prisma, { id: 'store-3', organization_id: 'org-1' }, { graphql });
    assert.equal(result.status, 'removed');
    assert.equal(row.status, 'removed');
    assert.equal(row.web_pixel_id, null);
  });
});
