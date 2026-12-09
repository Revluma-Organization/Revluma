const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../middlewares/authMiddleware');
const { attachOrgMembership, requireRole } = require('../middlewares/orgAuth');
const dashboardController = require('../controller/dashboardController');

// GET /api/v1/dashboard/kpis
router.get('/kpis', authenticateToken, dashboardController.getKpis);

// GET /api/v1/dashboard/chart
router.get('/chart', authenticateToken, dashboardController.getChart);

// GET /api/v1/dashboard/activity
router.get('/activity', authenticateToken, dashboardController.getActivity);

router.get('/cart-recovery', authenticateToken, dashboardController.getCartRecovery);
router.get('/customers', authenticateToken, dashboardController.getCustomers);
router.post('/cart-recovery/:id/action', authenticateToken, dashboardController.triggerCartRecoveryAction);
router.get('/watchdog', authenticateToken, dashboardController.getWatchdog);
router.post('/watchdog/probe-atc', authenticateToken, attachOrgMembership, dashboardController.probeWatchdogAtc);
router.post('/watchdog/evaluate', authenticateToken, attachOrgMembership, dashboardController.evaluateWatchdogNow);
router.post('/watchdog/incidents/:incidentId/status', authenticateToken, attachOrgMembership, requireRole('owner', 'admin'), dashboardController.updateWatchdogIncidentStatus);
router.get('/watchdog/channels', authenticateToken, attachOrgMembership, dashboardController.getWatchdogChannels);
router.put('/watchdog/channels', authenticateToken, attachOrgMembership, requireRole('owner', 'admin'), dashboardController.updateWatchdogChannels);
router.post('/watchdog/test-alert', authenticateToken, attachOrgMembership, requireRole('owner', 'admin'), dashboardController.sendWatchdogTestAlert);
router.get('/watchdog/discount-shield', authenticateToken, attachOrgMembership, dashboardController.getWatchdogDiscountShield);
router.post('/watchdog/discount-shield/scan', authenticateToken, attachOrgMembership, requireRole('owner', 'admin'), dashboardController.scanWatchdogDiscountShield);
router.put('/watchdog/discount-shield/cogs', authenticateToken, attachOrgMembership, requireRole('owner', 'admin'), dashboardController.updateWatchdogCogs);
router.get('/first-leak-receipt', authenticateToken, attachOrgMembership, dashboardController.getFirstLeakReceipt);
router.get('/net-profit', authenticateToken, attachOrgMembership, dashboardController.getNetProfit);
router.put('/net-profit/costs', authenticateToken, attachOrgMembership, requireRole('owner', 'admin'), dashboardController.updateNetProfitCosts);
router.get('/shopify-flow', authenticateToken, attachOrgMembership, dashboardController.getShopifyFlow);
router.put('/shopify-flow', authenticateToken, attachOrgMembership, requireRole('owner', 'admin'), dashboardController.updateShopifyFlow);
router.post('/shopify-flow/test', authenticateToken, attachOrgMembership, requireRole('owner', 'admin'), dashboardController.sendTestShopifyFlow);

router.get('/operations', authenticateToken, require('../controller/operationalOverviewController').getOperationalOverview);

module.exports = router;