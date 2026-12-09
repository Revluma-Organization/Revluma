/**
 * Python on demand (Render free-hours saver).
 *
 * Render Free gives 750 instance hours a month per workspace: enough for one
 * service running all month, not two. In on demand mode the Python
 * service is no longer kept awake around the clock (on by default on Render,
 * see isOnDemand):
 *
 *   - Nothing in the background wakes it. Scheduler jobs that call Python run
 *     only while someone is actually using it (a Rev message, a webhook, a
 *     dashboard action), and for BACKGROUND_WINDOW_MS afterwards. Their work is
 *     queued in Postgres, so a skipped tick is simply picked up later.
 *   - A request that needs Python while it sleeps first wakes it with one
 *     shared /health call that waits for Render's cold start (about a minute),
 *     so the merchant waits once instead of seeing an error.
 *   - Render puts it back to sleep after 15 minutes with no traffic.
 *
 * PYTHON_ALWAYS_ON=true restores the old behaviour (keepalive pings Python and
 * every job runs on its own schedule). Use it once paying merchants need Rev
 * to answer instantly at any hour.
 */

const { AsyncLocalStorage } = require('node:async_hooks');
const axios = require('axios');
const logger = require('../utils/logger');

const backgroundContext = new AsyncLocalStorage();

// Background jobs ride along for a few minutes after real use. Each of their
// calls keeps Render's 15-minute idle timer running, so keep this short.
const DEFAULT_BACKGROUND_WINDOW_MS = 5 * 60 * 1000;
// Render spins a free service down after 15 idle minutes; trust contact that
// is clearly younger than that and re-check anything older.
const DEFAULT_AWAKE_TRUST_MS = 12 * 60 * 1000;
const DEFAULT_WAKE_TIMEOUT_MS = 90 * 1000;

function numberSetting(name, fallback, min) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= min ? value : fallback;
}

/**
 * On by default on Render (Render sets RENDER=true on every service), off
 * elsewhere. PYTHON_ON_DEMAND=true|false overrides; PYTHON_ALWAYS_ON=true wins.
 */
function isOnDemand(env = process.env) {
  if (env.PYTHON_ALWAYS_ON === 'true') return false;
  if (env.PYTHON_ON_DEMAND === 'true') return true;
  if (env.PYTHON_ON_DEMAND === 'false') return false;
  return env.RENDER === 'true';
}

const state = {
  lastInteractiveAt: 0,
  lastContactAt: 0,
  wakePromise: null,
};

function now() {
  return Date.now();
}

/** Run fn as scheduled background work: it must never wake Python by itself. */
function runInBackground(jobName, fn) {
  return backgroundContext.run({ jobName }, fn);
}

function isBackgroundContext() {
  return Boolean(backgroundContext.getStore());
}

/** Someone is using Python right now (Rev, a webhook, a dashboard action). */
function markInteractiveUse(at = now()) {
  state.lastInteractiveAt = Math.max(state.lastInteractiveAt, at);
}

/** Python answered, so it is awake. */
function markContact(at = now()) {
  state.lastContactAt = Math.max(state.lastContactAt, at);
}

function isKnownAwake(at = now()) {
  const trust = numberSetting('PYTHON_AWAKE_TRUST_MS', DEFAULT_AWAKE_TRUST_MS, 1000);
  return state.lastContactAt > 0 && at - state.lastContactAt < trust;
}

/**
 * Whether scheduled jobs that call Python may run now. Always true unless on
 * demand mode is on; then only while Python is in use, so background work
 * neither wakes it nor keeps it awake on its own.
 */
function backgroundPythonAllowed(at = now()) {
  if (!isOnDemand()) return true;
  const window = numberSetting('PYTHON_BACKGROUND_WINDOW_MS', DEFAULT_BACKGROUND_WINDOW_MS, 0);
  return state.lastInteractiveAt > 0 && at - state.lastInteractiveAt < window;
}

/**
 * Make sure Python is up before an interactive request. Resolves true when it
 * answered (or on demand mode is off), false when it could not be reached.
 * Concurrent callers share one wake-up call.
 */
async function ensureAwake({ pythonUrl = process.env.PYTHON_SERVICE_URL, http = axios } = {}) {
  if (!isOnDemand() || !pythonUrl) return true;
  if (isKnownAwake()) return true;
  if (!state.wakePromise) {
    const timeout = numberSetting('PYTHON_WAKE_TIMEOUT_MS', DEFAULT_WAKE_TIMEOUT_MS, 1000);
    const startedAt = now();
    logger.info('python_wake_started', { timeout_ms: timeout });
    state.wakePromise = http
      .get(`${pythonUrl}/health`, { timeout, maxRedirects: 0, validateStatus: (status) => status < 500 })
      .then(() => {
        markContact();
        logger.info('python_wake_completed', { latency_ms: now() - startedAt });
        return true;
      })
      .catch((error) => {
        logger.warn('python_wake_failed', {
          latency_ms: now() - startedAt,
          error_type: error?.code || error?.name || 'request_error',
        });
        return false;
      })
      .finally(() => {
        state.wakePromise = null;
      });
  }
  return state.wakePromise;
}

/** Start waking Python without waiting, e.g. when the Rev panel opens. */
function prewarm() {
  if (!isOnDemand()) return;
  void ensureAwake().catch(() => {});
}

const pythonJobSkips = new Map();

/**
 * Wrap a scheduled job whose work is Python calls. While Python sleeps (on
 * demand mode, nobody using it) the tick is skipped quietly; otherwise the job
 * runs in background context so nothing inside it can wake Python either.
 */
function pythonJob(jobName, runPass) {
  return function runPythonJob() {
    if (!backgroundPythonAllowed()) {
      const count = (pythonJobSkips.get(jobName) || 0) + 1;
      pythonJobSkips.set(jobName, count);
      // One line per 60 skipped ticks is enough to show the gate working.
      if (count === 1 || count % 60 === 0) {
        logger.info('scheduler_python_job_waiting', { job: jobName, skipped_ticks: count });
      }
      return Promise.resolve({ skipped: 'python_asleep' });
    }
    pythonJobSkips.delete(jobName);
    return runInBackground(jobName, runPass);
  };
}

/** Wrap a job that always runs but whose Python calls must defer while it sleeps. */
function backgroundJob(jobName, runPass) {
  return function runBackgroundJob() {
    return runInBackground(jobName, runPass);
  };
}

function snapshot(at = now()) {
  return {
    mode: isOnDemand() ? 'on_demand' : 'always_on',
    known_awake: isKnownAwake(at),
    // A wake-up call is in flight right now (someone is waiting on it).
    waking: Boolean(state.wakePromise),
    background_jobs_allowed: backgroundPythonAllowed(at),
    last_contact_at: state.lastContactAt ? new Date(state.lastContactAt).toISOString() : null,
    last_interactive_at: state.lastInteractiveAt ? new Date(state.lastInteractiveAt).toISOString() : null,
  };
}

function _reset() {
  state.lastInteractiveAt = 0;
  state.lastContactAt = 0;
  state.wakePromise = null;
  pythonJobSkips.clear();
}

module.exports = {
  isOnDemand,
  runInBackground,
  isBackgroundContext,
  markInteractiveUse,
  markContact,
  isKnownAwake,
  backgroundPythonAllowed,
  ensureAwake,
  prewarm,
  pythonJob,
  backgroundJob,
  snapshot,
  _reset,
};
