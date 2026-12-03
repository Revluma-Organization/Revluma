/**
 * First-party merchant activity and errors (merchant_activity_events).
 *
 * What a merchant does in the dashboard (page views, key actions), what goes
 * wrong for them (browser errors, failed API calls) and server errors on
 * their requests, so the team can see whether Revluma works for a live store
 * and whether a release broke anything, without asking for screenshots.
 *
 * Privacy rules, enforced here and not only in the browser:
 *   - never merchant payloads: event names, paths WITHOUT query strings, and a
 *     small detail object (2 KB at most, 2 levels, no credential/contact keys);
 *   - support views never record activity (they are not the merchant);
 *   - store ids must belong to the merchant's own workspace;
 *   - rows older than RETENTION_DAYS are deleted.
 */
'use strict';

const dbConfig = require('../configs/database');
const logger = require('../utils/logger');

const KINDS = new Set(['page_view', 'action', 'client_error', 'api_error', 'server_error']);
const CLIENT_KINDS = new Set(['page_view', 'action', 'client_error', 'api_error']);
const ERROR_KINDS = ['client_error', 'api_error', 'server_error'];
const MAX_BATCH = 50;
const MAX_DETAIL_CHARS = 2000;
const MAX_STRING = 300;
const RETENTION_DAYS = 180;
const PER_USER_PER_MINUTE = 240;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME = /^[A-Za-z0-9_.:\/-]{1,120}$/;
const SENSITIVE_KEY = /token|password|passwd|secret|authorization|cookie|session|email|phone|address|card|iban|ssn|otp|code_verifier/i;
const SENSITIVE_VALUE = /\b(?:Bearer\s+[A-Za-z0-9._-]+|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|shp(?:at|ca|pa|ss|rt)_[A-Za-z0-9]+)|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

const PRUNE_EVERY_MS = 6 * 60 * 60_000;

const rate = new Map();
let lastPruneAt = 0;

/** Retention without a scheduler job: at most every 6 hours per process. */
function maybePrune(now = Date.now()) {
  if (now - lastPruneAt < PRUNE_EVERY_MS) return;
  lastPruneAt = now;
  pruneActivity(new Date(now)).catch((error) => logger.warn('activity_prune_failed', { error_type: error?.code || error?.name || 'prune_error' }));
}

function prisma() {
  return dbConfig.prisma;
}

function table() {
  const model = prisma()?.merchant_activity_events;
  return model && typeof model.createMany === 'function' ? model : null;
}

function scrubString(value, max = MAX_STRING) {
  return String(value).replace(SENSITIVE_VALUE, '[redacted]').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').slice(0, max);
}

