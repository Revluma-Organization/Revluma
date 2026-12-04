'use strict';

// Replay harness (revenue-leak program, Phase 0): scoring rules, probe
// execution isolation, read-only snapshot, persistence of runs and the
// precision ledger, and the scheduled job.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MODES, TRIGGERS, PROBE_STATUS, CLASSIFICATION, DETECTION,
  runReplay, runProbes, scoreReplay, buildLedgerRows, normalizeProbeRow, normalizeFinding, findingMoney, jsonSafe, errorCodeOf,
} = require('../leakProgram/replayHarness');
const { runScheduledReplays } = require('../leakProgram/replayJob');
const { listProbes, getProbe, KNOWN_FINDING_TYPES, PROBE_SET_VERSION } = require('../leakProgram/groundTruthProbes');

const ORG = '11111111-1111-4111-8111-111111111111';
const STORE = '22222222-2222-4222-8222-222222222222';
const OTHER_STORE = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-12-04T15:30:00.000Z');

const result = (id, status, metrics = {}, money = null) => {
  const probe = getProbe(id);
  return {
    probe_id: id, probe_version: probe.version, kind: probe.kind, certainty: probe.certainty, fidelity: probe.fidelity,
    lifecycle_stage: probe.lifecycleStage, status, sufficient: status !== PROBE_STATUS.INSUFFICIENT, metrics, money, summary: null,
  };
};
const finding = (type, evidence = {}, storeId = STORE) => ({
  type, scope: { organizationId: ORG, storeId }, evidence: { storeId, ...evidence }, dedupe_key: `${type}:${storeId}:current`, title: type,
});

// ---------------------------------------------------------------- pure parts

test('normalizeProbeRow maps present/sufficient to a status and keeps metrics JSON-safe', () => {
  const probe = getProbe('open_abandoned_checkouts');
  const present = normalizeProbeRow(probe, { present: true, sufficient: false, open_checkouts: 2, open_value: 20.13, currencies: 1, currency: 'USD', marked_unavailable: 2n });
  assert.equal(present.status, PROBE_STATUS.PRESENT);
  assert.equal(present.metrics.marked_unavailable, 2);
  assert.deepEqual(present.money, { low: 20.13, likely: 20.13, high: 20.13, currency: 'USD', basis: 'recorded_cart_value' });
  assert.match(present.summary, /2 abandoned checkouts|2 open/);
  assert.equal(normalizeProbeRow(probe, { present: false, sufficient: true }).status, PROBE_STATUS.ABSENT);
  assert.equal(normalizeProbeRow(probe, { present: false, sufficient: false }).status, PROBE_STATUS.INSUFFICIENT);
  assert.equal(normalizeProbeRow(probe, { present: null, sufficient: null }).status, PROBE_STATUS.INSUFFICIENT);
  assert.equal(normalizeProbeRow(probe, { present: false, sufficient: true, open_value: 5, currency: 'USD', currencies: 1 }).money, null, 'no money when absent');
});

test('normalizeProbeRow survives a probe whose money or summary throws', () => {
  const probe = { ...getProbe('traffic_decline'), money: () => { throw new Error('x'); }, summary: () => { throw new Error('y'); } };
  const normalized = normalizeProbeRow(probe, { present: true, sufficient: true });
  assert.equal(normalized.money, null);
  assert.equal(normalized.summary, null);
});

test('jsonSafe converts BigInt, Decimal-like and Date values', () => {
  const decimal = { toNumber: () => 12.5, toFixed: () => '12.50' };
  assert.deepEqual(jsonSafe({ a: 5n, b: decimal, c: new Date('2026-01-01T00:00:00Z'), d: Number.NaN, e: [1n] }),
    { a: 5, b: 12.5, c: '2026-01-01T00:00:00.000Z', d: null, e: [1] });
});

test('findingMoney reads funnel estimates and open checkout value, only with a currency', () => {
  assert.deepEqual(findingMoney({ estimatedValue: 100, estimatedValueLow: 60, currency: 'USD' }), { low: 60, likely: 100, currency: 'USD' });
  assert.deepEqual(findingMoney({ openAbandonedValue: 20.13, currency: 'USD' }), { low: 20.13, likely: 20.13, currency: 'USD' });
  assert.equal(findingMoney({ openAbandonedValue: 20.13 }), null);
  assert.equal(findingMoney(null), null);
});

