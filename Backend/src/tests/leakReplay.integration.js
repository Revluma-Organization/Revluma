'use strict';
// Real-PostgreSQL regression for the revenue-leak replay harness (Phase 0).
//
// Requires a disposable local database (never production):
//   CREATE DATABASE revluma_rc;
//   DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/revluma_rc?schema=public
//   RELEASE_CANDIDATE_ISOLATED_DB=true node src/tests/leakReplay.integration.js
//
// Scenarios: every probe runs against the real schema and finds its seeded
// leak; recorded-mode scoring and the persisted precision ledger; a false
// positive on a store whose data rules the leak out; a failing probe is
// isolated by its savepoint; evaluate mode runs the real detectors inside
// the read-only snapshot (proving they never write); the scheduled job picks
// active stores and stores mid-sync after a completed sync, runs both modes
// once per gap and prunes old runs; and the snapshot opens correctly through a
// pgbouncer-mode client, as production connects through Supavisor.

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { prisma } = require('../configs/database');
const { runReplay, PROBE_STATUS, CLASSIFICATION, DETECTION } = require('../services/leakProgram/replayHarness');
const { runScheduledReplays } = require('../services/leakProgram/replayJob');
const { listProbes, KINDS } = require('../services/leakProgram/groundTruthProbes');
const { buildLeakFixture } = require('./fixtures/leakGroundTruthFixture');

const url = String(process.env.DATABASE_URL || '');
if (process.env.RELEASE_CANDIDATE_ISOLATED_DB !== 'true' || !/@127\.0\.0\.1:5432\/revluma_rc\b/.test(url)) {
  throw new Error('Disposable localhost revluma_rc PostgreSQL and explicit opt-in required');
}

const results = [];
function record(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => results.push({ name, ok: true }))
    .catch((error) => results.push({ name, ok: false, error }));
}

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date();
const AS_OF = new Date(NOW.getTime() - 60 * 1000);
const LEAK_PROBES = listProbes().filter((p) => p.kind === KINDS.LEAK);

