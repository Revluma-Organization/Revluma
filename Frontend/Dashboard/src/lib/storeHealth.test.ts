import { describe, expect, it } from "vitest";
import { healthBandFor, healthFormulaLines, isScoreableFinding, resolveStoreHealth, SEVERITY_WEIGHT } from "./storeHealth";
import { ccMetric, ccResource, commandCenterFixture } from "@/components/command-center/testFixtures";
import { ccFinding } from "@/test/commandCenterFixtures";
import type { CommandCenterData, Finding } from "@/components/command-center/types";

/**
 * Store health is the one derived number on the page, so its arithmetic is
 * pinned here: the published formula, the exclusion gate, the cap, and the
 * explicit null when nothing can be scored.
 */

const evaluation = (evaluated: number, total: number) => ({
  contract_version: "signal-evaluation-coverage-v1" as const,
  evaluated_at: "2026-11-08T11:30:00Z",
  period_days: 7,
  complete: evaluated === total,
  incomplete: evaluated !== total,
  summary: {
    total_signals: total,
    evaluated_count: evaluated,
    verified_findings_count: 0,
    not_detected_count: evaluated,
    not_evaluated_count: Math.max(0, total - evaluated),
    failed_count: 0,
    stale_count: 0,
  },
  signals: [],
});

const withFindings = (findings: Finding[], extra: Partial<CommandCenterData> = {}) =>
  commandCenterFixture({ findings, ...extra });

const finding = (severity: Finding["severity"], extra: Partial<Finding> = {}) =>
  ccFinding({ severity, ...extra }) as Finding;

describe("resolveStoreHealth", () => {
  it("returns null when there is neither an evaluation nor an open finding", () => {
    expect(resolveStoreHealth(commandCenterFixture({ findings: [] }))).toBeNull();
  });

  it("scores a fully evaluated store with no findings at 100", () => {
    const health = resolveStoreHealth(
      withFindings([], { signal_evaluation: evaluation(6, 6) }),
    );
    expect(health).not.toBeNull();
    expect(health!.score).toBe(100);
    expect(health!.band).toBe("healthy");
    expect(health!.openPenalty).toBe(0);
    expect(health!.coveragePenalty).toBe(0);
  });

  it("subtracts the documented severity weight per open finding", () => {
    const health = resolveStoreHealth(
      withFindings([finding("high")], { signal_evaluation: evaluation(6, 6) }),
    );
    expect(SEVERITY_WEIGHT.high).toBe(12);
    expect(health!.openPenalty).toBe(12);
    expect(health!.score).toBe(88);
  });

  it("caps the open-finding penalty at 60", () => {
    const many = Array.from({ length: 6 }, (_, index) =>
      finding("critical", { id: `finding-${index}` }),
    );
    const health = resolveStoreHealth(
      withFindings(many, { signal_evaluation: evaluation(6, 6) }),
    );
    expect(health!.openPenalty).toBe(60);
    expect(health!.score).toBe(40);
  });

  it("subtracts a 20-point maximum for unevaluated signal categories", () => {
    const health = resolveStoreHealth(
      withFindings([], { signal_evaluation: evaluation(3, 6) }),
    );
    expect(health!.coveragePenalty).toBe(10);
    expect(health!.score).toBe(90);

    const none = resolveStoreHealth(withFindings([], { signal_evaluation: evaluation(0, 6) }));
    expect(none!.coveragePenalty).toBe(20);
    expect(none!.score).toBe(80);
  });

  it("subtracts 10 once when the snapshot is stale", () => {
    const base = commandCenterFixture({ signal_evaluation: evaluation(6, 6) });
    const health = resolveStoreHealth({
      ...base,
      business_state: { ...base.business_state!, stale: true },
    });
    expect(health!.stalePenalty).toBe(10);
    expect(health!.score).toBe(90);
    expect(health!.stale).toBe(true);
  });

  it("excludes findings the backend could not establish", () => {
    const unsupported = finding("critical", {
      id: "unsupported",
      confidence: { classification: "insufficient_evidence", rationale: [], numerical_score: null },
    });
    const invalidated = finding("critical", {
      id: "invalidated",
      lifecycle: { state: "invalidated", current_validity: "historical_invalidated", invalidated: true },
    });
    expect(isScoreableFinding(unsupported)).toBe(false);
    expect(isScoreableFinding(invalidated)).toBe(false);

    const health = resolveStoreHealth(
      withFindings([unsupported, invalidated], { signal_evaluation: evaluation(6, 6) }),
    );
    expect(health!.openCount).toBe(0);
    expect(health!.score).toBe(100);
  });

  it("groups the open findings by severity, largest weight first", () => {
    const health = resolveStoreHealth(
      withFindings(
        [finding("medium", { id: "a" }), finding("critical", { id: "b" }), finding("medium", { id: "c" })],
        { signal_evaluation: evaluation(6, 6) },
      ),
    );
    expect(health!.severityMix).toEqual([
      { severity: "critical", count: 1 },
      { severity: "medium", count: 2 },
    ]);
    expect(health!.basis).toContain("3 open findings");
  });

  it("maps score boundaries to bands", () => {
    expect(healthBandFor(100).band).toBe("healthy");
    expect(healthBandFor(80).band).toBe("healthy");
    expect(healthBandFor(79).band).toBe("attention");
    expect(healthBandFor(60).band).toBe("attention");
    expect(healthBandFor(59).band).toBe("deteriorating");
    expect(healthBandFor(40).band).toBe("deteriorating");
    expect(healthBandFor(39).band).toBe("critical");
    expect(healthBandFor(0).band).toBe("critical");
  });

  it("states the full arithmetic for the disclosure", () => {
    const health = resolveStoreHealth(
      withFindings([finding("high")], { signal_evaluation: evaluation(5, 6) }),
    )!;
    const lines = healthFormulaLines(health).join(" ");
    expect(lines).toContain("Start at 100");
    expect(lines).toContain("Open findings −12");
    expect(lines).toContain("Coverage −3");
    expect(lines).toContain(`Score ${health.score}/100`);
  });

  it("never produces a value outside 0–100", () => {
    const many = Array.from({ length: 10 }, (_, index) =>
      finding("critical", { id: `c-${index}` }),
    );
    const base = commandCenterFixture({ findings: many, signal_evaluation: evaluation(0, 6) });
    const health = resolveStoreHealth({
      ...base,
      business_state: { ...base.business_state!, stale: true },
    });
    expect(health!.score).toBe(10); // 100 - 60 - 20 - 10
    expect(health!.score).toBeGreaterThanOrEqual(0);
    expect(health!.score).toBeLessThanOrEqual(100);
  });
});

describe("fixtures still usable", () => {
  it("keeps the shared metric/resource helpers", () => {
    expect(ccMetric().id).toBe("net_sales_today");
    expect(ccResource().availability).toBe("available");
  });
});
