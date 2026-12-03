/**
 * POST /api/v1/activity  { events: [{ kind, name, path?, detail?, store_id?, at?, client_session?, release? }] }
 *
 * Dashboard page views, key actions and errors for the signed-in merchant
 * (services/merchantActivity). Always answers 202 for a well-formed batch:
 * a reporting problem must never surface as an error in the merchant's UI.
 */
'use strict';

const logger = require('../utils/logger');
const { recordClientEvents, MAX_BATCH } = require('../services/merchantActivity');

exports.ingest = async (req, res) => {
  const events = req.body?.events;
  if (!Array.isArray(events) || events.length === 0 || events.length > MAX_BATCH) {
    return res.status(400).json({ success: false, error: `events must be an array of 1 to ${MAX_BATCH} items.` });
  }
  try {
    const stored = await recordClientEvents({ user: req.user, events });
    return res.status(202).json({ success: true, data: { stored } });
  } catch (error) {
    logger.warn('activity_ingest_failed', { error_type: error?.code || error?.name || 'ingest_error' });
    return res.status(202).json({ success: true, data: { stored: 0 } });
  }
};
