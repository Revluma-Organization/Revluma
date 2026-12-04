import { useMemo, useState } from "react";
import type { CommandCenterData } from "./types";
import type { BusinessHealthContract } from "@/lib/businessHealth";
import { buildStorePerformanceModel } from "@/lib/storePerformance";
import { ccFinding, ccFixture } from "@/test/commandCenterFixtures";
import { businessHealthFixture } from "@/test/businessHealthFixtures";
import { StorePerformanceSection } from "./performance/StorePerformanceSection";

/**
 * Development harness for Store Performance.
 *
 * Not shipped to merchants: mounted only on `localhost`/`127.0.0.1` at
 * `/dashboard/__preview/performance`, following the `BriefPreview` precedent.
 * It exists so every honest edge state can be inspected in a real browser
 * rather than only asserted in jsdom — the empty section, the partial-coverage
 * section and the stale section are the ones most likely to regress silently.
 */

type Scenario = "rich" | "growing" | "quiet" | "no-orders" | "partial" | "stale" | "no-history" | "single-metric" | "large";

const SCENARIOS: Scenario[] = [
  "rich",
  "growing",
  "quiet",
  "no-orders",
  "partial",
  "stale",
  "no-history",
  "single-metric",
  "large",
];

function indicator(
  category: "revenue" | "orders" | "checkouts" | "product_availability" | "integration",
  extra: Record<string, unknown> = {},
) {
  const base = businessHealthFixture();
  const found = base.indicators.find((item) => item.category === category)!;
  return { ...found, ...extra };
}

function build(scenario: Scenario): CommandCenterData {
  const base = ccFixture();

  const revenue = {
    net: 42510.5,
    gross: 44010.5,
    refunds: 1500,
    discounts: 2210,
    order_count: 312,
  };

  const health: BusinessHealthContract = businessHealthFixture({
    reporting_period: {
      current: { label: "Last 7 days", start: "2026-11-01T00:00:00Z", end: "2026-11-08T00:00:00Z" },
      comparison: { label: "Previous 7 days", start: "2026-10-25T00:00:00Z", end: "2026-11-01T00:00:00Z" },
      timezone: "America/New_York",
      period_basis: "rolling_7d_utc",
    },
    business_status: "attention",
    business_status_explanation:
      "Net sales are below the previous period while checkout abandonment has risen. Revenue remains the most affected area.",
    indicators: [
      indicator("revenue", {
        value: revenue.net,
        comparison_value: 44840,
        change_pct: -5.2,
        currency: "USD",
        value_components: revenue,
        status: "attention",
        explanation: "Net sales are 5.2% below the previous 7 days.",
      }),
      indicator("orders", {
        id: "order_health",
        value: 312,
        comparison_value: 337,
        change_pct: -7.4,
        status: "attention",
        value_components: { count: 312, cancelled: 4, refunded: 11 },
      }),
      indicator("checkouts", {
        value: 96,
        comparison_value: 78,
        change_pct: 23.1,
        conversion_rate: 76.9,
        value_components: { abandoned_count: 96, completed_count: 320, at_risk_value: 18420 },
        status: "attention",
      }),
      indicator("product_availability", { value: 1180, change_pct: null }),
      indicator("integration", { value: "connected", change_pct: null }),
    ],
  });

  const findings = [
    ccFinding({
      id: "rev-sales",
      title: "Net sales fell 5.2% versus the previous week",
      description: "Recorded net sales are below the equivalent period last week, driven by fewer completed orders rather than a lower order value.",
      category: "sales_revenue",
      severity: "high",
    }),
    ccFinding({
      id: "rev-checkout",
      title: "Checkout abandonment rose while completed checkouts held steady",
      description: "More checkouts were started and abandoned in the same window, which lowers the completion share.",
      category: "conversion_purchasing",
      severity: "medium",
    }),
  ];

  let data: CommandCenterData = { ...base, business_health: health, findings } as CommandCenterData;

  if (scenario === "growing") {
    data = {
      ...data,
      business_health: {
        ...health,
        business_status: "healthy",
        business_status_explanation: "Every supported business area is within its normal range for the period.",
        indicators: health.indicators.map((item) =>
          item.category === "revenue"
            ? { ...item, value: 48210.9, comparison_value: 42510.5, change_pct: 13.4, status: "healthy" }
            : item.category === "orders"
              ? { ...item, value: 358, comparison_value: 312, change_pct: 14.7, status: "healthy" }
              : item,
        ),
      } as BusinessHealthContract,
      findings: [],
    } as CommandCenterData;
  }

  if (scenario === "quiet") {
    data = {
      ...data,
      business_health: {
        ...health,
        business_status: "healthy",
        business_status_explanation: "Every supported business area is within its normal range for the period.",
        indicators: health.indicators.map((item) =>
          item.category === "revenue"
            ? { ...item, change_pct: 0.4, value: 42590, comparison_value: 42420 }
            : item.category === "orders"
              ? { ...item, change_pct: -0.2, value: 311, comparison_value: 312 }
              : item,
        ),
      } as BusinessHealthContract,
      findings: [],
    } as CommandCenterData;
  }

  if (scenario === "no-orders") {
    data = {
      ...data,
      business_health: {
        ...health,
        indicators: health.indicators.map((item) =>
          item.category === "revenue"
            ? {
                ...item,
                value: 0,
                comparison_value: 0,
                change_pct: null,
                currency: "USD",
                value_components: { net: 0, gross: 0, refunds: 0, discounts: 0, order_count: 0 },
                status: "healthy",
              }
            : item.category === "orders"
              ? { ...item, value: 0, comparison_value: 0, change_pct: null }
              : item.category === "checkouts"
                ? { ...item, value: 0, comparison_value: 0, change_pct: null, conversion_rate: null }
                : item,
        ),
        business_status: "insufficient_history",
        business_status_explanation:
          "No orders were recorded in this period. A verified zero is reported rather than a change.",
      } as BusinessHealthContract,
      findings: [],
    } as CommandCenterData;
  }

  if (scenario === "partial") {
    data = {
      ...data,
      business_health: {
        ...health,
        indicators: health.indicators.map((item) =>
          item.category === "orders"
            ? {
                ...item,
                data_quality: "partial" as const,
                explanation:
                  "Order coverage is partial; the true count may be higher than the records available.",
              }
            : item,
        ),
        affected_indicators_note: [
          "Order records are still catching up for this store, so order counts and anything derived from them may be incomplete.",
        ],
      } as BusinessHealthContract,
    } as CommandCenterData;
  }

  if (scenario === "stale") {
    // `business_health` must be re-supplied: `ccFixture()` carries no
    // `business_health`, so spreading `data` would drop it and the section
    // would render its empty state instead of the stale one.
    data = {
      ...data,
      business_health: health,
      business_state: {
        ...base.business_state!,
        stale: true,
        presentation_status: "stale",
      },
    } as CommandCenterData;
  }

  if (scenario === "no-history") {
    data = {
      ...data,
      business_health: {
        ...health,
        reporting_period: { ...health.reporting_period, comparison: null },
        business_status: "insufficient_history",
        business_status_explanation:
          "This store has fewer days of certified history than the period requires, so no change is classified yet.",
        indicators: health.indicators.map((item) => ({
          ...item,
          comparison_value: null,
          change_pct: null,
        })),
      } as BusinessHealthContract,
      findings: [],
    } as CommandCenterData;
  }

  if (scenario === "single-metric") {
    data = {
      ...data,
      business_health: {
        ...health,
        indicators: health.indicators.filter(
          (item) => item.category === "revenue" || item.category === "integration",
        ),
      } as BusinessHealthContract,
      findings: [],
    } as CommandCenterData;
  }

  if (scenario === "large") {
    data = {
      ...data,
      business_health: {
        ...health,
        indicators: health.indicators.map((item) =>
          item.category === "revenue"
            ? {
                ...item,
                value: 12_847_930.55,
                comparison_value: 11_204_800.2,
                change_pct: 14.7,
                value_components: {
                  net: 12_847_930.55,
                  gross: 13_102_480.1,
                  refunds: 254_549.55,
                  discounts: 802_410,
                  order_count: 91_402,
                },
              }
            : item.category === "orders"
              ? { ...item, value: 91_402, comparison_value: 79_812, change_pct: 14.5 }
              : item,
        ),
      } as BusinessHealthContract,
    } as CommandCenterData;
  }

  return data;
}

