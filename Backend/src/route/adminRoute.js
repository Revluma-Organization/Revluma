const express = require('express');
const router = express.Router();
const { body } = require('express-validator');

const adminKeyController = require('../controller/adminKeyController');
const adminShopifyDiagnosticsController = require('../controller/adminShopifyDiagnosticsController');
const adminSyncCoverageController = require('../controller/adminSyncCoverageController');
const adminUniversalCoverageController = require('../controller/adminUniversalCoverageController');
const adminSchemaDriftController = require('../controller/adminSchemaDriftController');
const adminReconciliationController = require('../controller/adminReconciliationController');
const adminStoreLeakCheckController = require('../controller/adminStoreLeakCheckController');
const { requireAdminKey } = require('../middlewares/adminAuth');

// All admin routes require a valid admin key
router.use(requireAdminKey);

// ─── API Keys ────────────────────────────────────────────────────────────────

// Create a new admin API key
router.post(
  '/keys',
  [
    body('name')
      .notEmpty().withMessage('Key name is required')
      .isLength({ max: 100 }).withMessage('Key name must be 100 characters or less'),
    body('scopes')
      .optional()
      .isArray().withMessage('Scopes must be an array'),
    body('expires_in_days')
      .optional()
      .isInt({ min: 1, max: 365 }).withMessage('Expiry must be 1-365 days'),
  ],
  adminKeyController.createKey
);

// List all admin keys (no raw values returned)
router.get('/keys', adminKeyController.listKeys);

// Revoke an admin key
router.delete('/keys/:id', adminKeyController.revokeKey);


// Read-only live diagnostic of a Shopify installation (admin-only, no-store).
// Never returns tokens or customer data; see shopifyAccessDiagnostic notes.
router.get('/shopify/stores/:storeId/access', adminShopifyDiagnosticsController.getShopifyStoreAccess);

// Read-only per-domain sync coverage (admin-only, no customer data).
router.get('/shopify/stores/:storeId/sync-coverage', adminSyncCoverageController.getShopifyStoreSyncCoverage);

// Read-only UNIVERSAL coverage: registry x recorded scopes x ledger (admin-only).
router.get('/shopify/stores/:storeId/universal-coverage', adminUniversalCoverageController.getShopifyStoreUniversalCoverage);

// Read-only schema-vs-registry drift diagnostics (admin-only).
router.get('/shopify/stores/:storeId/schema-drift', adminSchemaDriftController.getShopifyStoreSchemaDrift);

// Read-only source-vs-database reconciliation diagnostics (admin-only).
router.get('/shopify/stores/:storeId/reconciliation', adminReconciliationController.getShopifyStoreReconciliation);

// Internal prospecting aid: reads a Shopify store's PUBLIC storefront data and
// drafts a value-first outreach message. Never touches our own merchants' data.
router.post('/store-leak-check', adminStoreLeakCheckController.checkStore);

module.exports = router;
