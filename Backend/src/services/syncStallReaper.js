'use strict';

// ============================================================================
// syncStallReaper.js  (Task 229 §3 — reliable execution / recovery)
//
// Fixes the production "stuck in running" defect: a per-resource row left in
// `running` (a hung GraphQL call, a crashed worker, an un-rewritten state) used
// to wedge its store in `initial_sync_status='running'` / `recovery_status=
// 'recovering'` forever — the read path could *derive* "stalled", but nothing
// ever *acted* on it, and the store's `syncing` status + fresh `updated_at`
// kept it out of the normal sync eligibility, so it self-perpetuated.
//
// This module is the actor. It:
//   1. Reaps a `running`/`starting` domain whose `last_attempted_at` is stale
//      (no worker progress beyond the stall window) into a terminal `failed`
//      state classified as transient, preserving the record counts and
//      checkpoint so it becomes safely retryable (bounded).
//   2. Re-derives the store's canonical sync status from the (now updated)
//      resource ledger via syncStateContract.deriveStoreSyncStatus, and persists
//      it when it reaches a terminal state — so the store leaves "running" and
//      lands on initial_completed / initial_completed_with_limitations / failed.
//   3. Closes the recovery lifecycle (recovering -> completed/required) and
//      clears the stale job id, so the "job already running" guard cannot
//      re-wedge the store.
//
// Safety:
//   - Only stores that are currently IN-FLIGHT (queued/starting/running) are
//     reconciled; already-terminal stores are never regressed.
//   - A `running` domain with a FRESH heartbeat (recent last_attempted_at) is
//     left alone based on the recorded timestamps; this is not a worker lease.
//   - Tenant isolation: every write is scoped to a single store id.
//   - The store.status is only ever promoted 'syncing' -> 'active', never
//     demoted.
// ============================================================================

const C = require('./syncStateContract');
const { snapshot, recordStaleFailure } = require('./syncDomainState');
const { REQUIRED_INITIAL_RESOURCES } = require('./integrationDiagnostics');

// Matches the canonical running-stall window (REV-DEC-0021).
const DEFAULT_STALE_MS = 2 * 60 * 60 * 1000;

// Orphan window. A store sync always holds the `shopify:sync:<store>` lease
// (heartbeat every 5 min, TTL 15 min) for its whole run. When that lease is
// gone, nothing is executing the sync any more: the worker was restarted (a
// deploy), crashed, or released the lease on shutdown. A `running` row of such
// a store is orphaned, and waiting the full 2 h stall window only leaves the
// merchant looking at a sync that will never finish. The short grace below
// protects the few quick writers that mark a domain running outside the store
// sync (a funnel refresh, a webhook-triggered refresh).
const DEFAULT_ORPHAN_GRACE_MS = 5 * 60 * 1000;
const ORPHAN_CODE = 'SYNC_INTERRUPTED';
const ORPHAN_DETAILS = 'The synchronization worker stopped before this resource finished (for example a restart); it will be retried';

// Must stay equal to shopifySync.syncLeaseKey (asserted in tests). Kept local so
// the reaper does not load the whole sync engine.
function syncLeaseKey(storeId) {
  return `shopify:sync:${storeId}`;
}

const REQUIRED_SET = new Set(REQUIRED_INITIAL_RESOURCES);

// The D4 honesty refinement runs on a LARGER batch than in-flight reaping so a
// recently-misreported terminal store is corrected promptly instead of being
// throttled behind the 20-oldest in-flight batch for many 5-minute passes.
const DEFAULT_REFINE_LIMIT = 200;

function errCode(error) {
  return error?.code || error?.name || 'reaper_error';
}

function toMs(value) {
  if (value == null) return null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isNaN(t) ? null : t;
  }
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
}

// --- PURE: which rows are stale-running and should be reaped? ---------------
function latestActivity(row) {
  const times = [row.last_attempted_at, row.last_checked_at, row.updated_at]
    .map(toMs).filter(t => t != null);
  return times.length ? Math.max(...times) : null;
}

