const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../middlewares/authMiddleware');
const { activityLimiter } = require('../middlewares/rateLimiter');
const activityController = require('../controller/activityController');

// Dashboard activity and errors for the signed-in merchant. Support views are
// read-only, so they can never write here.
router.post('/', authenticateToken, activityLimiter, activityController.ingest);

module.exports = router;
