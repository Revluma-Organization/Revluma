import { describe, expect, it } from "vitest";
import { resolvePulseStatus, syncedLabel } from "./statusBoard";
import { resolvePulseRows } from "./PulsePanel";
import { resolvePulseKpis } from "./KpiStrip";
import { resolveStoreHealth } from "@/lib/storeHealth";
import type { CommandCenterData, EvidenceResource, Finding } from "./types";

/**
 * Stage 8 behaviour, tested at the resolution layer rather than through the
 * DOM: the status banner is the page's one-line answer, so what it decides —
 * and in what precedence — deserves direct tests.
 */

const finding = (extra: Partial<Finding> = {}): Finding =>
  ({
    contract_version: "command-center-priority-finding-v1",
    id: "f1",
    organization_id: "org",
    store_id: "store",
    category: "business_performance",
    type: "revenue_change",
    severity: "high",
    title: "Net sales declined",
    description: "d",
    priority: { method_version: "finding-priority-v1", classification: "high", rationale: [], tie: null },
    reporting_period: {
      kind: "k", timezone: "UTC", start: null, end: null,
      current_start: null, current_end: null, comparison_start: null, comparison_end: null,
    },
    detected_at: "2026-11-08T10:00:00Z",
    last_verified_at: null,
    evidence_freshness: { state: "fresh", as_of: null, observed_at: null, age_seconds: null, reason: null },
    coverage: { state: "complete", complete: true, source: null, run_id: null },
    confidence: { classification: "high", rationale: [], numerical_score: null },
    limitations: [],
    unknowns: [],
    lifecycle: { state: "open", current_validity: "current_evidence_verified", invalidated: false },
    evidence: { classification: "verified_observation", source: "orders", observations: [], references: [], duplicate_finding_ids: [] },
    recommendation: {
      available: true, step: null, rationale: null, expected_result: null,
      validation_method: null, prerequisites: [], read_only: true, executed: false,
    },
    investigation: {
      finding_id: "f1", route: "/dashboard/rev-intell?finding=f1",
      context_contract: "rev-selected-finding-v1", revalidate_on_open: true,
    },
    read_only: true,
    next_step: { label: "Investigate", route: "/x" },
    ...extra,
  }) as Finding;

const resource = (extra: Partial<EvidenceResource> = {}): EvidenceResource =>
  ({
    store_id: "store", resource: "orders", label: "orders", availability: "available",
    reason: null, freshness: "fresh", last_success_at: "2026-11-08T11:50:00Z",
    last_attempt_at: null, sync_state: "succeeded", limitations: [], coverage: "complete",
    ...extra,
  }) as EvidenceResource;

const evaluation = (extra: Record<string, unknown> = {}) => ({
  contract_version: "signal-evaluation-coverage-v1" as const,
  evaluated_at: "2026-11-08T12:00:00Z",
  period_days: 7,
  complete: true,
  incomplete: false,
  summary: {
    total_signals: 5, evaluated_count: 5, verified_findings_count: 0,
    not_detected_count: 5, not_evaluated_count: 0, failed_count: 0, stale_count: 0,
  },
  signals: [],
  ...extra,
});

const data = (extra: Partial<CommandCenterData> = {}): CommandCenterData =>
  ({
    contract_version: "command-center-v1",
    read_only: true,
    retrieved_at: "2026-11-08T12:00:00Z",
    context: {
      organization_id: "org",
      store: { id: "store", name: "store.myshopify.com", platform: "shopify" },
      currency: "USD",
      reporting_period: { kind: "k", timezone: "UTC", note: "n" },
      comparison_period: { kind: "p", comparability: "c" },
    },
    business_state: {
      id: "b", version: "1", generated_at: "x", data_freshness_at: "x",
      computation_status: "complete", presentation_status: "current", stale: false, warnings: [],
    },
    integration: null,
    briefing: {
      headline: "h", summary: "s", tone: "default", observation: null, implication: null,
      evidence_quality: "complete_snapshot", no_findings_note: "n", limitations: [],
      next_investigation: { kind: "explore_evidence", finding_id: null, label: "l", reason: "r", route: "/x" },
    },
    metrics: [],
    findings: [],
    activity: [],
    priority_finding: null,
    priority_selection: {
      method_version: "m", eligible_count: 0, tie: null, exclusions: [],
      no_defensible_priority: true, reason: "r",
    },
    evidence: {
      overall: "current", snapshot_generated_at: "x", source_data_at: "x",
      last_successful_sync_at: "2026-11-08T11:50:00Z",
      resources: [resource()], limitations: [], unknown_semantics: "n",
    },
    ...extra,
  }) as CommandCenterData;

