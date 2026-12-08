const express = require('express');
const router = express.Router();
const storeController = require('../controller/storeController');
const { authenticateToken } = require('../middlewares/authMiddleware');
const { requireActiveSubscription } = require('../middlewares/requireActiveSubscription');

router.get('/', authenticateToken, storeController.getStores);
router.get('/integration-states', authenticateToken, storeController.getIntegrationStates);
router.get('/journey', authenticateToken, storeController.getMerchantJourney);
router.get('/shopify/diagnostics', authenticateToken, storeController.getShopifyDiagnostics);
router.get('/:storeId/integration-state', authenticateToken, storeController.getIntegrationState);
// Task 215 — authoritative sync-progress contract (rev-sync-progress-v1) and
// the idempotent, tenant-scoped manual sync-retry.
router.get('/:storeId/sync-progress', authenticateToken, storeController.getSyncProgress);
router.post('/:storeId/sync-retry', authenticateToken, requireActiveSubscription(), storeController.requestSyncRetry);
// Live connection check: Shopify answers (or the check reports why not) within
// 15 s. A safe read (also available in the read-only support view).
router.get('/:storeId/connection-check', authenticateToken, storeController.checkConnection);
// Task 218 — canonical business health (rev-business-health-v1) and the
// operational activity feed (rev-operational-activity-v1).
router.get('/:storeId/business-health', authenticateToken, storeController.getBusinessHealth);
router.get('/:storeId/business-activity', authenticateToken, storeController.getOperationalActivity);

module.exports = router;
