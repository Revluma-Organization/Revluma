'use strict';

// Python on demand (Render free hours): background work must never wake a
// sleeping Python service, while a person using Rev wakes it once and waits.

process.env.PYTHON_SERVICE_URL = 'http://python.test';
process.env.ML_INTERNAL_KEY = 'test-internal-key';
delete process.env.RENDER;
delete process.env.PYTHON_ON_DEMAND;
delete process.env.PYTHON_ALWAYS_ON;

const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const presence = require('../pythonPresence');
const mlService = require('../mlService');
const { pythonJob, backgroundJob } = presence;

function withEnv(values, fn) {
  const previous = {};
  for (const key of Object.keys(values)) {
    previous[key] = process.env[key];
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
  const restore = () => {
    for (const key of Object.keys(previous)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  };
  try {
    const result = fn();
    if (result && typeof result.then === 'function') return result.finally(restore);
    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}

function recordingAdapter(calls) {
  return async (config) => {
    calls.push({ method: config.method, url: config.url, timeout: config.timeout });
    if (config.url.endsWith('/health')) {
      return { status: 200, statusText: 'OK', headers: {}, config, data: { status: 'ok' } };
    }
    return { status: 200, statusText: 'OK', headers: {}, config, data: { success: true, data: { ok: true } } };
  };
}

async function withAdapter(fn) {
  const calls = [];
  const previous = axios.defaults.adapter;
  axios.defaults.adapter = recordingAdapter(calls);
  try {
    await fn(calls);
  } finally {
    axios.defaults.adapter = previous;
  }
  return calls;
}

test('on demand is the default on Render and can be overridden', () => {
  assert.equal(presence.isOnDemand({}), false, 'off outside Render (local dev, CI)');
  assert.equal(presence.isOnDemand({ RENDER: 'true' }), true, 'on by default on Render');
  assert.equal(presence.isOnDemand({ RENDER: 'true', PYTHON_ON_DEMAND: 'false' }), false);
  assert.equal(presence.isOnDemand({ PYTHON_ON_DEMAND: 'true' }), true);
  assert.equal(presence.isOnDemand({ RENDER: 'true', PYTHON_ALWAYS_ON: 'true' }), false, 'always on wins');
  assert.equal(presence.isOnDemand({ PYTHON_ON_DEMAND: 'true', PYTHON_ALWAYS_ON: 'true' }), false);
});

test('background jobs may call Python only shortly after real use', () => withEnv({ PYTHON_ON_DEMAND: 'true' }, () => {
  presence._reset();
  const t0 = 1_000_000;
  assert.equal(presence.backgroundPythonAllowed(t0), false, 'never used: asleep, do not wake');
  presence.markInteractiveUse(t0);
  assert.equal(presence.backgroundPythonAllowed(t0 + 60_000), true, 'one minute after use');
  assert.equal(presence.backgroundPythonAllowed(t0 + 5 * 60_000), false, 'window closed after five minutes');
  presence.markContact(t0 + 10 * 60_000);
  assert.equal(presence.backgroundPythonAllowed(t0 + 10 * 60_000), false, 'contact alone (background traffic) never reopens it');
}));

test('outside on demand mode every job runs as before', () => withEnv({ PYTHON_ON_DEMAND: 'false', RENDER: undefined }, () => {
  presence._reset();
  assert.equal(presence.backgroundPythonAllowed(), true);
}));

test('a scheduled background call does not reach a sleeping Python and is not a failure', () => withEnv({ PYTHON_ON_DEMAND: 'true' }, async () => {
  presence._reset();
  let result;
  const calls = await withAdapter(async () => {
    result = await presence.runInBackground('business-state', () => mlService.rebuildBusinessState({
      organizationId: '33333333-3333-4333-8333-333333333333',
      correlationId: '11111111-1111-4111-8111-111111111111',
    }));
  });
  assert.equal(calls.length, 0, 'no request at all, so Render keeps Python asleep');
  assert.equal(result.success, false);
  assert.equal(result.skipped, true);
  assert.equal(result.error.code, mlService.ML_ERRORS.SLEEPING);
}));

test('an interactive call wakes Python once, then talks to it', () => withEnv({ PYTHON_ON_DEMAND: 'true' }, async () => {
  presence._reset();
  const calls = await withAdapter(async () => {
    await Promise.all([
      mlService.getToolCatalog({ correlationId: '11111111-1111-4111-8111-111111111111' }),
      mlService.getToolCatalog({ correlationId: '22222222-2222-4222-8222-222222222222' }),
    ]);
  });
  const wakes = calls.filter((call) => call.url.endsWith('/health'));
  assert.equal(wakes.length, 1, 'concurrent requests share one wake-up call');
  assert.equal(calls.length, 3, 'one wake plus both real requests');
  assert.equal(presence.isKnownAwake(), true);
  assert.equal(presence.backgroundPythonAllowed(), true, 'background jobs may now ride along');

  // Python is known awake, so the next request does not wake it again.
  const again = await withAdapter(() => mlService.getToolCatalog({ correlationId: '11111111-1111-4111-8111-111111111111' }));
  assert.equal(again.filter((call) => call.url.endsWith('/health')).length, 0);
}));

test('the readiness probe does not wake an on-demand Python', () => withEnv({ PYTHON_ON_DEMAND: 'true' }, async () => {
  presence._reset();
  let health;
  const calls = await withAdapter(async () => {
    health = await mlService.checkPythonHealth({ wake: false });
  });
  assert.equal(calls.length, 0);
  assert.equal(health.sleeping, true);
  assert.equal(health.reason, 'asleep_on_demand');
}));

test('the scheduler skips Python jobs quietly while Python sleeps and runs them while in use', () => withEnv({ PYTHON_ON_DEMAND: 'true' }, async () => {
  presence._reset();
  let runs = 0;
  let sawBackground = null;
  const job = pythonJob('feature-queue', async () => {
    runs += 1;
    sawBackground = presence.isBackgroundContext();
  });

  const skipped = await job();
  assert.deepEqual(skipped, { skipped: 'python_asleep' });
  assert.equal(runs, 0);

  presence.markInteractiveUse();
  await job();
  assert.equal(runs, 1);
  assert.equal(sawBackground, true, 'runs in background context, so deeper calls cannot wake Python either');
}));

test('store sync always runs, in background context', () => withEnv({ PYTHON_ON_DEMAND: 'true' }, async () => {
  presence._reset();
  let sawBackground = null;
  await backgroundJob('store-sync', async () => {
    sawBackground = presence.isBackgroundContext();
  })();
  assert.equal(sawBackground, true);
}));

test('a failed wake-up resolves false instead of throwing', () => withEnv({ PYTHON_ON_DEMAND: 'true' }, async () => {
  presence._reset();
  const http = { get: async () => { const error = new Error('down'); error.code = 'ECONNREFUSED'; throw error; } };
  assert.equal(await presence.ensureAwake({ pythonUrl: 'http://python.test', http }), false);
  assert.equal(presence.isKnownAwake(), false);
}));

test('a Business State build gets its own longer timeout than interactive calls', () => withEnv({ PYTHON_ON_DEMAND: 'false', RENDER: undefined }, async () => {
  presence._reset();
  const calls = await withAdapter(async () => {
    await mlService.rebuildBusinessState({
      organizationId: '33333333-3333-4333-8333-333333333333',
      correlationId: '11111111-1111-4111-8111-111111111111',
    });
    await mlService.getToolCatalog({ correlationId: '22222222-2222-4222-8222-222222222222' });
  });
  const build = calls.find((call) => call.url.endsWith('/internal/business-state/rebuild'));
  assert.ok(build, 'the build request was sent');
  assert.equal(build.timeout, 180000, 'a large store took 40 s; 45 s left no headroom');
  assert.ok(build.timeout < 600000, 'never outlives the 600 s build lease');
  const interactive = calls.find((call) => call !== build);
  assert.ok(interactive.timeout < build.timeout, 'interactive calls keep their shorter budget');
}));
