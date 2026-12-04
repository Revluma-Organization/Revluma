'use strict';

/**
 * Replay harness for the revenue-leak program (Phase 0).
 *
 * Grades Revluma's detectors against independent ground truth for one store
 * "as of" an instant:
 *
 *   1. ground truth: every probe in groundTruthProbes.js is run for the store
 *      and instant;
 *   2. detector output, either
 *        mode `evaluate`: the current detector code (evaluateOrganizationFindings)
 *          re-run for that instant. It returns findings and persists nothing;
 *        mode `recorded`: the findings Revluma had stored and still open at
 *          that instant (what the merchant was actually shown);
 *   3. scoring: detection rate (present leaks that a finding states in full),
 *      precision (findings that ground truth confirms, over findings it can
 *      judge) and money error (finding amount against the probe amount).
 *
 * Steps 1 and 2 run inside one REPEATABLE READ, READ ONLY transaction, so
 * ground truth and detectors see the same snapshot and the replay cannot
 * write to merchant data even through a bug. Results are written afterwards
 * to leak_replay_runs and leak_precision_ledger (one row per detector).
 *
 * Probe results hold aggregates only (counts, rates, amounts, handles, page
 * paths). No shopper or customer identifiers are read into a run.
 */

const {
  PROBE_SET_VERSION, KINDS, CERTAINTY, KNOWN_FINDING_TYPES, listProbes,
} = require('./groundTruthProbes');
const { STATISTICAL_FUNNEL_TYPES } = require('../funnelLeakDetectors');
const { TYPE_PROFILES, contractOf, validateContract, moneyAtRisk } = require('../findingContractV2');
const { summarize: summarizeFeedback } = require('../findingAccuracyService');

const MODES = Object.freeze({ EVALUATE: 'evaluate', RECORDED: 'recorded' });
const TRIGGERS = Object.freeze({ SCHEDULED: 'scheduled', MANUAL: 'manual', TEST: 'test' });
const PROBE_STATUS = Object.freeze({ PRESENT: 'present', ABSENT: 'absent', INSUFFICIENT: 'insufficient', ERROR: 'error' });
const CLASSIFICATION = Object.freeze({
  TRUE_POSITIVE: 'true_positive',
  FALSE_POSITIVE: 'false_positive',
  UNASSESSABLE: 'unassessable',
});
const DETECTION = Object.freeze({ FULL: 'full', PARTIAL: 'partial', MISSED: 'missed' });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRANSACTION_TIMEOUT_MS = 180_000;
const MAX_RECORDED_FINDINGS = 500;
const MAX_JSON_DEPTH = 6;
const CURRENT_STATE_SKEW_MS = 60 * 60 * 1000;

function harnessError(code, statusCode = 400) {
  return Object.assign(new Error(code), { code, statusCode });
}

/**
 * Prisma error code plus, for a failed raw statement (P2010), the PostgreSQL
 * SQLSTATE: "P2010:25001". Never the message, which can quote data values.
 */
function errorCodeOf(error, fallback = 'REPLAY_FAILED') {
  const code = String(error?.code || error?.name || fallback);
  const sqlstate = error?.meta?.code;
  const suffix = typeof sqlstate === 'string' && /^[0-9A-Z]{5}$/.test(sqlstate) ? `:${sqlstate}` : '';
  return `${code}${suffix}`.slice(0, 80);
}

/**
 * Open the consistent read: REPEATABLE READ is requested through Prisma, never
 * a raw SET TRANSACTION ISOLATION LEVEL. Behind the Supabase pooler the DSN
 * carries pgbouncer=true, and Prisma then sends DEALLOCATE ALL right after
 * BEGIN (after its own isolation statement). DEALLOCATE takes a snapshot, so a
 * raw isolation change after it fails with SQLSTATE 25001. READ ONLY may still
 * be set at that point. Both are verified before the first read.
 */
const SNAPSHOT_ISOLATION = 'RepeatableRead';
const TRANSACTION_MODE_SQL = "SELECT current_setting('transaction_isolation') AS isolation, current_setting('transaction_read_only') AS read_only";

