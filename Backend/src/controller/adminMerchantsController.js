/**
 * Admin: see what Revluma is really doing for each merchant.
 *
 *   GET    /admin/merchants                      every workspace, one line each (?q= search, ?limit=)
 *   GET    /admin/merchants/:organizationId      full health snapshot with checks and a verdict
 *   GET    /admin/merchants/:organizationId/activity   activity and errors (?kind=, ?before=, ?limit=)
 *   POST   /admin/support-sessions               open a read-only support view (root key only)
 *   GET    /admin/support-sessions               support views opened (?organization_id=)
 *   DELETE /admin/support-sessions/:id           end a support view now (root key only)
 *
 * Every response is no-store. Nothing here returns tokens, password hashes,
 * 2-step secrets or IP addresses.
 */
'use strict';

const logger = require('../utils/logger');
const health = require('../services/merchantHealth');
const support = require('../services/supportAccess');

function noStore(res) {
  res.set('Cache-Control', 'no-store');
  return res;
}

function fail(res, error, next) {
  if (error?.statusCode && error.statusCode < 500) {
    return noStore(res).status(error.statusCode).json({ success: false, code: error.code, error: error.message });
  }
  if (error?.statusCode === 503) {
    return noStore(res).status(503).json({ success: false, code: error.code, error: error.message });
  }
  return next(error);
}

function grantView(grant, now = Date.now()) {
  const expired = new Date(grant.expires_at).getTime() <= now;
  return {
    id: grant.id,
    organization_id: grant.organization_id,
    user_id: grant.user_id,
    actor: grant.actor,
    reason: grant.reason,
    created_at: grant.created_at,
    expires_at: grant.expires_at,
    revoked_at: grant.revoked_at || null,
    last_used_at: grant.last_used_at || null,
    request_count: grant.request_count || 0,
    active: !grant.revoked_at && !expired,
  };
}

exports.listMerchants = async (req, res, next) => {
  try {
    const merchants = await health.listMerchants({ search: req.query.q, limit: req.query.limit });
    return noStore(res).json({ success: true, data: { merchants } });
  } catch (error) {
    return fail(res, error, next);
  }
};

exports.getMerchant = async (req, res, next) => {
  try {
    const snapshot = await health.merchantSnapshot(req.params.organizationId);
    return noStore(res).json({ success: true, data: snapshot });
  } catch (error) {
    return fail(res, error, next);
  }
};

exports.getMerchantActivity = async (req, res, next) => {
  try {
    const events = await health.merchantActivity(req.params.organizationId, {
      kind: req.query.kind, before: req.query.before, limit: req.query.limit,
    });
    return noStore(res).json({ success: true, data: { events } });
  } catch (error) {
    return fail(res, error, next);
  }
};

exports.openSupportSession = async (req, res, next) => {
  try {
    const body = req.body || {};
    const result = await support.mintSupportSession({
      organizationId: body.organization_id,
      userId: body.user_id,
      actor: body.actor,
      reason: body.reason,
      minutes: body.minutes,
    });
    logger.info('admin_support_view_opened', { grant_id: result.grant.id, admin_key: req.adminKey?.id || null });
    return noStore(res).status(201).json({
      success: true,
      data: {
        url: result.url,
        expires_at: result.grant.expires_at,
        support_session: grantView(result.grant),
        workspace: result.workspace,
        viewing_as: result.viewing_as,
      },
    });
  } catch (error) {
    return fail(res, error, next);
  }
};

exports.listSupportSessions = async (req, res, next) => {
  try {
    const grants = await support.listSupportSessions({ organizationId: req.query.organization_id, limit: req.query.limit });
    return noStore(res).json({ success: true, data: { support_sessions: grants.map((grant) => grantView(grant)) } });
  } catch (error) {
    return fail(res, error, next);
  }
};

exports.revokeSupportSession = async (req, res, next) => {
  try {
    const grant = await support.revokeSupportSession(req.params.id, req.body?.actor || req.adminKey?.name);
    return noStore(res).json({ success: true, data: { support_session: grantView(grant) } });
  } catch (error) {
    return fail(res, error, next);
  }
};
