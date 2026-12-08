const express = require("express");
const router = express.Router();

const { authenticateToken } = require("../middlewares/authMiddleware");
const { requireActiveSubscription } = require("../middlewares/requireActiveSubscription");
const shopifyController = require("../controller/shopifyController");

// App Store / Admin entry & App Bridge v4 embedded session exchange
router.get("/launch", shopifyController.launchShopify);
router.post("/session-exchange", shopifyController.sessionExchange);

// Install Shopify App (Dashboard-initiated authenticated flow)
router.post("/start", authenticateToken, requireActiveSubscription(), shopifyController.startShopify);

router.get("/install", authenticateToken, shopifyController.installShopify);
router.post("/retry-setup", authenticateToken, requireActiveSubscription(), shopifyController.retryShopifySetup);
router.post("/disconnect", authenticateToken, shopifyController.disconnectShopify);

// OAuth Callback
router.get("/callback", shopifyController.shopifyCallback);

module.exports = router;