async function openReadOnlySnapshot(tx) {
  await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
  const rows = await tx.$queryRawUnsafe(TRANSACTION_MODE_SQL);
  const mode = { isolation: String(rows?.[0]?.isolation || ''), read_only: rows?.[0]?.read_only === 'on' };
  if (mode.isolation !== 'repeatable read' || !mode.read_only) {
    throw Object.assign(harnessError('SNAPSHOT_NOT_ISOLATED', 500), { mode });
  }
  return mode;
}

/** JSON-safe copy: BigInt -> Number, Date -> ISO, Decimal -> Number, bounded depth. */
function jsonSafe(value, depth = 0) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return Number(value);
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (depth >= MAX_JSON_DEPTH) return null;
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => jsonSafe(item, depth + 1));
  if (typeof value === 'object') {
    if (typeof value.toNumber === 'function' && typeof value.toFixed === 'function') {
      const number = value.toNumber();
      return Number.isFinite(number) ? number : null;
    }
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = jsonSafe(item, depth + 1);
    return out;
  }
  return null;
}

function validMoney(money) {
  return Boolean(money) && typeof money === 'object' && Number.isFinite(money.likely) && money.likely >= 0
    && typeof money.currency === 'string' && money.currency.length === 3;
}

function safeCall(fn, ...args) {
  try { return fn(...args); } catch { return null; }
}

/** One probe row -> a probe result. Pure. */
function normalizeProbeRow(probe, row) {
  const metrics = {};
  for (const [key, value] of Object.entries(row || {})) {
    if (key === 'present' || key === 'sufficient') continue;
    metrics[key] = jsonSafe(value);
  }
  const present = row?.present === true;
  const sufficient = row?.sufficient === true;
  // A probe that finds the leak decided on enough data by definition; one that
  // does not find it can only say "absent" when its data was sufficient.
  const status = present ? PROBE_STATUS.PRESENT : (sufficient ? PROBE_STATUS.ABSENT : PROBE_STATUS.INSUFFICIENT);
  const money = present && typeof probe.money === 'function' ? safeCall(probe.money, metrics) : null;
  const summary = typeof probe.summary === 'function' ? safeCall(probe.summary, metrics) : null;
  return {
    probe_id: probe.id,
    probe_version: probe.version,
    kind: probe.kind,
    certainty: probe.certainty,
    fidelity: probe.fidelity,
    lifecycle_stage: probe.lifecycleStage,
    status,
    sufficient,
    metrics,
    money: validMoney(money) ? jsonSafe(money) : null,
    summary: typeof summary === 'string' ? summary.slice(0, 500) : null,
  };
}

function probeErrorResult(probe, error) {
  const code = errorCodeOf(error, 'PROBE_FAILED');
  return {
    probe_id: probe.id,
    probe_version: probe.version,
    kind: probe.kind,
    certainty: probe.certainty,
    fidelity: probe.fidelity,
    lifecycle_stage: probe.lifecycleStage,
    status: PROBE_STATUS.ERROR,
    sufficient: false,
    metrics: {},
    money: null,
    summary: null,
    error_code: code,
  };
}

/**
 * Run probes against a database client exposing $queryRawUnsafe (Prisma or a
 * transaction client). With `savepoints`, each probe runs in its own
 * savepoint so one failing probe does not abort the surrounding transaction.
 */
async function runProbes(db, { storeId, asOf, probes = listProbes(), savepoints = false }) {
  if (!UUID.test(String(storeId || ''))) throw harnessError('INVALID_STORE_ID');
  const instant = new Date(asOf);
  if (!Number.isFinite(instant.getTime())) throw harnessError('INVALID_AS_OF');
  const results = [];
  for (const probe of probes) {
    if (savepoints) await db.$executeRawUnsafe('SAVEPOINT leak_probe');
    try {
      const rows = await db.$queryRawUnsafe(probe.sql, storeId, instant);
      if (!Array.isArray(rows) || rows.length !== 1) throw harnessError('PROBE_ROW_COUNT', 500);
      results.push(normalizeProbeRow(probe, rows[0]));
      if (savepoints) await db.$executeRawUnsafe('RELEASE SAVEPOINT leak_probe');
    } catch (error) {
      if (savepoints) await db.$executeRawUnsafe('ROLLBACK TO SAVEPOINT leak_probe');
      results.push(probeErrorResult(probe, error));
    }
  }
  return results;
}

