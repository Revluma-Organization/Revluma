/**
 * Gate the endpoints that create new work, and nothing else.
 *
 * Read-only enforcement, not lockout: findings, KPIs, history, billing and the
 * dashboard stay available to an expired workspace. What stops is anything that
 * starts new work — running a Rev investigation, retrying a sync, connecting a
 * store, installing the app.
 *
 * Deliberately **not** applied to Shopify webhooks or the commerce ingestion
 * path. If ingestion stopped the moment a trial lapsed, a merchant who came
 * back after two months would find two months of orders missing, and the
 * product would be worthless on the day they paid. Collecting data is cheap and
 * makes returning trivial; that is the whole reason the gate is on writes.
 *
 * Failure behaviour is the interesting part. This middleware runs on the
 * request path of the endpoints a paying merchant depends on, so:
 *
 *   - An error resolving state (database blip, missing table) **allows** the
 *     request. A subscription lookup failing is not evidence the merchant has
 *     not paid, and charging money should never hinge on our own uptime.
 *   - A resolved expired state **blocks** it, with a body the dashboard can
 *     render as an upgrade prompt rather than a generic error.
 */

const { resolveSubscriptionState, isWritable, STATE } = require('../services/subscriptionState');
const logger = require('../utils/logger');

let prisma = null;
try {
  // Required lazily so this module can be unit-tested without a database.
  ({ prisma } = require('../configs/database'));
} catch {
  prisma = null;
}

const READ_ONLY_MESSAGE =
  'Your trial has ended. You can still see everything in your workspace, but starting new work needs an active plan.';

/**
 * @param {object} [options]
 * @param {boolean} [options.allowWhenUnresolved] defaults true; see above
 */
function requireActiveSubscription(options = {}) {
  const allowWhenUnresolved = options.allowWhenUnresolved !== false;

  return async function subscriptionGate(req, res, next) {
    const organizationId = req.user?.tenantId;

    // No tenant on the token is an authentication problem, not a billing one.
    // `authenticateToken` normally rejects those first; if one slips through,
    // let the downstream handler decide rather than answering with a paywall.
    if (!organizationId) return next();

    if (!prisma) {
      if (allowWhenUnresolved) return next();
      return res.status(503).json({ success: false, code: 'SUBSCRIPTION_UNVERIFIED', error: 'Unable to verify your plan right now.' });
    }

    let state;
    try {
      state = await resolveSubscriptionState(prisma, organizationId);
    } catch (error) {
      logger.error('subscription_gate_lookup_failed', {
        error_type: error?.code || error?.name || 'subscription_lookup_error',
        request_id: req.requestId,
      });
      if (allowWhenUnresolved) return next();
      return res.status(503).json({ success: false, code: 'SUBSCRIPTION_UNVERIFIED', error: 'Unable to verify your plan right now.' });
    }

    // Expose it so a handler can report plan context without a second query.
    req.subscription = state;

    if (isWritable(state.state)) return next();

    // Log the block so a pattern is visible in Render logs without Sentry.
    logger.info('subscription_gate_blocked', {
      request_id: req.requestId,
      state: state.state,
      route: req.route?.path ? `${req.baseUrl}${req.route.path}` : req.path,
      method: req.method,
    });

    return res.status(402).json({
      success: false,
      // A refund is its own code: the dashboard shows a different sentence for
      // "your money came back" than for "your trial ran out", and a client that
      // only knows the two old codes keeps working.
      code:
        state.state === STATE.CANCELLED ? 'SUBSCRIPTION_CANCELLED'
          : state.state === STATE.REFUNDED ? 'SUBSCRIPTION_REFUNDED'
            : 'SUBSCRIPTION_EXPIRED',
      error: READ_ONLY_MESSAGE,
      data: {
        state: state.state,
        // The dashboard renders a banner from this rather than parsing the error.
        read_only: true,
        days_remaining: state.days_remaining ?? 0,
        trial_ends_at: state.trial_ends_at || null,
        // Lets the banner say "update your card" rather than "choose a plan"
        // when a failed renewal, not a lapsed trial, is what stopped the work.
        reason: state.reason || null,
      },
    });
  };
}

module.exports = { requireActiveSubscription, READ_ONLY_MESSAGE };
