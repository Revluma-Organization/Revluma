/**
 * Read-only support views of a merchant workspace.
 *
 * The Revluma team opens a support view to see exactly what a merchant sees
 * in the dashboard (findings, sync state, Rev, settings) without asking for
 * screenshots, and to confirm a release really works for live stores.
 *
 * How it stays safe:
 *   - Minted only with the root admin key (POST /api/v1/admin/support-sessions),
 *     with the name of the person opening it and a reason.
 *   - The token is a separate type ('support'), never an 'access' token: it
 *     cannot refresh, cannot sign anyone in, and does not appear in the
 *     merchant's Active sessions.
 *   - Read-only: only GET/HEAD/OPTIONS pass, and GET endpoints with side
 *     effects (starting an OAuth install, verifying a payment) are refused.
 *   - Short-lived (60 minutes by default, 4 hours at most) and revocable: the
 *     grant row is re-checked on every request (15 second cache).
 *   - Audited: opening, revoking and the pages viewed are written to
 *     audit_logs for the merchant's workspace.
 *   - The merchant's switch: organizations.support_access_enabled (on by
 *     default, Settings > Security). Off means no view can be opened, and
 *     turning it off revokes every open view at once.
 */
'use strict';

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const dbConfig = require('../configs/database');
const logger = require('../utils/logger');

// Same issuer/audience/algorithm as every other Revluma token.
const JWT_ISSUER = 'revluma-api';
const JWT_AUDIENCE = 'revluma-client';
const ALGORITHM = 'HS256';
const TOKEN_TYPE = 'support';

const DEFAULT_MINUTES = 60;
const MAX_MINUTES = 240;
const GRANT_CACHE_MS = 15_000;
const USAGE_FLUSH_MS = 30_000;
const AUDIT_PATH_EVERY_MS = 10 * 60_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// GET endpoints that change something, or that a support view must never use.
const BLOCKED_PATHS = [
  /^\/api\/v1\/shopify\/install(?:[/?]|$)/,
  /^\/api\/v1\/subscriptions\/verify(?:[/?]|$)/,
  /^\/api\/v1\/admin(?:[/?]|$)/,
  /^\/api\/v1\/auth\/refresh(?:[/?]|$)/,
];

const grantCache = new Map();
const pendingUsage = new Map();
const auditedPaths = new Map();
let usageTimer = null;

function prisma() {
  return dbConfig.prisma;
}

function table() {
  const model = prisma()?.support_access_grants;
  return model && typeof model.findUnique === 'function' ? model : null;
}

function cleanText(value, max) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function frontendUrl() {
  const raw = String(process.env.FRONTEND_URL || 'https://getrevluma.com').trim().replace(/\/+$/, '');
  return /^https?:\/\//.test(raw) ? raw : 'https://getrevluma.com';
}

function supportError(statusCode, code, message) {
  return Object.assign(new Error(message), { statusCode, code });
}

async function audit(organizationId, action, entityId, context) {
  try {
    await prisma().audit_logs.create({
      data: { organization_id: organizationId, entity_type: 'support_access', entity_id: entityId || null, action, context },
    });
  } catch (error) {
    logger.warn('support_audit_failed', { action, error_type: error?.code || error?.name || 'audit_error' });
  }
}

/**
 * The member a support view shows: the given user when they are an active
 * member, otherwise the workspace owner, otherwise the earliest active member.
 */
