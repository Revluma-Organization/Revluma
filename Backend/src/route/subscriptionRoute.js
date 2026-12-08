/**
 * Revluma Subscription Routes — Shopify App Store Billing
 *
 * All paid plans run through Shopify App Billing (Hybrid Managed Pricing +
 * GraphQL appSubscriptionCreate). Billing webhook notifications arrive on the
 * HMAC-verified `/api/v1/webhooks/shopify/app_subscriptions/update` endpoint.
 */

const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');

const subscriptionController = require('../controller/subscriptionController');
const { authenticateToken } = require('../middlewares/authMiddleware');

const checkoutLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: { success: false, error: 'Too many billing requests. Please wait a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
});

const verifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { success: false, error: 'Too many verification attempts. Please wait a few minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
});

router.get('/plans', authenticateToken, subscriptionController.getPlans);
router.post('/initialize', authenticateToken, checkoutLimiter, subscriptionController.initialize);
router.get('/verify/:reference', authenticateToken, verifyLimiter, subscriptionController.verify);
router.post('/sync', authenticateToken, verifyLimiter, subscriptionController.syncBilling);
router.get('/current', authenticateToken, subscriptionController.getCurrent);
router.post('/start-trial', authenticateToken, subscriptionController.startTrial);
router.post('/cancel', authenticateToken, subscriptionController.cancel);
router.post('/plan-change', authenticateToken, checkoutLimiter, subscriptionController.planChange);

module.exports = router;
