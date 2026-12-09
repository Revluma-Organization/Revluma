'use strict';

// Rev cold start on Render's free plan: the workspace must be able to say
// "waking" before the merchant has typed anything, and it must be true.
//
// The readiness endpoint is the only new surface. Its two rules:
//   1. It never probes Python. A page load that pinged /health would keep a
//      free-plan service awake around the clock, which is the exact cost the
//      on-demand mode exists to avoid.
//   2. It reports honestly: ready / waking / sleeping / always_on, from state
//      this process already has.

process.env.PYTHON_SERVICE_URL = 'http://python.test';
process.env.ML_INTERNAL_KEY = 'test-internal-key';
delete process.env.RENDER;
delete process.env.PYTHON_ALWAYS_ON;

const test = require('node:test');
const assert = require('node:assert/strict');

// The controller pulls in Prisma at module load; this suite owns only the
// readiness branch, so stand in for the client the same way the dashboard
// suites do.
const prismaPath = require.resolve('../../configs/database');
require.cache[prismaPath] = {
  id: prismaPath,
  filename: prismaPath,
  loaded: true,
  exports: { prisma: {}, pool: null },
};

const presence = require('../../services/pythonPresence');
const controller = require('../revController');

const ORIGINAL_ENV = { ...process.env };

function withEnv(values, fn) {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const restore = () => {
    for (const key of Object.keys(values)) {
      if (ORIGINAL_ENV[key] === undefined) delete process.env[key];
      else process.env[key] = ORIGINAL_ENV[key];
    }
  };
  const result = fn();
  if (result && typeof result.then === 'function') return result.finally(restore);
  restore();
  return result;
}

/** Minimal Express response double that records status, headers and JSON body. */
function responseDouble() {
  const res = {
    statusCode: null,
    headers: {},
    body: null,
    set(key, value) { this.headers[key] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
  return res;
}

const request = { user: { id: 'user-1', tenantId: 'tenant-1' } };

test.beforeEach(() => {
  presence._reset();
  delete process.env.PYTHON_ON_DEMAND;
  delete process.env.RENDER;
});

test.after(() => {
  process.env = { ...ORIGINAL_ENV };
  presence._reset();
});

test('always-on deployments report no cold start to wait for', () => withEnv(
  { PYTHON_ON_DEMAND: 'false', RENDER: undefined },
  async () => {
    const res = responseDouble();
    await controller.getReadiness(request, res, (error) => { throw error; });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.state, 'always_on');
    assert.equal(res.body.data.on_demand, false);
    assert.equal(res.body.data.known_awake, false);
    assert.equal(res.headers['Cache-Control'], 'private, no-store');
  },
));

test('on-demand with Python asleep reports sleeping and asks for a wake, without probing /health on the way', () => withEnv(
  { PYTHON_ON_DEMAND: 'true' },
  async () => {
    // The wake it starts is a real call to Python (that is the whole point).
    // What must never happen is a second, unconditional health probe on the
    // request path: that is the difference between waking once and polling a
    // free-plan service awake around the clock.
    const axios = require('axios');
    const originalGet = axios.get;
    const calls = [];
    axios.get = (url, options) => {
      calls.push({ url, timeout: options?.timeout });
      return Promise.reject(Object.assign(new Error('offline'), { code: 'ENOTFOUND' }));
    };

    try {
      const res = responseDouble();
      await controller.getReadiness(request, res, (error) => { throw error; });
      assert.equal(res.body.data.state, 'sleeping');
      assert.equal(res.body.data.on_demand, true);
      assert.equal(presence.snapshot().waking, true, 'prewarm should be in flight');
      // Exactly one call: the shared wake-up, with Render's cold-start timeout.
      assert.equal(calls.length, 1, 'one wake, not a probe loop');
      assert.match(calls[0].url, /\/health$/);
      assert.ok(calls[0].timeout >= 60_000, 'the wake waits for a real cold start');
      presence._reset();
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      axios.get = originalGet;
    }
  },
));

test('a warm service is not woken again by opening Rev', () => withEnv(
  { PYTHON_ON_DEMAND: 'true' },
  async () => {
    const axios = require('axios');
    const originalGet = axios.get;
    let calls = 0;
    axios.get = () => { calls += 1; return Promise.resolve({ status: 200, data: {} }); };
    try {
      presence.markInteractiveUse();
      presence.markContact();
      const res = responseDouble();
      await controller.getReadiness(request, res, (error) => { throw error; });
      assert.equal(res.body.data.state, 'ready');
      assert.equal(calls, 0, 'reloading a warm workspace must not extend Render hours');
    } finally {
      axios.get = originalGet;
    }
  },
));

test('a service that answered recently reports ready without waking it again', () => withEnv(
  { PYTHON_ON_DEMAND: 'true' },
  async () => {
    // An interactive use just happened and Python answered.
    presence.markInteractiveUse();
    presence.markContact();

    const res = responseDouble();
    await controller.getReadiness(request, res, (error) => { throw error; });
    assert.equal(res.body.data.state, 'ready');
    assert.equal(res.body.data.known_awake, true);
    assert.equal(presence.snapshot().waking, false, 'a warm service is not woken again');
  },
));

test('a wake already in flight reports waking, so the banner matches what is happening', () => withEnv(
  { PYTHON_ON_DEMAND: 'true' },
  async () => {
    // Simulate the shared wake-up call another request started: never resolves
    // during this test, so `waking` stays true.
    const pending = new Promise(() => {});
    const axios = require('axios');
    const originalGet = axios.get;
    axios.get = () => pending;
    try {
      void presence.ensureAwake();
      await Promise.resolve();

      const res = responseDouble();
      await controller.getReadiness(request, res, (error) => { throw error; });
      assert.equal(res.body.data.state, 'waking');
      assert.equal(presence.snapshot().waking, true);
      presence._reset();
    } finally {
      axios.get = originalGet;
    }
  },
));

test('readiness never fails the workspace when the state lookup throws', () => withEnv(
  { PYTHON_ON_DEMAND: 'true' },
  async () => {
    const res = responseDouble();
    let forwarded = null;
    const original = presence.snapshot;
    presence.snapshot = () => { throw new Error('boom'); };
    try {
      await controller.getReadiness(request, res, (error) => { forwarded = error; });
    } finally {
      presence.snapshot = original;
    }
    // A broken presence lookup is a server fault, not a silent "ready".
    assert.ok(forwarded instanceof Error);
    assert.equal(res.body, null);
  },
));
