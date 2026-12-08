'use strict';
const { FUNNEL_FINDING_TYPES } = require('./funnelFindingContract');
const { LEAK_FINDING_TYPES } = require('./leakDetectorContract');
const { buildContract, validateContract, mergeRecurrence, contractOf, moneyAtRisk } = require('./findingContractV2');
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
  ...LEAK_FINDING_TYPES,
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
    // Finding contract v2 travels inside the evidence JSON (no schema
    // change). A finding whose contract does not validate is not persisted:
    // every stored finding states money with a method, or is typed non-money.
    const contract = candidate.contract || buildContract(candidate);
    if (!contract || validateContract(contract, candidate.type).length) continue;
    const existing = typeof prisma.intelligence_findings.findUnique === 'function'
      ? await prisma.intelligence_findings.findUnique({
          where: { organization_id_dedupe_key: { organization_id: organizationId, dedupe_key: candidate.dedupe_key } },
          select: { evidence: true },
        }).catch(() => null)
      : null;
    const previous = existing?.evidence && typeof existing.evidence === 'object' ? existing.evidence.contract_v2 : null;
    const evidence = { ...candidate.evidence, contract_v2: { ...contract, recurrence: mergeRecurrence(previous?.recurrence, contract.recurrence) } };
    await prisma.intelligence_findings.upsert({
      where: { organization_id_dedupe_key: { organization_id: organizationId, dedupe_key: candidate.dedupe_key } },
      create: {
        organization_id: organizationId, store_id: store.id, type: candidate.type,
        severity: candidate.severity, title: candidate.title, description: candidate.description,
        evidence, action: candidate.action || undefined,
        dedupe_key: candidate.dedupe_key,
      },
      update: { severity: candidate.severity, title: candidate.title, description: candidate.description,
        evidence, action: candidate.action || null, updated_at: new Date() },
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
// (intelligenceFindingsAggregator `cleared`). Comparative delta detectors
// (`revenue_change`, `order_volume_change`, `returning_customer_change`,
// `refund_increase`) and `no_storefront_events` stay out and are never cleared.
const clearableTypes = new Set([
  'integration_failure',
  'storefront_domain_unconfigured',
  'products_unpublished_or_unavailable',
  'no_recent_orders',
  'no_recorded_traffic',
  'traffic_without_orders',
  'abandoned_checkouts_open',
  'inventory_stockouts',
  'active_products_zero_price',
  'unfulfilled_orders_backlog',
  ...FUNNEL_FINDING_TYPES,
  ...LEAK_FINDING_TYPES,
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
  const rows = await prisma.intelligence_findings.findMany({
    where, orderBy: [{ detected_at: 'desc' }], take: Math.min(Math.max(Number(limit) || 25, 1), 100),
    select: { id: true, store_id: true, type: true, severity: true, status: true,
      title: true, description: true, evidence: true, action: true, detected_at: true,
      dedupe_key: true, updated_at: true,
      acknowledged_at: true, resolved_at: true, dismissed_at: true, cleared_at: true },
  });
  // Rows written before contract v2 get a derived contract on read, so every
  // listed finding carries one.
  return (rows || []).map(row => (row && typeof row === 'object' ? { ...row, contract: contractOf(row) } : row));
}

/**
 * Deduplicated money at risk for the organization's active findings, per
 * store and currency (finding contract v2, overlap groups never double count).
 */
async function getMoneyAtRisk(prisma, organizationId, { storeId = null } = {}) {
  const where = { organization_id: organizationId, status: { in: ['open', 'acknowledged'] } };
  if (uuid(storeId)) where.store_id = storeId;
  const rows = await prisma.intelligence_findings.findMany({
    where, take: 2000, orderBy: [{ detected_at: 'desc' }],
    select: { id: true, store_id: true, type: true, status: true, evidence: true, dedupe_key: true },
  });
  return moneyAtRisk(rows || []);
}

/**
 * Write the v2 contract into the evidence of active findings stored before
 * contract v2 existed, or whose stored contract no longer validates
 * (idempotent; rows that already carry a valid contract are left alone).
 * Pages through every active row by id. Returns the number of rows updated.
 */
async function backfillFindingContracts(prisma, { pageSize = 500, maxPages = 40 } = {}) {
  if (!prisma?.intelligence_findings || typeof prisma.intelligence_findings.findMany !== 'function') return 0;
  let updated = 0;
  let lastId = null;
  for (let page = 0; page < maxPages; page++) {
    const where = { status: { in: ['open', 'acknowledged'] } };
    if (lastId) where.id = { gt: lastId };
    const rows = await prisma.intelligence_findings.findMany({
      where, take: pageSize, orderBy: [{ id: 'asc' }],
      select: { id: true, type: true, evidence: true, action: true, updated_at: true },
    });
    for (const row of rows || []) {
      const evidence = row?.evidence && typeof row.evidence === 'object' && !Array.isArray(row.evidence) ? row.evidence : null;
      if (!evidence || !allowedTypes.has(row.type)) continue;
      if (evidence.contract_v2 && validateContract(evidence.contract_v2, row.type).length === 0) continue;
      const contract = buildContract(row);
      if (!contract || validateContract(contract, row.type).length) continue;
      // Optimistic guard: only write when the row has not changed since read.
      const result = await prisma.intelligence_findings.updateMany({
        where: { id: row.id, updated_at: row.updated_at },
        data: { evidence: { ...evidence, contract_v2: contract } },
      });
      updated += Number(result?.count) || 0;
    }
    if (!rows || rows.length < pageSize) break;
    lastId = rows[rows.length - 1].id;
  }
  return updated;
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
module.exports = { persistVerifiedFindings, clearUnobservedFindings, listFindings, changeFindingStatus, getMoneyAtRisk, backfillFindingContracts };
