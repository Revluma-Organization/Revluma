'use strict';

// Finding contract v2 (revenue-leak program, Phase 2): golden parity with the
// Python mirror (gate 2.3), every detector type emits a valid contract (gate
// 2.1), overlapping findings never double count (gate 2.2), plus the
// statistics, recurrence, persistence, backfill and aggregate wiring.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const v2 = require('../findingContractV2');
const repository = require('../intelligenceFindingsRepository');
const { summarizeContracts } = require('../leakProgram/replayHarness');
const fixtures = require('./findingContractV2.fixtures');

const golden = JSON.parse(fs.readFileSync(path.join(__dirname, 'findingContractV2.golden.json'), 'utf8'));
const SAMPLES_PATH = path.join(__dirname, 'findingContractV2.samples.json');

const close = (actual, expected, label) => {
  if (expected === null || actual === null) return assert.equal(actual, expected, label);
  assert.ok(Math.abs(actual - expected) <= 1e-12, `${label}: ${actual} vs ${expected}`);
};
const closeObj = (actual, expected, label) => {
  if (expected === null) return assert.equal(actual, null, label);
  assert.ok(actual, `${label}: expected a result`);
  for (const key of Object.keys(expected)) close(actual[key], expected[key], `${label}.${key}`);
};

// ------------------------------------------------------------ gate 2.3 parity
test('golden: constants match the Python mirror', () => {
  assert.equal(golden.contract_version, v2.CONTRACT_VERSION);
  assert.equal(golden.aggregate_method, v2.moneyAtRisk([]).method);
});

test('golden: Wilson, Newcombe and rate-ratio intervals match Python', () => {
  for (const row of golden.wilson) closeObj(v2.wilsonInterval(...row.input), row.expected, `wilson ${row.input}`);
  for (const row of golden.newcombe) closeObj(v2.newcombeDifference(...row.input), row.expected, `newcombe ${row.input}`);
  for (const row of golden.rate_ratio) closeObj(v2.rateRatioInterval(...row.input), row.expected, `rate ${row.input}`);
});

test('golden: validator returns the same error codes, in order, as Python', () => {
  assert.ok(golden.validate.length >= 40);
  for (const row of golden.validate) assert.deepEqual(v2.validateContract(row.contract, row.type), row.expected, row.name);
});

test('golden: deduplicated money at risk matches Python exactly', () => {
  for (const row of golden.money_at_risk) assert.deepEqual(v2.moneyAtRisk(row.findings), row.expected, row.name);
});

test('golden: recurrence merge matches Python', () => {
  for (const row of golden.merge_recurrence) assert.deepEqual(v2.mergeRecurrence(row.previous, row.next), row.expected, row.name);
});

// ------------------------------------------------------------ gate 2.1 typing
test('every detector type emits a valid v2 contract; money types state range and method', () => {
  const samples = fixtures.sampleFindings();
  const seen = new Set();
  for (const { name, finding } of samples) {
    seen.add(finding.type);
    const contract = finding.contract;
    assert.ok(contract, `${name}: contract attached by the detector`);
    assert.deepEqual(v2.validateContract(contract, finding.type), [], name);
    assert.equal(contract.certainty_class, v2.TYPE_PROFILES[finding.type].certainty, name);
    if (contract.finding_kind === v2.KIND.MONEY) {
      const m = contract.money;
      assert.ok(m.low <= m.likely && m.likely <= m.high, `${name}: ordered range`);
      assert.ok(v2.METHODS[m.method_id], `${name}: known method`);
      assert.equal(m.headline_amount, m.low, `${name}: conservative headline`);
      assert.ok(Object.values(v2.OVERLAP_GROUPS).includes(contract.overlap_group), name);
    } else {
      assert.equal(contract.money, null, name);
      assert.ok(Object.values(v2.NON_MONEY_TYPES).includes(contract.non_money_type), `${name}: explicitly typed`);
    }
  }
  assert.deepEqual([...seen].sort(), [...v2.CONTRACT_TYPES].sort(), 'all detector types covered');
  assert.equal(v2.CONTRACT_TYPES.length, 23);

  // Written for the Python cross-check (test_finding_contract.py). The file
  // is committed; the test fails when it drifts from what the detectors build.
  const projected = samples.map(({ name, finding }) => ({ name, type: finding.type,
    store_id: finding.scope.storeId, contract: finding.contract }));
  const expected = `${JSON.stringify({ contract_version: v2.CONTRACT_VERSION, samples: projected,
    money_at_risk: v2.moneyAtRisk(samples.map(({ name, finding }) => ({ id: name, type: finding.type, store_id: finding.scope.storeId,
      status: 'open', evidence: { contract_v2: finding.contract } }))) }, null, 1)}\n`;
  if (process.env.UPDATE_CONTRACT_SAMPLES === '1') fs.writeFileSync(SAMPLES_PATH, expected);
  // Recurrence carries the observation day, which is fixed by the fixtures.
  assert.equal(fs.readFileSync(SAMPLES_PATH, 'utf8'), expected, 'findingContractV2.samples.json is stale: rerun with UPDATE_CONTRACT_SAMPLES=1');
});

