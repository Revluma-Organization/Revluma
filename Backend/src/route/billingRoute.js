const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../middlewares/authMiddleware');
const subscriptionController = require('../controller/subscriptionController');
const billingController = require('../controller/billingController');

router.post('/start-trial', authenticateToken, subscriptionController.startTrial);
router.get('/subscription', authenticateToken, subscriptionController.getCurrent);

// Invoices and the card on file, built from successful Paystack payments.
router.get('/invoices', authenticateToken, billingController.listInvoices);
router.get('/invoices/:id', authenticateToken, billingController.getInvoice);
router.get('/payment-methods', authenticateToken, billingController.getPaymentMethods);

module.exports = router;