describe("resolvePulseStatus — precedence", () => {
  it("reports a clean store as having no issues, not as healthy", () => {
    const status = resolvePulseStatus(data({ signal_evaluation: evaluation() }), null);
    expect(status.tone).toBe("healthy");
    expect(status.label).toBe("No issues found");
    expect(status.detail).toBe("5/5 signals checked");
    // The description is explicit that a clean run is bounded by its scope.
    expect(status.description).toMatch(/no open finding was returned/i);
  });

  it("never calls an unevaluated store healthy", () => {
    const status = resolvePulseStatus(data(), null);
    expect(status.tone).toBe("unknown");
    expect(status.label).toBe("Not evaluated");
    expect(status.description).toMatch(/does not mean the store is healthy/i);
  });

  it("flags partial coverage even when nothing was found", () => {
    const status = resolvePulseStatus(
      data({
        signal_evaluation: evaluation({
          complete: false,
          incomplete: true,
          summary: {
            total_signals: 5, evaluated_count: 3, verified_findings_count: 0,
            not_detected_count: 3, not_evaluated_count: 2, failed_count: 0, stale_count: 0,
          },
        }),
      }),
      null,
    );
    expect(status.tone).toBe("unknown");
    expect(status.label).toBe("Partial coverage");
    expect(status.detail).toBe("2 signals not evaluated");
  });

  it("puts blocked data sources ahead of business findings", () => {
    const status = resolvePulseStatus(
      data({
        findings: [finding({ severity: "critical" })],
        evidence: {
          ...data().evidence,
          resources: [
            resource(),
            resource({ resource: "inventory.levels", label: "inventory levels", availability: "unauthorized" }),
          ],
        },
      }),
      null,
    );
    expect(status.tone).toBe("blocked");
    expect(status.label).toBe("Data blocked");
    // The detail now states the consequence, not just a count: with Today's
    // Brief removed, the banner is the only place this is said in words.
    expect(status.detail).toBe("1 source can't be read");
    expect(status.description).toMatch(/inventory levels/);
  });

  it("flags stale data as blocked, because every figure describes the past", () => {
    const status = resolvePulseStatus(
      data({
        business_state: { ...data().business_state, stale: true, presentation_status: "stale" },
        signal_evaluation: evaluation(),
      }),
      null,
    );
    expect(status.tone).toBe("blocked");
    expect(status.label).toBe("Data stale");
  });

  it("escalates a high finding but keeps a medium-only queue under review", () => {
    const high = resolvePulseStatus(
      data({ findings: [finding({ severity: "high" })], signal_evaluation: evaluation() }),
      null,
    );
    expect(high.label).toBe("Attention needed");
    expect(high.attentionFindingId).toBe("f1");

    const medium = resolvePulseStatus(
      data({ findings: [finding({ severity: "medium" })], signal_evaluation: evaluation() }),
      null,
    );
    expect(medium.label).toBe("Under review");
  });

  it("ranks the attention finding by severity, then by how long it has been open", () => {
    const status = resolvePulseStatus(
      data({
        findings: [
          finding({ id: "old-low", severity: "low", detected_at: "2026-11-01T00:00:00Z" }),
          finding({ id: "older-high", severity: "high", detected_at: "2026-11-02T00:00:00Z" }),
          finding({ id: "newer-high", severity: "high", detected_at: "2026-11-07T00:00:00Z" }),
        ],
      }),
      null,
    );
    expect(status.rankedFindingIds).toEqual(["older-high", "newer-high", "old-low"]);
    expect(status.attentionFindingId).toBe("older-high");
  });

  it("counts only high and critical findings in the banner's detail", () => {
    const status = resolvePulseStatus(
      data({
        findings: [
          finding({ id: "a", severity: "critical" }),
          finding({ id: "b", severity: "high" }),
          finding({ id: "c", severity: "medium" }),
        ],
      }),
      null,
    );
    expect(status.detail).toBe("2 high-priority findings");
  });
});

describe("syncedLabel", () => {
  it("states the absence of a timestamp instead of implying freshness", () => {
    expect(
      syncedLabel(data({ evidence: { ...data().evidence, last_successful_sync_at: null } })),
    ).toBe("Sync time not recorded");
  });

  it("formats the last successful synchronization", () => {
    expect(syncedLabel(data())).toMatch(/^Synced Nov 8, \d{2}:\d{2}$/);
  });

  it("treats an unparseable timestamp as missing rather than 'Invalid Date'", () => {
    expect(
      syncedLabel(data({ evidence: { ...data().evidence, last_successful_sync_at: "not-a-date" } })),
    ).toBe("Sync time not recorded");
  });
});