/** Certainty class from finding contract v2 (single source of truth). */
function certaintyOf(type) {
  if (Object.prototype.hasOwnProperty.call(TYPE_PROFILES, type)) return TYPE_PROFILES[type].certainty;
  return STATISTICAL_FUNNEL_TYPES.includes(type) ? CERTAINTY.STATISTICAL : CERTAINTY.DETERMINISTIC;
}

/**
 * The money a finding states, when it states one. Pure. Contract v2 money
 * first (headline = low); legacy evidence keys for findings recorded before v2.
 */
function findingMoney(evidence, contract = null) {
  const money = contract && contract.finding_kind === 'money' ? contract.money : null;
  if (money && Number.isFinite(money.likely) && typeof money.currency === 'string') {
    return { low: money.low, likely: money.likely, high: money.high, currency: money.currency, method_id: money.method_id };
  }
  const e = evidence && typeof evidence === 'object' ? evidence : {};
  const currency = typeof e.currency === 'string' && e.currency.length === 3 ? e.currency : null;
  if (!currency) return null;
  if (Number.isFinite(e.estimatedValue)) {
    return { low: Number.isFinite(e.estimatedValueLow) ? e.estimatedValueLow : null, likely: e.estimatedValue, currency };
  }
  if (Number.isFinite(e.openAbandonedValue)) return { low: e.openAbandonedValue, likely: e.openAbandonedValue, currency };
  return null;
}

/** Evaluated (scope.storeId) or persisted (store_id) finding -> common shape. Pure. */
function normalizeFinding(finding) {
  if (!finding || typeof finding.type !== 'string') return null;
  const evidence = finding.evidence && typeof finding.evidence === 'object' ? finding.evidence : {};
  const storeId = finding.scope?.storeId || finding.store_id || evidence.storeId || null;
  return {
    id: finding.id || null,
    type: finding.type,
    store_id: storeId,
    dedupe_key: finding.dedupe_key || null,
    title: typeof finding.title === 'string' ? finding.title.slice(0, 200) : null,
    certainty: certaintyOf(finding.type),
    evidence,
    money: findingMoney(evidence, finding.contract || contractOf({ ...finding, evidence })),
  };
}

function matcherAccepts(matcher, finding, metrics) {
  if (!matcher || matcher.type !== finding.type) return false;
  if (typeof matcher.where !== 'function') return true;
  try { return Boolean(matcher.where(finding.evidence || {}, metrics || {})); } catch { return false; }
}

function moneyError(findingAmount, probeAmount) {
  if (!findingAmount || !probeAmount || findingAmount.currency !== probeAmount.currency) return null;
  if (!(probeAmount.likely > 0) || !Number.isFinite(findingAmount.likely)) return null;
  return Math.abs(findingAmount.likely - probeAmount.likely) / probeAmount.likely;
}

const mean = (values) => (values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null);
const ratio = (numerator, denominator) => (denominator > 0 ? numerator / denominator : null);
const round4 = (value) => (value === null || value === undefined ? null : Math.round(value * 10000) / 10000);

/**
 * Score detector findings against probe results. Pure.
 *
 * - A present leak probe is detected in `full` when a finding its full
 *   matchers accept exists, `partial` when only a partial matcher accepts one,
 *   otherwise `missed`. Detection rate = full / present leaks.
 * - A finding is a true positive when a present leak probe accepts it (in
 *   full or in part: the finding's claim is true), a false positive when no
 *   accepting probe is present and at least one accepting probe is absent on
 *   sufficient data, otherwise unassessable (no probe judges it, or the
 *   judging probes had insufficient data).
 * - Money error compares a full-coverage finding's stated amount with the
 *   probe's recorded amount in the same currency.
 */