test('normalizeFinding accepts evaluated and persisted findings', () => {
  assert.equal(normalizeFinding(finding('inventory_stockouts')).store_id, STORE);
  assert.equal(normalizeFinding({ id: 'f1', type: 'inventory_stockouts', store_id: STORE, evidence: {} }).store_id, STORE);
  assert.equal(normalizeFinding({ type: 'funnel_stage_rate_drop', evidence: {} }).certainty, 'statistical');
  assert.equal(normalizeFinding({ type: 'inventory_stockouts' }).certainty, 'deterministic');
  assert.equal(normalizeFinding({}), null);
});

test('scoreReplay: full, partial and missed detection; detection rate counts full only', () => {
  const probeResults = [
    result('inventory_stockouts', PROBE_STATUS.PRESENT),
    result('store_conversion_critically_low', PROBE_STATUS.PRESENT),
    result('discount_dependence', PROBE_STATUS.PRESENT),
    result('refund_rate_elevated', PROBE_STATUS.ABSENT),
    result('integrity_pixel_not_live', PROBE_STATUS.PRESENT),
  ];
  const scored = scoreReplay({ probeResults, findings: [finding('inventory_stockouts'), finding('traffic_without_orders')] });
  const byId = Object.fromEntries(scored.groundTruth.map((g) => [g.probe_id, g]));
  assert.equal(byId.inventory_stockouts.detection, DETECTION.FULL);
  assert.deepEqual(byId.inventory_stockouts.detected_by, ['inventory_stockouts']);
  assert.equal(byId.store_conversion_critically_low.detection, DETECTION.PARTIAL);
  assert.equal(byId.discount_dependence.detection, DETECTION.MISSED);
  assert.equal(scored.summary.present_leaks, 3, 'integrity probes are not leaks');
  assert.equal(scored.summary.detected_full, 1);
  assert.equal(scored.summary.detected_partial, 1);
  assert.equal(scored.summary.missed, 1);
  assert.equal(scored.summary.detection_rate, 0.3333);
  assert.equal(scored.summary.detection_rate_any, 0.6667);
  assert.deepEqual(scored.summary.integrity_defects, ['integrity_pixel_not_live']);
  assert.equal(scored.summary.stages.inventory.detected_full, 1);
});

test('scoreReplay: true positive, false positive and unassessable findings', () => {
  const probeResults = [
    result('inventory_stockouts', PROBE_STATUS.PRESENT),
    result('refund_rate_elevated', PROBE_STATUS.ABSENT),
    result('zero_price_active_variants', PROBE_STATUS.INSUFFICIENT),
  ];
  const scored = scoreReplay({
    probeResults,
    findings: [
      finding('inventory_stockouts'),
      finding('refund_increase'),
      finding('active_products_zero_price'),
      finding('no_recent_orders'),
    ],
  });
  const byType = Object.fromEntries(scored.findings.map((f) => [f.type, f]));
  assert.equal(byType.inventory_stockouts.classification, CLASSIFICATION.TRUE_POSITIVE);
  assert.deepEqual(byType.inventory_stockouts.confirmed_by, ['inventory_stockouts']);
  assert.equal(byType.refund_increase.classification, CLASSIFICATION.FALSE_POSITIVE);
  assert.deepEqual(byType.refund_increase.refuted_by, ['refund_rate_elevated']);
  assert.equal(byType.active_products_zero_price.classification, CLASSIFICATION.UNASSESSABLE);
  assert.equal(byType.active_products_zero_price.reason, 'probe_insufficient');
  assert.equal(byType.no_recent_orders.classification, CLASSIFICATION.UNASSESSABLE);
  assert.equal(byType.no_recent_orders.reason, 'no_ground_truth_probe');
  assert.equal(scored.summary.precision, 0.5);
  assert.deepEqual(scored.summary.precision_deterministic, { true_positives: 1, false_positives: 1, precision: 0.5 });
  assert.deepEqual(scored.summary.precision_statistical, { true_positives: 0, false_positives: 0, precision: null });
});

