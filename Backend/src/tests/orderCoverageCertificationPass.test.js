'use strict';

// Order-history certification runs on its own cadence and records every
// outcome, so an interrupted full sync can no longer leave a store labelled
// "limited history" for hours with no visible reason.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const DB_PATH = require.resolve('../configs/database');
require.cache[DB_PATH] = { id: DB_PATH, filename: DB_PATH, loaded: true, exports: { prisma: {} } };
const { runCoverageCertificationPass, certifyAndRecord, COVERAGE_RECERTIFY_MS } = require('../services/intelligenceShopifyCoverageProducer');

const NOW = new Date('2026-12-04T08:00:00Z');
function db({ stores, orders = {}, coverage = {} }) {
  const jobs = [];
  return {
    jobs,
    stores: { findMany: async ({ where }) => {
      assert.equal(where.platform, 'shopify');
      assert.deepEqual(where.access_token, { not: null });
      return stores;
    } },
    store_sync_domain_states: { findFirst: async ({ where }) => orders[where.store_id] || null },
    intelligence_order_coverage: { findFirst: async ({ where }) => coverage[where.store_id] || null },
    automation_job_state: { upsert: async (args) => { jobs.push(args); return {}; } },
  };
}

test('certifies stores with retrieved orders and no recent certificate; skips the rest', async () => {
  const fake = db({
    stores: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }],
    orders: { a: { last_succeeded_at: new Date('2026-12-04T02:32:00Z') }, b: { last_succeeded_at: new Date() }, c: { last_succeeded_at: null }, d: { last_succeeded_at: new Date() } },
    coverage: { b: { certified_at: new Date(NOW.getTime() - 60_000) }, d: { certified_at: new Date(NOW.getTime() - COVERAGE_RECERTIFY_MS - 1) } },
  });
  const certified = [];
  const summary = await runCoverageCertificationPass(fake, { now: NOW, certify: async (_db, store) => {
    certified.push(store.id);
    return store.id === 'a' ? { certified: true } : { certified: false, reason: 'ORDER_COVERAGE_ORDER_SET_MISMATCH' };
  } });
  assert.deepEqual(certified, ['a', 'd'], 'recently certified (b) and never-retrieved (c) stores are skipped');
  assert.deepEqual(summary, { considered: 4, certified: 1, failed: 1, skipped: 2, reasons: { ORDER_COVERAGE_ORDER_SET_MISMATCH: 1 } });
});

test('every certification outcome is recorded with its reason', async () => {
  const fake = db({ stores: [] });
  // A store without credentials fails closed inside the verifier.
  const result = await certifyAndRecord(fake, { id: 'store-x', platform: 'shopify', access_token: null, organization_id: 'org' });
  assert.deepEqual(result, { certified: false, reason: 'ORDER_COVERAGE_STORE_UNAUTHORIZED' });
  assert.equal(fake.jobs.length, 1);
  assert.equal(fake.jobs[0].where.job_name, 'order-coverage:store-x');
  assert.equal(fake.jobs[0].create.status, 'failed');
  assert.equal(fake.jobs[0].create.last_error, 'ORDER_COVERAGE_STORE_UNAUTHORIZED');
  assert.deepEqual(fake.jobs[0].create.last_result, { certified: false, reason: 'ORDER_COVERAGE_STORE_UNAUTHORIZED' });
  void path;
});