function scoreReplay({ probeResults, findings, probes = listProbes() }) {
  const probeById = new Map(probes.map((probe) => [probe.id, probe]));
  const results = probeResults.filter((result) => probeById.has(result.probe_id));
  const leakResults = results.filter((result) => result.kind === KINDS.LEAK);
  const normalized = findings.map(normalizeFinding).filter(Boolean);

  const groundTruth = leakResults.filter((r) => r.status === PROBE_STATUS.PRESENT).map((result) => {
    const probe = probeById.get(result.probe_id);
    const matches = probe.matches || [];
    const fullBy = normalized.filter((f) => matches.some((m) => m.coverage === 'full' && matcherAccepts(m, f, result.metrics)));
    const partialBy = normalized.filter((f) => matches.some((m) => m.coverage === 'partial' && matcherAccepts(m, f, result.metrics)));
    const detection = fullBy.length ? DETECTION.FULL : (partialBy.length ? DETECTION.PARTIAL : DETECTION.MISSED);
    const errors = fullBy.map((f) => moneyError(f.money, result.money)).filter((v) => v !== null);
    return {
      probe_id: result.probe_id,
      lifecycle_stage: result.lifecycle_stage,
      certainty: result.certainty,
      detection,
      detected_by: [...new Set((detection === DETECTION.FULL ? fullBy : partialBy).map((f) => f.type))],
      money: result.money,
      money_error: errors.length ? round4(Math.min(...errors)) : null,
      summary: result.summary,
    };
  });

  const scoredFindings = normalized.map((finding) => {
    const accepting = [];
    for (const result of leakResults) {
      const probe = probeById.get(result.probe_id);
      for (const matcher of probe.matches || []) {
        if (matcherAccepts(matcher, finding, result.metrics)) { accepting.push(result); break; }
      }
    }
    const present = accepting.filter((r) => r.status === PROBE_STATUS.PRESENT);
    const absent = accepting.filter((r) => r.status === PROBE_STATUS.ABSENT);
    let classification = CLASSIFICATION.UNASSESSABLE;
    let reason = accepting.length ? 'probe_insufficient' : 'no_ground_truth_probe';
    if (present.length) { classification = CLASSIFICATION.TRUE_POSITIVE; reason = null; }
    else if (absent.length) { classification = CLASSIFICATION.FALSE_POSITIVE; reason = 'ground_truth_absent'; }
    return {
      id: finding.id,
      type: finding.type,
      dedupe_key: finding.dedupe_key,
      title: finding.title,
      certainty: finding.certainty,
      classification,
      reason,
      confirmed_by: present.map((r) => r.probe_id),
      refuted_by: classification === CLASSIFICATION.FALSE_POSITIVE ? absent.map((r) => r.probe_id) : [],
      money: finding.money,
    };
  });

  const count = (list, predicate) => list.filter(predicate).length;
  const tp = count(scoredFindings, (f) => f.classification === CLASSIFICATION.TRUE_POSITIVE);
  const fp = count(scoredFindings, (f) => f.classification === CLASSIFICATION.FALSE_POSITIVE);
  const byCertainty = (certainty) => {
    const subset = scoredFindings.filter((f) => f.certainty === certainty);
    const t = count(subset, (f) => f.classification === CLASSIFICATION.TRUE_POSITIVE);
    const p = count(subset, (f) => f.classification === CLASSIFICATION.FALSE_POSITIVE);
    return { true_positives: t, false_positives: p, precision: round4(ratio(t, t + p)) };
  };
  const full = count(groundTruth, (g) => g.detection === DETECTION.FULL);
  const partial = count(groundTruth, (g) => g.detection === DETECTION.PARTIAL);
  const moneyErrors = groundTruth.map((g) => g.money_error).filter((v) => v !== null);

  const stages = {};
  for (const g of groundTruth) {
    const stage = stages[g.lifecycle_stage] || (stages[g.lifecycle_stage] = { present: 0, detected_full: 0, detected_partial: 0 });
    stage.present += 1;
    if (g.detection === DETECTION.FULL) stage.detected_full += 1;
    if (g.detection === DETECTION.PARTIAL) stage.detected_partial += 1;
  }

  const summary = {
    probe_set_version: PROBE_SET_VERSION,
    leak_probes: leakResults.length,
    present_leaks: groundTruth.length,
    absent_leaks: count(leakResults, (r) => r.status === PROBE_STATUS.ABSENT),
    // Leak probes only; integrity probes are counted apart (Phase 1 deferral).
    insufficient_probes: count(leakResults, (r) => r.status === PROBE_STATUS.INSUFFICIENT),
    insufficient_integrity_probes: count(results, (r) => r.kind === KINDS.DATA_INTEGRITY && r.status === PROBE_STATUS.INSUFFICIENT),
    failed_probes: count(results, (r) => r.status === PROBE_STATUS.ERROR),
    detected_full: full,
    detected_partial: partial,
    missed: groundTruth.length - full - partial,
    detection_rate: round4(ratio(full, groundTruth.length)),
    detection_rate_any: round4(ratio(full + partial, groundTruth.length)),
    findings_count: scoredFindings.length,
    true_positives: tp,
    false_positives: fp,
    unassessable: scoredFindings.length - tp - fp,
    precision: round4(ratio(tp, tp + fp)),
    precision_deterministic: byCertainty(CERTAINTY.DETERMINISTIC),
    precision_statistical: byCertainty(CERTAINTY.STATISTICAL),
    money_error_mean: round4(mean(moneyErrors)),
    money_error_max: moneyErrors.length ? round4(Math.max(...moneyErrors)) : null,
    money_compared: moneyErrors.length,
    integrity_defects: results.filter((r) => r.kind === KINDS.DATA_INTEGRITY && r.status === PROBE_STATUS.PRESENT).map((r) => r.probe_id),
    stages,
  };

  return { summary, groundTruth, findings: scoredFindings };
}