test('scoreReplay: a segment finding is judged only by a probe that covers that segment', () => {
  const metrics = { segments: [{ value: 'China', sessions: 1572 }] };
  const china = finding('funnel_segment_conversion_gap', { dimension: 'session_country', dimensionValue: 'China' });
  const germany = { ...finding('funnel_segment_conversion_gap', { dimension: 'session_country', dimensionValue: 'Germany' }), dedupe_key: 'g' };
  const present = scoreReplay({ probeResults: [result('non_buying_traffic_segment', PROBE_STATUS.PRESENT, metrics)], findings: [china, germany] });
  assert.equal(present.findings[0].classification, CLASSIFICATION.TRUE_POSITIVE);
  assert.equal(present.findings[1].classification, CLASSIFICATION.UNASSESSABLE, 'Germany is outside ground truth, not wrong');
  assert.equal(present.groundTruth[0].detection, DETECTION.PARTIAL);
  const absent = scoreReplay({ probeResults: [result('non_buying_traffic_segment', PROBE_STATUS.ABSENT, { segments: [] })], findings: [china] });
  assert.equal(absent.findings[0].classification, CLASSIFICATION.UNASSESSABLE, 'the probe found no segment, so it cannot refute China');
});

test('scoreReplay: money error compares full-coverage findings with the recorded amount', () => {
  const money = { low: 20, likely: 20, high: 20, currency: 'USD', basis: 'recorded_cart_value' };
  const scored = scoreReplay({
    probeResults: [result('open_abandoned_checkouts', PROBE_STATUS.PRESENT, {}, money)],
    findings: [finding('abandoned_checkouts_open', { openAbandonedValue: 19, currency: 'USD' })],
  });
  assert.equal(scored.groundTruth[0].money_error, 0.05);
  assert.equal(scored.summary.money_error_mean, 0.05);
  assert.equal(scored.summary.money_compared, 1);
  const otherCurrency = scoreReplay({
    probeResults: [result('open_abandoned_checkouts', PROBE_STATUS.PRESENT, {}, money)],
    findings: [finding('abandoned_checkouts_open', { openAbandonedValue: 19, currency: 'EUR' })],
  });
  assert.equal(otherCurrency.groundTruth[0].money_error, null);
});

test('scoreReplay ignores results for probes outside the registry', () => {
  const scored = scoreReplay({ probeResults: [{ probe_id: 'retired_probe', kind: 'leak', status: PROBE_STATUS.PRESENT }], findings: [] });
  assert.equal(scored.summary.present_leaks, 0);
  assert.equal(scored.summary.detection_rate, null);
  assert.equal(scored.summary.precision, null);
});

test('buildLedgerRows: one row per known detector, false negatives and latest merchant feedback', () => {
  const scored = scoreReplay({
    probeResults: [result('inventory_stockouts', PROBE_STATUS.PRESENT), result('open_abandoned_checkouts', PROBE_STATUS.PRESENT)],
    findings: [finding('inventory_stockouts')],
  });
  const rows = buildLedgerRows({
    storeId: STORE,
    scored,
    feedbackRows: [
      { finding_id: 'a', finding_type: 'inventory_stockouts', verdict: 'incorrect', updated_at: new Date('2026-12-01') },
      { finding_id: 'a', finding_type: 'inventory_stockouts', verdict: 'correct', updated_at: new Date('2026-12-02') },
      { finding_id: 'b', finding_type: 'inventory_stockouts', verdict: 'unsure', updated_at: new Date('2026-12-02') },
    ],
  });
  assert.equal(rows.length, KNOWN_FINDING_TYPES.length);
  assert.equal(new Set(rows.map((r) => r.detector)).size, rows.length);
  const stock = rows.find((r) => r.detector === 'inventory_stockouts');
  assert.deepEqual([stock.findings_count, stock.true_positives, stock.false_positives, stock.false_negatives], [1, 1, 0, 0]);
  assert.deepEqual([stock.feedback_correct, stock.feedback_incorrect, stock.feedback_unsure], [1, 0, 1]);
  assert.deepEqual(stock.details.detected_probes, ['inventory_stockouts']);
  const open = rows.find((r) => r.detector === 'abandoned_checkouts_open');
  assert.equal(open.false_negatives, 1);
  assert.deepEqual(open.details.missed_probes, ['open_abandoned_checkouts']);
  assert.equal(rows.find((r) => r.detector === 'funnel_stage_rate_drop').certainty, 'statistical');
  for (const row of rows) assert.equal(row.verification_outcome, null);
});

