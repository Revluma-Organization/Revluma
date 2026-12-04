import { describe, expect, it } from "vitest";
import type { CommandCenterData } from "@/components/command-center/types";
import type { BusinessHealthContract } from "@/lib/businessHealth";
import { businessHealthFixture } from "@/test/businessHealthFixtures";
import { ccFixture, ccFinding } from "@/test/commandCenterFixtures";
import {
  buildStorePerformanceModel,
  directionOf,
  figuresUpdatedAt,
  formatPerformanceMoney,
  signedDelta,
  signedPct,
  statusTone,
} from "./storePerformance";

// ─── fixtures ────────────────────────────────────────────────────────────────

function healthIndicator(id: string, category: string, extra: Record<string, unknown> = {}) {
  const base = businessHealthFixture();
  const found = base.indicators.find((indicator) => indicator.category === category)!;
  return { ...found, id, ...extra };
}

function health(extra: Partial<BusinessHealthContract> = {}): BusinessHealthContract {
  return { ...businessHealthFixture(), ...extra } as BusinessHealthContract;
}

function data(overrides: Record<string, unknown> = {}): CommandCenterData {
  return { ...ccFixture(), ...overrides } as CommandCenterData;
}

const now = new Date("2026-11-08T12:00:00Z");

// ─── money formatting ────────────────────────────────────────────────────────

describe("formatPerformanceMoney", () => {
  it("shows the currency code so a symbol is never ambiguous", () => {
    const formatted = formatPerformanceMoney(42510.5, "USD");
    expect(formatted.short).toContain("USD");
    expect(formatted.exact).toContain("USD");
  });

  it("compacts large values but keeps the exact figure available", () => {
    const formatted = formatPerformanceMoney(1_284_930.25, "GBP");
    expect(formatted.short).toContain("M");
    expect(formatted.short).toContain("GBP");
    expect(formatted.exact).toMatch(/1,284,930\.25/);
  });

  it("separates thousands below the compaction threshold", () => {
    const formatted = formatPerformanceMoney(42510.5, "USD");
    expect(formatted.short).toContain("42,510.50");
  });

  it("keeps small values undivided", () => {
    expect(formatPerformanceMoney(9.5, "USD").short).toContain("9.50");
  });

  it("formats a genuine zero rather than hiding it", () => {
    const formatted = formatPerformanceMoney(0, "USD").short;
    expect(formatted).toContain("0");
    expect(formatted).toContain("USD");
  });

  it("handles negative adjustments without losing the sign", () => {
    expect(formatPerformanceMoney(-120.4, "USD").short).toMatch(/-|−/);
  });

  it("never invents a currency when none is supplied", () => {
    const formatted = formatPerformanceMoney(1000, null);
    expect(formatted.short).not.toMatch(/[$£€¥]/);
    expect(formatted.short).toContain("1,000");
  });
});

// ─── number formatting ───────────────────────────────────────────────────────

describe("signedPct", () => {
  it("signs increases and decreases explicitly", () => {
    expect(signedPct(5.2)).toBe("+5.2%");
    expect(signedPct(-5.2)).toBe("−5.2%");
  });

  it("renders no change without a sign", () => {
    expect(signedPct(0)).toBe("0%");
  });

  it("returns null for missing values instead of 0%", () => {
    expect(signedPct(null)).toBeNull();
    expect(signedPct(undefined)).toBeNull();
    expect(signedPct(Number.NaN)).toBeNull();
  });
});

describe("signedDelta", () => {
  it("returns null when either side is unknown", () => {
    expect(signedDelta(null, 10, String)).toBeNull();
    expect(signedDelta(10, null, String)).toBeNull();
  });

  it("reports the absolute change with a sign", () => {
    expect(signedDelta(120, 100, (n) => String(n))).toBe("+20");
    expect(signedDelta(80, 100, (n) => String(n))).toBe("−20");
  });

  it("does not fabricate a change from zero", () => {
    expect(signedDelta(0, 0, (n) => String(n))).toBe("0");
  });
});

