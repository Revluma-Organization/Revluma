/**
 * Conversion funnel routes — organization scoped.
 *
 * GET  /api/v1/funnel/overview?store_id=      sessions funnel, baseline, pixel checkout steps
 * POST /api/v1/funnel/refresh                 re-read ShopifyQL sessions (6-hour guard)
 * GET  /api/v1/funnel/pixel?store_id=         Revluma Web Pixel state
 * POST /api/v1/funnel/pixel/connect           register the pixel (owner/admin)
 * POST /api/v1/funnel/pixel/disconnect        remove the pixel (owner/admin)
 * GET  /api/v1/funnel/findings/feedback?ids=  this user's answers for findings
 * POST /api/v1/funnel/findings/:id/feedback   "Was this right?" { verdict, note }
 */

const express = require('express');
const rateLimit = require('express-rate-limit');
const { authenticateToken } = require('../middlewares/authMiddleware');
const { attachOrgMembership, requireRole } = require('../middlewares/orgAuth');
const controller = require('../controller/funnelController');

const router = express.Router();

const writeLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again in a minute.' } },
});

router.use(authenticateToken, attachOrgMembership);
router.get('/overview', controller.getOverview);
router.post('/refresh', writeLimiter, requireRole('owner', 'admin'), controller.refreshFunnel);
router.get('/pixel', controller.getPixel);
router.post('/pixel/connect', writeLimiter, requireRole('owner', 'admin'), controller.connectPixel);
router.post('/pixel/disconnect', writeLimiter, requireRole('owner', 'admin'), controller.disconnectPixel);
router.get('/findings/feedback', controller.getFeedback);
router.post('/findings/:id/feedback', writeLimiter, controller.submitFeedback);

module.exports = router;