async function resolveTarget(organizationId, userId) {
  const db = prisma();
  const organization = await db.organizations.findUnique({
    where: { id: organizationId },
    select: { id: true, owner_id: true, company_name: true, support_access_enabled: true },
  });
  if (!organization) throw supportError(404, 'WORKSPACE_NOT_FOUND', 'No workspace with that id.');
  if (organization.support_access_enabled === false) {
    throw supportError(403, 'SUPPORT_ACCESS_OFF', 'This merchant has switched Revluma support access off in Settings.');
  }

  const members = await db.organization_members.findMany({
    where: { organization_id: organizationId, status: 'active' },
    select: { user_id: true, role: true, created_at: true },
    orderBy: { created_at: 'asc' },
  });
  if (!members.length) throw supportError(409, 'WORKSPACE_HAS_NO_MEMBERS', 'This workspace has no active members to view as.');

  let member;
  if (userId) {
    member = members.find((m) => m.user_id === userId);
    if (!member) throw supportError(404, 'MEMBER_NOT_FOUND', 'That user is not an active member of this workspace.');
  } else {
    member = members.find((m) => m.user_id === organization.owner_id)
      || members.find((m) => String(m.role).toLowerCase() === 'owner')
      || members[0];
  }

  const user = await db.users.findUnique({ where: { id: member.user_id }, select: { id: true, email: true, full_name: true } });
  if (!user) throw supportError(404, 'MEMBER_NOT_FOUND', 'That user no longer exists.');
  return { organization, user, role: member.role };
}

/**
 * Open a read-only support view. Returns the grant, the signed token and the
 * dashboard URL (token in the #fragment, so it never reaches server logs or a
 * Referer header).
 */
async function mintSupportSession({ organizationId, userId, actor, reason, minutes, now = new Date() } = {}) {
  const grants = table();
  if (!grants) throw supportError(503, 'SUPPORT_STORAGE_UNAVAILABLE', 'Support access storage is not available yet. Deploy the latest backend first.');
  if (!process.env.JWT_SECRET) throw supportError(503, 'SUPPORT_UNAVAILABLE', 'Token signing is not configured.');
  if (!UUID.test(String(organizationId || ''))) throw supportError(400, 'INVALID_ORGANIZATION_ID', 'organization_id must be a workspace id (UUID).');
  if (userId != null && userId !== '' && !UUID.test(String(userId))) throw supportError(400, 'INVALID_USER_ID', 'user_id must be a UUID.');

  const who = cleanText(actor, 80);
  const why = cleanText(reason, 300);
  if (who.length < 2) throw supportError(400, 'ACTOR_REQUIRED', 'actor is required: the name of the person opening the support view.');
  if (why.length < 3) throw supportError(400, 'REASON_REQUIRED', 'reason is required: why the support view is needed.');

  const requested = Number(minutes ?? DEFAULT_MINUTES);
  const ttlMinutes = Number.isFinite(requested) ? Math.min(MAX_MINUTES, Math.max(5, Math.round(requested))) : DEFAULT_MINUTES;
  const expiresAt = new Date(now.getTime() + ttlMinutes * 60_000);

  const target = await resolveTarget(organizationId, userId || null);
  const grant = await grants.create({
    data: {
      organization_id: target.organization.id,
      user_id: target.user.id,
      actor: who,
      reason: why,
      expires_at: expiresAt,
    },
  });

  const issuedAt = Math.floor(now.getTime() / 1000);
  const token = jwt.sign({
    iss: JWT_ISSUER,
    aud: JWT_AUDIENCE,
    sub: target.user.id,
    jti: crypto.randomUUID(),
    iat: issuedAt,
    nbf: issuedAt,
    exp: Math.floor(expiresAt.getTime() / 1000),
    email: target.user.email,
    tenantId: target.organization.id,
    sid: grant.id,
    type: TOKEN_TYPE,
    actor: who,
  }, process.env.JWT_SECRET, { algorithm: ALGORITHM });

  await audit(target.organization.id, 'support_view_opened', grant.id, {
    actor: who, reason: why, viewed_user_id: target.user.id, expires_at: expiresAt.toISOString(),
  });
  logger.info('support_view_opened', { grant_id: grant.id, organization_id: target.organization.id, actor: who });

  return {
    grant,
    token,
    url: `${frontendUrl()}/dashboard/overview#rv_support=${token}`,
    workspace: { id: target.organization.id, name: target.organization.company_name || null },
    viewing_as: { id: target.user.id, email: target.user.email, name: target.user.full_name || null, role: target.role },
  };
}

/**
 * Is this request allowed for a support token at all? Returns null when it
 * is, or { status, code, error } when it must be refused.
 */
