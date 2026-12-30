const express = require('express');
const compression = require('compression');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { allowedOriginsFor, isAllowedOrigin } = require('./utils/corsOrigins');
const { resolveTrustProxyHops } = require('./utils/clientIp');

const globalErrorHandler = require('./middlewares/globalHandler');
const { apiLimiter } = require('./middlewares/rateLimiter');

const authRoutes = require('./route/authRoute');
const adminRoutes = require('./route/adminRoute');
const waitlistRoutes = require('./route/waitlistRoute');
const shopifyRoutes = require('./route/shopifyRoute');
const dashboardRoutes = require('./route/dashboardRoute');
const storeRoutes = require('./route/storeRoute');
const notificationRoutes = require('./route/notificationRoute');
const eventRoutes = require("./route/eventRoute");
const sessionRoutes = require("./route/SessionRoute");
const settingsRoutes = require("./route/settingsRoute");
const payoutReportRoutes = require("./route/payoutReportRoute");
const workspaceRoutes = require("./route/workspaceRoute");
const subscriptionRoutes = require("./route/subscriptionRoute");
const billingRoutes = require("./route/billingRoute");
const onboardingRoutes = require("./route/onboardingRoute");
const revRoutes           = require("./route/revRoute");
const memoryRoutes        = require("./route/memoryRoute");
const internalRoutes      = require('./route/internalRoute');
const commerceWebhookRoute = require('./route/commerceWebhookRoute');
const messageWebhookRoute = require('./route/messageWebhookRoute');
const { missingAutomationEmailConfig } = require('./utils/mailer');
const commerceActionRoutes = require('./route/commerceActionRoute');
const merchantCapabilityRoutes = require('./route/merchantCapabilityRoute');
const activityRoutes = require('./route/activityRoute');
const pixelRoutes = require('./route/pixelRoute');
const publicScanRoutes = require('./route/publicScanRoute');
const funnelRoutes = require('./route/funnelRoute');
const { serverErrorRecorder } = require('./services/merchantActivity');
const { prisma } = require('./configs/database');
const { isRedisReady, isRedisConfigured } = require('./configs/redis');
const { BUSINESS_STATE_JOB } = require('./services/schedulerLocks');
const { checkPythonHealth } = require('./services/mlService');
const { snapshot: pythonPresenceSnapshot } = require('./services/pythonPresence');

