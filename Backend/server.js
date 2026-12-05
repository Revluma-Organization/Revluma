const dotenv = require('dotenv');
dotenv.config();

// Sentry is initialised before every other module so that a failure during
// boot (Prisma connect, Redis, a bad require) is reported. It is inert when
// SENTRY_DSN is unset, so local runs and CI are unaffected.
const { initSentry, captureError } = require('./src/configs/sentry');
initSentry();

const logger = require('./src/utils/logger');
const { connectDB, disconnectDB } = require('./src/configs/database');
const { connectRedis, disconnectRedis } = require('./src/configs/redis');
const { startKeepAlive, stopKeepAlive } = require('./src/utils/keepAlive');
const { startScheduler, stopScheduler, releaseHeldSchedulerLocks } = require('./src/services/schedulerService');
const { startPilotAppRefresh, stopPilotAppRefresh } = require('./src/utils/shopifyApps');

const PORT = process.env.PORT || 8080;
let server = null;
let shuttingDown = false;

async function startServer() {
  await connectDB();
  await connectRedis();
  // Pilot Shopify apps stored in the database must be known before the first
  // OAuth callback or webhook arrives. Bounded and never throws.
  await startPilotAppRefresh();
  // Rate-limit stores are selected while the app is loaded, so initialize Redis
  // first to ensure production instances use the shared store when configured.
  const app = require('./src/app');
  server = await new Promise((resolve, reject) => {
    const listener = app.listen(PORT, () => resolve(listener));
    listener.once('error', reject);
  });
  startScheduler();
  startKeepAlive();
  startSessionHousekeeping();
  logger.info('server_started', {
    port: PORT,
    backend: process.env.BACKEND_URL || 'not_configured',
  });
  return server;
}

// Session hygiene every 6 hours: idle and expired sessions are closed, old
// refresh tokens, sessions, links and audit events are pruned. Idempotent, so
// several instances running it at once is harmless.
const SESSION_HOUSEKEEPING_INTERVAL_MS = 6 * 60 * 60 * 1000;
let sessionHousekeepingTimer = null;

function startSessionHousekeeping() {
  const run = async () => {
    try {
      const { _sessions: sessions } = require('./src/controller/authController');
      const result = await sessions.housekeeping();
      logger.info('session_housekeeping_completed', result);
    } catch (error) {
      logger.error('session_housekeeping_failed', { error_type: error?.code || error?.name || 'error' });
    }
  };
  const first = setTimeout(run, 5 * 60 * 1000);
  first.unref?.();
  sessionHousekeepingTimer = setInterval(run, SESSION_HOUSEKEEPING_INTERVAL_MS);
  sessionHousekeepingTimer.unref?.();
}

async function gracefulShutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('shutdown_signal_received', { signal });
  const forcedExit = setTimeout(() => {
    logger.error('shutdown_timeout_forced');
    process.exit(1);
  }, 10000);
  forcedExit.unref();
  stopScheduler();
  stopKeepAlive();
  stopPilotAppRefresh();
  if (sessionHousekeepingTimer) clearInterval(sessionHousekeepingTimer);
  // Hand back store-sync leases so the next instance resumes an interrupted
  // sync within minutes instead of the store reading "Synchronizing" for the
  // full lease TTL. Bounded: never delays shutdown by more than 3 s.
  try {
    const { releaseActiveSyncLeases } = require('./src/services/shopifySync');
    const released = await Promise.race([
      Promise.all([releaseActiveSyncLeases({ reason: signal }), releaseHeldSchedulerLocks({ reason: signal })])
        .then(([leases, locks]) => ({ leases, locks })),
      new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 3000).unref()),
    ]);
    logger.info('shutdown_coordination_released', released);
  } catch (error) {
    logger.warn('shutdown_sync_lease_release_failed', { error_type: error?.code || error?.name || 'error' });
  }
  try {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
      logger.info('server_closed');
    }
    await Promise.allSettled([disconnectRedis(), disconnectDB()]);
    clearTimeout(forcedExit);
    process.exit(exitCode);
  } catch (error) {
    logger.error('shutdown_failed', { error_type: error.code || error.name || 'shutdown_error' });
    process.exit(1);
  }
}

process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
process.on('uncaughtException', (error) => {
  logger.error('uncaught_exception', { error_type: error.code || error.name || 'uncaught_error' });
  captureError(error, { handler: 'uncaughtException' });
  void gracefulShutdown('uncaughtException', 1);
});
process.on('unhandledRejection', (error) => {
  logger.error('unhandled_rejection', { error_type: error?.code || error?.name || 'unhandled_rejection' });
  captureError(error, { handler: 'unhandledRejection' });
  void gracefulShutdown('unhandledRejection', 1);
});

if (require.main === module) {
  startServer().catch((error) => {
    logger.error('server_start_failed', { error_type: error.code || error.name || 'startup_error' });
    process.exit(1);
  });
}

module.exports = { gracefulShutdown, startServer };
