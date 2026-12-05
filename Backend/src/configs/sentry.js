/**
 * Sentry initialisation for the API.
 *
 * Deliberately inert until SENTRY_DSN is set. That matters more than it looks:
 * this module is required at the very top of the process, before Express, the
 * logger or Prisma exist. If it threw on a missing DSN, every deploy without
 * the variable — every local run, every CI job — would fail to boot. Reporting
 * must never be a reason the product is down.
 *
 * `initSentry()` returns whether it actually started, so callers can say so
 * once at boot instead of guessing from logs.
 */

const Sentry = require('@sentry/node');

const SENTRY_DSN = String(process.env.SENTRY_DSN || '').trim();

// Render and Vercel count as production even when NODE_ENV is unset, matching
// `isProductionLikeEnvironment`. Getting this wrong in either direction is bad:
// too eager and local noise pollutes production, too shy and real crashes are
// stamped "development" and deprioritised.
function isProductionLike() {
  return Boolean(
    process.env.NODE_ENV === 'production' || process.env.RENDER || process.env.VERCEL,
  );
}

let started = false;

function initSentry() {
  if (started || !SENTRY_DSN) return false;

  Sentry.init({
    dsn: SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT || (isProductionLike() ? 'production' : 'development'),
    release: process.env.SENTRY_RELEASE || undefined,
    // Errors only by default. Performance tracing samples every request and
    // burns the free quota on a pre-revenue product; opt in if it is ever
    // needed rather than paying for it silently.
    tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE || 0),
    // Failed requests and crashes are what we act on; a 404 from a bot is not
    // an incident and would drown the signal.
    beforeSend(event) {
      const status = event.contexts?.response?.status_code;
      if (status === 404 || status === 401 || status === 403) return null;
      return event;
    },
    // No personal data leaves the server. Request bodies here routinely carry
    // customer emails, order payloads and Shopify tokens.
    // v11 replaced `sendDefaultPii` with per-category `dataCollection`.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpBodies: [],
      httpHeaders: { request: false, response: false },
    },
    beforeBreadcrumb(breadcrumb) {
      if (breadcrumb.category === 'http' && breadcrumb.data?.url) {
        try {
          const url = new URL(breadcrumb.data.url);
          // Query strings on this API include store domains and order ids.
          breadcrumb.data.url = `${url.origin}${url.pathname}`;
        } catch {
          /* not a parseable URL; leave it alone */
        }
      }
      return breadcrumb;
    },
  });

  started = true;
  return true;
}

/**
 * Attach the request id and the authenticated user id (never the email) so an
 * error can be joined to the `unhandled_error` log line that carries the same
 * request_id.
 */
function sentryRequestContext(req) {
  if (!started) return;
  Sentry.withScope((scope) => {
    if (req.requestId) scope.setTag('request_id', req.requestId);
    if (req.user?.id) scope.setUser({ id: String(req.user.id) });
    if (req.route?.path) {
      scope.setTag('route', `${req.baseUrl || ''}${req.route.path}`);
    }
  });
}

/** Report an error that was handled, without rethrowing it. */
function captureError(error, context = {}) {
  if (!started) return;
  Sentry.withScope((scope) => {
    for (const [key, value] of Object.entries(context)) {
      if (value !== undefined && value !== null) scope.setTag(key, String(value));
    }
    Sentry.captureException(error);
  });
}

module.exports = {
  initSentry,
  captureError,
  sentryRequestContext,
  Sentry,
  isSentryEnabled: () => started,
  SENTRY_DSN_PRESENT: Boolean(SENTRY_DSN),
};