describe("directionOf", () => {
  it("treats changes inside the noise band as flat", () => {
    expect(directionOf(1.9, true).direction).toBe("flat");
    expect(directionOf(-1.9, true).direction).toBe("flat");
  });

  it("maps direction to meaning for metrics where lower is better", () => {
    const rising = directionOf(8, false);
    expect(rising.direction).toBe("up");
    expect(rising.tone).toBe("negative");
  });

  it("maps an improving metric to a positive tone", () => {
    expect(directionOf(8, true).tone).toBe("positive");
  });

  it("has no direction without a change", () => {
    expect(directionOf(null, true)).toEqual({ direction: null, tone: "neutral" });
  });
});

// ─── the model ───────────────────────────────────────────────────────────────

describe("buildStorePerformanceModel", () => {
  it("reads every metric from the backend rather than recomputing it", () => {
    const model = buildStorePerformanceModel(
      data({ business_health: health() }),
      { periodKey: "7d", now },
    );
    const netSales = model.metrics.find((metric) => metric.label === "Net sales")!;
    // Fixture: value 42510.5, currency USD. No client-side arithmetic.
    expect(netSales.value).toContain("42,510.50");
    expect(netSales.value).toContain("USD");
  });

  it("labels net sales as net, never as gross revenue", () => {
    const model = buildStorePerformanceModel(
      data({ business_health: health() }),
      { periodKey: "7d", now },
    );
    const netSales = model.metrics.find((metric) => metric.label === "Net sales")!;
    expect(netSales.definition).toMatch(/after refunds/i);
  });

  it("surfaces the backend's change percentage verbatim", () => {
    const model = buildStorePerformanceModel(
      data({ business_health: health() }),
      { periodKey: "7d", now },
    );
    const orders = model.metrics.find((metric) => metric.label === "Orders")!;
    expect(orders.deltaPct).toBe("−7.4%");
    expect(orders.direction).toBe("down");
    expect(orders.previousValue).toBe("337");
  });

  it("never shows a change when coverage is incomplete", () => {
    const base = health();
    const incomplete = {
      ...base,
      indicators: base.indicators.map((indicator) =>
        indicator.category === "revenue"
          ? { ...indicator, data_quality: "partial" as const, change_pct: -12 }
          : indicator,
      ),
    } as BusinessHealthContract;

    const model = buildStorePerformanceModel(data({ business_health: incomplete }), {
      periodKey: "7d",
      now,
    });
    const netSales = model.metrics.find((metric) => metric.label === "Net sales")!;
    expect(netSales.deltaPct).toBeNull();
    expect(netSales.delta).toBeNull();
    expect(netSales.previousValue).toBeNull();
    expect(netSales.limited).toBe(true);
  });

  it("omits a metric whose value is unknown instead of showing zero", () => {
    const base = health();
    const unknown = {
      ...base,
      indicators: base.indicators.map((indicator) =>
        indicator.category === "revenue" ? { ...indicator, value: null } : indicator,
      ),
    } as BusinessHealthContract;

    const model = buildStorePerformanceModel(data({ business_health: unknown }), {
      periodKey: "7d",
      now,
    });
    expect(model.metrics.find((metric) => metric.label === "Net sales")).toBeUndefined();
  });

  it("shows a verified zero as a real zero", () => {
    const base = health();
    const zero = {
      ...base,
      indicators: base.indicators.map((indicator) =>
        indicator.category === "orders" ? { ...indicator, value: 0, change_pct: null } : indicator,
      ),
    } as BusinessHealthContract;

    const model = buildStorePerformanceModel(data({ business_health: zero }), {
      periodKey: "7d",
      now,
    });
    const orders = model.metrics.find((metric) => metric.label === "Orders")!;
    expect(orders.value).toBe("0");
  });

  it("includes checkout conversion only when the backend computed a rate", () => {
    const model = buildStorePerformanceModel(
      data({ business_health: health() }),
      { periodKey: "7d", now },
    );
    const conversion = model.metrics.find((metric) => metric.label === "Checkout conversion")!;
    expect(conversion.value).toBe("76.9%");
    // No previous rate is published, so no comparison is claimed.
    expect(conversion.deltaPct).toBeNull();
    expect(conversion.previousValue).toBeNull();
  });

  it("drops conversion when the denominator was zero", () => {
    const base = health();
    const empty = {
      ...base,
      indicators: base.indicators.map((indicator) =>
        indicator.category === "checkouts" ? { ...indicator, conversion_rate: null } : indicator,
      ),
    } as BusinessHealthContract;

    const model = buildStorePerformanceModel(data({ business_health: empty }), {
      periodKey: "7d",
      now,
    });
    expect(model.metrics.find((metric) => metric.label === "Checkout conversion")).toBeUndefined();
  });

  it("never derives average order value", () => {
    const model = buildStorePerformanceModel(
      data({ business_health: health() }),
      { periodKey: "7d", now },
    );
    expect(model.metrics.map((metric) => metric.label)).not.toContain("Average order value");
  });

  it("caps the primary row at four figures", () => {
    const model = buildStorePerformanceModel(
      data({ business_health: health() }),
      { periodKey: "7d", now },
    );
    expect(model.metrics.length).toBeLessThanOrEqual(4);
  });

  it("carries the period label for the selected key", () => {
    const model = buildStorePerformanceModel(
      data({ business_health: health() }),
      { periodKey: "30d", now },
    );
    expect(model.periodLabel).toBe("Last 30 days");
    expect(model.periodKey).toBe("30d");
  });

  it("uses the store timezone from the contract", () => {
    const model = buildStorePerformanceModel(
      data({ business_health: health() }),
      { periodKey: "7d", now },
    );
    expect(model.timezone).toBe("UTC");
  });

  it("reports the backend's business status verbatim", () => {
    const model = buildStorePerformanceModel(
      data({ business_health: health({ business_status: "deteriorating" }) }),
      { periodKey: "7d", now },
    );
    expect(model.status).toBe("deteriorating");
    expect(model.statusLabel).toBe("Declining");
  });

  it("does not claim a status when the backend asserted none", () => {
    const model = buildStorePerformanceModel(data({ business_health: null }), {
      periodKey: "7d",
      now,
    });
    expect(model.status).toBe("insufficient_history");
    expect(model.statusLabel).toBe("Not enough history");
  });

  it("explains an empty section rather than rendering a grid of dashes", () => {
    const model = buildStorePerformanceModel(data({ business_health: null }), {
      periodKey: "7d",
      now,
    });
    expect(model.empty).toBe(true);
    expect(model.emptyReason).toBeTruthy();
    expect(model.metrics).toHaveLength(0);
  });

  it("surfaces staleness above the figures", () => {
    const model = buildStorePerformanceModel(
      data({
        business_health: health(),
        business_state: {
          ...ccFixture().business_state!,
          stale: true,
          presentation_status: "stale",
        },
      }),
      { periodKey: "7d", now },
    );
    expect(model.caveats[0]).toMatch(/not current/i);
  });

  it("explains incomplete coverage in merchant language", () => {
    const base = health();
    const partial = {
      ...base,
      indicators: base.indicators.map((indicator) =>
        indicator.category === "orders"
          ? { ...indicator, data_quality: "partial" as const, explanation: "Order coverage is partial." }
          : indicator,
      ),
    } as BusinessHealthContract;

    const model = buildStorePerformanceModel(data({ business_health: partial }), {
      periodKey: "7d",
      now,
    });
    expect(model.caveats.some((caveat) => /incomplete coverage/i.test(caveat))).toBe(true);
  });

  it("says why comparisons are missing rather than showing an empty rail", () => {
    const base = health();
    const noComparison = {
      ...base,
      indicators: base.indicators.map((indicator) => ({
        ...indicator,
        comparison_value: null,
        change_pct: null,
      })),
    } as BusinessHealthContract;

    const model = buildStorePerformanceModel(data({ business_health: noComparison }), {
      periodKey: "7d",
      now,
    });
    expect(model.hasComparisons).toBe(false);
    expect(model.comparisonUnavailableReason).toBeTruthy();
  });
});