test('money semantics: recorded methods use recorded values; estimates are interval based', () => {
  const byName = Object.fromEntries(fixtures.sampleFindings().map(({ name, finding }) => [name, finding.contract]));
  assert.deepEqual([byName.abandoned_checkouts_open.money.low, byName.abandoned_checkouts_open.money.method_id],
    [20.13, 'recorded_open_checkout_value_v1']);
  assert.deepEqual([byName.unfulfilled_orders_backlog.money.low, byName.unfulfilled_orders_backlog.money.method_id],
    [667.47, 'recorded_unfulfilled_order_value_v1']);
  assert.equal(byName.unfulfilled_orders_backlog.overlap_group, 'unfulfilled_order_value');
  assert.equal(byName.refund_increase.money.low, 200.25, 'refund excess over the prior window');
  // Without a single currency there is no money: typed, never guessed.
  assert.equal(byName.unfulfilled_orders_backlog_mixed_currency.non_money_type, 'unquantified_recorded_value');
  assert.equal(byName.funnel_segment_conversion_gap_no_aov.non_money_type, 'unquantified_rate_gap');
  // Statistical money: the low end comes from the lower interval bound.
  const seg = byName.funnel_segment_conversion_gap;
  assert.equal(seg.money.method_id, 'affected_x_rate_gap_interval_x_aov_v2');
  assert.ok(seg.confidence.interval.low > 0 && seg.confidence.interval.low < seg.confidence.interval.point);
  assert.ok(seg.confidence.sample_size.n >= seg.confidence.sample_size.minimum);
  assert.equal(seg.confidence.baseline.kind, 'store_own_segments', 'store baseline first');
  assert.ok(seg.money.low < seg.money.likely && seg.money.likely < seg.money.high);
  // Benchmarks are never a baseline.
  for (const contract of Object.values(byName)) {
    assert.ok(contract.confidence.benchmark === null || contract.confidence.benchmark.role === 'context_only');
  }
});

test('statistics: below-minimum or non-significant comparisons never carry money', () => {
  const finding = fixtures.sampleFindings().find(({ name }) => name === 'funnel_segment_conversion_gap').finding;
  // 40 sessions per arm: below the 300 per-arm minimum -> descriptive, typed non-money.
  const tiny = { ...finding, evidence: { ...finding.evidence, segmentSessions: 40, referenceSessions: 40, segmentCompleted: 0, referenceCompleted: 3 } };
  const small = v2.buildContract(tiny);
  assert.deepEqual(v2.validateContract(small, tiny.type), []);
  assert.equal(small.confidence.level, 'descriptive');
  assert.equal(small.finding_kind, v2.KIND.NON_MONEY);
  assert.equal(small.non_money_type, v2.NON_MONEY_TYPES.UNQUANTIFIED_RATE_GAP);
  // Enough sessions but the gap is within noise (z below 3) -> not significant.
  const noise = { ...finding, evidence: { ...finding.evidence, segmentCompleted: 95, referenceCompleted: 105 } };
  const flat = v2.buildContract(noise);
  assert.deepEqual(v2.validateContract(flat, noise.type), []);
  assert.equal(flat.confidence.level, 'not_significant');
  assert.equal(flat.money, null);
  // The detector's own estimate is never trusted over the recomputed counts.
  assert.ok(finding.contract.confidence.sample_size.n >= finding.contract.confidence.sample_size.minimum);
});