// Build marker for deploy verification: the commit this Node process is
// actually running. Best effort — falls back to 'unknown' when the runtime
// image has no git metadata, so /ready never fails because of observability.
const NODE_BUILD = (() => {
  try {
    return require('child_process')
      .execSync('git rev-parse --short=12 HEAD', { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString().trim();
  } catch {
    // Render exposes the deployed commit as RENDER_GIT_COMMIT. The old
    // RENDER_GIT_COMMIT_SHA never existed, so a service without git metadata
    // reported 'unknown' -- and 'unknown' is indistinguishable from 'no deploy
    // has landed since the last one that worked'.
    return (process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || '').slice(0, 12) || 'unknown';
  }
})();



const app = express();
const cookieSecret = String(process.env.COOKIE_SECRET || '').trim();
if (!cookieSecret) {
  const error = new Error('COOKIE_SECRET is required to sign authentication and Shopify OAuth cookies.');
  error.code = 'COOKIE_SECRET_REQUIRED';
  throw error;
}

// ── Trust proxy (required for Render, Railway, Vercel, Cloudflare Tunnel)
// The number of trusted hops is configurable because deployment changes add or
// remove one: see utils/clientIp.js and deploy/oracle/README.md §10.
app.set('trust proxy', resolveTrustProxyHops());

// ── Security headers (helmet)
app.use(helmet({
  contentSecurityPolicy: false, // CSP is handled at CDN level
  crossOriginEmbedderPolicy: false,
}));

// ── Compression
// JSON is the bulk of what this API sends, and it compresses 3-5x. Render's
// free plan meters bandwidth at 5 GB per workspace per month and suspends the
// services when it runs out, so this is the cheapest possible saving.
//
// text/event-stream is excluded on purpose: Rev streams tokens over SSE
// (controller/revController.js), and a compressing middleware buffers writes,
// which would turn live typing into one dump at the end.
app.use(compression({
  threshold: 1024,
  filter: (req, res) => {
    const type = String(res.getHeader('Content-Type') || '');
    if (type.includes('event-stream')) return false;
    return compression.filter(req, res);
  },
}));

// ── Web Pixel collection & zero-login public storefront scanner: credential-free
// endpoints mounted before the credentialed allowlist.
app.use('/api/v1/pixel', pixelRoutes);
app.use('/api/v1/public', publicScanRoutes);

// ── CORS — explicit allowlist of origins Revluma controls (utils/corsOrigins).
// Any listed origin can read credentialed responses, so nothing claimable by a
// third party (foreign *.vercel.app aliases, localhost in production) belongs here.
const allowedOrigins = allowedOriginsFor(process.env);

app.use(cors({
  origin: function (origin, callback) {
    // Allow requests with no origin (Postman, mobile apps, curl, same-origin)
    if (!origin) return callback(null, true);
    if (isAllowedOrigin(origin, allowedOrigins)) {
      return callback(null, true);
    }
    const error = new Error('CORS: origin not allowed');
    error.code = 'CORS_ORIGIN_NOT_ALLOWED';
    error.statusCode = 403;
    return callback(error);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-ID', 'X-Correlation-ID', 'X-Admin-Key'],
  exposedHeaders: ['X-Request-ID', 'Retry-After'],
}));

// Correlate browser, Node and downstream Python diagnostics without logging
// credentials or merchant payloads. Client IDs are bounded and allowlisted;
// malformed values are replaced rather than reflected into logs or responses.
app.use((req, res, next) => {
  const candidate = String(req.get('x-request-id') || '');
  const requestId = /^[A-Za-z0-9._:-]{8,128}$/.test(candidate)
    ? candidate : require('crypto').randomUUID();
  req.requestId = requestId;
  res.setHeader('X-Request-ID', requestId);
  next();
});

// Provider signatures cover the exact bytes, so webhook bodies must be raw.
app.use('/api/v1/webhooks', express.raw({ type: 'application/json', limit: '2mb' }), commerceWebhookRoute);
app.use('/api/v1/message-webhooks', express.raw({ type: 'application/json', limit: '2mb' }), messageWebhookRoute);

// ── Body parsing
app.use(express.json({ limit: '1mb' })); // Prevent oversized JSON bodies
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(cookieParser(cookieSecret));

// ── Global API rate limiter
// Applied before routes. Pixel ingestion has its own stricter limiter.
app.use('/api/', apiLimiter);

// Every 5xx answered to a signed-in merchant is recorded for the team
// (services/merchantActivity). Never changes the response.
app.use('/api/', serverErrorRecorder);

// ── Routes
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/admin', adminRoutes);
app.use('/api/v1/waitlist', waitlistRoutes);
app.use('/api/v1/shopify', shopifyRoutes);
app.use('/api/v1/dashboard', dashboardRoutes);
app.use('/api/v1/stores', storeRoutes);
app.use('/api/v1/notifications', notificationRoutes);
app.use('/api/v1/events', eventRoutes);
app.use("/api/v1/auth/",sessionRoutes);
app.use("/api/v1/settings",settingsRoutes);
app.use("/api/v1/payout-reports", payoutReportRoutes);
app.use("/api/v1/workspace", workspaceRoutes);
app.use("/api/v1/subscriptions", subscriptionRoutes);
app.use("/api/v1/billing", billingRoutes);
app.use("/api/v1/onboarding", onboardingRoutes);
app.use("/api/v1/rev",           revRoutes);
app.use("/api/v1/memory",        memoryRoutes);
app.use('/api/v1/commerce/actions', commerceActionRoutes);
app.use('/api/v1/commerce', merchantCapabilityRoutes);
app.use('/api/v1/activity', activityRoutes);
app.use('/api/v1/funnel', funnelRoutes);
app.use('/internal', internalRoutes);


// ── Health check
app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    // Which build is serving. Without this, "is the fix live?" can only be
    // answered by guessing from deploy times — the question that made the
    // invisible-banner bug take a week to close. Same marker `/ready` reports,
    // so the two probes cannot disagree.
    release: NODE_BUILD,
  });
});

