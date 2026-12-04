'use strict';

// Operator access to the revenue-leak program's measuring stick: the
// ground-truth probes, replay runs and the precision ledger. Root admin only.

const { prisma } = require('../configs/database');
const { listProbes, describeProbe, PROBE_SET_VERSION } = require('../services/leakProgram/groundTruthProbes');
const { runReplay, MODES, TRIGGERS } = require('../services/leakProgram/replayHarness');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RUN_LIST_SELECT = {
  id: true, store_id: true, mode: true, trigger: true, status: true, as_of: true, probe_set_version: true, code_version: true,
  leak_probes: true, present_leaks: true, insufficient_probes: true, failed_probes: true, detected_full: true, detected_partial: true,
  detection_rate: true, findings_count: true, true_positives: true, false_positives: true, unassessable: true, precision: true,
  money_error_mean: true, integrity_defects: true, error_code: true, started_at: true, completed_at: true,
};

const fail = (res, status, code) => res.status(status).json({ success: false, error: { code } });

exports.listProbes = async (req, res, next) => {
  try {
    return res.status(200).json({ success: true, data: { probe_set_version: PROBE_SET_VERSION, probes: listProbes().map(describeProbe) } });
  } catch (error) { next(error); }
};

exports.listRuns = async (req, res, next) => {
  try {
    const storeId = req.query.storeId ? String(req.query.storeId) : null;
    if (storeId && !UUID.test(storeId)) return fail(res, 400, 'INVALID_STORE_ID');
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 20, 1), 100);
    const runs = await prisma.leak_replay_runs.findMany({
      where: storeId ? { store_id: storeId } : {},
      select: RUN_LIST_SELECT,
      orderBy: { created_at: 'desc' },
      take: limit,
    });
    return res.status(200).json({ success: true, data: runs });
  } catch (error) { next(error); }
};

exports.getRun = async (req, res, next) => {
  try {
    const runId = String(req.params.runId || '');
    if (!UUID.test(runId)) return fail(res, 400, 'INVALID_RUN_ID');
    const run = await prisma.leak_replay_runs.findUnique({
      where: { id: runId },
      include: { leak_precision_ledger: { orderBy: { detector: 'asc' } } },
    });
    if (!run) return fail(res, 404, 'RUN_NOT_FOUND');
    return res.status(200).json({ success: true, data: run });
  } catch (error) { next(error); }
};

exports.replay = async (req, res, next) => {
  try {
    const body = req.body || {};
    const storeId = String(body.storeId || '');
    if (!UUID.test(storeId)) return fail(res, 400, 'INVALID_STORE_ID');
    const mode = body.mode === undefined ? MODES.EVALUATE : String(body.mode);
    if (!Object.values(MODES).includes(mode)) return fail(res, 400, 'INVALID_MODE');
    const asOf = body.asOf === undefined ? new Date() : new Date(body.asOf);
    if (!Number.isFinite(asOf.getTime())) return fail(res, 400, 'INVALID_AS_OF');
    if (body.persist !== undefined && typeof body.persist !== 'boolean') return fail(res, 400, 'INVALID_PERSIST');
    const result = await runReplay(prisma, { storeId, asOf, mode, trigger: TRIGGERS.MANUAL, persist: body.persist !== false });
    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    if (error?.statusCode && error.statusCode < 500) return fail(res, error.statusCode, error.code);
    next(error);
  }
};
