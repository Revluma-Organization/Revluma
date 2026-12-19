'use strict';

// Render free hours: the keep-alive pings only the backend (Python runs on
// demand) and skips the backend's own ping during a short nightly nap ending
// at 05:30 UTC, when .github/workflows/backend-wake.yml wakes it.
// KEEPALIVE=off disables the ping entirely (a container-sleep knob prepared
// for the staged Cloudflare migration, deploy/cloudflare.md).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { napMinutesFor, isNapTime, shouldPingPython, keepAliveEnabled, _ping, NAP_END_UTC_MINUTE } = require('../keepAlive');

const RENDER = { RENDER: 'true' };
const at = (iso) => new Date(iso);

test('Python is not pinged when it runs on demand, and is pinged when kept always on', () => {
  assert.equal(shouldPingPython({ ...RENDER, PYTHON_SERVICE_URL: 'https://py.test' }), false);
  assert.equal(shouldPingPython({ ...RENDER, PYTHON_ALWAYS_ON: 'true', PYTHON_SERVICE_URL: 'https://py.test' }), true);
  assert.equal(shouldPingPython({ PYTHON_SERVICE_URL: 'https://py.test' }), true, 'off Render nothing changes');
  assert.equal(shouldPingPython({ RENDER: 'true' }), false, 'no URL, nothing to ping');
});

test('nap length: 150 minutes in December 2026, 90 minutes otherwise, overridable', () => {
  assert.equal(napMinutesFor(at('2026-12-15T04:00:00Z'), RENDER), 150);
  assert.equal(napMinutesFor(at('2027-01-15T04:00:00Z'), RENDER), 90);
  assert.equal(napMinutesFor(at('2027-12-15T04:00:00Z'), RENDER), 90, 'the longer nap is only for December 2026');
  assert.equal(napMinutesFor(at('2026-12-15T04:00:00Z'), { ...RENDER, KEEPALIVE_NAP_MINUTES: '60' }), 60);
  assert.equal(napMinutesFor(at('2026-12-15T04:00:00Z'), { ...RENDER, KEEPALIVE_NAP_MINUTES: '0' }), 0);
  assert.equal(napMinutesFor(at('2026-12-15T04:00:00Z'), { ...RENDER, KEEPALIVE_NAP_MINUTES: '9999' }), 360, 'capped at six hours');
  assert.equal(napMinutesFor(at('2026-12-15T04:00:00Z'), { ...RENDER, KEEPALIVE_NAP: 'off' }), 0);
  assert.equal(napMinutesFor(at('2026-12-15T04:00:00Z'), { ...RENDER, PYTHON_ALWAYS_ON: 'true' }), 0, 'no nap when Python is always on');
  assert.equal(napMinutesFor(at('2026-12-15T04:00:00Z'), {}), 0, 'no nap off Render');
});

test('December nap runs 03:00 to 05:30 UTC', () => {
  assert.equal(isNapTime(at('2026-12-10T02:59:00Z'), RENDER), false);
  assert.equal(isNapTime(at('2026-12-10T03:00:00Z'), RENDER), true);
  assert.equal(isNapTime(at('2026-12-10T05:29:00Z'), RENDER), true);
  assert.equal(isNapTime(at('2026-12-10T05:30:00Z'), RENDER), false);
  assert.equal(isNapTime(at('2026-12-10T14:00:00Z'), RENDER), false);
});

test('other months nap 04:00 to 05:30 UTC', () => {
  assert.equal(isNapTime(at('2027-01-10T03:59:00Z'), RENDER), false);
  assert.equal(isNapTime(at('2027-01-10T04:00:00Z'), RENDER), true);
  assert.equal(isNapTime(at('2027-01-10T05:30:00Z'), RENDER), false);
});

test('a nap longer than 05:30 worth of minutes wraps past midnight', () => {
  const env = { ...RENDER, KEEPALIVE_NAP_MINUTES: '360' };
  assert.equal(isNapTime(at('2027-01-10T23:29:00Z'), env), false);
  assert.equal(isNapTime(at('2027-01-10T23:30:00Z'), env), true);
  assert.equal(isNapTime(at('2027-01-11T02:00:00Z'), env), true);
  assert.equal(isNapTime(at('2027-01-11T05:30:00Z'), env), false);
});

test('the backend ping is skipped during the nap and sent otherwise', async () => {
  const previous = process.env.RENDER;
  process.env.RENDER = 'true';
  try {
    const urls = [];
    const http = { get: async (url) => { urls.push(url); return { status: 200 }; } };
    assert.equal(await _ping('https://backend.test', 'node-backend', { http, now: () => at('2026-12-10T04:00:00Z') }), 'napping');
    assert.deepEqual(urls, []);
    assert.equal(await _ping('https://backend.test', 'node-backend', { http, now: () => at('2026-12-10T12:00:00Z') }), true);
    assert.deepEqual(urls, ['https://backend.test/health']);
  } finally {
    if (previous === undefined) delete process.env.RENDER;
    else process.env.RENDER = previous;
  }
});

test('KEEPALIVE=off disables the ping so a container can sleep', () => {
  assert.equal(keepAliveEnabled({}), true, 'on by default');
  assert.equal(keepAliveEnabled({ KEEPALIVE: 'on' }), true);
  assert.equal(keepAliveEnabled({ KEEPALIVE: 'off' }), false);
  assert.equal(keepAliveEnabled({ KEEPALIVE_NAP: 'off' }), true, 'the nap switch is separate');
});

test('no nap is computed without an explicit Render/on-demand setting', () => {
  assert.equal(napMinutesFor(at('2026-12-15T04:00:00Z'), { KEEPALIVE_NAP: 'off' }), 0);
  assert.equal(napMinutesFor(at('2027-01-15T04:00:00Z'), { PYTHON_ON_DEMAND: 'true' }), 90,
    'on-demand Python outside Render still gets the default nap unless disabled');
  assert.equal(napMinutesFor(at('2026-12-15T04:00:00Z'), { PYTHON_ON_DEMAND: 'true' }), 150,
    'the longer December 2026 nap applies on Render and elsewhere alike');
});

test('the GitHub wake-up workflow fires just after the nap ends', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '../../../../.github/workflows/backend-wake.yml'), 'utf8');
  const crons = [...workflow.matchAll(/cron:\s*"(\d+) (\d+) \* \* \*"/g)].map((m) => Number(m[2]) * 60 + Number(m[1]));
  assert.ok(crons.length >= 1, 'workflow has a daily cron');
  for (const minute of crons) {
    assert.ok(minute >= NAP_END_UTC_MINUTE && minute <= NAP_END_UTC_MINUTE + 30,
      `cron at minute ${minute} should be within 30 minutes after the nap ends (${NAP_END_UTC_MINUTE})`);
  }
});