function supportRequestPolicy(req) {
  const method = String(req.method || '').toUpperCase();
  const path = String(req.originalUrl || req.url || '').split('?')[0];
  if (!SAFE_METHODS.has(method) || BLOCKED_PATHS.some((pattern) => pattern.test(path))) {
    return { status: 403, code: 'SUPPORT_READ_ONLY', error: 'Support view is read-only. Nothing can be changed from it.' };
  }
  return null;
}

/** Check the grant behind a verified support token. */
async function verifySupportGrant(decoded, now = Date.now()) {
  const grantId = decoded?.sid;
  if (typeof grantId !== 'string' || !UUID.test(grantId)) return { ok: false, reason: 'malformed' };
  const grants = table();
  if (!grants) return { ok: false, reason: 'unavailable', transient: true };

  let grant;
  const cached = grantCache.get(grantId);
  if (cached && now - cached.at < GRANT_CACHE_MS) {
    grant = cached.grant;
  } else {
    try {
      grant = await grants.findUnique({ where: { id: grantId } });
      if (grant) {
        const organization = await prisma().organizations.findUnique({
          where: { id: grant.organization_id },
          select: { support_access_enabled: true },
        });
        grant = { ...grant, support_access_enabled: organization ? organization.support_access_enabled !== false : false };
      }
    } catch (error) {
      // Privileged access fails closed: no database answer, no support view.
      logger.warn('support_grant_lookup_failed', { error_type: error?.code || error?.name || 'lookup_error' });
      return { ok: false, reason: 'unavailable', transient: true };
    }
    grantCache.set(grantId, { grant, at: now });
  }

  if (!grant) return { ok: false, reason: 'not_found' };
  if (grant.revoked_at) return { ok: false, reason: 'revoked' };
  if (grant.support_access_enabled === false) return { ok: false, reason: 'switched_off' };
  if (new Date(grant.expires_at).getTime() <= now) return { ok: false, reason: 'expired' };
  if (grant.user_id !== decoded.sub || grant.organization_id !== decoded.tenantId) return { ok: false, reason: 'mismatch' };
  return { ok: true, grant };
}

function flushUsage() {
  usageTimer = null;
  const grants = table();
  const batch = [...pendingUsage.entries()];
  pendingUsage.clear();
  if (!grants) return;
  for (const [id, { count, at }] of batch) {
    grants.update({ where: { id }, data: { last_used_at: at, request_count: { increment: count } } })
      .catch((error) => logger.warn('support_usage_update_failed', { error_type: error?.code || error?.name || 'update_error' }));
  }
}

/** Count the request on the grant and audit each page viewed (throttled). */
function recordSupportRequest(grant, req, now = Date.now()) {
  const usage = pendingUsage.get(grant.id) || { count: 0, at: null };
  usage.count += 1;
  usage.at = new Date(now);
  pendingUsage.set(grant.id, usage);
  if (!usageTimer) {
    usageTimer = setTimeout(flushUsage, USAGE_FLUSH_MS);
    usageTimer.unref?.();
  }

  const path = String(req.originalUrl || req.url || '').split('?')[0].slice(0, 200);
  const key = `${grant.id} ${path}`;
  const last = auditedPaths.get(key);
  if (!last || now - last > AUDIT_PATH_EVERY_MS) {
    auditedPaths.set(key, now);
    if (auditedPaths.size > 5000) auditedPaths.clear();
    void audit(grant.organization_id, 'support_view_request', grant.id, { actor: grant.actor, method: req.method, path });
  }
}

async function revokeSupportSession(id, actor) {
  const grants = table();
  if (!grants) throw supportError(503, 'SUPPORT_STORAGE_UNAVAILABLE', 'Support access storage is not available yet.');
  if (!UUID.test(String(id || ''))) throw supportError(400, 'INVALID_ID', 'Support session id must be a UUID.');
  const existing = await grants.findUnique({ where: { id } });
  if (!existing) throw supportError(404, 'NOT_FOUND', 'No support session with that id.');
  const grant = existing.revoked_at ? existing : await grants.update({ where: { id }, data: { revoked_at: new Date() } });
  grantCache.delete(id);
  await audit(grant.organization_id, 'support_view_revoked', grant.id, { actor: cleanText(actor, 80) || 'admin' });
  return grant;
}

