'use strict';

// "Was this right?" feedback on findings, and per-detector precision.
//
// Precision = findings judged correct / findings judged correct or incorrect,
// using each finding's latest answer (one finding counts once, however many
// people answered). A statistical funnel detector is switched off when there
// is enough feedback and even the optimistic end of its 95% precision interval
// is below the threshold, so a detector is never switched off on a few
// unlucky answers. An operator can switch it back on.

const { STATISTICAL_FUNNEL_TYPES } = require('./funnelLeakDetectors');
const { wilson } = require('./funnelStats');

const VERDICTS = Object.freeze(['correct', 'incorrect', 'unsure']);
const MIN_JUDGED_FOR_AUTO_DISABLE = 10;
const PRECISION_THRESHOLD = 0.5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function feedbackError(code, status = 400) {
  return Object.assign(new Error(code), { code, statusCode: status });
}

/** Pure: latest verdict per finding -> counts, precision and auto-disable decision. */
function summarize(rows, findingType) {
  const latest = new Map();
  for (const row of rows) {
    const previous = latest.get(row.finding_id);
    if (!previous || new Date(row.updated_at) > new Date(previous.updated_at)) latest.set(row.finding_id, row);
  }
  const counts = { correct: 0, incorrect: 0, unsure: 0 };
  for (const row of latest.values()) if (counts[row.verdict] !== undefined) counts[row.verdict] += 1;
  const judged = counts.correct + counts.incorrect;
  const precision = judged ? counts.correct / judged : null;
  const interval = judged ? wilson(counts.correct, judged) : null;
  const eligible = STATISTICAL_FUNNEL_TYPES.includes(findingType);
  const disable = eligible && judged >= MIN_JUDGED_FOR_AUTO_DISABLE && interval && interval.high < PRECISION_THRESHOLD;
  return {
    counts,
    judged,
    precision,
    precision_high: interval ? interval.high : null,
    disable,
    reason: disable
      ? `Merchants judged ${counts.incorrect} of ${judged} findings incorrect; precision ${(precision * 100).toFixed(0)}% (95% upper bound ${(interval.high * 100).toFixed(0)}%) is below ${(PRECISION_THRESHOLD * 100).toFixed(0)}%.`
      : null,
  };
}

async function recomputeDetectorAccuracy(prisma, findingType, now = new Date()) {
  const rows = await prisma.finding_feedback.findMany({
    where: { finding_type: findingType },
    select: { finding_id: true, verdict: true, updated_at: true },
    orderBy: { updated_at: 'desc' },
    take: 20000,
  });
  const summary = summarize(rows, findingType);
  const existing = await prisma.detector_accuracy.findUnique({ where: { finding_type: findingType }, select: { status: true } });
  // Operator re-enable sets status 'active_override'; it is never auto-disabled again.
  const override = existing?.status === 'active_override';
  const status = override ? 'active_override' : summary.disable ? 'auto_disabled' : (existing?.status === 'auto_disabled' ? 'auto_disabled' : 'active');
  const changed = status !== (existing?.status || 'active');
  const data = {
    correct_count: summary.counts.correct,
    incorrect_count: summary.counts.incorrect,
    unsure_count: summary.counts.unsure,
    precision: summary.precision,
    status,
    ...(changed ? { status_reason: summary.reason, status_changed_at: now } : {}),
    updated_at: now,
  };
  await prisma.detector_accuracy.upsert({
    where: { finding_type: findingType },
    create: { finding_type: findingType, ...data, status_reason: summary.reason, status_changed_at: changed ? now : null },
    update: data,
  });
  return { finding_type: findingType, ...summary, status };
}

async function recordFeedback(prisma, { organizationId, userId, findingId, verdict, note }) {
  if (!UUID.test(String(findingId || ''))) throw feedbackError('INVALID_FINDING_ID');
  if (!VERDICTS.includes(verdict)) throw feedbackError('INVALID_VERDICT');
  if (!UUID.test(String(userId || ''))) throw feedbackError('INVALID_USER', 401);
  const cleanNote = typeof note === 'string' && note.trim() ? note.trim().slice(0, 500) : null;
  const finding = await prisma.intelligence_findings.findFirst({
    where: { id: findingId, organization_id: organizationId },
    select: { id: true, store_id: true, type: true },
  });
  if (!finding) throw feedbackError('FINDING_NOT_FOUND', 404);
  const now = new Date();
  await prisma.finding_feedback.upsert({
    where: { finding_id_user_id: { finding_id: finding.id, user_id: userId } },
    create: { organization_id: organizationId, finding_id: finding.id, store_id: finding.store_id, finding_type: finding.type,
      user_id: userId, verdict, note: cleanNote },
    update: { verdict, note: cleanNote, updated_at: now },
  });
  const accuracy = await recomputeDetectorAccuracy(prisma, finding.type, now);
  return { finding_id: finding.id, verdict, detector: { finding_type: finding.type, precision: accuracy.precision, judged: accuracy.judged, status: accuracy.status } };
}

async function feedbackForFindings(prisma, { organizationId, userId, findingIds }) {
  const ids = (findingIds || []).filter((id) => UUID.test(String(id))).slice(0, 100);
  if (!ids.length) return {};
  const rows = await prisma.finding_feedback.findMany({
    where: { organization_id: organizationId, user_id: userId, finding_id: { in: ids } },
    select: { finding_id: true, verdict: true },
  });
  return Object.fromEntries(rows.map((row) => [row.finding_id, row.verdict]));
}

async function listDetectorAccuracy(prisma) {
  return prisma.detector_accuracy.findMany({ orderBy: { finding_type: 'asc' } });
}

async function setDetectorStatus(prisma, findingType, enabled, reason, now = new Date()) {
  const status = enabled ? 'active_override' : 'auto_disabled';
  return prisma.detector_accuracy.upsert({
    where: { finding_type: findingType },
    create: { finding_type: findingType, status, status_reason: String(reason || 'Operator change').slice(0, 300), status_changed_at: now, updated_at: now },
    update: { status, status_reason: String(reason || 'Operator change').slice(0, 300), status_changed_at: now, updated_at: now },
  });
}

module.exports = {
  VERDICTS,
  MIN_JUDGED_FOR_AUTO_DISABLE,
  PRECISION_THRESHOLD,
  summarize,
  recomputeDetectorAccuracy,
  recordFeedback,
  feedbackForFindings,
  listDetectorAccuracy,
  setDetectorStatus,
};
