/**
 * Everything the team needs to know about a merchant workspace, in one read:
 * stores and Shopify connection, sync per data type, findings and what the
 * merchant did with them, sign-ins, dashboard activity, errors, failed
 * webhooks and background jobs, plan, and the support views opened.
 *
 * Read-only SQL; never returns access tokens, refresh tokens, password
 * hashes, 2-step secrets or IP addresses.
 *
 * `checks` turns it into a verdict per area (ok / pending / warn / fail) so a
 * release can be checked in seconds: scripts/merchant-health.js compares two
 * snapshots and reports anything that got worse.
 */
'use strict';

const dbConfig = require('../configs/database');

const ERROR_KINDS_SQL = `('client_error','api_error','server_error')`;

const SQL = {
  list: `
SELECT o.id, o.company_name, o.created_at, o.status,
  ou.email AS owner_email, ou.full_name AS owner_name,
  COALESCE((SELECT json_agg(json_build_object(
      'id', s.id, 'shop_domain', s.shop_domain, 'platform', s.platform, 'status', s.status,
      'integration_state', s.integration_state, 'initial_sync_status', s.initial_sync_status,
      'installed_at', s.installed_at, 'last_synced_at', s.last_synced_at, 'sync_error_code', s.sync_error_code
    ) ORDER BY s.created_at) FROM stores s WHERE s.organization_id = o.id), '[]'::json) AS stores,
  (SELECT count(*)::int FROM intelligence_findings f WHERE f.organization_id = o.id) AS findings_total,
  (SELECT count(*)::int FROM intelligence_findings f WHERE f.organization_id = o.id AND f.status = 'open') AS findings_open,
  (SELECT count(*)::int FROM intelligence_findings f WHERE f.organization_id = o.id AND f.acknowledged_at IS NOT NULL) AS findings_acknowledged,
  (SELECT count(*)::int FROM intelligence_findings f WHERE f.organization_id = o.id AND f.resolved_at IS NOT NULL) AS findings_resolved,
  (SELECT max(us.last_seen_at) FROM user_sessions us
     JOIN organization_members m ON m.user_id = us.user_id AND m.status = 'active'
    WHERE m.organization_id = o.id) AS last_seen_at,
  (SELECT count(*)::int FROM merchant_activity_events e
    WHERE e.organization_id = o.id AND e.created_at > now() - interval '7 days') AS events_7d,
  (SELECT count(*)::int FROM merchant_activity_events e
    WHERE e.organization_id = o.id AND e.kind IN ${ERROR_KINDS_SQL} AND e.created_at > now() - interval '7 days') AS errors_7d,
  sub.plan AS subscription_plan, sub.status AS subscription_status, sub.trial_ends_at
FROM organizations o
LEFT JOIN users ou ON ou.id = o.owner_id
LEFT JOIN subscriptions sub ON sub.organization_id = o.id
WHERE ($1::text IS NULL
   OR o.company_name ILIKE $1::text OR ou.email ILIKE $1::text
   OR EXISTS (SELECT 1 FROM stores s2 WHERE s2.organization_id = o.id AND s2.shop_domain ILIKE $1::text))
ORDER BY last_seen_at DESC NULLS LAST, o.created_at DESC
LIMIT $2::int`,

  organization: `
SELECT o.id, o.company_name, o.created_at, o.status, o.country, o.website_url, o.store_url,
  o.monthly_order_volume, ou.id AS owner_id, ou.email AS owner_email, ou.full_name AS owner_name
FROM organizations o LEFT JOIN users ou ON ou.id = o.owner_id
WHERE o.id = $1::uuid`,

  members: `
SELECT u.id, u.email, u.full_name, m.role, m.status, u.email_verified, u.two_factor_enabled,
  u.onboarding_completed, u.created_at,
  (SELECT max(us.last_seen_at) FROM user_sessions us WHERE us.user_id = u.id) AS last_seen_at,
  (SELECT count(*)::int FROM user_sessions us WHERE us.user_id = u.id AND us.created_at > now() - interval '30 days') AS sign_ins_30d
FROM organization_members m JOIN users u ON u.id = m.user_id
WHERE m.organization_id = $1::uuid
ORDER BY m.created_at`,

  stores: `
SELECT s.id, s.shop_domain, s.platform, s.status, s.integration_state, s.integration_reason_code,
  s.integration_changed_at, s.authorization_verified_at, s.installed_at, s.last_synced_at,
  s.initial_sync_status, s.sync_started_at, s.sync_completed_at, s.sync_error_code,
  s.sync_consecutive_failures, s.sync_next_attempt_at, s.sync_last_failure_class, s.recovery_status,
  (s.access_token IS NOT NULL AND s.access_token <> '') AS has_access_token,
  s.access_token_expires_at,
  (s.refresh_token IS NOT NULL AND s.refresh_token <> '') AS has_refresh_token,
  s.refresh_token_expires_at, s.granted_scopes
FROM stores s WHERE s.organization_id = $1::uuid ORDER BY s.created_at`,

  domains: `
SELECT d.store_id, d.domain, d.status, d.canonical_status, d.coverage_state, d.failure_class, d.error_code,
  d.records_discovered, d.records_inserted, d.records_updated, d.retry_count,
  d.last_attempted_at, d.last_succeeded_at, d.error_since
FROM store_sync_domain_states d JOIN stores s ON s.id = d.store_id
WHERE s.organization_id = $1::uuid ORDER BY d.store_id, d.domain`,

  findingsSummary: `
SELECT status, severity, count(*)::int AS count,
  count(*) FILTER (WHERE acknowledged_at IS NOT NULL)::int AS acknowledged,
  count(*) FILTER (WHERE resolved_at IS NOT NULL)::int AS resolved,
  count(*) FILTER (WHERE dismissed_at IS NOT NULL)::int AS dismissed
FROM intelligence_findings WHERE organization_id = $1::uuid GROUP BY status, severity`,

  findingsRecent: `
SELECT id, store_id, type, severity, status, title, detected_at, acknowledged_at, resolved_at, dismissed_at
FROM intelligence_findings WHERE organization_id = $1::uuid ORDER BY detected_at DESC LIMIT 25`,

  sessions: `
SELECT us.user_id, us.created_at, us.last_seen_at, us.auth_method, us.browser, us.os, us.device_type,
  us.country, us.revoked_at
FROM user_sessions us JOIN organization_members m ON m.user_id = us.user_id
WHERE m.organization_id = $1::uuid ORDER BY us.last_seen_at DESC NULLS LAST LIMIT 15`,

  activitySummary: `
SELECT kind,
  count(*) FILTER (WHERE created_at > now() - interval '1 day')::int AS last_24h,
  count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS last_7d,
  count(*)::int AS last_30d
FROM merchant_activity_events
WHERE organization_id = $1::uuid AND created_at > now() - interval '30 days'
GROUP BY kind`,

  activeDays: `
SELECT count(DISTINCT date_trunc('day', created_at))::int AS active_days_7d,
  max(created_at) AS last_page_view_at
FROM merchant_activity_events
WHERE organization_id = $1::uuid AND kind = 'page_view' AND created_at > now() - interval '7 days'`,

  topPages: `
SELECT path, count(*)::int AS views
FROM merchant_activity_events
WHERE organization_id = $1::uuid AND kind = 'page_view' AND created_at > now() - interval '7 days'
GROUP BY path ORDER BY views DESC LIMIT 10`,

  recentActivity: `
SELECT id, user_id, store_id, source, kind, name, path, detail, release, created_at
FROM merchant_activity_events
WHERE organization_id = $1::uuid ORDER BY created_at DESC LIMIT 50`,

  recentErrors: `
SELECT id, user_id, store_id, source, kind, name, path, detail, release, created_at
FROM merchant_activity_events
WHERE organization_id = $1::uuid AND kind IN ${ERROR_KINDS_SQL}
ORDER BY created_at DESC LIMIT 25`,

  deadLetters: `
SELECT dl.store_id, dl.kind, dl.status, dl.failure_class, dl.error_code, dl.attempts,
  dl.first_failed_at, dl.last_failed_at, dl.next_retry_at
FROM operation_dead_letters dl JOIN stores s ON s.id = dl.store_id
WHERE s.organization_id = $1::uuid AND dl.resolved_at IS NULL
ORDER BY dl.last_failed_at DESC NULLS LAST LIMIT 25`,

  webhookSummary: `
SELECT w.status, count(*)::int AS count
FROM webhook_deliveries w JOIN stores s ON s.id = w.store_id
WHERE s.organization_id = $1::uuid AND w.received_at > now() - interval '7 days'
GROUP BY w.status`,

  webhookFailures: `
SELECT w.store_id, w.topic, w.status, left(w.last_error, 300) AS last_error, w.failed_at, w.attempt_count
FROM webhook_deliveries w JOIN stores s ON s.id = w.store_id
WHERE s.organization_id = $1::uuid AND w.failed_at IS NOT NULL
ORDER BY w.failed_at DESC LIMIT 10`,

  lifecycle: `
SELECT e.store_id, e.event_type, e.from_state, e.to_state, e.reason_code, e.source, e.observed_at
FROM integration_lifecycle_events e JOIN stores s ON s.id = e.store_id
WHERE s.organization_id = $1::uuid ORDER BY e.observed_at DESC NULLS LAST LIMIT 20`,

  subscription: `
SELECT plan, billing_cycle, status, trial_ends_at, current_period_end, cancelled_at
FROM subscriptions WHERE organization_id = $1::uuid`,

  supportViews: `
SELECT id, actor, reason, created_at, expires_at, revoked_at, last_used_at, request_count
FROM support_access_grants WHERE organization_id = $1::uuid ORDER BY created_at DESC LIMIT 10`,

  activity: `
SELECT id, user_id, store_id, source, kind, name, path, detail, release, created_at
FROM merchant_activity_events
WHERE organization_id = $1::uuid
  AND ($2::text IS NULL OR kind = $2::text)
  AND ($3::timestamptz IS NULL OR created_at < $3::timestamptz)
ORDER BY created_at DESC LIMIT $4::int`,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVITY_KINDS = new Set(['page_view', 'action', 'client_error', 'api_error', 'server_error']);

function db() {
  return dbConfig.prisma;
}

function query(sql, ...params) {
  return db().$queryRawUnsafe(sql, ...params);
}

/** A missing optional table (before its migration ran) reads as empty. */
async function optional(promise) {
  try {
    return await promise;
  } catch (error) {
    const missing = error?.code === 'P2010' && /42P01|does not exist/i.test(String(error?.meta?.code || error?.message || ''))
      || /relation .* does not exist/i.test(String(error?.message || ''));
    if (missing) return [];
    throw error;
  }
}

function days(ms) {
  return Math.floor(ms / 86_400_000);
}

const LEVELS = { ok: 0, info: 0, pending: 1, warn: 2, fail: 3 };

function check(id, level, message) {
  return { id, level, message };
}

/** Verdicts for one workspace snapshot. Pure: easy to test and to diff. */
function computeChecks(snapshot, now = Date.now()) {
  const checks = [];
  const stores = snapshot.stores || [];
  if (!stores.length) {
    checks.push(check('store_connected', 'pending', 'No store connected yet.'));
  }

  for (const store of stores) {
    const label = store.shop_domain || store.id;
    const state = String(store.integration_state || 'unknown');
    if (['authorization_required', 'authorization_revoked', 'reconnect_failed'].includes(state) || !store.has_access_token
      || ['uninstalled', 'disconnected', 'inactive'].includes(String(store.status))) {
      checks.push(check(`store_connected:${label}`, 'fail', `${label}: not connected (${!store.has_access_token ? 'no access token' : state}). The merchant must reconnect.`));
    } else if (['needs_attention', 'reconnecting'].includes(state)) {
      checks.push(check(`store_connected:${label}`, 'warn', `${label}: connection ${state.replace(/_/g, ' ')}${store.integration_reason_code ? ` (${store.integration_reason_code})` : ''}.`));
    } else {
      checks.push(check(`store_connected:${label}`, 'ok', `${label}: connected.`));
    }

    if (store.refresh_token_expires_at) {
      const left = new Date(store.refresh_token_expires_at).getTime() - now;
      if (left <= 0) checks.push(check(`token:${label}`, 'fail', `${label}: Shopify refresh token expired; the merchant must reconnect.`));
      else if (left < 7 * 86_400_000) checks.push(check(`token:${label}`, 'warn', `${label}: Shopify refresh token expires in ${days(left)} days.`));
      else checks.push(check(`token:${label}`, 'ok', `${label}: Shopify token valid.`));
    }

    const sync = String(store.initial_sync_status || 'not_started');
    if (['completed', 'initial_completed'].includes(sync)) checks.push(check(`first_sync:${label}`, 'ok', `${label}: first sync complete.`));
    else if (sync === 'initial_completed_with_limitations') checks.push(check(`first_sync:${label}`, 'warn', `${label}: first sync complete with limitations (some data types not readable).`));
    else if (['running', 'queued', 'not_started'].includes(sync)) checks.push(check(`first_sync:${label}`, 'pending', `${label}: first sync ${sync.replace(/_/g, ' ')}.`));
    else checks.push(check(`first_sync:${label}`, 'fail', `${label}: first sync ${sync}${store.sync_error_code ? ` (${store.sync_error_code})` : ''}.`));

    const failing = (snapshot.sync_domains || []).filter((d) => d.store_id === store.id && String(d.status) === 'failed');
    if (failing.length) {
      checks.push(check(`data_types:${label}`, 'warn', `${label}: ${failing.length} data type(s) failing: ${failing.map((d) => `${d.domain}${d.error_code ? ` (${d.error_code})` : ''}`).join(', ')}.`));
    } else if ((snapshot.sync_domains || []).some((d) => d.store_id === store.id)) {
      checks.push(check(`data_types:${label}`, 'ok', `${label}: all data types syncing.`));
    }
  }

  const errors24h = (snapshot.activity?.summary || [])
    .filter((row) => ['client_error', 'api_error', 'server_error'].includes(row.kind))
    .reduce((sum, row) => sum + Number(row.last_24h || 0), 0);
  if (errors24h >= 20) checks.push(check('errors_24h', 'fail', `${errors24h} errors seen by this merchant in the last 24 hours.`));
  else if (errors24h > 0) checks.push(check('errors_24h', 'warn', `${errors24h} error(s) seen by this merchant in the last 24 hours.`));
  else checks.push(check('errors_24h', 'ok', 'No errors in the last 24 hours.'));

  const webhookFailures = (snapshot.webhooks?.summary || []).filter((row) => /fail|error|dead/i.test(String(row.status))).reduce((sum, row) => sum + Number(row.count || 0), 0);
  if (webhookFailures) checks.push(check('webhooks', 'warn', `${webhookFailures} failed Shopify webhook(s) in the last 7 days.`));

  const openDeadLetters = (snapshot.dead_letters || []).length;
  if (openDeadLetters) checks.push(check('background_jobs', 'warn', `${openDeadLetters} background job(s) failed and are waiting for retry or review.`));

  const lastSeen = (snapshot.members || []).map((m) => (m.last_seen_at ? new Date(m.last_seen_at).getTime() : 0)).reduce((a, b) => Math.max(a, b), 0);
  if (!lastSeen) checks.push(check('merchant_active', 'pending', 'The merchant has not signed in yet.'));
  else if (now - lastSeen > 7 * 86_400_000) checks.push(check('merchant_active', 'warn', `The merchant has not been back for ${days(now - lastSeen)} days.`));
  else checks.push(check('merchant_active', 'ok', `Last seen ${days(now - lastSeen) === 0 ? 'today' : `${days(now - lastSeen)} day(s) ago`}.`));

  return checks;
}

function verdict(checks) {
  const worst = checks.reduce((max, c) => Math.max(max, LEVELS[c.level] ?? 0), 0);
  return ['healthy', 'setting_up', 'needs_attention', 'broken'][worst];
}

/** What a store connection is worth for scopes: a list, never the raw string. */
function scopesOf(value) {
  return String(value || '').split(',').map((scope) => scope.trim()).filter(Boolean);
}

async function listMerchants({ search, limit = 100 } = {}) {
  const pattern = typeof search === 'string' && search.trim() ? `%${search.trim().replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
  const rows = await query(SQL.list, pattern, Math.min(500, Math.max(1, Number(limit) || 100)));
  return rows;
}

async function merchantSnapshot(organizationId, now = new Date()) {
  if (!UUID.test(String(organizationId || ''))) {
    throw Object.assign(new Error('organization id must be a UUID.'), { statusCode: 400, code: 'INVALID_ORGANIZATION_ID' });
  }
  const [organization] = await query(SQL.organization, organizationId);
  if (!organization) throw Object.assign(new Error('No workspace with that id.'), { statusCode: 404, code: 'WORKSPACE_NOT_FOUND' });

  const [
    members, stores, domains, findingsSummary, findingsRecent, sessions,
    activitySummary, activeDays, topPages, recentActivity, recentErrors,
    deadLetters, webhookSummary, webhookFailures, lifecycle, subscription, supportViews,
  ] = await Promise.all([
    query(SQL.members, organizationId),
    query(SQL.stores, organizationId),
    query(SQL.domains, organizationId),
    query(SQL.findingsSummary, organizationId),
    query(SQL.findingsRecent, organizationId),
    query(SQL.sessions, organizationId),
    optional(query(SQL.activitySummary, organizationId)),
    optional(query(SQL.activeDays, organizationId)),
    optional(query(SQL.topPages, organizationId)),
    optional(query(SQL.recentActivity, organizationId)),
    optional(query(SQL.recentErrors, organizationId)),
    query(SQL.deadLetters, organizationId),
    query(SQL.webhookSummary, organizationId),
    query(SQL.webhookFailures, organizationId),
    query(SQL.lifecycle, organizationId),
    query(SQL.subscription, organizationId),
    optional(query(SQL.supportViews, organizationId)),
  ]);

  const snapshot = {
    generated_at: now.toISOString(),
    organization,
    members,
    stores: stores.map((store) => ({ ...store, granted_scopes: scopesOf(store.granted_scopes) })),
    sync_domains: domains,
    findings: { summary: findingsSummary, recent: findingsRecent },
    sessions,
    activity: { summary: activitySummary, active_days_7d: activeDays[0]?.active_days_7d ?? 0, last_page_view_at: activeDays[0]?.last_page_view_at ?? null, top_pages_7d: topPages, recent: recentActivity },
    errors: recentErrors,
    dead_letters: deadLetters,
    webhooks: { summary: webhookSummary, recent_failures: webhookFailures },
    lifecycle,
    subscription: subscription[0] || null,
    support_views: supportViews,
  };
  snapshot.checks = computeChecks(snapshot, now.getTime());
  snapshot.verdict = verdict(snapshot.checks);
  return snapshot;
}

async function merchantActivity(organizationId, { kind, before, limit = 100 } = {}) {
  if (!UUID.test(String(organizationId || ''))) {
    throw Object.assign(new Error('organization id must be a UUID.'), { statusCode: 400, code: 'INVALID_ORGANIZATION_ID' });
  }
  const kindParam = kind && ACTIVITY_KINDS.has(String(kind)) ? String(kind) : null;
  const beforeDate = before ? new Date(before) : null;
  const beforeParam = beforeDate && !Number.isNaN(beforeDate.getTime()) ? beforeDate.toISOString() : null;
  return optional(query(SQL.activity, organizationId, kindParam, beforeParam, Math.min(500, Math.max(1, Number(limit) || 100))));
}

module.exports = {
  SQL,
  computeChecks,
  verdict,
  listMerchants,
  merchantSnapshot,
  merchantActivity,
};