describe("resolvePulseKpis", () => {
  it("shows an em dash, never a zero, when no order count is delivered", () => {
    const kpis = resolvePulseKpis(data(), null);
    const orders = kpis.find((kpi) => kpi.id === "orders")!;
    expect(orders.value).toBe("—");
    expect(orders.baseline).not.toBe("not recorded");
    expect(orders.selectable).toBe(false);
  });

  it("shows a verified zero as 0 with the reporting window", () => {
    const base = data();
    const kpis = resolvePulseKpis(
      {
        ...base,
        context: { ...base.context, reporting_period: { ...base.context.reporting_period, label: "Last 7 days" } },
        business_health: {
          by_category: {
            orders: { category: "orders", value: 0, data_quality: "complete", timezone: "UTC", coverage: { reason: "ok" } },
          },
          indicators: [],
        } as unknown as CommandCenterData["business_health"],
      },
      null,
    );
    const orders = kpis.find((kpi) => kpi.id === "orders")!;
    expect(orders.value).toBe("0");
    expect(orders.baseline).toBe("last 7 days");
    expect(orders.selectable).toBe(true);
  });

  it("describes coverage against the reported sources", () => {
    const kpis = resolvePulseKpis(
      data({
        evidence: {
          ...data().evidence,
          resources: [resource(), resource({ resource: "inventory.levels", availability: "unauthorized" })],
        },
      }),
      null,
    );
    const coverage = kpis.find((kpi) => kpi.id === "coverage")!;
    expect(coverage.value).toBe("1/2");
    expect(coverage.baseline).toBe("1 limited");
    expect(coverage.tone).toBe("attention");
  });

  it("keeps the documented health score, with the formula in the tooltip", () => {
    const base = data({ findings: [finding()], signal_evaluation: evaluation() });
    const health = resolveStoreHealth(base);
    const kpis = resolvePulseKpis(base, health);
    const tile = kpis.find((kpi) => kpi.id === "health")!;

    expect(tile.value).toBe(String(health!.score));
    expect(tile.suffix).toBe("of 100");
    expect(tile.baseline).toBe(health!.bandLabel);
    // The Stage 7 decision was "show the formula on demand" — the tile's
    // tooltip is that demand.
    expect(tile.title).toContain("Start at 100");
    expect(tile.title).toContain(`Score ${health!.score}/100`);
    // Never a fabricated comparison: no previous-period delta exists.
    expect(tile.title).not.toMatch(/vs (prior|previous)/i);
    expect(kpis.every((kpi) => !/[▲▼]/.test(kpi.baseline))).toBe(true);
  });

  it("shows health as unscored rather than 0 when nothing was evaluated", () => {
    const kpis = resolvePulseKpis(data(), null);
    const tile = kpis.find((kpi) => kpi.id === "health")!;
    expect(tile.value).toBe("—");
    expect(tile.baseline).toBe("not scoreable");
    expect(tile.selectable).toBe(false);
  });

  it("baselines open issues on severity rather than repeating the tile's number", () => {
    const kpis = resolvePulseKpis(
      data({ findings: [finding({ severity: "high" }), finding({ id: "b", severity: "low" })] }),
      null,
    );
    const tile = kpis.find((kpi) => kpi.id === "signals")!;
    expect(tile.value).toBe("2");
    expect(tile.baseline).toBe("1 high or critical");
  });
});

describe("resolvePulseRows", () => {
  it("groups open issues by severity, highest first", () => {
    const { rows } = resolvePulseRows("signals", {
      findings: [
        finding({ id: "a", severity: "high" }),
        finding({ id: "b", severity: "high" }),
        finding({ id: "c", severity: "critical" }),
      ],
      metrics: [],
    });
    expect(rows.map((row) => [row.label, row.count])).toEqual([
      ["Critical", 1],
      ["High", 2],
    ]);
  });

  it("keeps a severity tier at zero out of the chart rather than drawing it", () => {
    const { rows } = resolvePulseRows("signals", {
      findings: [finding({ severity: "low" })],
      metrics: [],
    });
    expect(rows.map((row) => row.label)).toEqual(["Low"]);
  });

  it("refuses to draw a per-day series the contract does not provide", () => {
    const { rows, caption } = resolvePulseRows("orders", { findings: [], metrics: [] });
    expect(rows).toHaveLength(0);
    expect(caption).toMatch(/no per-day split is drawn/i);
  });
});
