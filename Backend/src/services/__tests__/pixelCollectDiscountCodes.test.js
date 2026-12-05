'use strict';

// Phase 5: the collect route keeps a refused discount code only when it is one
// of the store's own codes. The codes are read once per ten minutes per store,
// only for batches that carry a discount alert, and a read failure stores none.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const STORE = '44444444-4444-4444-8444-444444444444';
const controllerDir = path.join(__dirname, '..', '..', 'controller');
function stubModule(file, exports) {
  const resolved = require.resolve(path.join(controllerDir, file));
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports, children: [], paths: [] };
}
stubModule('../configs/database', { prisma: {} });
stubModule('../utils/logger', { error: () => {}, warn: () => {}, info: () => {} });
stubModule('./eventController', { resolveStoreId: (key) => (key === 'good-key' ? STORE : null) });

const { makeCollect, storeDiscountCodes, _discountCodeCache } = require('../../controller/pixelCollectController');

const NOW = new Date('2026-12-10T12:00:00.000Z');
const nodes = [{ payload: { discount: { status: 'EXPIRED', codes: { nodes: [{ code: 'Summer10' }] } } } }];

function fakeDb({ fail = false } = {}) {
  const calls = { codeReads: 0, inserted: [] };
  return {
    calls,
    stores: { findUnique: async () => ({ id: STORE, status: 'active' }) },
    commerce_resource_records: { findMany: async ({ where }) => {
      calls.codeReads += 1;
      assert.deepEqual(where, { store_id: STORE, resource_id: 'discount-nodes', active: true });
      if (fail) throw new Error('db down');
      return nodes;
    } },
    events: { createMany: async ({ data }) => { calls.inserted.push(...data); return { count: data.length }; } },
    store_pixel_connections: { updateMany: async () => ({ count: 1 }) },
  };
}

const response = () => {
  const res = { statusCode: 0, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
};
const alert = (id, code, type = 'DISCOUNT_ERROR') => ({ name: 'alert_displayed', id, ts: '2026-12-10T11:59:00.000Z', clientId: 'client-0001', sid: 'session-0001',
  data: { type, message: 'Enter a valid discount code', code, checkout: { token: 'tok' } }, ctx: { url: 'https://shop.example-demo.com/checkouts/cn/abc', ua: 'Mozilla/5.0' } });

test('storeDiscountCodes: cached for ten minutes per store; a failure returns null and is not cached', async () => {
  _discountCodeCache.clear();
  const db = fakeDb();
  const first = await storeDiscountCodes(db, STORE, NOW);
  assert.equal(first.get('SUMMER10'), 'Summer10');
  await storeDiscountCodes(db, STORE, new Date(NOW.getTime() + 9 * 60000));
  assert.equal(db.calls.codeReads, 1, 'served from the cache');
  await storeDiscountCodes(db, STORE, new Date(NOW.getTime() + 11 * 60000));
  assert.equal(db.calls.codeReads, 2, 're-read after ten minutes');

  _discountCodeCache.clear();
  const broken = fakeDb({ fail: true });
  assert.equal(await storeDiscountCodes(broken, STORE, NOW), null);
  assert.equal(_discountCodeCache.size, 0);
  assert.equal(await storeDiscountCodes({}, STORE, NOW), null, 'no model: nothing kept');
});

test('collect: store codes kept, other typed values never stored, codes read only for discount alerts', async () => {
  _discountCodeCache.clear();
  const db = fakeDb();
  const collect = makeCollect({ db, now: () => NOW });
  const res = response();
  await collect({ body: JSON.stringify({ k: 'good-key', events: [alert('evt-000001', 'summer10'), alert('evt-000002', 'GIFT-9876-5432-1098')] }) }, res);
  assert.equal(res.statusCode, 202);
  assert.equal(res.body.inserted, 2);
  assert.equal(db.calls.inserted[0].payload.discount_code, 'Summer10');
  assert.equal(db.calls.inserted[1].payload.discount_code_known, false);
  assert.ok(!JSON.stringify(db.calls.inserted).includes('9876'));

  const other = fakeDb();
  await makeCollect({ db: other, now: () => NOW })({ body: { k: 'good-key', events: [alert('evt-000003', 'x', 'DELIVERY_ERROR')] } }, response());
  assert.equal(other.calls.codeReads, 0, 'no discount alert: codes are not read');

  _discountCodeCache.clear();
  const broken = fakeDb({ fail: true });
  const brokenRes = response();
  await makeCollect({ db: broken, now: () => NOW })({ body: { k: 'good-key', events: [alert('evt-000004', 'summer10')] } }, brokenRes);
  assert.equal(brokenRes.statusCode, 202, 'the event is still stored');
  assert.equal(broken.calls.inserted[0].payload.discount_code, undefined, 'without the store codes no code is kept');
});