test('buildLedgerRows adds a row for a finding type outside the known list', () => {
  const scored = scoreReplay({ probeResults: [], findings: [finding('future_detector_type')] });
  const rows = buildLedgerRows({ storeId: STORE, scored });
  assert.equal(rows.length, KNOWN_FINDING_TYPES.length + 1);
  assert.equal(rows.find((r) => r.detector === 'future_detector_type').unassessable, 1);
});

// ------------------------------------------------------------- probe running

function probeDb(rowsById, calls = [], txMode = { isolation: 'repeatable read', read_only: 'on' }) {
  return {
    calls,
    async $executeRawUnsafe(sql) { calls.push(sql); return 0; },
    async $queryRawUnsafe(sql, storeId, asOf) {
      if (/current_setting\('transaction_isolation'\)/.test(sql)) { calls.push('TRANSACTION MODE'); return [txMode]; }
      calls.push({ sql, storeId, asOf });
      const probe = listProbes().find((p) => p.sql === sql);
      const rows = rowsById[probe.id];
      if (rows instanceof Error) throw rows;
      return rows || [{ present: false, sufficient: true }];
    },
  };
}

test('runProbes passes store id and as-of, and isolates a failing probe in a savepoint', async () => {
  const failure = Object.assign(new Error('relation missing'), { code: 'P2010' });
  const db = probeDb({ inventory_stockouts: [{ present: true, sufficient: true, out_of_stock_variants: 3 }], traffic_decline: failure, discount_dependence: [] });
  const results = await runProbes(db, { storeId: STORE, asOf: NOW, savepoints: true });
  assert.equal(results.length, listProbes().length);
  const byId = Object.fromEntries(results.map((r) => [r.probe_id, r]));
  assert.equal(byId.inventory_stockouts.status, PROBE_STATUS.PRESENT);
  assert.equal(byId.traffic_decline.status, PROBE_STATUS.ERROR);
  assert.equal(byId.traffic_decline.error_code, 'P2010');
  assert.equal(byId.discount_dependence.status, PROBE_STATUS.ERROR, 'zero rows is an error, never a silent absent');
  assert.equal(byId.discount_dependence.error_code, 'PROBE_ROW_COUNT');
  const queries = db.calls.filter((c) => typeof c === 'object');
  assert.ok(queries.every((q) => q.storeId === STORE && q.asOf.getTime() === NOW.getTime()));
  assert.equal(db.calls.filter((c) => c === 'SAVEPOINT leak_probe').length, listProbes().length);
  assert.equal(db.calls.filter((c) => c === 'ROLLBACK TO SAVEPOINT leak_probe').length, 2);
});

test('runProbes rejects invalid input before touching the database', async () => {
  const db = probeDb({});
  await assert.rejects(runProbes(db, { storeId: 'nope', asOf: NOW }), { code: 'INVALID_STORE_ID' });
  await assert.rejects(runProbes(db, { storeId: STORE, asOf: 'not a date' }), { code: 'INVALID_AS_OF' });
  assert.equal(db.calls.length, 0);
});

// ---------------------------------------------------------------- runReplay

function replayPrisma({ store = { id: STORE, organization_id: ORG }, probeRows = {}, recorded = [], feedback = [], txMode, txStartError = null } = {}) {
  const log = { executed: [], runsCreated: [], runsUpdated: [], ledger: [], findingsWhere: null, transactions: 0, txOptions: null };
  const base = probeDb(probeRows, log.executed, txMode);
  const client = {
    ...base,
    stores: { findUnique: async ({ where }) => (where.id === store?.id ? store : null) },
    intelligence_findings: { findMany: async (args) => { log.findingsWhere = args.where; return recorded; } },
    finding_feedback: { findMany: async () => feedback },
    leak_replay_runs: {
      create: async ({ data }) => { log.runsCreated.push(data); return { id: 'run-1' }; },
      update: async (args) => { log.runsUpdated.push(args); return { id: args.where.id }; },
    },
    leak_precision_ledger: { createMany: async ({ data }) => { log.ledger.push(...data); return { count: data.length }; } },
    async $transaction(arg, options) {
      log.transactions += 1;
      if (Array.isArray(arg)) return Promise.all(arg);
      log.txOptions = options;
      if (txStartError) throw txStartError;
      return arg(client);
    },
  };
  return { prisma: client, log };
}

