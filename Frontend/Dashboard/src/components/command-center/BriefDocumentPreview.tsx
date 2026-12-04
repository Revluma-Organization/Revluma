import { useMemo, useState } from "react";
import type { CommandCenterData } from "./types";
import { ccFixture, ccPriorityFixture, ccResource } from "@/test/commandCenterFixtures";
import { resolveOperationalBrief } from "@/lib/operationalBriefModel";
import { OperationalBriefDocument } from "./brief/OperationalBriefDocument";
import { businessHealthFixture } from "@/test/businessHealthFixtures";

/**
 * Dev-only harness for the Operational Brief document.
 *
 * Gated behind `import.meta.env.DEV` in App.tsx, so it is stripped from
 * production builds. It exists because a document this long has states that are
 * cheaper to *look at* than to assert: a sparse store, a busy one, a stale one.
 */

function build(scenario: string): CommandCenterData {
  const base = ccPriorityFixture();

  if (scenario === "sparse") {
    return {
      ...ccFixture(),
      findings: [],
      priority_finding: null,
      activity: [],
    } as CommandCenterData;
  }

  if (scenario === "stale") {
    return {
      ...base,
      business_state: { ...base.business_state, stale: true, presentation_status: "stale" },
      evidence: {
        ...base.evidence,
        resources: base.evidence.resources.map((r) => ({ ...r, availability: "stale" })),
      },
    } as CommandCenterData;
  }

  if (scenario === "partial") {
    return {
      ...base,
      evidence: {
        ...base.evidence,
        resources: [
          ...base.evidence.resources,
          ccResource({ resource: "inventory", label: "inventory", availability: "unauthorized" as never }),
        ],
      },
    } as CommandCenterData;
  }

  // "rich" — a store with a real story.
  return {
    ...base,
    business_health: businessHealthFixture(),
    briefing: {
      ...base.briefing,
      recent_developments: {
        empty_state: null,
        items: [
          {
            id: "dev-1",
            category: "conversion",
            lifecycle: "new",
            title: "iOS checkout abandonment spike",
            explanation:
              "Express-wallet sessions stalled after shipping address validation. Desktop unaffected.",
            occurred_at: new Date(Date.now() - 3 * 3600_000).toISOString(),
            finding_id: base.findings[0]?.id ?? null,
            route: base.findings[0]?.next_step.route ?? null,
            action_label: "Inspect",
          },
          {
            id: "dev-2",
            category: "merchandising",
            lifecycle: "ongoing",
            title: "Single-item cart ratio reached 74%",
            explanation:
              "Highest single-item share in 60 days; tracks with the Nov 30 product-page layout change.",
            occurred_at: new Date(Date.now() - 26 * 3600_000).toISOString(),
            finding_id: null,
            route: null,
            action_label: null,
          },
          {
            id: "dev-3",
            category: "customer_cohorts",
            lifecycle: "resolved",
            title: "VIP repeat purchase velocity +18%",
            explanation:
              "Outerwear collection drives organic second-order conversions within 21 days of first delivery.",
            occurred_at: new Date(Date.now() - 50 * 3600_000).toISOString(),
            finding_id: null,
            route: null,
            action_label: null,
          },
        ],
      },
    },
  } as CommandCenterData;
}

const SCENARIOS = ["rich", "sparse", "partial", "stale"] as const;

export function BriefDocumentPreview() {
  const [scenario, setScenario] = useState<(typeof SCENARIOS)[number]>("rich");
  const data = useMemo(() => build(scenario), [scenario]);
  const model = useMemo(() => resolveOperationalBrief(data), [data]);

  return (
    <div className="min-h-screen bg-dc-surface p-4 text-dc-on-surface sm:p-8">
      <div className="mx-auto w-full max-w-5xl">
        <div className="mb-6 flex flex-wrap items-center gap-2">
          {SCENARIOS.map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setScenario(option)}
              aria-pressed={scenario === option}
              className={
                scenario === option
                  ? "cursor-pointer rounded-full bg-dc-primary px-3 py-1.5 text-xs font-semibold text-white"
                  : "cursor-pointer rounded-full border border-dc-outline-variant bg-dc-surface-lowest px-3 py-1.5 text-xs font-semibold text-dc-on-surface"
              }
            >
              {option}
            </button>
          ))}
        </div>
        <OperationalBriefDocument model={model} onShare={() => {}} onOpenRoute={() => {}} />
      </div>
    </div>
  );
}

export default BriefDocumentPreview;