/** A path with no query string or fragment (those can carry codes and ids). */
function cleanPath(value) {
  if (typeof value !== 'string' || !value) return null;
  let path = value.trim();
  try {
    if (/^https?:\/\//i.test(path)) path = new URL(path).pathname;
  } catch {
    return null;
  }
  path = path.split(/[?#]/)[0];
  if (!path.startsWith('/')) return null;
  return scrubString(path, 300);
}

function cleanValue(value, depth) {
  if (value == null) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return scrubString(value);
  if (depth >= 2) return undefined;
  if (Array.isArray(value)) return value.slice(0, 10).map((item) => cleanValue(item, depth + 1)).filter((item) => item !== undefined);
  if (typeof value === 'object') {
    const out = {};
    for (const [key, inner] of Object.entries(value).slice(0, 20)) {
      if (SENSITIVE_KEY.test(key)) continue;
      const cleaned = cleanValue(inner, depth + 1);
      if (cleaned !== undefined) out[scrubString(key, 60)] = cleaned;
    }
    return out;
  }
  return undefined;
}

function cleanDetail(detail) {
  if (detail == null || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const cleaned = cleanValue(detail, 0);
  if (!cleaned || !Object.keys(cleaned).length) return null;
  const text = JSON.stringify(cleaned);
  return text.length <= MAX_DETAIL_CHARS ? cleaned : { truncated: true, preview: text.slice(0, 400) };
}

/** One browser event, sanitised, or null when it is not acceptable. */
function sanitizeClientEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = String(raw.kind || '');
  if (!CLIENT_KINDS.has(kind)) return null;
  const name = String(raw.name || '').trim();
  if (!NAME.test(name)) return null;
  const at = raw.at ? new Date(raw.at) : null;
  const now = Date.now();
  // Browser clocks drift; anything outside the last day or a minute ahead is server time.
  const createdAt = at && !Number.isNaN(at.getTime()) && at.getTime() <= now + 60_000 && at.getTime() >= now - 86_400_000 ? at : new Date(now);
  return {
    kind,
    name,
    path: cleanPath(raw.path),
    detail: cleanDetail(raw.detail),
    store_id: typeof raw.store_id === 'string' && UUID.test(raw.store_id) ? raw.store_id.toLowerCase() : null,
    client_session: typeof raw.client_session === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(raw.client_session) ? raw.client_session : null,
    release: typeof raw.release === 'string' ? scrubString(raw.release, 64) : null,
    created_at: createdAt,
  };
}

function allowRate(userId, count, now = Date.now()) {
  const minute = Math.floor(now / 60_000);
  const entry = rate.get(userId);
  if (!entry || entry.minute !== minute) {
    rate.set(userId, { minute, count });
    if (rate.size > 10_000) rate.clear();
    return count;
  }
  const room = Math.max(0, PER_USER_PER_MINUTE - entry.count);
  const allowed = Math.min(room, count);
  entry.count += allowed;
  return allowed;
}

/**
 * Store a batch of browser events for the signed-in merchant. Returns the
 * number stored. Never throws for bad events: they are dropped.
 */
async function recordClientEvents({ user, events }) {
  const events_ = Array.isArray(events) ? events.slice(0, MAX_BATCH) : [];
  if (!user?.id || user.support || !events_.length) return 0;
  const model = table();
  if (!model) return 0;

  let rows = events_.map(sanitizeClientEvent).filter(Boolean);
  const allowed = allowRate(user.id, rows.length);
  rows = rows.slice(0, allowed);
  if (!rows.length) return 0;

  const organizationId = typeof user.tenantId === 'string' && UUID.test(user.tenantId) ? user.tenantId : null;
  const storeIds = [...new Set(rows.map((row) => row.store_id).filter(Boolean))];
  let ownStores = new Set();
  if (storeIds.length && organizationId) {
    try {
      const stores = await prisma().stores.findMany({ where: { id: { in: storeIds }, organization_id: organizationId }, select: { id: true } });
      ownStores = new Set(stores.map((store) => store.id));
    } catch {
      ownStores = new Set();
    }
  }

  const data = rows.map((row) => ({
    ...row,
    store_id: row.store_id && ownStores.has(row.store_id) ? row.store_id : null,
    organization_id: organizationId,
    user_id: user.id,
    source: 'dashboard',
  }));
  await model.createMany({ data });
  maybePrune();
  return data.length;
}

/**
 * Express middleware: records every 5xx answered to a signed-in merchant
 * (support views excluded). Fire and forget; never affects the response.
 */
function serverErrorRecorder(req, res, next) {
  res.on('finish', () => {
    if (res.statusCode < 500 || !req.user?.id || req.user.support) return;
    const model = table();
    if (!model) return;
    const organizationId = typeof req.user.tenantId === 'string' && UUID.test(req.user.tenantId) ? req.user.tenantId : null;
    const route = req.route?.path ? `${req.baseUrl}${req.route.path}` : String(req.originalUrl || '').split('?')[0];
    model.createMany({
      data: [{
        organization_id: organizationId,
        user_id: req.user.id,
        source: 'api',
        kind: 'server_error',
        name: `http_${res.statusCode}`,
        path: cleanPath(route),
        detail: cleanDetail({ method: req.method, status: res.statusCode, request_id: req.requestId || null }),
      }],
    }).catch((error) => logger.warn('activity_server_error_record_failed', { error_type: error?.code || error?.name || 'record_error' }));
  });
  next();
}

/** Delete rows past the retention window. Returns the number deleted. */
async function pruneActivity(now = new Date()) {
  const model = table();
  if (!model || typeof model.deleteMany !== 'function') return 0;
  const cutoff = new Date(now.getTime() - RETENTION_DAYS * 86_400_000);
  const result = await model.deleteMany({ where: { created_at: { lt: cutoff } } });
  return result?.count || 0;
}

function resetActivityForTests() {
  rate.clear();
  lastPruneAt = 0;
}

module.exports = {
  KINDS,
  ERROR_KINDS,
  MAX_BATCH,
  RETENTION_DAYS,
  sanitizeClientEvent,
  cleanPath,
  cleanDetail,
  recordClientEvents,
  serverErrorRecorder,
  pruneActivity,
  resetActivityForTests,
};
