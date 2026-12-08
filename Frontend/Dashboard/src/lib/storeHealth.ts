import type { CommandCenterData, Finding } from "@/components/command-center/types";

/**
 * Store health & order pulse — a *derived*, fully-documented composite.
 *
 * Why this exists: the supplied design leads with a 0–100 store-health score.
 * The backend does not compute one, so this module derives it from two inputs
 * that are already verified in the payload, and exposes the arithmetic so the
 * UI can state it. Nothing here is invented: every input is a recorded value.
 *
 * Formula (integer, deterministic, no randomness, no smoothing):
 *
 *   openPenalty    = Σ severity weight of open verified findings
 *                    (critical 20, high 12, medium 6, low 2), capped at 60
 *   coveragePenalty = round((1 − evaluated / total) × 20)      … 0–20
 *   stalePenalty   = 10 when the evidence snapshot is stale     … 0 or 10
 *   score          = clamp(100 − openPenalty − coveragePenalty − stalePenalty, 0, 100)
 *
 * Findings whose confidence is `insufficient_evidence` or
 * `unable_to_determine` are excluded — exactly the same gate the backend uses
 * when it certifies a finding (`commandCenterService.prioritizedFindings`).
 *
 * Deliberate omission: the design's "-12 pts vs prior 14d" chip. Prior
 * snapshots are not persisted, so no historical delta can be computed. The
 * card renders the score's basis instead ("High risk · limited coverage"),
 * which is derived from the same inputs and is always true.
 *
 * When nothing can be scored (no signal evaluation and no findings), the
 * result is `null` and the card must render an explicit unavailable state —
 * never a defaulted 100 or 0.
 */

export type HealthBand = "healthy" | "attention" | "deteriorating" | "critical";

export const HEALTH_BANDS: Array<{
  band: HealthBand;
  label: string;
  min: number;
}> = [
  { band: "critical", label: "Critical", min: 0 },
  { band: "deteriorating", label: "Deteriorating", min: 40 },
  { band: "attention", label: "Attention", min: 60 },
  { band: "healthy", label: "Healthy", min: 80 },
];

export const SEVERITY_WEIGHT: Record<Finding["severity"], number> = {
  critical: 20,
  high: 12,
  medium: 6,
  low: 2,
};

export const OPEN_PENALTY_CAP = 60;
export const COVERAGE_PENALTY_MAX = 20;
export const STALE_PENALTY = 10;

const EXCLUDED_CONFIDENCE = new Set(["insufficient_evidence", "unable_to_determine"]);

/** A finding counts only when it is open, valid, and supported by evidence. */
export function isScoreableFinding(finding: Finding): boolean {
  if (!finding || finding.lifecycle?.invalidated) return false;
  if (finding.lifecycle?.state === "resolved" || finding.lifecycle?.state === "closed") return false;
  if (EXCLUDED_CONFIDENCE.has(String(finding.confidence?.classification))) return false;
  return true;
}

export function healthBandFor(score: number): (typeof HEALTH_BANDS)[number] {
  let match = HEALTH_BANDS[0];
  for (const entry of HEALTH_BANDS) {
    if (score >= entry.min) match = entry;
  }
  return match;
}

export interface StoreHealth {
  /** 0–100 composite. */
  score: number;
  band: HealthBand;
  bandLabel: string;
  /** Open verified findings that contributed to the penalty. */
  openFindings: Finding[];
  openCount: number;
  /** Severity mix of the open findings, ordered critical → low. */
  severityMix: Array<{ severity: Finding["severity"]; count: number }>;
  evaluation: { evaluated: number; total: number } | null;
  openPenalty: number;
  coveragePenalty: number;
  stalePenalty: number;
  stale: boolean;
  /** One-line, always-true statement of what moved the score. */
  basis: string;
}

export function resolveStoreHealth(data: CommandCenterData): StoreHealth | null {
  const evaluation = data.signal_evaluation ?? null;
  const findings = Array.isArray(data.findings) ? data.findings : [];
  const openFindings = findings.filter(isScoreableFinding);

  if (!evaluation && openFindings.length === 0) return null;

  const severityMix = (["critical", "high", "medium", "low"] as Finding["severity"][])
    .map((severity) => ({
      severity,
      count: openFindings.filter((finding) => finding.severity === severity).length,
    }))
    .filter((entry) => entry.count > 0);

  const rawOpenPenalty = openFindings.reduce(
    (total, finding) => total + (SEVERITY_WEIGHT[finding.severity] ?? 0),
    0,
  );
  const openPenalty = Math.min(OPEN_PENALTY_CAP, rawOpenPenalty);

  const total = evaluation?.summary.total_signals ?? 0;
  const evaluated = evaluation?.summary.evaluated_count ?? 0;
  const coverageGap = total > 0 ? Math.max(0, total - evaluated) / total : 0;
  const coveragePenalty = Math.round(coverageGap * COVERAGE_PENALTY_MAX);

  // Stale = the evidence snapshot reports itself stale, or any open finding
  // carries stale evidence. Both are recorded states, never inferred.
  const stale =
    Boolean(data.business_state?.stale) ||
    openFindings.some((finding) => finding.evidence_freshness?.state === "stale");
  const stalePenalty = stale ? STALE_PENALTY : 0;

  const score = Math.max(0, Math.min(100, 100 - openPenalty - coveragePenalty - stalePenalty));
  const bandInfo = healthBandFor(score);

  const parts: string[] = [];
  if (openFindings.length > 0) {
    parts.push(
      `${openFindings.length} open ${openFindings.length === 1 ? "finding" : "findings"}`,
    );
  } else {
    parts.push("no open findings");
  }
  if (evaluation) {
    parts.push(`${evaluated}/${total} signals evaluated`);
  }
  if (stale) parts.push("stale evidence");

  return {
    score,
    band: bandInfo.band,
    bandLabel: bandInfo.label,
    openFindings,
    openCount: openFindings.length,
    severityMix,
    evaluation: evaluation ? { evaluated, total } : null,
    openPenalty,
    coveragePenalty,
    stalePenalty,
    stale,
    basis: parts.join(" · "),
  };
}

/** Human-readable formula, rendered in the card's disclosure. */
export function healthFormulaLines(health: StoreHealth): string[] {
  return [
    `Start at 100.`,
    `Open findings −${health.openPenalty}${health.openPenalty >= OPEN_PENALTY_CAP ? " (capped)" : ""} — critical 20, high 12, medium 6, low 2 each.`,
    `Coverage −${health.coveragePenalty} — ${health.evaluation ? `${health.evaluation.total - health.evaluation.evaluated} of ${health.evaluation.total} signals not evaluated` : "no signal evaluation"}.`,
    health.stale
      ? `Stale evidence −${health.stalePenalty} — the snapshot reports itself stale.`
      : `Stale evidence −0 — the snapshot is current.`,
    `Score ${health.score}/100.`,
  ];
}
