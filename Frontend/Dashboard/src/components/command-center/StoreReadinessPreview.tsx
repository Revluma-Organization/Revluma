import { useMemo, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowRight, Database, TrendingDown } from "lucide-react";
import { cn } from "@/lib/utils";
import type { CommandCenterData } from "./types";
import { businessHealthFixture } from "@/test/businessHealthFixtures";
import { ccFixture, ccPriorityFixture, ccResource } from "@/test/commandCenterFixtures";
import { buildReadinessPerformanceModel } from "@/lib/storeReadiness";
import { ReadinessHero } from "./performance/ReadinessHero";
import { HeadlineFigures, IndicatorTable } from "./performance/PerformanceIndicators";
import { GapsPanel } from "./performance/GapsPanel";
import { PerformancePeriodSelector } from "./performance/PerformancePeriodSelector";
import type { ReportingPeriodKey } from "@/lib/overviewReporting";

/**
 * DEV-only harness for the rebuilt Store Readiness & Performance screen.
 *
 * The screen itself sits behind auth, so this renders the same composition
 * against fixture payloads. It is wrapped in the real store layout classes so
 * the dark readiness hero is reviewed against the surface it will actually sit
 * on, not against a blank page.
 *
 * Scenarios deliberately include the awkward ones: a store with no health
 * contract, a store with nothing readable, and a store where the only gap is
 * missing telemetry rather than missing sales.
 */

type Scenario = "rich" | "no-health" | "nothing-readable" | "data-gap-only";

const SCENARIOS: Scenario[] = ["rich", "no-health", "nothing-readable", "data-gap-only"];

function build(scenario: Scenario): CommandCenterData {
  switch (scenario) {
    case "no-health":
      return ccPriorityFixture();
    case "nothing-readable":
      return ccFixture({
        business_health: businessHealthFixture(),
        evidence: {
          ...ccFixture().evidence,
          resources: [
            ccResource({ resource: "orders", label: "orders", availability: "unauthorized", reason: "Shopify permission missing." }),
            ccResource({ resource: "products", label: "products", availability: "unauthorized", reason: "Shopify permission missing." }),
          ] as CommandCenterData["evidence"]["resources"],
        },
      });
    case "data-gap-only":
      return ccFixture({
        business_health: businessHealthFixture(),
        evidence: {
          ...ccFixture().evidence,
          resources: [
            ccResource({ resource: "orders", label: "orders", coverage: "complete" }),
            ccResource({ resource: "inventory.levels", label: "inventory levels", coverage: "not_certified" }),
            ccResource({ resource: "webhooks", label: "webhooks", coverage: "not_certified" }),
          ] as CommandCenterData["evidence"]["resources"],
        },
      });
    case "rich":
    default:
      return ccFixture({
        business_health: businessHealthFixture(),
        findings: ccPriorityFixture().findings,
        priority_finding: ccPriorityFixture().findings[0],
        evidence: {
          ...ccFixture().evidence,
          resources: [
            ccResource({ resource: "shop identity", label: "shop identity" }),
            ccResource({ resource: "products", label: "products" }),
            ccResource({ resource: "orders", label: "orders" }),
            ccResource({ resource: "customers", label: "customers" }),
            ccResource({ resource: "inventory.levels", label: "inventory levels", coverage: "not_certified" }),
            ccResource({ resource: "webhooks", label: "webhooks", coverage: "not_certified" }),
          ] as CommandCenterData["evidence"]["resources"],
        },
      });
  }
}