/**
 * Ledger rows, one per detector: every known finding type plus any other
 * type that fired. Feedback is the latest verdict per finding for this store.
 * Pure.
 */
function buildLedgerRows({ storeId, scored, feedbackRows = [], probes = listProbes() }) {
  const probeById = new Map(probes.map((probe) => [probe.id, probe]));
  const types = [...new Set([...KNOWN_FINDING_TYPES, ...scored.findings.map((f) => f.type)])];
  const feedbackByType = new Map();
  for (const row of feedbackRows) {
    if (!feedbackByType.has(row.finding_type)) feedbackByType.set(row.finding_type, []);
    feedbackByType.get(row.finding_type).push(row);
  }
  return types.map((type) => {
    const own = scored.findings.filter((f) => f.type === type);
    const fullMissed = scored.groundTruth.filter((g) => g.detection !== DETECTION.FULL
      && (probeById.get(g.probe_id)?.matches || []).some((m) => m.coverage === 'full' && m.type === type));
    const fullHit = scored.groundTruth.filter((g) => g.detection === DETECTION.FULL && g.detected_by.includes(type));
    const errors = fullHit.map((g) => g.money_error).filter((v) => v !== null);
    const feedback = summarizeFeedback(feedbackByType.get(type) || [], type).counts;
    return {
      store_id: storeId,
      detector: type,
      certainty: certaintyOf(type),
      findings_count: own.length,
      true_positives: own.filter((f) => f.classification === CLASSIFICATION.TRUE_POSITIVE).length,
      false_positives: own.filter((f) => f.classification === CLASSIFICATION.FALSE_POSITIVE).length,
      false_negatives: fullMissed.length,
      unassessable: own.filter((f) => f.classification === CLASSIFICATION.UNASSESSABLE).length,
      feedback_correct: feedback.correct,
      feedback_incorrect: feedback.incorrect,
      feedback_unsure: feedback.unsure,
      verification_outcome: null,
      money_error_ratio: errors.length ? round4(mean(errors)) : null,
      details: {
        confirmed_by: [...new Set(own.flatMap((f) => f.confirmed_by))],
        refuted_by: [...new Set(own.flatMap((f) => f.refuted_by))],
        missed_probes: fullMissed.map((g) => g.probe_id),
        detected_probes: fullHit.map((g) => g.probe_id),
      },
    };
  });
}

/** Findings Revluma had stored and still open at `asOf`. */
async function loadRecordedFindings(db, storeId, asOf) {
  const rows = await db.intelligence_findings.findMany({
    where: {
      store_id: storeId,
      detected_at: { lte: asOf },
      OR: [
        { status: { in: ['open', 'acknowledged'] } },
        { cleared_at: { gt: asOf } },
        { resolved_at: { gt: asOf } },
        { dismissed_at: { gt: asOf } },
      ],
    },
    select: { id: true, type: true, store_id: true, dedupe_key: true, title: true, evidence: true },
    orderBy: { detected_at: 'desc' },
    take: MAX_RECORDED_FINDINGS,
  });
  return rows;
}