function staleRunningDomains(rows, { now, staleMs = DEFAULT_STALE_MS, orphaned = false, orphanGraceMs = DEFAULT_ORPHAN_GRACE_MS } = {}) {
  const nowMs = now == null ? Date.now() : toMs(now);
  const list = Array.isArray(rows) ? rows : [];
  const out = [];
  for (const row of list) {
    if (!row) continue;
    const st = C.toCanonicalStatus(row.status, { scope: 'resource' });
    if (st !== C.RESOURCE_STATUS.RUNNING && st !== C.RESOURCE_STATUS.STARTING) continue;
    // A running domain with no recorded attempt time has been "running" since
    // it was written — use last_checked_at as a fallback timestamp, and if that
    // is also missing, it is stale by definition.
    const heartbeat = toMs(row.last_attempted_at) ?? toMs(row.last_checked_at);
    const stale = heartbeat == null || (nowMs - heartbeat) >= staleMs;
    // Orphaned (no live sync lease): reap once the row has been quiet for the
    // short grace window. Any write to the row (attempt, progress) counts.
    const activity = latestActivity(row);
    const orphan = orphaned && (activity == null || (nowMs - activity) >= orphanGraceMs);
    if (stale || orphan) out.push(row);
  }
  return out;
}

// Reap one stale-running domain: transition it to a transient, retryable
// terminal failure, preserving discovered/persisted counts + pagination so the
// recovery driver can retry it (bounded) or a future sync can complete it.
async function reapStaleDomain(db, storeId, row, { now, orphaned = false } = {}) {
  const at = now == null ? new Date() : new Date(now);
  return orphaned
    ? recordStaleFailure(storeId, row, at, db, { code: ORPHAN_CODE, details: ORPHAN_DETAILS })
    : recordStaleFailure(storeId, row, at, db);
}

// Whether a live store-sync lease exists. Unknown (lookup failed, or the db has
// no lease table) is treated as "held" so the reaper never acts on a guess.
async function syncLeaseHeld(db, storeId, { now } = {}) {
  try {
    if (!db?.coordination_leases || typeof db.coordination_leases.findUnique !== 'function') return true;
    const row = await db.coordination_leases.findUnique({ where: { lease_key: syncLeaseKey(storeId) } });
    if (!row) return false;
    const expires = toMs(row.expires_at);
    const nowMs = now == null ? Date.now() : toMs(now);
    return expires != null && expires > nowMs;
  } catch {
    return true;
  }
}

function inFlightWhere() {
  return {
    platform: 'shopify',
    initial_sync_status: { in: [C.SYNC_STATUS.QUEUED, C.SYNC_STATUS.STARTING, C.SYNC_STATUS.RUNNING] },
    status: { in: ['active', 'syncing', 'error'] },
  };
}

async function findInFlightStores(db, { limit = 20 } = {}) {
  return db.stores.findMany({
    where: inFlightWhere(),
    orderBy: { updated_at: 'asc' },
    take: Math.max(1, Math.trunc(limit) || 20),
  });
}