test('runReplay evaluate mode: read-only snapshot, store filter, persisted run and ledger', async () => {
  const { prisma, log } = replayPrisma({ probeRows: { inventory_stockouts: [{ present: true, sufficient: true }] } });
  let evaluatedWith = null;
  const evaluate = async (db, organizationId, options) => {
    evaluatedWith = { organizationId, now: options.now };
    assert.deepEqual(log.executed.slice(0, 2), ['SET TRANSACTION READ ONLY', 'TRANSACTION MODE'], 'read-only and verified before any read');
    return { findings: [finding('inventory_stockouts'), finding('inventory_stockouts', {}, OTHER_STORE)] };
  };
  const out = await runReplay(prisma, { storeId: STORE, asOf: NOW, mode: MODES.EVALUATE, trigger: TRIGGERS.TEST, evaluate, now: () => NOW });
  assert.deepEqual(evaluatedWith, { organizationId: ORG, now: NOW });
  assert.equal(log.executed[0], 'SET TRANSACTION READ ONLY');
  assert.ok(!log.executed.some((c) => typeof c === 'string' && /ISOLATION LEVEL/i.test(c)),
    'isolation is never set with raw SQL: behind the pooler it would follow DEALLOCATE ALL and fail with 25001');
  assert.equal(log.txOptions.isolationLevel, 'RepeatableRead');
  assert.ok(log.txOptions.timeout >= 60_000);
  assert.deepEqual(out.summary.transaction, { isolation: 'repeatable read', read_only: true });
  assert.equal(out.run_id, 'run-1');
  assert.equal(out.findings.length, 1, "another store's finding is not graded");
  assert.equal(out.summary.detected_full, 1);
  assert.equal(out.summary.true_positives, 1);
  assert.equal(out.summary.fidelity, 'as_of_now');
  assert.deepEqual(log.runsCreated[0], {
    store_id: STORE, mode: 'evaluate', trigger: 'test', status: 'running', as_of: NOW, probe_set_version: PROBE_SET_VERSION, code_version: log.runsCreated[0].code_version,
  });
  const update = log.runsUpdated[0];
  assert.equal(update.data.status, 'completed');
  assert.equal(update.data.detected_full, 1);
  assert.equal(update.data.present_leaks, 1);
  assert.ok(Array.isArray(update.data.probe_results) && update.data.probe_results.length === listProbes().length);
  assert.equal(log.ledger.length, KNOWN_FINDING_TYPES.length);
  assert.ok(log.ledger.every((row) => row.run_id === 'run-1' && row.store_id === STORE));
});

test('runReplay recorded mode grades findings open at the as-of instant', async () => {
  const { prisma, log } = replayPrisma({
    recorded: [{ id: 'f1', type: 'unfulfilled_orders_backlog', store_id: STORE, dedupe_key: 'k', title: 't', evidence: {} }],
    probeRows: { unfulfilled_orders_backlog: [{ present: true, sufficient: true, waiting_orders: 10 }] },
  });
  const evaluate = async () => { throw new Error('evaluate must not run in recorded mode'); };
  const out = await runReplay(prisma, { storeId: STORE, asOf: NOW, mode: MODES.RECORDED, evaluate, now: () => NOW });
  assert.equal(log.findingsWhere.store_id, STORE);
  assert.equal(log.findingsWhere.detected_at.lte.getTime(), NOW.getTime());
  assert.ok(log.findingsWhere.OR.some((c) => c.cleared_at && c.cleared_at.gt.getTime() === NOW.getTime()));
  assert.ok(log.findingsWhere.OR.some((c) => c.status && c.status.in.includes('open')));
  assert.equal(out.findings[0].classification, CLASSIFICATION.TRUE_POSITIVE);
  assert.equal(out.summary.mode, 'recorded');
});

