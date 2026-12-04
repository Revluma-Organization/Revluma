/**
 * Revluma Web Pixel collection.
 *
 * POST /api/v1/pixel/collect - consented storefront and checkout events from
 * the Revluma Web Pixel extension (Shopify strict sandbox).
 *
 * Mounted in app.js BEFORE the credentialed CORS allowlist: the pixel runs on
 * every merchant domain, sends no cookies and reads nothing back except a
 * status code, so any origin may post here without credentials.
 */

const express = require('express');
const { collect, MAX_BODY_BYTES } = require('../controller/pixelCollectController');
const { ingestLimiter } = require('../middlewares/rateLimiter');

const router = express.Router();

function pixelCors(req, res, next) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');
  res.setHeader('Vary', 'Origin');
  if (req.method === 'OPTIONS') return res.status(204).end();
  return next();
}

router.use(pixelCors);
router.post(
  '/collect',
  ingestLimiter,
  express.text({ type: ['text/plain', 'application/json'], limit: MAX_BODY_BYTES }),
  collect,
);

module.exports = router;