app.get('/ready', async (req, res) => {
  let databaseReady = false;
  try {
    await prisma.$queryRaw`SELECT 1`;
    databaseReady = true;
  } catch {
    databaseReady = false;
  }
  // wake:false: a readiness probe must not keep an on-demand Python awake.
  const python = await checkPythonHealth({ wake: false });
  const pythonOk = python.healthy || python.sleeping === true;

  // Scheduler heartbeat. A silently skipped job is indistinguishable from a
  // healthy idle one in application logs, so the last claim is surfaced here and
  // is also readable straight from automation_job_state. This is what makes
  // "did Business State actually run?" answerable without log access.
  let scheduler = { available: false };
  try {
    const jobState = await prisma.automation_job_state.findUnique({
      where: { job_name: BUSINESS_STATE_JOB },
    });

    scheduler = jobState
      ? {
          available: true,
          business_state: {
            status: jobState.status,
            last_started_at: jobState.last_started_at,
            last_completed_at: jobState.last_completed_at,
            last_error: jobState.last_error,
            last_result: jobState.last_result,
            age_seconds: jobState.last_completed_at
              ? Math.round((Date.now() - new Date(jobState.last_completed_at).getTime()) / 1000)
              : null,
          },
        }
      : { available: true, business_state: null };
  } catch {
    // Observability must never be the reason readiness fails.
    scheduler = { available: false, reason: 'query_failed' };
  }

  const automationEnabled = process.env.BETA_AUTOMATION_KILL_SWITCH === 'false';
  const requiredAutomationConfig = [
    'BACKEND_URL',
    'SHOPIFY_API_KEY',
    'SHOPIFY_API_SECRET',
    'SHOPIFY_REDIRECT_URI',
    'SHOPIFY_TOKEN_ENCRYPTION_KEY',
  ];
  // Email can come from Resend or SendGrid; ask only for what is still missing.
  const automationConfigMissing = requiredAutomationConfig.filter(
    (name) => !String(process.env[name] || '').trim()
  ).concat(missingAutomationEmailConfig());
  const redisConfigured = Boolean(process.env.REDIS_URL || process.env.REDIS_HOST);
  const automationReady = automationEnabled &&
    automationConfigMissing.length === 0 &&
    redisConfigured &&
    isRedisReady();
  const ready = databaseReady && pythonOk && (!automationEnabled || automationReady);
  return res.status(ready ? 200 : 503).json({
    status: ready ? 'ready' : 'not_ready',
    database_ready: databaseReady,
    python_ready: python.healthy,
    python_sleeping: python.sleeping === true,
    python_presence: pythonPresenceSnapshot(),
    python_model_status: python.modelStatus || null,
    python_models_missing: python.modelsMissing || [],
    python_version: python.version || null,
    python_build: python.build || null,
    node_build: NODE_BUILD,
    beta_automation_enabled: automationEnabled,
    beta_automation_ready: automationReady,
    beta_automation_config_missing: automationConfigMissing,
    redis_ready: isRedisReady(),
    redis_configured: isRedisConfigured(),
    scheduler,
  });
});

// ── Catch-all for unknown routes
app.use((req, res) => {
  res.status(404).json({ success: false, error: 'Route not found.' });
});

// ── Global error handler (always last)
app.use(globalErrorHandler);

module.exports = app;
