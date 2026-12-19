// Render Free Tier keep-alive.
//
// Render Free gives 750 instance hours a month per workspace. Two services
// kept awake all month need about 1,488, so the old "ping both every 10
// minutes" ran the workspace out of hours mid-month and Render then suspends
// every free service. The policy now (see deploy/render-free-tier.md):
//
//   1. Backend: pinged every 10 minutes so it never sleeps, except for a short
//      nightly nap (below).
//   2. Python: not pinged when it runs on demand (the default on Render, see
//      services/pythonPresence.js). It wakes when Rev is used and Render puts
//      it back to sleep after 15 idle minutes. PYTHON_ALWAYS_ON=true restores
//      the old ping.
//   3. Nightly nap: the backend skips its own ping for NAP minutes ending at
//      05:30 UTC, so Render can put it to sleep. That leaves room in the 750
//      hours for Python. .github/workflows/backend-wake.yml wakes it at 05:30
//      UTC. Default 150 minutes in December 2026 (the month started with both
//      services awake 24/7), 90 minutes in other months.
//      KEEPALIVE_NAP_MINUTES=<n> overrides, KEEPALIVE_NAP=off disables.
//
// Prepared for the staged Cloudflare Containers migration
// (deploy/cloudflare.md, requires the paid Workers plan): there the ping
// doubles as what keeps the Node container — and its in-process scheduler —
// awake, so the same defaults carry over, with two knobs that only matter
// there:
//
//   - KEEPALIVE=off stops the ping entirely and lets the container sleep
//     after its idle timeout (cloudflare/worker.js).
//   - KEEPALIVE_NAP=off (set in wrangler.toml) disables the nightly nap;
//     without it the nap would still apply, because Python runs on demand.

const axios = require('axios');
require('dotenv').config();
const logger = require('./logger');
const pythonPresence = require('../services/pythonPresence');

const BACKEND_URL    = process.env.BACKEND_URL    || 'https://revluma-backend-lqve.onrender.com';
const PING_INTERVAL  = 10 * 60 * 1000; // 10 minutes
const RETRY_DELAY    = 60 * 1000;

// Keep in sync with the cron in .github/workflows/backend-wake.yml.
const NAP_END_UTC_MINUTE = 5 * 60 + 30; // 05:30 UTC (06:30 Lagos)
const MAX_NAP_MINUTES = 6 * 60;
const DECEMBER_2026_NAP_MINUTES = 150;
const DEFAULT_NAP_MINUTES = 90;

let intervalHandle = null;
const retryHandles = new Set();
let napLogged = false;

/** Minutes of nightly nap that apply on this date (0 = no nap). */
function napMinutesFor(date = new Date(), env = process.env) {
  if (env.KEEPALIVE_NAP === 'off') return 0;
  const raw = env.KEEPALIVE_NAP_MINUTES;
  if (raw !== undefined && String(raw).trim() !== '') {
    const minutes = Number(raw);
    if (Number.isFinite(minutes) && minutes >= 0) return Math.min(Math.round(minutes), MAX_NAP_MINUTES);
  }
  // The nap only exists to fit two free Render services in 750 hours. If
  // Python is kept always on (paid plan, or not on Render), there is no nap.
  if (!pythonPresence.isOnDemand(env)) return 0;
  if (date.getUTCFullYear() === 2026 && date.getUTCMonth() === 11) return DECEMBER_2026_NAP_MINUTES;
  return DEFAULT_NAP_MINUTES;
}

/** Whether the backend should skip its keep-alive ping at this moment. */
function isNapTime(date = new Date(), env = process.env) {
  const minutes = napMinutesFor(date, env);
  if (minutes <= 0) return false;
  const nowMinute = date.getUTCHours() * 60 + date.getUTCMinutes();
  const start = NAP_END_UTC_MINUTE - minutes;
  if (start >= 0) return nowMinute >= start && nowMinute < NAP_END_UTC_MINUTE;
  // A nap longer than 05:30 worth of minutes starts the previous evening.
  return nowMinute >= start + 24 * 60 || nowMinute < NAP_END_UTC_MINUTE;
}

/** Python is pinged only when it is meant to stay awake around the clock. */
function shouldPingPython(env = process.env) {
  return Boolean(env.PYTHON_SERVICE_URL) && !pythonPresence.isOnDemand(env);
}

const ping = async (url, name, { http = axios, now = () => new Date() } = {}) => {
  if (name === 'node-backend' && isNapTime(now())) return 'napping';
  try {
    const response = await http.get(`${url}/health`, { timeout: 8000 });
    logger.debug('keepalive_ok', { service: name, status: response.status });
    return true;
  } catch (error) {
    logger.warn('keepalive_failed', {
      service: name,
      error_type: error.code || error.name || 'request_error',
    });
    // Retry in 1 minute on failure
    const handle = setTimeout(() => {
      retryHandles.delete(handle);
      void ping(url, name);
    }, RETRY_DELAY);
    handle.unref?.();
    retryHandles.add(handle);
    return false;
  }
};

const pingAll = () => {
  if (isNapTime()) {
    if (!napLogged) {
      napLogged = true;
      logger.info('keepalive_nap_started', { nap_minutes: napMinutesFor(), wakes_at_utc: '05:30' });
    }
  } else {
    napLogged = false;
    void ping(BACKEND_URL, 'node-backend');
  }
  if (shouldPingPython()) {
    void ping(process.env.PYTHON_SERVICE_URL, 'python-intelligence');
  }
};

/** KEEPALIVE=off disables the ping entirely (containers may sleep instead). */
function keepAliveEnabled(env = process.env) {
  return env.KEEPALIVE !== 'off';
}

const startKeepAlive = () => {
  if (intervalHandle) return;
  if (!keepAliveEnabled()) {
    logger.info('keepalive_disabled', { reason: 'KEEPALIVE=off' });
    return;
  }
  logger.info('keepalive_started', {
    backend: BACKEND_URL,
    python: shouldPingPython() ? process.env.PYTHON_SERVICE_URL : (process.env.PYTHON_SERVICE_URL ? 'on demand (not pinged)' : 'not configured'),
    interval: '10m',
    nightly_nap_minutes: napMinutesFor(),
    nap_ends_utc: '05:30',
  });

  // Initial ping immediately
  pingAll();

  // Then every 10 minutes
  intervalHandle = setInterval(pingAll, PING_INTERVAL);
};

const stopKeepAlive = () => {
  if (intervalHandle) clearInterval(intervalHandle);
  intervalHandle = null;
  for (const handle of retryHandles) clearTimeout(handle);
  retryHandles.clear();
};

module.exports = {
  startKeepAlive,
  stopKeepAlive,
  keepAliveBackend: pingAll,
  keepAliveEnabled,
  napMinutesFor,
  isNapTime,
  shouldPingPython,
  _ping: ping,
  NAP_END_UTC_MINUTE,
};

if (require.main === module) {
  startKeepAlive();
}
