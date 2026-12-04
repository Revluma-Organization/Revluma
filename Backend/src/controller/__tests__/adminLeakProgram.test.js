'use strict';

// Admin access to the leak program's ground truth, replay runs and precision
// ledger: input validation, error mapping, and that the routes are root-only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const STORE = '22222222-2222-4222-8222-222222222222';
const RUN = '44444444-4444-4444-8444-444444444444';

const calls = { findMany: [], findUnique: [], replay: [] };
const fakePrisma = {
  leak_replay_runs: {
    findMany: async (args) => { calls.findMany.push(args); return [{ id: RUN }]; },
    findUnique: async (args) => { calls.findUnique.push(args); return args.where.id === RUN ? { id: RUN, leak_precision_ledger: [] } : null; },
  },
};

function mockModule(relativePath, exports) {
  const id = require.resolve(relativePath);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}

mockModule('../../configs/database', { prisma: fakePrisma });
const harness = require('../../services/leakProgram/replayHarness');
mockModule('../../services/leakProgram/replayHarness', {
  ...harness,
  runReplay: async (db, args) => {
    calls.replay.push(args);
    if (args.storeId === '55555555-5555-4555-8555-555555555555') throw Object.assign(new Error('STORE_NOT_FOUND'), { code: 'STORE_NOT_FOUND', statusCode: 404 });
    return { run_id: RUN, summary: { detection_rate: 0.125 } };
  },
});
const controller = require('../adminLeakProgramController');

function response() {
  const res = { statusCode: null, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
}
async function call(handler, req) {
  const res = response();
  let forwarded = null;
  await handler({ query: {}, params: {}, body: {}, ...req }, res, (error) => { forwarded = error; });
  return { res, forwarded };
}

test('listProbes returns plain probe descriptions with the set version', async () => {
  const { res } = await call(controller.listProbes, {});
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.data.probe_set_version >= 1);
  assert.ok(res.body.data.probes.length >= 10);
  assert.deepEqual(JSON.parse(JSON.stringify(res.body.data.probes[0])), res.body.data.probes[0]);
});

test('listRuns validates the store filter and bounds the limit', async () => {
  assert.equal((await call(controller.listRuns, { query: { storeId: 'nope' } })).res.statusCode, 400);
  const { res } = await call(controller.listRuns, { query: { storeId: STORE, limit: '5000' } });
  assert.equal(res.statusCode, 200);
  const args = calls.findMany.at(-1);
  assert.deepEqual(args.where, { store_id: STORE });
  assert.equal(args.take, 100);
  assert.equal(args.select.probe_results, undefined, 'the list never ships probe results');
  await call(controller.listRuns, { query: {} });
  assert.deepEqual(calls.findMany.at(-1).where, {});
  assert.equal(calls.findMany.at(-1).take, 20);
});

test('getRun validates the id and returns 404 for an unknown run', async () => {
  assert.equal((await call(controller.getRun, { params: { runId: 'x' } })).res.statusCode, 400);
  assert.equal((await call(controller.getRun, { params: { runId: '66666666-6666-4666-8666-666666666666' } })).res.statusCode, 404);
  const { res } = await call(controller.getRun, { params: { runId: RUN } });
  assert.equal(res.statusCode, 200);
  assert.ok(calls.findUnique.at(-1).include.leak_precision_ledger);
});

test('replay validates input, defaults to a persisted evaluate run, and maps client errors', async () => {
  assert.equal((await call(controller.replay, { body: { storeId: 'x' } })).res.body.error.code, 'INVALID_STORE_ID');
  assert.equal((await call(controller.replay, { body: { storeId: STORE, mode: 'live' } })).res.body.error.code, 'INVALID_MODE');
  assert.equal((await call(controller.replay, { body: { storeId: STORE, asOf: 'never' } })).res.body.error.code, 'INVALID_AS_OF');
  assert.equal((await call(controller.replay, { body: { storeId: STORE, persist: 'yes' } })).res.body.error.code, 'INVALID_PERSIST');
  const ok = await call(controller.replay, { body: { storeId: STORE } });
  assert.equal(ok.res.statusCode, 200);
  const args = calls.replay.at(-1);
  assert.equal(args.mode, 'evaluate');
  assert.equal(args.trigger, 'manual');
  assert.equal(args.persist, true);
  await call(controller.replay, { body: { storeId: STORE, mode: 'recorded', asOf: '2026-12-01T00:00:00Z', persist: false } });
  assert.equal(calls.replay.at(-1).persist, false);
  assert.equal(calls.replay.at(-1).asOf.toISOString(), '2026-12-01T00:00:00.000Z');
  const missing = await call(controller.replay, { body: { storeId: '55555555-5555-4555-8555-555555555555' } });
  assert.equal(missing.res.statusCode, 404);
  assert.equal(missing.res.body.error.code, 'STORE_NOT_FOUND');
});

test('leak-program routes are root-admin only and mounted before the handlers', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../route/adminRoute.js'), 'utf8');
  const guard = source.indexOf("router.use('/leak-program', requireRootAdmin)");
  assert.ok(guard > 0, 'root-only guard present');
  for (const route of ["router.get('/leak-program/probes'", "router.get('/leak-program/runs'", "router.get('/leak-program/runs/:runId'", "router.post('/leak-program/replay'"]) {
    const at = source.indexOf(route);
    assert.ok(at > guard, `${route} is registered after the guard`);
  }
});
