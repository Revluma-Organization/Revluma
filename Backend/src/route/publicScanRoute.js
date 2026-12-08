'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { scanPublicStorefront } = require('../services/publicStorefrontScanService');

const router = express.Router();

const publicScanLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 18,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many storefront scans from this address. Wait a few minutes or sign up for continuous monitoring.', error_code: 'RATE_LIMITED' },
});

router.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');
  if (req.method === 'OPTIONS') return res.status(204).end();
  return next();
});

router.use(express.json({ limit: '32kb' }));

router.post('/store-scan', publicScanLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const sample = Boolean(req.body?.sample);
    const domain = req.body?.domain;
    const report = await scanPublicStorefront(domain, { sample });
    return res.status(200).json({ success: true, report });
  } catch (error) {
    const status = Number(error?.httpStatus) || 500;
    return res.status(status).json({
      success: false,
      error: error?.message || 'Unable to scan that storefront right now.',
      error_code: error?.code || 'STOREFRONT_SCAN_FAILED',
    });
  }
});

module.exports = router;