// ------------------------------------------------------------ gate 2.2
test('gate 2.2: overlapping findings never double count in the aggregate', () => {
  const samples = fixtures.sampleFindings().map(({ name, finding }) => ({ ...finding, id: name, store_id: finding.scope.storeId, status: 'open' }));
  const aggregate = v2.moneyAtRisk(samples);
  const storeA = aggregate.stores.find((store) => store.store_id === fixtures.STORE_A);
  const usd = storeA.currencies.find((row) => row.currency === 'USD');
  const conversion = usd.groups.find((group) => group.overlap_group === 'conversion_loss');
  assert.ok(conversion.overlapping.length >= 5, 'several conversion-loss findings overlap');
  // Headline = sum over groups of the single largest low in each group.
  const cents = (v) => Math.round(v * 100);
  const expected = usd.groups.reduce((total, group) => total + cents(group.counted.low), 0);
  assert.equal(cents(usd.low), expected);
  // The naive sum is strictly larger: the overlap is what was not counted.
  const naive = samples.filter((f) => f.store_id === fixtures.STORE_A && f.contract.finding_kind === 'money' && f.contract.money.currency === 'USD')
    .reduce((total, f) => total + cents(f.contract.money.low), 0);
  assert.equal(naive - expected, cents(usd.uncounted_overlap_low));
  assert.ok(naive > expected);
  // Every money finding is either counted or listed as overlapping, exactly once.
  const listed = usd.groups.flatMap((group) => [group.counted.finding_id, ...group.overlapping.map((item) => item.finding_id)]);
  assert.equal(new Set(listed).size, listed.length);
  assert.equal(listed.length, storeA.money_findings);
  // The same dollar reported by two findings is counted once.
  const open = samples.find((f) => f.type === 'abandoned_checkouts_open');
  const twice = v2.moneyAtRisk([open, { ...open, id: 'copy' }]);
  assert.equal(twice.stores[0].currencies[0].low, 20.13);
  // Order of input never changes the result.
  assert.deepEqual(v2.moneyAtRisk([...samples].reverse()), aggregate);
});

test('aggregate: legacy rows without a stored contract are derived; inactive rows ignored', () => {
  const open = fixtures.sampleFindings().find(({ name }) => name === 'abandoned_checkouts_open').finding;
  const legacy = { id: 'legacy', type: open.type, store_id: fixtures.STORE_A, status: 'open', evidence: { ...open.evidence } };
  const result = v2.moneyAtRisk([legacy, { ...legacy, id: 'gone', status: 'cleared' }]);
  assert.equal(result.stores[0].currencies[0].low, 20.13);
  assert.equal(result.stores[0].money_findings, 1);
});

// ------------------------------------------------------------ recurrence
test('recurrence: seen N of the last M daily windows, bounded by the lookback', () => {
  let rec = null;
  for (const day of ['2026-12-01', '2026-12-02', '2026-12-04', '2026-12-04']) {
    rec = v2.mergeRecurrence(rec, { seen: 1, windows: 1, window: 'utc_day', basis: 'detector_history', lookback: 28,
      first_seen: day, last_seen: day, seen_days: [day] });
  }
  assert.equal(rec.seen, 3);
  assert.equal(rec.windows, 4);
  const later = v2.mergeRecurrence(rec, { seen: 1, windows: 1, window: 'utc_day', basis: 'detector_history', lookback: 28,
    first_seen: '2027-02-01', last_seen: '2027-02-01', seen_days: ['2027-02-01'] });
  assert.equal(later.seen, 1);
  assert.equal(later.windows, v2.RECURRENCE_LOOKBACK_DAYS);
  assert.ok(later.seen <= later.windows);
});

// ------------------------------------------------------------ persistence
function fakePrisma({ existing = null, rows = [] } = {}) {
  const calls = { upserts: [], updates: [], findMany: [] };
  return {
    calls,
    stores: { findFirst: async ({ where }) => (where.id === fixtures.STORE_A || where.id === fixtures.STORE_B ? { id: where.id } : null) },
    intelligence_findings: {
      findUnique: async () => existing,
      upsert: async (args) => { calls.upserts.push(args); return {}; },
      updateMany: async (args) => { calls.updates.push(args); return { count: 1 }; },
      findMany: async (args) => {
        calls.findMany.push(args);
        let list = rows.filter((row) => !args.where.id || row.id > args.where.id.gt);
        if (args.where.store_id) list = list.filter((row) => row.store_id === args.where.store_id);
        return list.slice(0, args.take);
      },
    },
  };
}

