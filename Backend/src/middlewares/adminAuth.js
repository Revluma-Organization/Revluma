const crypto = require('crypto');
const dbConfig = require('../configs/database');
const logger = require('../utils/logger');

// A root key shorter than this is treated as unset: a guessable admin key is
// worse than no admin API.
const MIN_ROOT_KEY_LENGTH = 32;

function hashApiKey(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest();
}

/** Constant-time comparison that does not leak the expected length. */
function timingSafeStringEqual(a, b) {
  return crypto.timingSafeEqual(hashApiKey(a), hashApiKey(b));
}

function rootKey() {
  const key = String(process.env.ADMIN_API_KEY || '');
  return key.length >= MIN_ROOT_KEY_LENGTH ? key : '';
}

/** The per-key table, or null when this schema does not define it. */
function keyTable() {
  const table = dbConfig.prisma?.admin_api_keys;
  return table && typeof table.findUnique === 'function' ? table : null;
}

function unauthorized(res) {
  return res.status(401).json({ success: false, error: 'Unauthorized' });
}

/**
 * Admin authentication.
 *
 *   1. X-Admin-Key equal to ADMIN_API_KEY (the root key, >= 32 characters).
 *      req.adminKey = { id: 'root', root: true, scopes: ['*'] }.
 *   2. Otherwise a per-key record (hashed) in admin_api_keys, when that table
 *      exists. req.adminKey = { id, name, scopes, root: false }.
 *
 * The root key is checked first and never depends on the database, so a
 * missing or unreachable key table cannot lock the operator out, and a
 * database error can never turn into a successful authentication.
 */
async function requireAdminKey(req, res, next) {
  const provided = String(req.get('x-admin-key') || '');
  if (!provided || provided.length > 512) return unauthorized(res);

  const expected = rootKey();
  if (expected && timingSafeStringEqual(provided, expected)) {
    logger.info('admin_key_env_auth_ok', { ip: req.ip, method: req.method, path: req.originalUrl });
    req.adminKey = { id: 'root', name: 'root', scopes: ['*'], root: true };
    return next();
  }

  const table = keyTable();
  if (table) {
    try {
      const dbKey = await table.findUnique({ where: { key_hash: hashApiKey(provided).toString('hex') } });
      if (dbKey && !dbKey.revoked_at && !(dbKey.expires_at && new Date() > new Date(dbKey.expires_at))) {
        table.update({
          where: { id: dbKey.id },
          data: { last_used_at: new Date(), last_used_ip: req.ip },
        }).catch(() => {});
        logger.info('admin_key_auth_ok', { name: dbKey.name, prefix: dbKey.prefix, ip: req.ip, method: req.method, path: req.originalUrl });
        req.adminKey = { id: dbKey.id, name: dbKey.name, scopes: Array.isArray(dbKey.scopes) ? dbKey.scopes : [], root: false };
        return next();
      }
      if (dbKey) logger.warn('admin_key_inactive', { name: dbKey.name, prefix: dbKey.prefix, ip: req.ip });
    } catch (err) {
      logger.warn('admin_key_db_lookup_failed', { error_type: err?.code || err?.name || 'admin_key_lookup_error' });
    }
  }

  logger.warn('admin_key_auth_failed', { ip: req.ip, method: req.method, path: req.originalUrl });
  return unauthorized(res);
}

/** Only the root key may mint, list or revoke admin keys. */
function requireRootAdmin(req, res, next) {
  if (req.adminKey?.root === true) return next();
  logger.warn('admin_root_required', { key: req.adminKey?.id || null, ip: req.ip, path: req.originalUrl });
  return res.status(403).json({ success: false, error: 'This action needs the root admin key.' });
}

/** A per-key scope check; the root key holds every scope. */
function requireAdminScope(scope) {
  return (req, res, next) => {
    const scopes = req.adminKey?.scopes || [];
    if (req.adminKey?.root === true || scopes.includes('*') || scopes.includes(scope)) return next();
    return res.status(403).json({ success: false, error: `This key lacks the "${scope}" scope.` });
  };
}

module.exports = { requireAdminKey, requireRootAdmin, requireAdminScope, MIN_ROOT_KEY_LENGTH };
