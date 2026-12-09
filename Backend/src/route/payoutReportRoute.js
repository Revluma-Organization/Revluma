const express = require('express');
const router = express.Router();
const controller = require('../controller/payoutReportController');
const { authenticateToken } = require('../middlewares/authMiddleware');

// Monthly Shopify Payments payout reports (services/payoutReports).
router.get('/stores/:storeId/profile', authenticateToken, controller.getProfile);
router.put('/stores/:storeId/profile', authenticateToken, controller.updateProfile);
router.get('/stores/:storeId/reports', authenticateToken, controller.listReports);
router.post('/stores/:storeId/reports/:period/generate', authenticateToken, controller.generateReport);
router.post('/stores/:storeId/reports/:reportId/email', authenticateToken, controller.emailReportNow);
// Download in pdf, docx or xlsx (any other format is a 404).
router.get('/stores/:storeId/reports/:reportId/:format', authenticateToken, controller.downloadReport);

module.exports = router;