async function loadFeedbackRows(db, storeId, asOf) {
  if (!db.finding_feedback || typeof db.finding_feedback.findMany !== 'function') return [];
  return db.finding_feedback.findMany({
    where: { store_id: storeId, updated_at: { lte: asOf } },
    select: { finding_id: true, finding_type: true, verdict: true, updated_at: true },
    take: 20000,
  });
}

async function readSnapshot(db, { store, asOf, mode, probes, evaluate, savepoints }) {
  const probeResults = await runProbes(db, { storeId: store.id, asOf, probes, savepoints });
  let findings;
  let assessments = null;
  if (mode === MODES.EVALUATE) {
    const evaluated = await evaluate(db, store.organization_id, { now: asOf });
    findings = (evaluated?.findings || []).filter((f) => (f?.scope?.storeId || f?.store_id || f?.evidence?.storeId) === store.id);
    if (Array.isArray(evaluated?.detector_assessments)) {
      assessments = evaluated.detector_assessments.filter((item) => item?.storeId === store.id);
    }
  } else {
    findings = await loadRecordedFindings(db, store.id, asOf);
  }
  const feedbackRows = await loadFeedbackRows(db, store.id, asOf);
  return { probeResults, findings, feedbackRows, assessments };
}

/**
 * Finding contract v2 coverage for the replayed findings (gate 2.1) plus the
 * deduplicated money at risk (gate 2.2). Pure.
 */
function summarizeContracts(findings) {
  const list = Array.isArray(findings) ? findings.filter(Boolean) : [];
  let money = 0; let nonMoney = 0; let invalid = 0; let missing = 0;
  const withContracts = list.map((finding) => {
    const contract = finding.contract || contractOf(finding);
    if (!contract) { missing += 1; return finding; }
    if (validateContract(contract, finding.type).length) invalid += 1;
    else if (contract.finding_kind === 'money') money += 1;
    else nonMoney += 1;
    return { ...finding, contract };
  });
  const aggregate = moneyAtRisk(withContracts);
  return { findings: list.length, money, non_money: nonMoney, invalid, missing, money_at_risk: aggregate.stores };
}

/**
 * Replay view of the per-detector data contracts: counts by state and, for each
 * detector that could not assess, its first reasons. null when not evaluated
 * (recorded mode).
 */
function summarizeDetectorAssessments(assessments) {
  if (!Array.isArray(assessments)) return null;
  const counts = { detected: 0, not_detected: 0, cannot_assess: 0 };
  const cannotAssess = [];
  for (const item of assessments) {
    counts[item.state] = (counts[item.state] || 0) + 1;
    if (item.state === 'cannot_assess') {
      cannotAssess.push({ type: item.type, reasons: (item.reasons || []).slice(0, 3).map((reason) => reason.code + (reason.resource ? `:${reason.resource}` : reason.precondition ? `:${reason.precondition}` : reason.sample ? `:${reason.sample}` : '')) });
    }
  }
  return { ...counts, cannot_assess_detectors: cannotAssess };
}

function defaultEvaluate(db, organizationId, options) {
  // Required lazily: the aggregator pulls in the whole findings pipeline.
  const { evaluateOrganizationFindings } = require('../intelligenceFindingsAggregator');
  return evaluateOrganizationFindings(db, organizationId, options);
}

function codeVersion() {
  const value = process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || process.env.SOURCE_VERSION || null;
  return value ? String(value).slice(0, 64) : null;
}

/**
 * Replay one store. Returns { run_id, summary, ground_truth, findings,
 * probe_results, ledger }. With persist=false nothing is written.
 */