// ─── breakdown ───────────────────────────────────────────────────────────────

describe("breakdown", () => {
  function withRevenueComponents(components: Record<string, unknown>) {
    const base = health();
    return {
      ...base,
      indicators: base.indicators.map((indicator) =>
        indicator.category === "revenue"
          ? { ...indicator, value_components: components }
          : indicator,
      ),
    } as BusinessHealthContract;
  }

  it("requires at least two real components before drawing anything", () => {
    const model = buildStorePerformanceModel(
      data({ business_health: withRevenueComponents({ net: 100 }) }),
      { periodKey: "7d", now },
    );
    expect(model.breakdown).toBeNull();
  });

  it("describes net sales against refunds", () => {
    const model = buildStorePerformanceModel(
      data({
        business_health: withRevenueComponents({
          gross: 44010.5,
          refunds: 1500,
          net: 42510.5,
          order_count: 312,
        }),
      }),
      { periodKey: "7d", now },
    );
    expect(model.breakdown).not.toBeNull();
    expect(model.breakdown!.rows.map((row) => row.label)).toEqual(["Net sales", "Refunded"]);
  });

  it("computes shares only from the components the contract published", () => {
    const model = buildStorePerformanceModel(
      data({
        business_health: withRevenueComponents({
          gross: 44010.5,
          refunds: 1500,
          net: 42510.5,
        }),
      }),
      { periodKey: "7d", now },
    );
    const total = model.breakdown!.rows.reduce((sum, row) => sum + (row.sharePct ?? 0), 0);
    expect(Math.round(total)).toBe(100);
  });

  it("treats discounts as already deducted, never as a third slice", () => {
    // `businessHealthRepository` documents gross = net + refunds. Discounts sit
    // inside the order total, so adding them to the denominator would push the
    // shares past 100% and misstate the split.
    const model = buildStorePerformanceModel(
      data({
        business_health: withRevenueComponents({
          net: 1000,
          gross: 1100,
          refunds: 100,
          discounts: 50,
        }),
      }),
      { periodKey: "7d", now },
    );
    const rows = model.breakdown!.rows;
    expect(rows).toHaveLength(2);
    const total = rows.reduce((sum, row) => sum + (row.sharePct ?? 0), 0);
    expect(total).toBeCloseTo(100, 1);
    // 1000 / 1100 net, 100 / 1100 refunded — discounts do not enter the split.
    expect(rows[0].sharePct).toBeCloseTo(90.9, 1);
    expect(rows[1].sharePct).toBeCloseTo(9.1, 1);
  });

  it("explains that discounts are already reflected", () => {
    const model = buildStorePerformanceModel(
      data({
        business_health: withRevenueComponents({ net: 1000, gross: 1100, refunds: 100, discounts: 50 }),
      }),
      { periodKey: "7d", now },
    );
    expect(model.breakdown!.description).toMatch(/discounts are already reflected/i);
  });

  it("withholds the split when the whole is not positive", () => {
    const model = buildStorePerformanceModel(
      data({ business_health: withRevenueComponents({ net: 0, gross: 0, refunds: 0 }) }),
      { periodKey: "7d", now },
    );
    expect(model.breakdown).toBeNull();
  });

  it("never introduces a category the contract did not publish", () => {
    const model = buildStorePerformanceModel(
      data({ business_health: health() }),
      { periodKey: "7d", now },
    );
    const labels = model.breakdown?.rows.map((row) => row.label) ?? [];
    expect(labels).not.toContain("In store");
    expect(labels).not.toContain("Online store");
    expect(labels).not.toContain("New customers");
  });
});