test('persist: stores contract_v2 in evidence, merges recurrence, skips invalid contracts', async () => {
  const open = fixtures.sampleFindings().find(({ name }) => name === 'abandoned_checkouts_open').finding;
  const previous = { ...open.contract, recurrence: { ...open.contract.recurrence, first_seen: '2026-12-02', seen_days: ['2026-12-02'] } };
  const prisma = fakePrisma({ existing: { evidence: { contract_v2: previous } } });
  assert.equal(await repository.persistVerifiedFindings(prisma, fixtures.ORG, [open]), 1);
  const stored = prisma.calls.upserts[0].create.evidence.contract_v2;
  assert.deepEqual(v2.validateContract(stored, open.type), []);
  assert.deepEqual([stored.recurrence.seen, stored.recurrence.windows], [2, 3]);
  assert.equal(prisma.calls.upserts[0].update.evidence.contract_v2.money.low, 20.13);

  const broken = { ...open, dedupe_key: 'x', contract: { ...open.contract, money: { ...open.contract.money, low: 99 } } };
  const prisma2 = fakePrisma();
  assert.equal(await repository.persistVerifiedFindings(prisma2, fixtures.ORG, [broken]), 0);
  assert.equal(prisma2.calls.upserts.length, 0);
});

test('backfill: pages through active rows and writes only missing or invalid contracts', async () => {
  const samples = fixtures.sampleFindings();
  const open = samples.find(({ name }) => name === 'abandoned_checkouts_open').finding;
  const stock = samples.find(({ name }) => name === 'inventory_stockouts').finding;
  const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003'];
  const stamp = new Date('2026-12-04T20:00:00Z');
  const rows = [
    { id: ids[0], type: open.type, evidence: { ...open.evidence }, updated_at: stamp },
    { id: ids[1], type: stock.type, evidence: { ...stock.evidence, contract_v2: stock.contract }, updated_at: stamp },
    { id: ids[2], type: open.type, evidence: { ...open.evidence, contract_v2: { version: 'old' } }, updated_at: stamp },
  ];
  const prisma = fakePrisma({ rows });
  assert.equal(await repository.backfillFindingContracts(prisma, { pageSize: 2 }), 2);
  assert.deepEqual(prisma.calls.updates.map((call) => call.where.id), [ids[0], ids[2]]);
  for (const call of prisma.calls.updates) {
    assert.equal(call.where.updated_at, stamp, 'optimistic guard');
    assert.deepEqual(v2.validateContract(call.data.evidence.contract_v2, open.type), []);
    assert.equal(call.data.evidence.openAbandonedValue, 20.13, 'evidence preserved');
  }
  assert.equal(prisma.calls.findMany.length, 2, 'second page fetched after a full first page');
  assert.equal(prisma.calls.findMany[1].where.id.gt, ids[1]);
});

test('getMoneyAtRisk: organization and store scoped, active findings only', async () => {
  const samples = fixtures.sampleFindings();
  const rows = samples.map(({ name, finding }, index) => ({ id: `r${String(index).padStart(2, '0')}`, type: finding.type,
    store_id: finding.scope.storeId, status: 'open', evidence: { ...finding.evidence, contract_v2: finding.contract }, dedupe_key: name }));
  const prisma = fakePrisma({ rows });
  const all = await repository.getMoneyAtRisk(prisma, fixtures.ORG);
  assert.equal(prisma.calls.findMany[0].where.organization_id, fixtures.ORG);
  assert.deepEqual(prisma.calls.findMany[0].where.status, { in: ['open', 'acknowledged'] });
  assert.equal(all.stores.length, 2);
  const one = await repository.getMoneyAtRisk(prisma, fixtures.ORG, { storeId: fixtures.STORE_B });
  assert.equal(prisma.calls.findMany[1].where.store_id, fixtures.STORE_B);
  assert.deepEqual(one.stores.map((store) => store.store_id), [fixtures.STORE_B]);
  await repository.getMoneyAtRisk(prisma, fixtures.ORG, { storeId: 'not-a-uuid' });
  assert.equal(prisma.calls.findMany[2].where.store_id, undefined);
});

test('listFindings attaches a contract to every row, deriving one for legacy rows', async () => {
  const open = fixtures.sampleFindings().find(({ name }) => name === 'abandoned_checkouts_open').finding;
  const prisma = fakePrisma({ rows: [{ id: 'a', type: open.type, store_id: fixtures.STORE_A, status: 'open', evidence: { ...open.evidence } }] });
  const [row] = await repository.listFindings(prisma, fixtures.ORG, { status: 'active' });
  assert.equal(row.contract.money.low, 20.13);
});

test('replay summary: counts typed contracts and reports the deduplicated aggregate', () => {
  const findings = fixtures.sampleFindings().map(({ name, finding }) => ({ ...finding, id: name, store_id: finding.scope.storeId }));
  const summary = summarizeContracts(findings);
  assert.equal(summary.findings, findings.length);
  assert.equal(summary.invalid, 0);
  assert.equal(summary.missing, 0);
  assert.equal(summary.money + summary.non_money, findings.length);
  assert.ok(summary.money_at_risk.length === 2);
});
