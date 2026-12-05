'use strict';

/**
 * When is a store due for a sync pass?
 *
 * The `syncing` branch is the one that matters. A store whose sync is genuinely
 * in progress must not be picked up again, or two runs fight over the same job
 * id: the later run overwrites `current_sync_job_id`, the earlier one's
 * completion `updateMany` matches nothing, and it exits as `stale`. The store
 * then sits in `syncing` forever while the counter climbs.
 *
 * That is exactly what happened in production: one store reached
 * `sync_attempt_count = 1498`, re-entered every 20 minutes, and never completed
 * — so it never reached `status: 'active'`, and every screen that gates on an
 * active store showed an incomplete setup.
 *
 * The fix is to only treat a `syncing` row as abandoned when nothing has written
 * to it for far longer than a healthy run takes. A store's own sync advances
 * `updated_at` as each domain lands, so a live run refreshes its lease simply by
 * making progress. Twenty minutes was too tight: a full first pass covers ~35
 * domains (products with nested media, orders, customers, metafields, inventory,
 * locations, transactions, fulfilments, refunds, policies, navigation, markets,
 * publications, metaobjects…), any of which can be slow or throttled.
 *
 * Two hours is deliberately conservative. The cost of waiting is a delayed
 * retry; the cost of being too eager is an unbounded restart loop, which is
 * strictly worse because it can never converge.
 */

// Long enough that a run making real progress is never displaced, short enough
// that a genuinely dead run is retried the same working day.
const STALE_SYNC_MS = 2 * 60 * 60 * 1000;

/**
 * A store that has failed this many times in a row without ever reaching
 * `active` is not going to succeed by being retried faster. It is surfaced to
 * the merchant as needing attention instead of being silently restarted.
 */
const MAX_CONSECUTIVE_SYNC_ATTEMPTS = 50;

function storeSyncEligibility(now = Date.now(), intervalMs = 15 * 60 * 1000) {
  return {
    platform: 'shopify',
    OR: [
      {
        // Never synced, or due on the normal interval.
        status: { in: ['active', 'error'] },
        OR: [{ last_synced_at: null }, { last_synced_at: { lte: new Date(now - intervalMs) } }],
      },
      {
        // Interrupted mid-run. Only after the stale window, and only while the
        // store has not already burned through its retry budget.
        status: 'syncing',
        updated_at: { lte: new Date(now - STALE_SYNC_MS) },
        // `sync_attempt_count` is `Int @default(0)` — required, never null. A
        // `{ sync_attempt_count: null }` branch is not merely redundant: Prisma
        // rejects `null` against a required column with
        // PrismaClientValidationError, which invalidated the *whole* findMany
        // and failed every store-sync pass. Never add one back.
        sync_attempt_count: { lt: MAX_CONSECUTIVE_SYNC_ATTEMPTS },
      },
    ],
  };
}

module.exports = { STALE_SYNC_MS, MAX_CONSECUTIVE_SYNC_ATTEMPTS, storeSyncEligibility };