async function runReplay(prisma, {
  storeId, asOf, mode = MODES.EVALUATE, trigger = TRIGGERS.MANUAL, persist = true,
  probes = listProbes(), evaluate = defaultEvaluate, useTransaction = true, now = () => new Date(),
} = {}) {
  if (!UUID.test(String(storeId || ''))) throw harnessError('INVALID_STORE_ID');
  if (!Object.values(MODES).includes(mode)) throw harnessError('INVALID_MODE');
  if (!Object.values(TRIGGERS).includes(trigger)) throw harnessError('INVALID_TRIGGER');
  // Default to the injected clock, not the wall clock, so `now` is the only time source.
  const instant = new Date(asOf === undefined || asOf === null ? now() : asOf);
  if (!Number.isFinite(instant.getTime())) throw harnessError('INVALID_AS_OF');
  if (instant.getTime() > now().getTime() + 60_000) throw harnessError('AS_OF_IN_FUTURE');

  const store = await prisma.stores.findUnique({ where: { id: storeId }, select: { id: true, organization_id: true } });
  if (!store) throw harnessError('STORE_NOT_FOUND', 404);

  const run = persist ? await prisma.leak_replay_runs.create({
    data: { store_id: store.id, mode, trigger, status: 'running', as_of: instant, probe_set_version: PROBE_SET_VERSION, code_version: codeVersion() },
    select: { id: true },
  }) : null;

  let stage = 'snapshot';
  try {
    const snapshot = useTransaction
      ? await prisma.$transaction(async (tx) => {
        const transactionMode = await openReadOnlySnapshot(tx);
        stage = 'read';
        return { ...(await readSnapshot(tx, { store, asOf: instant, mode, probes, evaluate, savepoints: true })), transactionMode };
      }, { isolationLevel: SNAPSHOT_ISOLATION, timeout: TRANSACTION_TIMEOUT_MS, maxWait: 15_000 })
      : { ...(await readSnapshot(prisma, { store, asOf: instant, mode, probes, evaluate, savepoints: false })), transactionMode: null };
    stage = 'score';

    const scored = scoreReplay({ probeResults: snapshot.probeResults, findings: snapshot.findings, probes });
    const fidelity = now().getTime() - instant.getTime() > CURRENT_STATE_SKEW_MS
      ? 'current_state_tables_read_now' : 'as_of_now';
    const summary = { ...scored.summary, mode, as_of: instant.toISOString(), fidelity, transaction: snapshot.transactionMode,
      detector_assessments: summarizeDetectorAssessments(snapshot.assessments),
      contract_v2: summarizeContracts(snapshot.findings) };
    const ledger = buildLedgerRows({ storeId: store.id, scored, feedbackRows: snapshot.feedbackRows, probes });

    stage = 'persist';
    if (run) {
      await prisma.$transaction([
        prisma.leak_precision_ledger.createMany({ data: ledger.map((row) => ({ ...row, run_id: run.id })) }),
        prisma.leak_replay_runs.update({
          where: { id: run.id },
          data: {
            status: 'completed',
            leak_probes: summary.leak_probes,
            present_leaks: summary.present_leaks,
            insufficient_probes: summary.insufficient_probes,
            failed_probes: summary.failed_probes,
            detected_full: summary.detected_full,
            detected_partial: summary.detected_partial,
            detection_rate: summary.detection_rate,
            findings_count: summary.findings_count,
            true_positives: summary.true_positives,
            false_positives: summary.false_positives,
            unassessable: summary.unassessable,
            precision: summary.precision,
            money_error_mean: summary.money_error_mean,
            integrity_defects: summary.integrity_defects.length,
            summary: jsonSafe({ ...summary, ground_truth: scored.groundTruth }),
            probe_results: jsonSafe(snapshot.probeResults),
            findings: jsonSafe(scored.findings),
            completed_at: now(),
          },
        }),
      ]);
    }

    return {
      run_id: run?.id || null,
      summary,
      ground_truth: scored.groundTruth,
      findings: scored.findings,
      probe_results: snapshot.probeResults,
      ledger,
    };
  } catch (error) {
    if (run) {
      await prisma.leak_replay_runs.update({
        where: { id: run.id },
        data: {
          status: 'failed',
          error_code: errorCodeOf(error),
          summary: { mode, as_of: instant.toISOString(), failed_stage: stage, error_code: errorCodeOf(error) },
          completed_at: now(),
        },
      }).catch(() => {});
    }
    throw error;
  }
}

module.exports = {
  MODES,
  TRIGGERS,
  PROBE_STATUS,
  CLASSIFICATION,
  DETECTION,
  runReplay,
  runProbes,
  scoreReplay,
  summarizeDetectorAssessments,
  summarizeContracts,
  buildLedgerRows,
  normalizeProbeRow,
  normalizeFinding,
  findingMoney,
  jsonSafe,
  errorCodeOf,
  openReadOnlySnapshot,
  SNAPSHOT_ISOLATION,
};
