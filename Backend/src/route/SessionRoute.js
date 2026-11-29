const express = require("express");
const router = express.Router();

const sessionController = require("../controller/SessionController");
const { authenticateToken } = require("../middlewares/authMiddleware");
const { securityLinkLimiter, sessionMutationLimiter } = require("../middlewares/rateLimiter");

// Signed-in: Settings > Active sessions and security activity.
router.get("/sessions", authenticateToken, sessionController.getSessions);
router.delete("/sessions/others", authenticateToken, sessionMutationLimiter, sessionController.deleteOtherSessions);
router.delete("/sessions/:id", authenticateToken, sessionMutationLimiter, sessionController.deleteSession);
router.get("/security/activity", authenticateToken, sessionController.getSecurityActivity);

// Public: the "This wasn't me" link from a new sign-in email. Rate limited per
// IP; the 256-bit single-use token is the only credential.
router.post("/security/secure-account/inspect", securityLinkLimiter, sessionController.inspectSecureAccount);
router.post("/security/secure-account", securityLinkLimiter, sessionController.secureAccount);

module.exports = router;
