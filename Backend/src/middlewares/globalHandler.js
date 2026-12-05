const logger = require('../utils/logger');
const { isProductionLikeEnvironment } = require('../utils/cookieOptions');
const { captureError } = require('../configs/sentry');

module.exports = (err, req, res, next) => {
  // Render and Vercel count as production even when NODE_ENV is unset: a
  // missing variable must never turn on stack traces for the internet.
  const isProd = isProductionLikeEnvironment({
    NODE_ENV: process.env.NODE_ENV,
    RENDER: process.env.RENDER,
    VERCEL: process.env.VERCEL,
  });
  // Detail exposure is a local debugging switch only; it is ignored in production.
  const exposeErrorDetails = !isProd && process.env.EXPOSE_ERROR_DETAILS === 'true';

  // Send the real error to Sentry before it is flattened into a status code
  // below. The report carries the same request_id the client received, so an
  // incident in Sentry can be joined to the exact response that produced it.
  // Expected user mistakes (validation, auth) are not incidents, so only
  // genuine server faults are reported.
  if (!err.status || err.status >= 500) {
    captureError(err, {
      request_id: req.requestId,
      method: req.method,
      path: req.route?.path ? `${req.baseUrl}${req.route.path}` : req.path,
      user_id: req.user?.id,
    });
  }

  // Keep provider payloads, connection strings, and other exception details out
  // of production logs while retaining stable diagnostic context.
  logger.error('unhandled_error', {
    error_type: err.code || err.name || 'unhandled_error',
    method: req.method,
    path: req.route?.path ? `${req.baseUrl}${req.route.path}` : req.path,
    userId: req.user?.id || null,
    // Correlates this log line with the X-Request-ID the client received.
    request_id: req.requestId || null,
    ...(exposeErrorDetails ? { message: err.message, stack: err.stack } : {}),
  });

  // A disallowed browser origin is a client-side policy refusal, not a server
  // fault: answer 403 instead of reporting an "unexpected server error".
  if (err.code === 'CORS_ORIGIN_NOT_ALLOWED') {
    return res.status(403).json({
      success: false,
      error: 'This origin is not allowed to call the Revluma API.',
    });
  }

  // JWT Errors
  if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
    return res.status(401).json({
      success: false,
      error: 'Invalid or expired access token',
    });
  }

  // Prisma Unique Constraint
  if (err.code === 'P2002') {
    return res.status(409).json({
      success: false,
      error: 'A record with this value already exists',
    });
  }

  // Prisma Record Not Found
  if (err.code === 'P2025') {
    return res.status(404).json({
      success: false,
      error: 'Record not found',
    });
  }

  // Prisma Table Missing
  if (err.code === 'P2021') {
    return res.status(500).json({
      success: false,
      error: 'Database table does not exist',
    });
  }

  const statusCode = err.statusCode || 500;

  if (!isProd) {
    return res.status(statusCode).json({
      success: false,
      error: err.message,
      stack: err.stack,
    });
  }

  // Only deliberate client errors (4xx raised with a statusCode by our own
  // code) carry their message; anything else is a generic 500.
  const clientError = statusCode >= 400 && statusCode < 500;
  return res.status(clientError ? statusCode : 500).json({
    success: false,
    error: clientError ? err.message : 'An unexpected server error occurred',
    // Support reference only (a random correlation id, never a secret), so a
    // reported failure can be matched to the server log line above.
    ...(req.requestId ? { request_id: req.requestId } : {}),
  });
};
