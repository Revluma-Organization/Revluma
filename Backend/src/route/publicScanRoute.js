'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { scanPublicStorefront, getPersistedScanReport } = require('../services/publicStorefrontScanService');

const router = express.Router();

const publicScanLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 18,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Too many storefront scans from this address. Wait a few minutes or sign up for continuous monitoring.',
    error_code: 'RATE_LIMITED',
  },
});

const publicScanReadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Too many report views from this address. Try again shortly.',
    error_code: 'RATE_LIMITED',
  },
});

router.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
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
    const compareDomain = req.body?.compareDomain || req.body?.compare_domain || null;
    const report = await scanPublicStorefront(domain, { sample, compareDomain });
    return res.status(200).json({
      success: true,
      scan_id: report.scan_id,
      share_url: report.share_url,
      report,
    });
  } catch (error) {
    const status = Number(error?.httpStatus) || 500;
    return res.status(status).json({
      success: false,
      error: error?.message || 'Unable to scan that storefront right now.',
      error_code: error?.code || 'STOREFRONT_SCAN_FAILED',
    });
  }
});

router.get('/store-scan/:scanId', publicScanReadLimiter, async (req, res) => {
  try {
    const report = await getPersistedScanReport(req.params.scanId);
    // Browsers hold it for a minute; Cloudflare may hold it for ten and serve
    // stale for an hour. Share-page views are the highest-volume public GET
    // on this service, so an edge hit is a request Render never sees.
    res.set('Cache-Control', 'public, max-age=60, s-maxage=600, stale-while-revalidate=3600');
    return res.status(200).json({
      success: true,
      scan_id: report.scan_id,
      share_url: report.share_url,
      report,
    });
  } catch (error) {
    res.set('Cache-Control', 'no-store');
    const status = Number(error?.httpStatus) || 500;
    return res.status(status).json({
      success: false,
      error: error?.message || 'Unable to retrieve that storefront audit right now.',
      error_code: error?.code || 'STOREFRONT_SCAN_READ_FAILED',
    });
  }
});

module.exports = router;
