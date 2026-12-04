'use strict';
const { FUNNEL_FINDING_TYPES } = require('./funnelFindingContract');
const allowedStatuses = new Set(['acknowledged', 'resolved', 'dismissed']);
const allowedTypes = new Set([
  'integration_failure',
  'revenue_change',
  'order_volume_change',
  'returning_customer_change',
  'refund_increase',
  'no_recent_orders',
  'storefront_domain_unconfigured',
  'products_unpublished_or_unavailable',
  'no_recorded_traffic',
  'traffic_without_orders',
  'abandoned_checkouts_open',
  'inventory_stockouts',
  'active_products_zero_price',
  'unfulfilled_orders_backlog',
  'no_storefront_events',
  ...FUNNEL_FINDING_TYPES,
]);
const allowedSeverity = new Set(['low', 'medium', 'high', 'critical']);
const uuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

async function persistVerifiedFindings(prisma, organizationId, findings) {
  let saved = 0;
  for (const candidate of findings) {
    if (!allowedTypes.has(candidate.type) || !allowedSeverity.has(candidate.severity) ||
        candidate.scope?.organizationId !== organizationId || !uuid(candidate.scope?.storeId) ||
        !candidate.evidence || candidate.evidence.verified !== true) continue;
    // Recheck store ownership, even when callers are trusted internal code.
    const store = await prisma.stores.findFirst({
      where: { id: candidate.scope.storeId, organization_id: organizationId },
      select: { id: true },
    });
    if (!store) continue;
    await prisma.intelligence_findings.upsert({
      where: { organization_id_dedupe_key: { organization_id: organizationId, dedupe_key: candidate.dedupe_key } },
      create: {
        organization_id: organizationId, store_id: store.id, type: candidate.type,
        severity: candidate.severity, title: candidate.title, description: candidate.description,
        evidence: candidate.evidence, action: candidate.action || undefined,
        dedupe_key: candidate.dedupe_key,
      },
      update: { severity: candidate.severity, title: candidate.title, description: candidate.description,
        evidence: candidate.evidence, action: candidate.action || null, updated_at: new Date() },
    });
    // A condition that was cleared and is observed again is a new occurrence:
    // reopen it. Merchant decisions (resolved, dismissed) are never reopened.
    if (typeof prisma.intelligence_findings.updateMany === 'function') {
      const reopenedAt = new Date();
      await prisma.intelligence_findings.updateMany({
        where: { organization_id: organizationId, dedupe_key: candidate.dedupe_key, status: 'cleared' },
        data: { status: 'open', cleared_at: null, acknowledged_at: null, detected_at: reopenedAt, updated_at: reopenedAt },
      });
    }
    saved++;
  }
  return saved;
}

// Types whose detectors report a positive "evaluated, not present" result
// (intelligenceFindingsAggregator `cleared`). Anything else is never cleared.
const clearableTypes = new Set([
  'abandoned_checkouts_open',
  'inventory_stockouts',
  'active_products_zero_price',
  'storefront_domain_unconfigured',
]);

/**
 * Close open findings whose condition was re-evaluated on fresh, complete data
 * and is no longer present. `cleared` is a system status, distinct from the
 * merchant's `resolved` (nothing was fixed by anyone; the evidence changed) and
 * `dismissed`. Only open/acknowledged rows move; merchant decisions are kept.
 */
async function clearUnobservedFindings(prisma, organizationId, evaluation) {
  const items = Array.isArray(evaluation?.cleared) ? evaluation.cleared : [];
  if (!items.length || typeof prisma?.intelligence_findings?.updateMany !== 'function') return 0;
  const reported = new Set((evaluation.findings || []).map(item => item?.dedupe_key).filter(Boolean));
  let cleared = 0;
  for (const item of items) {
    if (!clearableTypes.has(item?.type) || !uuid(item?.storeId) ||
        item.dedupe_key !== `${item.type}:${item.storeId}:current` || reported.has(item.dedupe_key)) continue;
    const stamp = new Date();
    const result = await prisma.intelligence_findings.updateMany({
      where: {
        organization_id: organizationId, store_id: item.storeId, type: item.type,
        dedupe_key: item.dedupe_key, status: { in: ['open', 'acknowledged'] },
      },
      data: { status: 'cleared', cleared_at: stamp, updated_at: stamp },
    });
    cleared += Number(result?.count) || 0;
  }
  return cleared;
}
async function listFindings(prisma, organizationId, { status = 'open', limit = 25 } = {}) {
  const where = { organization_id: organizationId };
  if (status === 'active') where.status = { in: ['open', 'acknowledged'] };
  else if (status !== 'all') where.status = status;
  return prisma.intelligence_findings.findMany({
    where, orderBy: [{ detected_at: 'desc' }], take: Math.min(Math.max(Number(limit) || 25, 1), 100),
    select: { id: true, store_id: true, type: true, severity: true, status: true,
      title: true, description: true, evidence: true, action: true, detected_at: true,
      dedupe_key: true, updated_at: true,
      acknowledged_at: true, resolved_at: true, dismissed_at: true, cleared_at: true },
  });
}
async function changeFindingStatus(prisma, organizationId, id, status) {
  if (!uuid(id) || !allowedStatuses.has(status)) return { invalid: true };
  const stamp = new Date();
  const update = { status, updated_at: stamp };
  if (status === 'acknowledged') update.acknowledged_at = stamp;
  if (status === 'resolved') update.resolved_at = stamp;
  if (status === 'dismissed') update.dismissed_at = stamp;
  const result = await prisma.intelligence_findings.updateMany({
    where: { id, organization_id: organizationId, status: { in: ['open', 'acknowledged'] } },
    data: update,
  });
  return { changed: result.count === 1 };
}
module.exports = { persistVerifiedFindings, clearUnobservedFindings, listFindings, changeFindingStatus };
