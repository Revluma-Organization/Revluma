const express = require('express');
const router = express.Router();
const { body } = require('express-validator');

const adminKeyController = require('../controller/adminKeyController');
const adminShopifyDiagnosticsController = require('../controller/adminShopifyDiagnosticsController');
const adminScopeDeltaController = require('../controller/adminScopeDeltaController');
const adminSyncCoverageController = require('../controller/adminSyncCoverageController');
const adminUniversalCoverageController = require('../controller/adminUniversalCoverageController');
const adminSchemaDriftController = require('../controller/adminSchemaDriftController');
const adminReconciliationController = require('../controller/adminReconciliationController');
const adminShopifyPilotAppsController = require('../controller/adminShopifyPilotAppsController');
const adminMerchantsController = require('../controller/adminMerchantsController');
const adminDetectorAccuracyController = require('../controller/adminDetectorAccuracyController');
const adminLeakProgramController = require('../controller/adminLeakProgramController');
const { requireAdminKey, requireRootAdmin, requireAdminScope } = require('../middlewares/adminAuth');
const { adminLimiter } = require('../middlewares/rateLimiter');

// All admin routes require a valid admin key; failed checks are rate limited.
router.use(adminLimiter, requireAdminKey);

// Key management is root-only: a scoped key can never mint a broader key.
router.use('/keys', requireRootAdmin);
// Pilot app credentials are root-only too: they decide which app a store uses.
router.use('/shopify-pilot-apps', requireRootAdmin);
// Merchant visibility shows people's names and emails and can open a view of
// their dashboard, so it is root-only as well.
router.use('/merchants', requireRootAdmin);
router.use('/detector-accuracy', requireRootAdmin);
// The leak program's replay runs read every store's commerce data.
router.use('/leak-program', requireRootAdmin);
router.use('/support-sessions', requireRootAdmin);
// Everything else here is read-only diagnostics.
router.use('/shopify', requireAdminScope('read'));

// ─── Shopify pilot apps (custom distribution, one per live store) ───────────

router.get('/shopify-pilot-apps', adminShopifyPilotAppsController.listPilotApps);
router.put('/shopify-pilot-apps/:shop', adminShopifyPilotAppsController.upsertPilotApp);
router.delete('/shopify-pilot-apps/:shop', adminShopifyPilotAppsController.revokePilotApp);

// ─── Merchant visibility (is Revluma working for each live store?) ─────────

router.get('/detector-accuracy', adminDetectorAccuracyController.list);

// ─── Revenue-leak program: ground truth, replay and precision ledger ───────

router.get('/leak-program/probes', adminLeakProgramController.listProbes);
router.get('/leak-program/runs', adminLeakProgramController.listRuns);
router.get('/leak-program/runs/:runId', adminLeakProgramController.getRun);
router.post('/leak-program/replay', adminLeakProgramController.replay);
router.put('/detector-accuracy/:type', adminDetectorAccuracyController.setStatus);
router.get('/merchants', adminMerchantsController.listMerchants);
router.get('/merchants/:organizationId', adminMerchantsController.getMerchant);
router.get('/merchants/:organizationId/activity', adminMerchantsController.getMerchantActivity);
router.post('/support-sessions', adminMerchantsController.openSupportSession);
router.get('/support-sessions', adminMerchantsController.listSupportSessions);
router.delete('/support-sessions/:id', adminMerchantsController.revokeSupportSession);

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

// Read-only scope delta: why a capability is missing and who must fix it
// (admin-only, no customer data). ?declared=<scopes> names the app version's
// declared set; without it the cause is reported as unknown, never as the
// merchant's fault.
router.get('/shopify/stores/:storeId/scope-delta', adminScopeDeltaController.getShopifyStoreScopeDelta);

// Read-only per-domain sync coverage (admin-only, no customer data).
router.get('/shopify/stores/:storeId/sync-coverage', adminSyncCoverageController.getShopifyStoreSyncCoverage);

// Read-only UNIVERSAL coverage: registry x recorded scopes x ledger (admin-only).
router.get('/shopify/stores/:storeId/universal-coverage', adminUniversalCoverageController.getShopifyStoreUniversalCoverage);

// Read-only schema-vs-registry drift diagnostics (admin-only).
router.get('/shopify/stores/:storeId/schema-drift', adminSchemaDriftController.getShopifyStoreSchemaDrift);

// Read-only source-vs-database reconciliation diagnostics (admin-only).
router.get('/shopify/stores/:storeId/reconciliation', adminReconciliationController.getShopifyStoreReconciliation);

module.exports = router;
