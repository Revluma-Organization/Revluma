import { useMemo, useState } from "react";
import { OperationalBriefingSection } from "@/components/command-center/OperationalBriefingSection";
import { ccFixture, ccFinding, ccMetric } from "@/test/commandCenterFixtures";
import { businessHealthFixture } from "@/test/businessHealthFixtures";
import type { CommandCenterData, Finding } from "@/components/command-center/types";

/**
 * DEV-only harness for "Today's brief".
 *
 * The preview route cannot reach a backend, so the real page only ever shows
 * its failure state there. This renders the component with representative
 * data so the hierarchy, density and empty states can actually be seen — and
 * compared at desktop and phone widths — without a store connection.
 *
 * Gated to localhost in App.tsx, exactly like the investigation preview.
 */

const DEVELOPMENTS = [
  {
    id: "dev-1",
    category: "sales",
    lifecycle: "new" as const,
    title: "Sales passed $2,000 today",
    explanation: "Orders placed today have now passed $2,000, the best day so far this week.",
    occurred_at: "2026-11-08T10:00:00Z",
    finding_id: null,
    route: null,
    action_label: null,
  },
  {
    id: "dev-2",
    category: "conversion",
    lifecycle: "ongoing" as const,
    title: "Most visitors stopped at checkout",
    explanation:
      "Traffic was healthy, but most people who added something to a basket left before paying.",
    occurred_at: "2026-11-08T09:00:00Z",
    finding_id: null,
    route: "/dashboard/rev-intell?finding=01234567-89ab-cdef-0123-456789abcdef",
    action_label: "Take a closer look",
  },
  {
    id: "dev-3",
    category: "refunds",
    lifecycle: "new" as const,
    title: "Three refunds came through",
    explanation: "All three were for the same jacket, which may point to sizing rather than quality.",
    occurred_at: "2026-11-08T08:15:00Z",
    finding_id: null,
    route: "/dashboard/rev-intell?finding=11111111-2222-3333-4444-555555555555",
    action_label: "Take a closer look",
  },
  {
    id: "dev-4",
    category: "inventory",
    lifecycle: "ongoing" as const,
    title: "Two sizes are running low",
    explanation: "The linen shirt is down to its last few units in medium and large.",
    occurred_at: "2026-11-07T18:00:00Z",
    finding_id: null,
    route: null,
    action_label: null,
  },
  {
    id: "dev-5",
    category: "recovery",
    lifecycle: "resolved" as const,
    title: "Card payments are working again",
    explanation: "The earlier payment failures have cleared; no orders were lost.",
    occurred_at: "2026-11-07T15:00:00Z",
    finding_id: null,
    route: null,
    action_label: null,
  },
];

