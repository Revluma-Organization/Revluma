'use strict';

// POST /api/v1/pixel/collect — receives batches from the Revluma Web Pixel.
//
// The pixel runs in Shopify's strict sandbox on any merchant domain, so this
// route is served before the credentialed CORS allowlist with its own
// credential-free CORS. The store is identified by the signed tracking key the
// backend wrote into the pixel's settings. Bodies arrive as text/plain JSON so
// the browser sends a simple request (no preflight) with keepalive.

const { prisma } = require('../configs/database');
const logger = require('../utils/logger');
const { resolveStoreId } = require('./eventController');
const { MAX_EVENTS_PER_BATCH, normalizePixelEvent, needsDiscountCodes, discountCodeMap } = require('../services/pixelEventNormalizer');

const MAX_BODY_BYTES = 64 * 1024;
const LAST_EVENT_TOUCH_MS = 5 * 60000;
const DISCOUNT_CODE_TTL_MS = 10 * 60000;
const discountCodeCache = new Map();

/**
 * The store's own discount codes, read only when a batch carries a discount
 * alert and cached for ten minutes. A failure returns null, so the rejected
 * code is simply not recorded.
 */
async function storeDiscountCodes(db, storeId, at) {
  const cached = discountCodeCache.get(storeId);
  if (cached && at.getTime() - cached.at < DISCOUNT_CODE_TTL_MS) return cached.codes;
  if (!db.commerce_resource_records?.findMany) return null;
  try {
    const rows = await db.commerce_resource_records.findMany({
      where: { store_id: storeId, resource_id: 'discount-nodes', active: true }, select: { payload: true }, take: 5000,
    });
    const codes = discountCodeMap(rows.map((row) => row.payload));
    discountCodeCache.set(storeId, { at: at.getTime(), codes });
    if (discountCodeCache.size > 500) discountCodeCache.delete(discountCodeCache.keys().next().value);
    return codes;
  } catch {
    return null;
  }
}

function parseBody(body) {
  if (body && typeof body === 'object' && !Buffer.isBuffer(body)) return body;
  const raw = Buffer.isBuffer(body) ? body.toString('utf8') : typeof body === 'string' ? body : '';
  if (!raw || Buffer.byteLength(raw) > MAX_BODY_BYTES) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function defaultOnPixelBatch({ storeId, events, at, db }) {
  try {
    const { onPixelBatchIngested } = require('../services/watchdogRealtimeService');
    return onPixelBatchIngested({ storeId, events, now: at, db });
  } catch (error) {
    logger.warn('pixel_realtime_watchdog_dispatch_error', { store_id: storeId, error_type: error?.code || error?.name || 'watchdog_error' });
    return null;
  }
}

function makeCollect({ db = prisma, now = () => new Date(), onPixelBatch = defaultOnPixelBatch, syncRealtime = false } = {}) {
  return async function collect(req, res) {
    const body = parseBody(req.body);
    if (!body || !Array.isArray(body.events) || body.events.length === 0) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'events[] required.' } });
    }
    if (body.events.length > MAX_EVENTS_PER_BATCH) {
      return res.status(413).json({ success: false, error: { code: 'BATCH_TOO_LARGE', message: `Maximum ${MAX_EVENTS_PER_BATCH} events per batch.` } });
    }
    const storeId = resolveStoreId(body.k);
    if (!storeId) {
      return res.status(401).json({ success: false, error: { code: 'INVALID_TRACKING_KEY', message: 'Invalid tracking key.' } });
    }
    try {
      const store = await db.stores.findUnique({ where: { id: storeId }, select: { id: true, organization_id: true, shop_domain: true, status: true } });
      if (!store || ['uninstalled', 'disconnected', 'deleted'].includes(String(store.status || '').toLowerCase())) {
        return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Unknown store.' } });
      }
      const at = now();
      const seen = new Set();
      const records = [];
      const discountCodes = needsDiscountCodes(body.events) ? await storeDiscountCodes(db, store.id, at) : null;
      for (const raw of body.events) {
        const record = normalizePixelEvent(store.id, raw, { now: at, discountCodes });
        if (!record || seen.has(record.source_event_id)) continue;
        seen.add(record.source_event_id);
        records.push(record);
      }
      let inserted = 0;
      if (records.length) {
        const result = await db.events.createMany({ data: records, skipDuplicates: true });
        inserted = result?.count ?? 0;
        if (db.store_pixel_connections?.updateMany) {
          await db.store_pixel_connections.updateMany({
            where: { store_id: store.id, OR: [{ last_event_at: null }, { last_event_at: { lt: new Date(at.getTime() - LAST_EVENT_TOUCH_MS) } }] },
            data: { last_event_at: at, ...(inserted ? { status: 'active' } : {}), updated_at: at },
          }).catch(() => null);
        }
        if (typeof onPixelBatch === 'function') {
          const trigger = () => Promise.resolve(onPixelBatch({ storeId: store.id, store, events: records, at, db })).catch((err) => {
            logger.warn('pixel_realtime_watchdog_failed', { store_id: store.id, error_type: err?.code || err?.name || 'watchdog_error' });
          });
          if (syncRealtime) await trigger();
          else setImmediate(trigger);
        }
      }
      return res.status(202).json({ success: true, accepted: records.length, inserted, rejected: body.events.length - records.length });
    } catch (error) {
      logger.error('pixel_collect_failed', { store_id: storeId, error_type: error?.code || error?.name || 'unknown' });
      return res.status(500).json({ success: false, error: { code: 'INGEST_FAILED', message: 'Events could not be stored.' } });
    }
  };
}

module.exports = { makeCollect, collect: makeCollect(), parseBody, MAX_BODY_BYTES, storeDiscountCodes, _discountCodeCache: discountCodeCache };