test('runReplay with persist=false writes nothing', async () => {
  const { prisma, log } = replayPrisma();
  const out = await runReplay(prisma, { storeId: STORE, asOf: NOW, persist: false, evaluate: async () => ({ findings: [] }), now: () => NOW });
  assert.equal(out.run_id, null);
  assert.equal(log.runsCreated.length + log.runsUpdated.length + log.ledger.length, 0);
});

test('runReplay marks the run failed when the snapshot fails and rethrows', async () => {
  const { prisma, log } = replayPrisma();
  const evaluate = async () => { throw Object.assign(new Error('boom'), { code: 'EVAL_FAILED' }); };
  await assert.rejects(runReplay(prisma, { storeId: STORE, asOf: NOW, evaluate, now: () => NOW }), { code: 'EVAL_FAILED' });
  assert.equal(log.runsUpdated[0].data.status, 'failed');
  assert.equal(log.runsUpdated[0].data.error_code, 'EVAL_FAILED');
  assert.equal(log.ledger.length, 0);
});

test('runReplay validates input and the store', async () => {
  const { prisma } = replayPrisma();
  const evaluate = async () => ({ findings: [] });
  await assert.rejects(runReplay(prisma, { storeId: 'x', evaluate }), { code: 'INVALID_STORE_ID' });
  await assert.rejects(runReplay(prisma, { storeId: STORE, mode: 'live', evaluate }), { code: 'INVALID_MODE' });
  await assert.rejects(runReplay(prisma, { storeId: STORE, trigger: 'cron', evaluate }), { code: 'INVALID_TRIGGER' });
  await assert.rejects(runReplay(prisma, { storeId: STORE, asOf: 'bad', evaluate }), { code: 'INVALID_AS_OF' });
  await assert.rejects(runReplay(prisma, { storeId: STORE, asOf: new Date(NOW.getTime() + 3_600_000), evaluate, now: () => NOW }), { code: 'AS_OF_IN_FUTURE' });
  await assert.rejects(runReplay(prisma, { storeId: OTHER_STORE, evaluate, now: () => NOW }), { code: 'STORE_NOT_FOUND', statusCode: 404 });
});

test('runReplay flags a past as-of as reading current-state tables now', async () => {
  const { prisma } = replayPrisma();
  const out = await runReplay(prisma, {
    storeId: STORE, asOf: new Date('2026-11-01T00:00:00Z'), persist: false, evaluate: async () => ({ findings: [] }), now: () => NOW,
  });
  assert.equal(out.summary.fidelity, 'current_state_tables_read_now');
});

// ------------------------------------------------------------ scheduled job

test('runScheduledReplays runs both modes per active store, skips recent runs and prunes', async () => {
  const calls = [];
  let pruneWhere = null;
  const prisma = {
    stores: {
      findMany: async (args) => {
        assert.deepEqual(args.where, { OR: [{ status: 'active' }, { status: 'syncing', last_synced_at: { not: null } }] });
        return [{ id: STORE }, { id: OTHER_STORE }];
      },
    },
    leak_replay_runs: {
      findFirst: async ({ where }) => (where.store_id === OTHER_STORE && where.mode === 'recorded' ? { id: 'recent' } : null),
      deleteMany: async ({ where }) => { pruneWhere = where; return { count: 4 }; },
    },
  };
  const warnings = [];
  const replay = async (db, args) => {
    calls.push(`${args.storeId}:${args.mode}:${args.trigger}`);
    if (args.storeId === OTHER_STORE) throw Object.assign(new Error('x'), { code: 'P1001' });
    return {};
  };
  const out = await runScheduledReplays(prisma, { now: NOW, replay, logger: { warn: (...a) => warnings.push(a) } });
  assert.deepEqual(calls, [`${STORE}:evaluate:scheduled`, `${STORE}:recorded:scheduled`, `${OTHER_STORE}:evaluate:scheduled`]);
  assert.deepEqual(out, { stores: 2, completed: 2, skipped: 1, failed: 1, pruned: 4 });
  assert.equal(warnings[0][1].error_type, 'P1001');
  assert.equal(pruneWhere.created_at.lt.toISOString(), '2026-06-07T15:30:00.000Z');
});