export function PerformancePreview() {
  const [scenario, setScenario] = useState<Scenario>("rich");
  const [period, setPeriod] = useState<"7d" | "14d" | "30d">("7d");
  const [refreshing, setRefreshing] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState<string | null>(null);

  const data = useMemo(() => build(scenario), [scenario]);
  const model = useMemo(
    () => buildStorePerformanceModel(data, { periodKey: period }),
    [data, period],
  );

  return (
    <div className="min-h-screen bg-dc-surface-low p-3 text-dc-on-surface sm:p-6">
      <div className="mx-auto w-full max-w-[1200px] space-y-4">
        <div className="flex flex-wrap items-center gap-1.5">
          {SCENARIOS.map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setScenario(option)}
              aria-pressed={scenario === option}
              className={
                scenario === option
                  ? "cursor-pointer rounded-md bg-dc-primary px-2.5 py-1 text-[11px] font-semibold text-white"
                  : "cursor-pointer rounded-md border border-dc-outline-variant bg-white px-2.5 py-1 text-[11px] font-semibold text-dc-on-surface"
              }
            >
              {option}
            </button>
          ))}
        </div>

        <p aria-live="polite" className="text-[11px] text-dc-on-surface-variant">
          {announcement ?? `Opened route: ${opened ?? "none"}`}
        </p>

        <div className="min-w-0 rounded-lg border border-dc-outline-variant bg-dc-surface-lowest p-4 sm:p-5">
          <StorePerformanceSection
            model={model}
            periodKey={period}
            onSelectPeriod={(next) => {
              setPeriod(next);
              setAnnouncement(`Period changed to ${next}`);
            }}
            onOpenRoute={(route) => setOpened(route)}
            onRefresh={() => {
              setRefreshing(true);
              window.setTimeout(() => setRefreshing(false), 1200);
            }}
            refreshing={refreshing}
            lastUpdated="8 Nov, 07:50"
          />
        </div>
      </div>
    </div>
  );
}