async function main() {
  const suffix = randomUUID().slice(0, 8);
  const userId = randomUUID();
  const orgId = randomUUID();
  const storeId = randomUUID();
  const cleanStoreId = randomUUID();
  const syncingStoreId = randomUUID();
  const neverSyncedStoreId = randomUUID();
  const allStoreIds = [storeId, cleanStoreId, syncingStoreId, neverSyncedStoreId];
  const customerIds = Array.from({ length: 12 }, () => randomUUID());
  const findingIds = [];

  let fixture = { tables: {} };
  const finding = async (store, type, extra = {}) => {
    const row = await prisma.intelligence_findings.create({
      data: {
        organization_id: orgId, store_id: store, type, severity: 'medium', title: type, description: 'rc', evidence: {},
        dedupe_key: `${type}:${store}:${randomUUID()}`, detected_at: new Date(AS_OF.getTime() - DAY), ...extra,
      },
      select: { id: true },
    });
    findingIds.push(row.id);
    return row.id;
  };

  try {
    await prisma.users.create({ data: { id: userId, full_name: 'Leak RC', email: `leak-rc-${suffix}@example.invalid`, password_hash: 'x' } });
    await prisma.organizations.create({ data: { id: orgId, owner_id: userId, company_name: `Leak RC ${suffix}`, slug: `leak-rc-${suffix}`, industry: 'test', country: 'NG' } });
    await prisma.stores.createMany({
      data: [
        { id: storeId, organization_id: orgId, platform: 'shopify', shop_domain: `leak-rc-${suffix}.myshopify.com`, status: 'active', last_synced_at: NOW },
        { id: cleanStoreId, organization_id: orgId, platform: 'shopify', shop_domain: `leak-rc-clean-${suffix}.myshopify.com`, status: 'inactive' },
        // Mid-sync after an earlier completed sync: graded. Mid first sync: not.
        { id: syncingStoreId, organization_id: orgId, platform: 'shopify', shop_domain: `leak-rc-syncing-${suffix}.myshopify.com`, status: 'syncing', last_synced_at: NOW },
        { id: neverSyncedStoreId, organization_id: orgId, platform: 'shopify', shop_domain: `leak-rc-first-${suffix}.myshopify.com`, status: 'syncing' },
      ],
    });
    await prisma.customers.createMany({
      data: customerIds.map((id, i) => ({ id, store_id: storeId, external_id: `leak-cust-${suffix}-${i}`, email: `leak-cust-${suffix}-${i}@example.invalid` })),
    });
    fixture = buildLeakFixture({ storeId, organizationId: orgId, customerIds, asOf: AS_OF });
    for (const [table, rows] of Object.entries(fixture.tables)) {
      await prisma[table].createMany({ data: rows });
    }
    // The clean store has a healthy checkout sync and no open checkouts.
    await prisma.store_sync_domain_states.create({
      data: { store_id: cleanStoreId, domain: 'abandoned_checkouts', status: 'ok', records_discovered: 0, pagination_complete: true, last_succeeded_at: NOW, checkpoint: {} },
    });

    await record('every probe runs on the real schema and finds its seeded leak', async () => {
      const replay = await runReplay(prisma, { storeId, asOf: AS_OF, mode: 'recorded', trigger: 'test', persist: false, now: () => NOW });
      assert.equal(replay.run_id, null);
      const bad = replay.probe_results.filter((p) => p.status !== PROBE_STATUS.PRESENT);
      assert.deepEqual(bad.map((p) => `${p.probe_id}:${p.status}:${p.error_code || ''}`), []);
      assert.equal(replay.probe_results.length, listProbes().length);
      assert.equal(replay.summary.present_leaks, LEAK_PROBES.length);
      assert.equal(replay.summary.failed_probes, 0);
      assert.equal(replay.summary.integrity_defects.length, listProbes().length - LEAK_PROBES.length);
      const byId = Object.fromEntries(replay.probe_results.map((p) => [p.probe_id, p]));
      assert.equal(byId.open_abandoned_checkouts.metrics.open_checkouts, 12);
      assert.equal(byId.open_abandoned_checkouts.metrics.marked_unavailable, 12);
      assert.deepEqual(byId.open_abandoned_checkouts.money, { low: 120, likely: 120, high: 120, currency: 'USD', basis: 'recorded_cart_value' });
      assert.equal(byId.discount_dependence.metrics.discounted, 10);
      assert.equal(byId.payment_declines.metrics.failed, 2);
      assert.equal(byId.inventory_stockouts.metrics.out_of_stock_variants, 1);
      assert.equal(byId.traffic_to_unavailable_products.metrics.unavailable_handles, 1);
      assert.equal(byId.integrity_refund_transactions_unread.metrics.refund_transactions, 2);
      assert.equal(byId.integrity_refund_transactions_unread.metrics.readable_by_detector, 1);
      assert.equal(byId.refund_rate_elevated.metrics.refunded, 40);
      assert.equal(byId.non_buying_traffic_segment.metrics.segments[0].value, 'China');
      // Phase 5 pixel probes: one refused store code in 3 checkouts (one counted by session), one delivery error in 3.
      assert.equal(byId.pixel_discount_code_refused.metrics.pixel_checkouts, 3);
      assert.equal(byId.pixel_discount_code_refused.metrics.top_code_checkouts, 3);
      assert.equal(byId.pixel_checkout_error_recurring.metrics.top_error_type, 'DELIVERY_ERROR');
      assert.equal(byId.pixel_checkout_error_recurring.metrics.top_error_checkouts, 3);
    });

    await record('recorded mode scores stored findings and persists the precision ledger', async () => {
      await finding(storeId, 'inventory_stockouts');
      await finding(storeId, 'active_products_zero_price');
      await finding(storeId, 'unfulfilled_orders_backlog', { status: 'cleared', cleared_at: new Date(AS_OF.getTime() + DAY) });
      await finding(storeId, 'abandonment_payment_failures', { status: 'cleared', cleared_at: new Date(AS_OF.getTime() - 3600_000) });
      const replay = await runReplay(prisma, { storeId, asOf: AS_OF, mode: 'recorded', trigger: 'test', now: () => NOW });
      // The finding cleared after as-of was still open then; the one cleared before was not.
      assert.deepEqual(replay.findings.map((f) => f.type).sort(), ['active_products_zero_price', 'inventory_stockouts', 'unfulfilled_orders_backlog']);
      assert.ok(replay.findings.every((f) => f.classification === CLASSIFICATION.TRUE_POSITIVE));
      assert.equal(replay.summary.true_positives, 3);
      assert.equal(replay.summary.false_positives, 0);
      assert.equal(replay.summary.precision, 1);
      assert.equal(replay.summary.detected_full, 3);
      assert.equal(replay.summary.detection_rate, Math.round((3 / LEAK_PROBES.length) * 10000) / 10000);
      const missed = replay.ground_truth.filter((g) => g.detection === DETECTION.MISSED).map((g) => g.probe_id);
      assert.ok(missed.includes('payment_declines'));
      assert.ok(missed.includes('open_abandoned_checkouts'));

      const run = await prisma.leak_replay_runs.findUnique({ where: { id: replay.run_id }, include: { leak_precision_ledger: true } });
      assert.equal(run.status, 'completed');
      assert.equal(run.mode, 'recorded');
      assert.equal(run.true_positives, 3);
      assert.equal(run.present_leaks, LEAK_PROBES.length);
      assert.equal(run.probe_results.length, listProbes().length);
      const ledger = Object.fromEntries(run.leak_precision_ledger.map((row) => [row.detector, row]));
      assert.equal(new Set(run.leak_precision_ledger.map((r) => r.detector)).size, run.leak_precision_ledger.length);
      assert.equal(ledger.inventory_stockouts.true_positives, 1);
      assert.equal(ledger.abandonment_payment_failures.false_negatives, 1);
      assert.equal(ledger.abandoned_checkouts_open.false_negatives, 1);
      assert.equal(ledger.abandoned_checkouts_open.certainty, 'deterministic');
    });

    await record('a finding contradicted by sufficient data is a false positive', async () => {
      await finding(cleanStoreId, 'abandoned_checkouts_open');
      const replay = await runReplay(prisma, { storeId: cleanStoreId, asOf: AS_OF, mode: 'recorded', trigger: 'test', now: () => NOW });
      const open = replay.probe_results.find((p) => p.probe_id === 'open_abandoned_checkouts');
      assert.equal(open.status, PROBE_STATUS.ABSENT);
      assert.equal(replay.findings.length, 1);
      assert.equal(replay.findings[0].classification, CLASSIFICATION.FALSE_POSITIVE);
      assert.equal(replay.summary.precision, 0);
      const row = await prisma.leak_precision_ledger.findFirst({ where: { run_id: replay.run_id, detector: 'abandoned_checkouts_open' } });
      assert.equal(row.false_positives, 1);
    });

    await record('a failing probe is isolated by its savepoint and the snapshot continues', async () => {
      const broken = { ...listProbes()[0], id: 'rc_broken_probe', sql: 'SELECT no_such_column FROM orders WHERE store_id = $1::uuid AND ordered_at < $2::timestamptz' };
      const probes = [broken, ...listProbes().slice(0, 3)];
      const replay = await runReplay(prisma, { storeId, asOf: AS_OF, mode: 'recorded', trigger: 'test', persist: false, probes, now: () => NOW });
      assert.equal(replay.probe_results[0].status, PROBE_STATUS.ERROR);
      assert.deepEqual(replay.probe_results.slice(1).map((p) => p.status), [PROBE_STATUS.PRESENT, PROBE_STATUS.PRESENT, PROBE_STATUS.PRESENT]);
      assert.equal(replay.summary.failed_probes, 1);
    });

    await record('evaluate mode runs the real detectors inside the read-only snapshot', async () => {
      const replay = await runReplay(prisma, { storeId, asOf: AS_OF, mode: 'evaluate', trigger: 'test', now: () => NOW });
      const run = await prisma.leak_replay_runs.findUnique({ where: { id: replay.run_id } });
      assert.equal(run.status, 'completed', `run ${run.status} ${run.error_code || ''}`);
      assert.equal(replay.summary.failed_probes, 0);
      assert.equal(replay.summary.present_leaks, LEAK_PROBES.length);
      for (const f of replay.findings) {
        assert.ok(Object.values(CLASSIFICATION).includes(f.classification), `${f.type} classified`);
        // Every leak probe is present here, so nothing can be refuted.
        assert.notEqual(f.classification, CLASSIFICATION.FALSE_POSITIVE, `${f.type} refuted`);
      }
      console.log(`  evaluate baseline: findings=${replay.summary.findings_count} tp=${replay.summary.true_positives} `
        + `detected_full=${replay.summary.detected_full}/${replay.summary.present_leaks} types=${replay.findings.map((f) => f.type).join(',')}`);
    });

    await record('the scheduled job runs both modes once per gap and prunes old runs', async () => {
      const old = await prisma.leak_replay_runs.create({
        data: { store_id: storeId, mode: 'recorded', trigger: 'scheduled', status: 'completed', as_of: new Date(NOW.getTime() - 200 * DAY), probe_set_version: 1, created_at: new Date(NOW.getTime() - 200 * DAY) },
        select: { id: true },
      });
      const selected = new Set();
      const ours = (replay) => (prisma2, args) => {
        selected.add(args.storeId);
        return args.storeId === storeId ? replay(prisma2, args) : Promise.resolve({ skipped: true });
      };
      const first = await runScheduledReplays(prisma, { now: NOW, replay: ours(runReplay) });
      assert.ok(selected.has(storeId), 'active store is graded');
      assert.ok(selected.has(syncingStoreId), 'a store mid-sync after a completed sync is graded');
      assert.ok(!selected.has(cleanStoreId), 'inactive store is not graded');
      assert.ok(!selected.has(neverSyncedStoreId), 'a store in its first sync is not graded');
      assert.ok(first.pruned >= 1);
      assert.equal(await prisma.leak_replay_runs.count({ where: { id: old.id } }), 0);
      const scheduled = await prisma.leak_replay_runs.findMany({ where: { store_id: storeId, trigger: 'scheduled' }, select: { mode: true, status: true } });
      assert.deepEqual(scheduled.map((r) => `${r.mode}:${r.status}`).sort(), ['evaluate:completed', 'recorded:completed']);
      await runScheduledReplays(prisma, { now: new Date(NOW.getTime() + 3600_000), replay: ours(runReplay) });
      assert.equal(await prisma.leak_replay_runs.count({ where: { store_id: storeId, trigger: 'scheduled' } }), 2, 'second tick inside the gap is skipped');
      assert.equal(await prisma.leak_replay_runs.count({ where: { store_id: cleanStoreId, trigger: 'scheduled' } }), 0, 'inactive stores are not replayed');
    });

    await record('behind a pooler (pgbouncer=true) the snapshot opens repeatable-read and read-only', async () => {
      // Production reaches PostgreSQL through Supavisor with pgbouncer=true.
      // In that mode Prisma sends DEALLOCATE ALL right after BEGIN, which takes
      // a snapshot, so a raw SET TRANSACTION ISOLATION LEVEL then fails with
      // SQLSTATE 25001. The first production replay failed exactly so.
      const { PrismaClient } = require('@prisma/client');
      const pooled = new PrismaClient({ datasourceUrl: `${url}${url.includes('?') ? '&' : '?'}pgbouncer=true` });
      try {
        // Control: this client really reproduces the pooler's statement order.
        await assert.rejects(
          pooled.$transaction(async (tx) => { await tx.$executeRawUnsafe('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ'); }),
          (error) => error?.code === 'P2010' && (error?.meta?.code === '25001' || /25001/.test(String(error?.message))),
          'raw isolation change after DEALLOCATE ALL must fail with 25001',
        );
        const replay = await runReplay(pooled, { storeId, asOf: AS_OF, mode: 'evaluate', trigger: 'test', now: () => NOW });
        const run = await pooled.leak_replay_runs.findUnique({ where: { id: replay.run_id } });
        assert.equal(run.status, 'completed', `run ${run.status} ${run.error_code || ''}`);
        assert.deepEqual(replay.summary.transaction, { isolation: 'repeatable read', read_only: true });
        assert.equal(replay.summary.failed_probes, 0);
        assert.equal(replay.summary.present_leaks, LEAK_PROBES.length);
      } finally {
        await pooled.$disconnect().catch(() => {});
      }
    });
  } finally {
    await prisma.leak_replay_runs.deleteMany({ where: { store_id: { in: allStoreIds } } });
    await prisma.intelligence_findings.deleteMany({ where: { id: { in: findingIds } } });
    for (const table of Object.keys(fixture.tables).reverse()) {
      await prisma[table].deleteMany({ where: { store_id: { in: [storeId, cleanStoreId] } } });
    }
    await prisma.customers.deleteMany({ where: { store_id: storeId } });
    await prisma.stores.deleteMany({ where: { id: { in: allStoreIds } } });
    await prisma.organizations.deleteMany({ where: { id: orgId } });
    await prisma.users.deleteMany({ where: { id: userId } });
  }

  const failed = results.filter((r) => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? 'ok' : 'FAIL'} - ${r.name}`);
    if (!r.ok) console.log(`  ${String((r.error && r.error.stack) || r.error).split('\n').slice(0, 8).join('\n  ')}`);
  }
  console.log(`leak-replay RC: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exit(1);
}

main()
  .catch((err) => { console.error(err); process.exit(1); })
  .finally(() => prisma.$disconnect().catch(() => {}));