// ------------------------------------------------ snapshot opening and errors

test('runReplay refuses to read when the snapshot is not repeatable-read and read-only', async () => {
  for (const txMode of [{ isolation: 'read committed', read_only: 'on' }, { isolation: 'repeatable read', read_only: 'off' }]) {
    const { prisma, log } = replayPrisma({ txMode });
    const evaluate = async () => { throw new Error('must not evaluate without a verified snapshot'); };
    await assert.rejects(runReplay(prisma, { storeId: STORE, asOf: NOW, evaluate, now: () => NOW }), { code: 'SNAPSHOT_NOT_ISOLATED' });
    assert.ok(!log.executed.some((c) => typeof c === 'object'), 'no probe ran');
    const update = log.runsUpdated[0];
    assert.equal(update.data.status, 'failed');
    assert.equal(update.data.error_code, 'SNAPSHOT_NOT_ISOLATED');
    assert.equal(update.data.summary.failed_stage, 'snapshot');
  }
});

test('a failed raw statement is recorded with its SQLSTATE and stage, never its message', async () => {
  const pooled = Object.assign(new Error('Raw query failed. Code: `25001`. Message: `secret value`'), { code: 'P2010', meta: { code: '25001', message: 'secret value' } });
  const { prisma, log } = replayPrisma({ txStartError: pooled });
  await assert.rejects(runReplay(prisma, { storeId: STORE, asOf: NOW, evaluate: async () => ({ findings: [] }), now: () => NOW }), { code: 'P2010' });
  const update = log.runsUpdated[0];
  assert.equal(update.data.error_code, 'P2010:25001');
  assert.deepEqual(update.data.summary, { mode: 'evaluate', as_of: NOW.toISOString(), failed_stage: 'snapshot', error_code: 'P2010:25001' });
  assert.ok(!JSON.stringify(update.data).includes('secret value'));
});

test('errorCodeOf appends only a well-formed SQLSTATE', () => {
  assert.equal(errorCodeOf({ code: 'P2010', meta: { code: '42P01' } }), 'P2010:42P01');
  assert.equal(errorCodeOf({ code: 'P2010', meta: { code: 'not a state; drop table' } }), 'P2010');
  assert.equal(errorCodeOf({ name: 'TypeError' }), 'TypeError');
  assert.equal(errorCodeOf({}, 'PROBE_FAILED'), 'PROBE_FAILED');
});

test('a probe failure keeps its SQLSTATE in the probe result', async () => {
  const failure = Object.assign(new Error('x'), { code: 'P2010', meta: { code: '42883' } });
  const db = probeDb({ traffic_decline: failure });
  const results = await runProbes(db, { storeId: STORE, asOf: NOW, savepoints: true });
  assert.equal(results.find((r) => r.probe_id === 'traffic_decline').error_code, 'P2010:42883');
});

test('runReplay records which detectors could not assess (Phase 1 data contracts)', async () => {
  const { prisma } = replayPrisma();
  const evaluate = async () => ({
    findings: [],
    detector_assessments: [
      { storeId: STORE, type: 'revenue_change', state: 'cannot_assess', reasons: [{ code: 'sample_below_minimum', sample: 'orders_current' }, { code: 'resource_stale', resource: 'orders' }] },
      { storeId: STORE, type: 'inventory_stockouts', state: 'not_detected', reasons: [] },
      { storeId: OTHER_STORE, type: 'revenue_change', state: 'detected', reasons: [] },
    ],
  });
  const out = await runReplay(prisma, { storeId: STORE, asOf: NOW, persist: false, evaluate, now: () => NOW });
  assert.deepEqual(out.summary.detector_assessments, {
    detected: 0, not_detected: 1, cannot_assess: 1,
    cannot_assess_detectors: [{ type: 'revenue_change', reasons: ['sample_below_minimum:orders_current', 'resource_stale:orders'] }],
  });
  const recorded = await runReplay(prisma, { storeId: STORE, asOf: NOW, persist: false, mode: MODES.RECORDED, now: () => NOW });
  assert.equal(recorded.summary.detector_assessments, null, 'recorded mode does not evaluate contracts');
});