/**
 * The merchant's switch. Turning it off revokes every open support view for
 * the workspace immediately (also in other processes: the revoked row is
 * seen on their next grant check).
 */
async function setSupportAccessEnabled(organizationId, enabled, { userId } = {}) {
  if (!UUID.test(String(organizationId || ''))) throw supportError(400, 'INVALID_ORGANIZATION_ID', 'organization_id must be a UUID.');
  const db = prisma();
  const organization = await db.organizations.update({
    where: { id: organizationId },
    data: { support_access_enabled: Boolean(enabled) },
    select: { id: true, support_access_enabled: true },
  });
  let revoked = 0;
  const grants = table();
  if (!enabled && grants && typeof grants.updateMany === 'function') {
    const result = await grants.updateMany({
      where: { organization_id: organizationId, revoked_at: null, expires_at: { gt: new Date() } },
      data: { revoked_at: new Date() },
    });
    revoked = result?.count || 0;
  }
  for (const [id, entry] of grantCache) {
    if (entry.grant?.organization_id === organizationId) grantCache.delete(id);
  }
  await audit(organizationId, enabled ? 'support_access_enabled' : 'support_access_disabled', null, { by_user_id: userId || null, revoked_views: revoked });
  return { enabled: organization.support_access_enabled, revoked };
}

/** What the merchant sees in Settings: the switch and recent views. */
async function supportAccessForMerchant(organizationId) {
  if (!UUID.test(String(organizationId || ''))) throw supportError(400, 'INVALID_ORGANIZATION_ID', 'organization_id must be a UUID.');
  const organization = await prisma().organizations.findUnique({
    where: { id: organizationId },
    select: { support_access_enabled: true },
  });
  if (!organization) throw supportError(404, 'WORKSPACE_NOT_FOUND', 'No workspace with that id.');
  const grants = table();
  const rows = grants
    ? await grants.findMany({
      where: { organization_id: organizationId },
      orderBy: { created_at: 'desc' },
      take: 10,
      select: { id: true, actor: true, reason: true, created_at: true, expires_at: true, revoked_at: true },
    })
    : [];
  const now = Date.now();
  return {
    enabled: organization.support_access_enabled !== false,
    recent_views: rows.map((row) => ({
      id: row.id,
      actor: row.actor,
      reason: row.reason,
      opened_at: row.created_at,
      ends_at: row.revoked_at || row.expires_at,
      active: !row.revoked_at && new Date(row.expires_at).getTime() > now,
    })),
  };
}

async function listSupportSessions({ organizationId, limit = 50 } = {}) {
  const grants = table();
  if (!grants) throw supportError(503, 'SUPPORT_STORAGE_UNAVAILABLE', 'Support access storage is not available yet.');
  if (organizationId && !UUID.test(String(organizationId))) throw supportError(400, 'INVALID_ORGANIZATION_ID', 'organization_id must be a UUID.');
  return grants.findMany({
    where: organizationId ? { organization_id: organizationId } : {},
    orderBy: { created_at: 'desc' },
    take: Math.min(200, Math.max(1, Number(limit) || 50)),
  });
}

function resetSupportAccessForTests() {
  grantCache.clear();
  pendingUsage.clear();
  auditedPaths.clear();
  if (usageTimer) clearTimeout(usageTimer);
  usageTimer = null;
}

module.exports = {
  TOKEN_TYPE,
  DEFAULT_MINUTES,
  MAX_MINUTES,
  mintSupportSession,
  supportRequestPolicy,
  verifySupportGrant,
  recordSupportRequest,
  revokeSupportSession,
  listSupportSessions,
  setSupportAccessEnabled,
  supportAccessForMerchant,
  flushUsage,
  resetSupportAccessForTests,
};