// ─── observations ────────────────────────────────────────────────────────────

describe("observations", () => {
  it("reads performance findings and leaves other categories alone", () => {
    const model = buildStorePerformanceModel(
      data({
        business_health: health(),
        findings: [
          ccFinding({
            id: "rev-sales",
            title: "Net sales fell 12% versus the previous week",
            category: "sales_revenue",
          }),
          ccFinding({
            id: "fulfilment",
            title: "Fulfilment is slower than usual",
            category: "customer_fulfillment",
          }),
        ],
      }),
      { periodKey: "7d", now },
    );
    const titles = model.observations.map((observation) => observation.title);
    expect(titles).toContain("Net sales fell 12% versus the previous week");
    expect(titles).not.toContain("Fulfilment is slower than usual");
  });

  it("caps observations so the section stays readable", () => {
    const model = buildStorePerformanceModel(
      data({
        business_health: health(),
        findings: Array.from({ length: 8 }, (_, index) =>
          ccFinding({
            id: `finding-${index}`,
            title: `Sales finding ${index}`,
            category: "sales_revenue",
          }),
        ),
      }),
      { periodKey: "7d", now },
    );
    expect(model.observations.length).toBeLessThanOrEqual(3);
  });

  it("keeps an empty observations state honest", () => {
    const model = buildStorePerformanceModel(
      data({ business_health: health(), findings: [] }),
      { periodKey: "7d", now },
    );
    expect(model.observations).toHaveLength(0);
  });

  it("drops a hypothesis even when its severity is high", () => {
    // "Verified" is derived, matching the backend's own rule: the evidence must
    // be a verified observation and the confidence must be high or moderate.
    const model = buildStorePerformanceModel(
      data({
        business_health: health(),
        findings: [
          ccFinding({
            id: "hypothesis",
            title: "Possible sales decline",
            category: "sales_revenue",
            evidence: { classification: "hypothesis", source: "orders", observations: [], references: [], duplicate_finding_ids: [] },
          }),
        ],
      }),
      { periodKey: "7d", now },
    );
    expect(model.observations).toHaveLength(0);
  });

  it("drops a verified observation whose confidence is only limited", () => {
    const model = buildStorePerformanceModel(
      data({
        business_health: health(),
        findings: [
          ccFinding({
            id: "low-confidence",
            title: "Net sales may have moved",
            category: "sales_revenue",
            confidence: { classification: "low", rationale: [], numerical_score: null },
          }),
        ],
      }),
      { periodKey: "7d", now },
    );
    expect(model.observations).toHaveLength(0);
  });

  it("drops findings the pipeline explicitly could not determine", () => {
    const model = buildStorePerformanceModel(
      data({
        business_health: health(),
        findings: [
          ccFinding({
            id: "undetermined",
            title: "Unverified sales movement",
            category: "sales_revenue",
            confidence: { classification: "unable_to_determine", rationale: [], numerical_score: null },
          }),
        ],
      }),
      { periodKey: "7d", now },
    );
    expect(model.observations).toHaveLength(0);
  });

  it("drops an invalidated finding", () => {
    const model = buildStorePerformanceModel(
      data({
        business_health: health(),
        findings: [
          ccFinding({
            id: "stale-finding",
            title: "Net sales declined",
            category: "sales_revenue",
            lifecycle: { state: "resolved", current_validity: "invalidated", invalidated: true },
          }),
        ],
      }),
      { periodKey: "7d", now },
    );
    expect(model.observations).toHaveLength(0);
  });
});

// ─── helpers ─────────────────────────────────────────────────────────────────

describe("figuresUpdatedAt", () => {
  it("describes freshness without sync vocabulary", () => {
    const label = figuresUpdatedAt(data(), "UTC");
    expect(label).toBeTruthy();
    expect(label).not.toMatch(/sync/i);
  });

  it("returns null when no timestamp is recorded", () => {
    const payload = data();
    const label = figuresUpdatedAt(
      { ...payload, evidence: { ...payload.evidence, last_successful_sync_at: null } },
      "UTC",
    );
    expect(label).toBeNull();
  });

  it("survives an unknown timezone", () => {
    expect(figuresUpdatedAt(data(), "Not/AZone")).toBeTruthy();
  });
});

describe("statusTone", () => {
  it("maps backend status words to semantic tones", () => {
    expect(statusTone("healthy")).toBe("positive");
    expect(statusTone("critical")).toBe("negative");
    expect(statusTone("attention")).toBe("attention");
    expect(statusTone("something-new")).toBe("neutral");
  });
});
