const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../middlewares/authMiddleware');
const subscriptionController = require('../controller/subscriptionController');
const billingController = require('../controller/billingController');

router.get('/plans', authenticateToken, subscriptionController.getPlans);
router.post('/start-trial', authenticateToken, subscriptionController.startTrial);
router.get('/subscription', authenticateToken, subscriptionController.getCurrent);

// Invoices and Shopify billing status for the authenticated workspace.
router.get('/invoices', authenticateToken, billingController.listInvoices);
router.get('/invoices/:id', authenticateToken, billingController.getInvoice);
// The document itself: a real PDF, or a credit note when the charge was refunded.
router.get('/invoices/:id/pdf', authenticateToken, billingController.getInvoicePdf);
// Advisory plan-change comparison before confirming the replacement charge in Shopify Admin.
router.get('/plan-change/quote', authenticateToken, billingController.getPlanChangeQuote);
router.get('/payment-methods', authenticateToken, billingController.getPaymentMethods);

// The invoicing identity: legal name, address, tax registration.
router.get('/billing-information', authenticateToken, billingController.getBillingInformation);
router.put('/billing-information', authenticateToken, billingController.updateBillingInformation);

// Merchant subscription endpoints also reachable under /billing/subscriptions/*
router.use('/subscriptions', require('./subscriptionRoute'));

module.exports = router;
