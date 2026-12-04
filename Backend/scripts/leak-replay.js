#!/usr/bin/env node
'use strict';

// Replay the detectors for one store against the ground-truth probes.
//
//   node scripts/leak-replay.js --store <uuid> [--as-of <ISO instant>] \
//     [--mode evaluate|recorded] [--persist] [--json]
//
// Reads through one REPEATABLE READ, READ ONLY transaction. Writes a
// leak_replay_runs row and its precision-ledger rows only with --persist.
// Prints the scores and, per present leak, whether a finding detected it.

const { prisma } = require('../src/configs/database');
const { runReplay, MODES, TRIGGERS } = require('../src/services/leakProgram/replayHarness');

function parseArgs(argv) {
  const args = { mode: MODES.EVALUATE, persist: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--store') args.storeId = argv[++i];
    else if (flag === '--as-of') args.asOf = argv[++i];
    else if (flag === '--mode') args.mode = argv[++i];
    else if (flag === '--persist') args.persist = true;
    else if (flag === '--json') args.json = true;
    else throw new Error(`Unknown argument: ${flag}`);
  }
  if (!args.storeId) throw new Error('--store <uuid> is required');
  return args;
}

function pct(value) {
  return value === null || value === undefined ? 'n/a' : `${(value * 100).toFixed(1)}%`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = await runReplay(prisma, {
    storeId: args.storeId,
    asOf: args.asOf ? new Date(args.asOf) : new Date(),
    mode: args.mode,
    trigger: TRIGGERS.MANUAL,
    persist: args.persist,
  });
  if (args.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  const s = result.summary;
  const lines = [
    `Replay ${s.mode} as of ${s.as_of} (probe set v${s.probe_set_version}, ${s.fidelity})${result.run_id ? `, run ${result.run_id}` : ''}`,
    `Detection: ${s.detected_full}/${s.present_leaks} in full (${pct(s.detection_rate)}), ${s.detected_full + s.detected_partial}/${s.present_leaks} in full or part (${pct(s.detection_rate_any)})`,
    `Precision: ${s.true_positives} true, ${s.false_positives} false, ${s.unassessable} not judged (${pct(s.precision)})`,
    `Money error: mean ${pct(s.money_error_mean)} over ${s.money_compared} compared`,
    `Probes: ${s.leak_probes} leak probes, ${s.insufficient_probes} insufficient, ${s.failed_probes} failed`,
    `Revluma data defects: ${s.integrity_defects.length ? s.integrity_defects.join(', ') : 'none'}`,
    '',
    'Present leaks:',
    ...result.ground_truth.map((g) => `  [${g.detection.padEnd(7)}] ${g.probe_id}${g.detected_by.length ? ` <- ${g.detected_by.join(', ')}` : ''}`),
    '',
    'Findings:',
    ...result.findings.map((f) => `  [${f.classification}] ${f.type}${f.reason ? ` (${f.reason})` : ''}`),
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

main()
  .catch((error) => {
    process.stderr.write(`leak-replay failed: ${error.code || error.message}\n`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect().catch(() => {}));
