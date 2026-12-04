'use strict';
// Sync throughput + liveness: bounded parallel writes and per-page progress
// heartbeats (4 Dec: a 1,121-product catalogue took ~40 min with strictly
// serial writes and no progress, so a slow run looked identical to a dead one).
const test = require('node:test');
const assert = require('node:assert/strict');

const DB_PATH = require.resolve('../configs/database');
require.cache[DB_PATH] = { id: DB_PATH, filename: DB_PATH, loaded: true, exports: { prisma: {} } };
const LOGGER_PATH = require.resolve('../utils/logger');
require.cache[LOGGER_PATH] = { id: LOGGER_PATH, filename: LOGGER_PATH, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };

const { forEachLimited } = require('../services/productSync');
const { recordProgress } = require('../services/syncDomainState');

test('forEachLimited runs every item, never more than the limit at once', async () => {
  let inFlight = 0; let peak = 0; const seen = [];
  await forEachLimited([...Array(23).keys()], 4, async (n) => {
    inFlight += 1; peak = Math.max(peak, inFlight);
    await new Promise(r => setTimeout(r, 2));
    seen.push(n); inFlight -= 1;
  });
  assert.equal(seen.length, 23);
  assert.deepEqual([...seen].sort((a, b) => a - b), [...Array(23).keys()]);
  assert.ok(peak <= 4 && peak > 1, `peak concurrency ${peak}`);
});

test('forEachLimited surfaces the first failure and stops taking new work', async () => {
  const started = [];
  await assert.rejects(forEachLimited([...Array(50).keys()], 3, async (n) => {
    started.push(n);
    if (n === 5) throw Object.assign(new Error('write failed'), { code: 'P2034' });
    await new Promise(r => setTimeout(r, 1));
  }), { code: 'P2034' });
  assert.ok(started.length < 50, 'remaining items are not started after a failure');
});

test('forEachLimited handles an empty list', async () => {
  await forEachLimited([], 4, async () => { throw new Error('never'); });
});

test('recordProgress only touches a row that is still running and never throws', async () => {
  const calls = [];
  const db = { store_sync_domain_states: { updateMany: async (args) => { calls.push(args); return { count: 1 }; } } };
  assert.equal(await recordProgress('s1', 'products', { discovered: 250, pagesCompleted: 5 }, db), true);
  assert.deepEqual(calls[0].where, { store_id: 's1', domain: 'products', status: 'running' });
  assert.equal(calls[0].data.records_discovered, 250);
  assert.equal(calls[0].data.pages_completed, 5);
  assert.ok(calls[0].data.updated_at instanceof Date);
  const broken = { store_sync_domain_states: { updateMany: async () => { throw new Error('db down'); } } };
  assert.equal(await recordProgress('s1', 'customers', { discovered: 1 }, broken), false);
  const moved = { store_sync_domain_states: { updateMany: async () => ({ count: 0 }) } };
  assert.equal(await recordProgress('s1', 'customers', {}, moved), false);
});