// Bounded finder for the D4 honesty refinement: stores that the completion path
// marked a clean `completed` even though their resource ledger has a
// terminally-failed or partial (degraded) domain. Those must read as
// initial_completed_with_limitations (or failed), never a bare "completed".
// Idempotent + convergent: once a store is refined to a with-limitations status
// it no longer matches `initial_sync_status = completed`, so it is not re-worked.
async function findMisreportedTerminalStores(db, { limit = 20 } = {}) {
  const cap = Math.max(1, Math.trunc(limit) || 20);
  const withFailures = await db.store_sync_domain_states.findMany({
    where: { status: { in: ['failed', 'degraded'] } },
    select: { store_id: true },
    distinct: ['store_id'],
    orderBy: { store_id: 'asc' },
    take: 1000,
  });
  const storeIds = [...new Set(withFailures.map(r => r.store_id))].slice(0, cap * 3);
  if (storeIds.length === 0) return [];
  return db.stores.findMany({
    where: {
      id: { in: storeIds },
      platform: 'shopify',
      // Match BOTH the legacy spelling ("completed", written by the pre-contract
      // completion path) and the canonical one ("initial_completed", written by
      // the reaper): a "clean completed" store regardless of how it was spelled.
      initial_sync_status: { in: ['completed', C.SYNC_STATUS.INITIAL_COMPLETED] },
      status: { in: ['active', 'syncing', 'error'] },
    },
    orderBy: { updated_at: 'asc' },
    take: cap,
  });
}

// Reconcile ONE store: reap stale-running domains, then drive to a terminal
// state if the ledger now supports one. Returns an audit-friendly result.
async function reconcileStore(db, store, rows, { now, staleMs = DEFAULT_STALE_MS, leaseHeld = true, orphanGraceMs = DEFAULT_ORPHAN_GRACE_MS } = {}) {
  const nowMs = now == null ? Date.now() : toMs(now);
  const orphaned = leaseHeld === false;
  const result = {
    store_id: store.id,
    previous_status: C.toCanonicalStatus(store.initial_sync_status, { scope: 'sync' }),
    reaped: [],
    orphaned,
    derived_status: null,
    changed: false,
  };

  // (1) Reap stale-running domains (and, when no worker holds the sync lease,
  //     orphaned ones after the short grace window).
  const toReap = staleRunningDomains(rows, { now: nowMs, staleMs, orphaned, orphanGraceMs });
  for (const row of toReap) {
    const ok = await reapStaleDomain(db, store.id, row, { now: nowMs, orphaned });
    if (ok) result.reaped.push(row.domain);
  }

  // (2) Re-read the ledger so the derivation sees the reaped statuses.
  const freshRows = toReap.length ? await snapshot(store.id, db, { strict: true }) : rows;
  const withRequired = (freshRows || []).map(r => ({ ...r, required: REQUIRED_SET.has(r.domain) }));
  const derived = C.deriveStoreSyncStatus(withRequired, store.initial_sync_status, { stalledRunning: false });
  result.derived_status = derived.status;

  // (3) Persist a terminal state if (and only if) the ledger now supports one
  //     and it differs from what is stored. Never regress a terminal store.
  const isTerminal = C.SYNC_TERMINAL.includes(derived.status);
  const current = result.previous_status;
  const wasTerminal = C.SYNC_TERMINAL.includes(current);
  if (isTerminal && derived.status !== current) {
    const hasAuth = (derived.limitations || []).some(l => l.coverage === C.COVERAGE.UNAUTHORIZED);
    const data = {
      initial_sync_status: derived.status,
      current_sync_job_id: null,
      recovery_status: derived.status === C.SYNC_STATUS.FAILED ? (hasAuth ? 'required' : 'completed') : 'completed',
      sync_error_code: derived.status === C.SYNC_STATUS.FAILED ? 'INITIAL_SYNC_FAILED' : null,
    };
    // Only stamp completion time on a FRESH transition into a terminal state. A
    // refinement of an already-terminal store (e.g. completed -> completed with
    // limitations) preserves the real completion timestamp, not "now".
    if (!wasTerminal) data.sync_completed_at = new Date(nowMs);
    // Promote a stuck 'syncing' store back to 'active'; never demote.
    if (store.status === 'syncing') data.status = 'active';
    // Never terminalize or clear the job ID based on an obsolete store scan.
    // This protects a newly started job, but does not replace a resource lease.
    const saved = await db.stores.updateMany({
      where: {
        id: store.id, status: store.status,
        initial_sync_status: store.initial_sync_status,
        current_sync_job_id: store.current_sync_job_id ?? null,
        updated_at: store.updated_at ?? null,
      },
      data,
    });
    if (saved.count === 1) {
      result.changed = true;
      result.refined = wasTerminal;
      result.limitations = derived.limitations || [];
    }
  }
  return result;
}

