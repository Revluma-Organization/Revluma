'use strict';

/**
 * Scheduled replay: once a day, grade the detectors for every connected store
 * in both modes (`evaluate`: what the current code flags now; `recorded`: what
 * the merchant is being shown now) and write the precision ledger. Old runs are
 * pruned after RETENTION_DAYS (ledger rows go with their run).
 */

const { runReplay, MODES, TRIGGERS } = require('./replayHarness');

const MIN_GAP_MS = 20 * 60 * 60 * 1000;
const RETENTION_DAYS = 180;
const MAX_STORES = 200;

async function runScheduledReplays(prisma, { now = new Date(), logger = null, replay = runReplay } = {}) {
  // 'active' only: a store that is 'syncing' has tables in flux, and without
  // a completed run it is simply picked up on the next tick.
  const stores = await prisma.stores.findMany({
    where: { status: 'active' },
    select: { id: true },
    orderBy: { id: 'asc' },
    take: MAX_STORES,
  });
  const result = { stores: stores.length, completed: 0, skipped: 0, failed: 0, pruned: 0 };
  for (const store of stores) {
    for (const mode of [MODES.EVALUATE, MODES.RECORDED]) {
      const recent = await prisma.leak_replay_runs.findFirst({
        where: { store_id: store.id, mode, trigger: TRIGGERS.SCHEDULED, status: 'completed', created_at: { gte: new Date(now.getTime() - MIN_GAP_MS) } },
        select: { id: true },
      });
      if (recent) { result.skipped += 1; continue; }
      try {
        await replay(prisma, { storeId: store.id, asOf: now, mode, trigger: TRIGGERS.SCHEDULED, persist: true });
        result.completed += 1;
      } catch (error) {
        result.failed += 1;
        logger?.warn?.('leak_replay_store_failed', { store_id: store.id, mode, error_type: error?.code || error?.name || 'unknown' });
      }
    }
  }
  const pruned = await prisma.leak_replay_runs.deleteMany({
    where: { created_at: { lt: new Date(now.getTime() - RETENTION_DAYS * 24 * 60 * 60 * 1000) } },
  });
  result.pruned = pruned?.count || 0;
  return result;
}

module.exports = { runScheduledReplays, MIN_GAP_MS, RETENTION_DAYS };