function build(
  scenario: "rich" | "quiet" | "unreadable" | "no-metrics" | "priority" | "stale",
): CommandCenterData {
  const base = ccFixture();
  // Dev-preview scenarios mutate the fixture into shapes the real contract
  // does not require (a metric without a definition, a finding without a
  // category). Cast once here instead of widening the production types.
  const data: CommandCenterData = {
    ...base,
    context: {
      ...base.context,
      store: { ...base.context.store, iana_timezone: "America/New_York" } as CommandCenterData["context"]["store"],
    },
    metrics: [
      ccMetric({ id: "net_sales_today", value: 2140, unit: "money", currency: "USD" }),
      ccMetric({ id: "orders_today", label: "Orders today", value: 18, unit: "count" }),
      ccMetric({ id: "units_sold_today", label: "Units sold today", value: 26, unit: "count" }),
    ] as unknown as CommandCenterData["metrics"],
    business_state: { ...base.business_state, presentation_status: "current" },
    business_health: businessHealthFixture({
      reporting_period: {
        current: { label: "Last 7 days", start: null, end: null },
        comparison: { label: "Previous 7 days", start: null, end: null },
        timezone: "America/New_York",
        period_basis: "rolling_7d_utc",
      },
      indicators: [
        {
          ...businessHealthFixture().indicators[0],
          id: "revenue_health",
          category: "revenue",
          status: "attention",
          data_quality: "complete",
          value: 42510,
          comparison_value: 44840,
          change_pct: -5.2,
          currency: "USD",
          metric_definition: "Net sales after refunds.",
          coverage: { complete: true, data_quality: "complete", reason: "", domains: [] },
        },
        {
          ...businessHealthFixture().indicators[1],
          id: "orders_health",
          category: "orders",
          value: 312,
          comparison_value: 337,
          change_pct: -7.4,
          data_quality: "complete",
          coverage: { complete: true, data_quality: "complete", reason: "", domains: [] },
        },
        {
          ...businessHealthFixture().indicators[2],
          id: "checkout_health",
          category: "checkouts",
          value: 9,
          comparison_value: 6,
          change_pct: 50,
          conversion_rate: 76.9,
          data_quality: "complete",
          coverage: { complete: true, data_quality: "complete", reason: "", domains: [] },
        },
        {
          ...businessHealthFixture().indicators[3],
          id: "product_availability_health",
          category: "product_availability",
          value: 1180,
          change_pct: null,
          data_quality: "complete",
          coverage: { complete: true, data_quality: "complete", reason: "", domains: [] },
        },
      ],
    }),
    briefing: {
      ...base.briefing,
      headline: "Trade held up while checkout slipped",
      summary:
        "You made $2,140 across 18 orders today. Traffic was healthy, but fewer visitors than usual finished a purchase.",
      assessment: {
        state: "normal",
        label: "No major issue established",
        data_quality: "verified",
        data_quality_label: "Evidence verified",
      },
    },
  };

  if (scenario === "quiet") {
    return {
      ...data,
      briefing: {
        ...data.briefing,
        headline: "A steady day so far",
        summary: "Nothing unusual has happened today. The store is trading much as it did yesterday.",
        recent_developments: { empty_state: "no_changes", items: [] },
      } as CommandCenterData["briefing"],
    };
  }

  if (scenario === "unreadable") {
    return {
      ...data,
      metrics: [],
      briefing: {
        ...data.briefing,
        headline: "We can't brief you yet",
        summary: "We could not read enough of your store to tell you what happened today.",
        no_findings_note: "We could not read enough of your store's data to brief you today.",
        assessment: {
          state: "insufficient_evidence",
          label: "Insufficient evidence",
          data_quality: "insufficient",
          data_quality_label: "Insufficient evidence",
        },
        recent_developments: { empty_state: "no_changes", items: [] },
      } as CommandCenterData["briefing"],
    };
  }

  if (scenario === "priority") {
    const finding: Finding = ccFinding({
      id: "11111111-2222-3333-4444-555555555555",
      title: "Checkout completion fell",
      description:
        "Completed checkouts fell 18% versus the comparison period. The cause is not established.",
      severity: "high",
      limitations: ["Abandoned carts may include sessions that never intended to buy."],
      recommendation: {
        available: true,
        step: "Inspect the checkout funnel",
        rationale: "Checkout friction compounds quickly: every extra step taxes paid traffic.",
        expected_result: null,
        validation_method: null,
        prerequisites: [],
        read_only: true,
        executed: false,
      },
    }) as unknown as Finding;
    return {
      ...data,
      priority_finding: finding,
      findings: [finding],
      briefing: {
        ...data.briefing,
        // The backend's own assessment is authoritative; mirror what it would
        // send for a high-severity priority so the harness shows real posture.
        assessment: {
          state: "important_development",
          label: "Development detected",
          data_quality: "verified",
          data_quality_label: "Evidence verified",
        },
        recent_developments: {
          empty_state: null,
          items: DEVELOPMENTS.map((d) =>
            d.id === "dev-2" ? { ...d, finding_id: finding.id } : d,
          ),
        },
      } as CommandCenterData["briefing"],
    };
  }

  if (scenario === "stale") {
    return {
      ...data,
      business_state: { ...data.business_state, presentation_status: "stale", stale: true },
      briefing: {
        ...data.briefing,
        headline: "Your latest business evidence needs a refresh",
        summary:
          "Historical evidence remains available, but current-period conclusions are limited until synchronization succeeds.",
        assessment: {
          state: "attention_needed",
          label: "Attention needed",
          data_quality: "stale",
          data_quality_label: "Evidence stale",
        },
      } as CommandCenterData["briefing"],
    };
  }

  if (scenario === "no-metrics") {
    return { ...data, metrics: data.metrics.slice(1, 3) };
  }

  return {
    ...data,
    briefing: {
      ...data.briefing,
      recent_developments: { empty_state: null, items: DEVELOPMENTS },
    } as CommandCenterData["briefing"],
  };
}

const SCENARIOS = ["rich", "quiet", "unreadable", "no-metrics", "priority", "stale"] as const;

export function BriefPreview() {
  const [scenario, setScenario] = useState<(typeof SCENARIOS)[number]>("rich");
  const data = useMemo(() => build(scenario), [scenario]);
  const [refreshing, setRefreshing] = useState(false);

  return (
    <div className="min-h-screen bg-dc-surface-low p-4 text-dc-on-surface sm:p-8">
      <div className="mx-auto w-full max-w-[720px] space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {SCENARIOS.map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setScenario(option)}
              aria-pressed={scenario === option}
              className={
                scenario === option
                  ? "cursor-pointer rounded-md bg-dc-primary px-3 py-1.5 text-xs font-semibold text-white"
                  : "cursor-pointer rounded-md border border-dc-outline-variant bg-white px-3 py-1.5 text-xs font-semibold text-dc-on-surface"
              }
            >
              {option}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setRefreshing((value) => !value)}
            aria-pressed={refreshing}
            className="cursor-pointer rounded-md border border-dc-outline-variant bg-white px-3 py-1.5 text-xs font-semibold text-dc-on-surface"
          >
            refreshing: {String(refreshing)}
          </button>
        </div>

        {/* Sized like the real right-rail column. */}
        <OperationalBriefingSection
          data={data}
          refreshing={refreshing}
          onRefresh={() => setRefreshing(true)}
        />
      </div>
    </div>
  );
}