// Scheduler entry: reconcile a bounded batch of in-flight stores, then a bounded
// batch of misreported terminal stores (D4 honesty refinement).
async function runReaper(db, { now, staleMs = DEFAULT_STALE_MS, orphanGraceMs = DEFAULT_ORPHAN_GRACE_MS, limit = 20, refine = true, refineLimit = DEFAULT_REFINE_LIMIT } = {}) {
  const results = [];
  const errors = [];

  // (A) In-flight reaping. Each phase's finder is guarded so a throw in one does
  //     not abort the other (previously an uncaught finder throw aborted the whole
  //     pass, including the honesty refinement). A finder failure is recorded in
  //     `errors` and the pass still returns the work it did complete.
  let stores = [];
  try {
    stores = await findInFlightStores(db, { limit });
  } catch (error) {
    errors.push({ phase: 'find_in_flight', error: errCode(error) });
  }
  let reapedTotal = 0;
  let terminalized = 0;
  for (const store of stores) {
    try {
      // strict: an unreadable ledger is a real, logged per-store error — not a
      // silent "preserved terminal" skip that would leave the store unrefined.
      const rows = await snapshot(store.id, db, { strict: true });
      const leaseHeld = await syncLeaseHeld(db, store.id, { now });
      // A store-level "running" with no running domain left and no live lease
      // (worker died between resources) is also orphaned: reconcileStore then
      // derives and persists the terminal state from the ledger.
      const res = await reconcileStore(db, store, rows, { now, staleMs, leaseHeld, orphanGraceMs });
      results.push(res);
      reapedTotal += res.reaped.length;
      if (res.changed) terminalized++;
    } catch (error) {
      errors.push({ phase: 'reap', store_id: store.id, error: errCode(error) });
      results.push({ store_id: store.id, error: errCode(error) });
    }
  }

  // (B) Bounded, idempotent refinement of already-terminal stores that the
  //     completion path overstated (marked "completed" despite a failed/partial
  //     domain). Reuses reconcileStore: no running domains to reap, so it simply
  //     re-derives and refines the canonical status (preserving the real
  //     completion timestamp). Runs on a larger batch (refineLimit) than in-flight
  //     reaping so a recently-misreported store is corrected promptly.
  let refined = 0;
  let refineConsidered = 0;
  if (refine) {
    let terminalStores = [];
    try {
      terminalStores = await findMisreportedTerminalStores(db, { limit: refineLimit });
      refineConsidered = terminalStores.length;
    } catch (error) {
      errors.push({ phase: 'find_misreported', error: errCode(error) });
    }
    for (const store of terminalStores) {
      try {
        const rows = await snapshot(store.id, db, { strict: true });
        const res = await reconcileStore(db, store, rows, { now, staleMs });
        if (res.changed) {
          results.push(res);
          if (res.refined) refined++;
        }
      } catch (error) {
        errors.push({ phase: 'refine', store_id: store.id, error: errCode(error) });
        results.push({ store_id: store.id, error: errCode(error) });
      }
    }
  }

  return {
    considered: stores.length,
    reaped_domains: reapedTotal,
    terminalized_stores: terminalized,
    refined_stores: refined,
    refine_considered: refineConsidered,
    errors,
    results,
  };
}

module.exports = {
  DEFAULT_STALE_MS,
  DEFAULT_ORPHAN_GRACE_MS,
  ORPHAN_CODE,
  syncLeaseKey,
  syncLeaseHeld,
  REQUIRED_SET,
  staleRunningDomains,
  reapStaleDomain,
  inFlightWhere,
  findInFlightStores,
  findMisreportedTerminalStores,
  reconcileStore,
  runReaper,
};
