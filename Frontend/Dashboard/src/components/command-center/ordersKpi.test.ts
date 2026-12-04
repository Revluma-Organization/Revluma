import { describe, expect, it } from "vitest";
import { resolveOrdersKpi } from "./ordersKpi";
import { ccMetric, ccResource, commandCenterFixture } from "./testFixtures";
import type { CommandCenterData } from "./types";

const indicator = (extra: Record<string, unknown> = {}) => ({
  id: "order_health",
  category: "orders",
  status: "healthy",
  data_quality: "complete",
  title: "Order health",
  explanation: "",
  value: 0,
  comparison_value: 2,
  change_pct: null,
  metric_definition: null,
  currency: null,
  reporting_period: { label: "last_7_days", start: null, end: null },
  comparison_period: null,
  timezone: "America/New_York",
  source_evidence: ["orders"],
  last_verified_at: null,
  freshness: "complete",
  coverage: { complete: true, data_quality: "complete", reason: "All bounding synchronization domains are current: orders.", domains: [] },
  confidence: null,
  limitations: [],
  next_step: null,
  status_changed_at: "2026-12-04T10:00:00Z",
  value_components: null,
  ...extra,
});

const withHealth = (ind: Record<string, unknown> | null, extra: Partial<CommandCenterData> = {}) =>
  commandCenterFixture({
    metrics: [ccMetric()],
    business_health: ind
      ? ({
          contract_version: "rev-business-health-v1",
          indicators: [ind],
          by_category: { orders: ind },
          reporting_period: { current: { label: "last_7_days", start: null, end: null }, comparison: null, timezone: "UTC", period_basis: "x" },
        } as unknown as CommandCenterData["business_health"])
      : null,
    ...extra,
  });

describe("resolveOrdersKpi", () => {
  it("shows a verified zero as 0, not as missing", () => {
    const kpi = resolveOrdersKpi(withHealth(indicator()));
    expect(kpi.value).toBe(0);
    expect(kpi.state).toBe("verified");
    expect(kpi.baseline).toBe("last 7 days");
    expect(kpi.title).toMatch(/verified zero/);
    expect(kpi.needsAttention).toBe(false);
  });

  it("uses the context window label when present", () => {
    const base = withHealth(indicator({ value: 12 }));
    const kpi = resolveOrdersKpi({
      ...base,
      context: { ...base.context, reporting_period: { ...base.context.reporting_period, label: "Last 30 days" } },
    });
    expect(kpi.value).toBe(12);
    expect(kpi.baseline).toBe("last 30 days");
    expect(kpi.title).toMatch(/^12 orders placed in the last 30 days/);
  });

  it("keeps a count under partial coverage, qualified", () => {
    const kpi = resolveOrdersKpi(
      withHealth(indicator({ value: 5, data_quality: "partial", coverage: { complete: false, data_quality: "partial", reason: "orders running", domains: [] } })),
    );
    expect(kpi.value).toBe(5);
    expect(kpi.state).toBe("limited");
    expect(kpi.baseline).toBe("partial data");
    expect(kpi.needsAttention).toBe(true);
  });

  it("names missing order access instead of showing a number", () => {
    const kpi = resolveOrdersKpi(
      withHealth(indicator({ value: 0, data_quality: "stale" }), {
        evidence: { ...commandCenterFixture().evidence, resources: [ccResource({ availability: "unauthorized" })] },
      }),
    );
    expect(kpi.value).toBeNull();
    expect(kpi.baseline).toBe("no access");
    expect(kpi.needsAttention).toBe(true);
  });

  it("names a failed sync when no count is available", () => {
    const kpi = resolveOrdersKpi(
      withHealth(null, {
        evidence: { ...commandCenterFixture().evidence, resources: [ccResource({ availability: "retrieval_failed", reason: "Shopify returned 503." })] },
      }),
    );
    expect(kpi.value).toBeNull();
    expect(kpi.baseline).toBe("sync failed");
    expect(kpi.title).toMatch(/Shopify returned 503/);
  });

  it("says syncing when orders never synchronized", () => {
    const kpi = resolveOrdersKpi(
      withHealth(indicator({ value: 0, data_quality: "unavailable" }), {
        evidence: { ...commandCenterFixture().evidence, resources: [ccResource({ availability: "not_synchronized" })] },
      }),
    );
    expect(kpi.value).toBeNull();
    expect(kpi.baseline).toBe("syncing");
    expect(kpi.needsAttention).toBe(false);
  });

  it("falls back to a legacy orders metric", () => {
    const kpi = resolveOrdersKpi(
      withHealth(null, { metrics: [ccMetric({ id: "orders_today", label: "Orders today", value: 3, unit: "count", currency: null })] }),
    );
    expect(kpi.value).toBe(3);
    expect(kpi.baseline).toBe("today");
  });

  it("never reports 'not recorded' when nothing is delivered", () => {
    const kpi = resolveOrdersKpi(withHealth(null));
    expect(kpi.value).toBeNull();
    expect(kpi.baseline).toBe("unavailable");
    expect(kpi.needsAttention).toBe(true);
  });
});
