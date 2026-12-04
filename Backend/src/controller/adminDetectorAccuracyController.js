'use strict';

// Operator view of per-detector precision from merchant feedback, and the
// switch to re-enable (or disable) a funnel detector.

const { prisma } = require('../configs/database');
const { listDetectorAccuracy, setDetectorStatus } = require('../services/findingAccuracyService');
const { FUNNEL_FINDING_TYPES } = require('../services/funnelFindingContract');

exports.list = async (req, res, next) => {
  try {
    return res.status(200).json({ success: true, data: await listDetectorAccuracy(prisma) });
  } catch (error) { next(error); }
};

exports.setStatus = async (req, res, next) => {
  try {
    const type = String(req.params.type || '');
    if (!FUNNEL_FINDING_TYPES.includes(type)) return res.status(400).json({ success: false, error: { code: 'UNKNOWN_DETECTOR' } });
    if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ success: false, error: { code: 'ENABLED_REQUIRED' } });
    const row = await setDetectorStatus(prisma, type, req.body.enabled, req.body.reason || `Set by ${req.adminKey?.name || 'admin'}`);
    return res.status(200).json({ success: true, data: row });
  } catch (error) { next(error); }
};