export function StoreReadinessPreview() {
  const [scenario, setScenario] = useState<Scenario>("rich");
  const [period, setPeriod] = useState<ReportingPeriodKey>("7d");
  const [filter, setFilter] = useState<"all" | "ready" | "attention">("all");
  const [opened, setOpened] = useState<string | null>(null);

  const data = useMemo(() => build(scenario), [scenario]);
  const model = useMemo(() => buildReadinessPerformanceModel(data), [data]);
  const reduced = Boolean(useReducedMotion());

  return (
    <div data-command-center className="min-h-screen bg-dc-surface p-3 text-dc-on-surface sm:p-6">
      <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-5">
        <div className="flex flex-wrap items-center gap-1.5">
          {SCENARIOS.map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setScenario(option)}
              aria-pressed={scenario === option}
              className={cn(
                "cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-semibold",
                scenario === option
                  ? "bg-dc-primary text-white"
                  : "border border-dc-outline-variant bg-white text-dc-on-surface",
              )}
            >
              {option}
            </button>
          ))}
        </div>

        <p aria-live="polite" className="text-[11px] text-dc-on-surface-variant">
          {opened ?? `Scenario: ${scenario}`}
        </p>

        {/* Header, mirroring the page. */}
        <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3 border-b border-dc-surface-high pb-3">
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="font-display text-[24px] font-semibold leading-tight tracking-[-0.02em] text-dc-on-surface sm:text-[27px]">
              Store readiness &amp; performance
            </h1>
            <div className="flex items-center gap-2.5">
              <span className="text-[10px] font-medium uppercase tracking-[0.09em] text-dc-on-surface-variant/80">
                {data.context.store?.name ?? "No store"}
              </span>
              {model.periodLabel ? (
                <span className="font-mono text-[11.5px] text-dc-on-surface-variant">{model.periodLabel}</span>
              ) : null}
            </div>
          </div>
          <PerformancePeriodSelector value={period} onChange={setPeriod} />
        </header>

        <ReadinessHero model={model.readiness} filter={filter} onFilter={setFilter} />

        {model.headlines.length > 0 ? (
          <HeadlineFigures figures={model.headlines} />
        ) : (
          <section className="min-w-0">
            <h2 className="font-display text-[19px] font-semibold tracking-[-0.01em] text-dc-on-surface">
              Store performance
            </h2>
            <div className="mt-3 rounded-xl border border-dc-outline-variant bg-dc-surface-lowest px-4 py-5">
              <p className="text-[13px] font-semibold text-dc-on-surface">No business health was reported</p>
              <p className="mt-1 text-[12px] leading-[1.55] text-dc-on-surface-variant">
                The backend returned no business-health contract, so no revenue or order figure can be
                stated. Nothing is shown rather than shown as zero.
              </p>
            </div>
          </section>
        )}

        <div className="grid min-w-0 gap-6 lg:grid-cols-12 lg:items-start lg:gap-8">
          <div className="min-w-0 lg:col-span-7">
            <GapsPanel gaps={model.gaps} onOpenRoute={(route) => setOpened(`Would open: ${route}`)} />
          </div>
          <div className="min-w-0 lg:col-span-5">
            <h2 className="font-display text-[19px] font-semibold tracking-[-0.01em] text-dc-on-surface">
              Operational health
            </h2>
            <div className="mt-3 flex flex-col divide-y divide-dc-surface-high rounded-xl border border-dc-outline-variant bg-dc-surface-lowest px-4">
              <div className="flex items-start justify-between gap-3 py-3.5">
                <div className="flex flex-col gap-0.5">
                  <span className="text-[13px] font-semibold text-dc-on-surface">Certified foundations</span>
                  <span className="text-[12px] leading-5 text-dc-on-surface-variant">
                    Checks whose evidence is readable and complete
                  </span>
                </div>
                <span className="shrink-0 rounded-full bg-dc-surface-container px-3 py-1 font-mono text-[12px] tabular-nums">
                  {model.readiness.graded === 0 && model.readiness.ready === 0
                    ? "None assessed"
                    : `${model.readiness.ready} of ${model.readiness.checks.length} certified`}
                </span>
              </div>
              <div className="py-3.5">
                <p className="text-[11.5px] leading-[1.55] text-dc-on-surface-variant">
                  Reliability metrics such as uptime and error rate are not reported by this workspace,
                  so none are shown.
                </p>
              </div>
            </div>
          </div>
        </div>

        <IndicatorTable rows={model.indicators} />

        <div className="flex items-center gap-2 border-t border-dc-surface-high pt-3 text-[12px] text-dc-on-surface-variant">
          <span>Looking for what needs action first?</span>
          <span className="inline-flex items-center gap-1 font-semibold text-brand">
            Open Today's Priorities
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </span>
        </div>

        {/* Icon sanity: the two gap kinds must be visually distinct. */}
        <div className="flex items-center gap-3 opacity-40" aria-hidden="true">
          <Database className="h-3 w-3" />
          <TrendingDown className="h-3 w-3" />
          <motion.span animate={reduced ? {} : { opacity: [0.4, 1, 0.4] }} transition={{ duration: 2, repeat: Infinity }}>
            motion-ok
          </motion.span>
        </div>
      </div>
    </div>
  );
}
