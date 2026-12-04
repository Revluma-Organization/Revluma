import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { useCommandCenter } from "@/hooks/useCommandCenter";
import {
  BackgroundFailureNotice,
  CommandCenterPageGate,
} from "@/components/command-center/CommandCenterPageGate";
import { PerformancePeriodSelector } from "@/components/command-center/performance/PerformancePeriodSelector";
import { StoreEyebrow } from "@/components/command-center/PageStatusControls";
import { ReadinessHero } from "@/components/command-center/performance/ReadinessHero";
import {
  HeadlineFigures,
  IndicatorTable,
} from "@/components/command-center/performance/PerformanceIndicators";
import { GapsPanel } from "@/components/command-center/performance/GapsPanel";
import { buildReadinessPerformanceModel } from "@/lib/storeReadiness";
import { pulse } from "@/components/command-center/tokens";
import { cn } from "@/lib/utils";

/**
 * Store Performance — rebuilt as a readiness and performance report.
 *
 * Reading order, which is the design:
 *
 *   A  Readiness assessment   the six foundations, and what cannot be assessed
 *   B  Store performance      the headline figures
 *   E  Weaknesses             data gaps told apart from commercial declines
 *   D  Indicators             the backend's own dimensions, in a table
 *
 * Two things the design asked for are deliberately absent, and the model records
 * why: there is no time series in the payload (so no sparklines) and no history
 * contract (so no dated log). Rendering either would have meant inventing it.
 *
 * The page still reads exactly one endpoint. A performance screen that opened a
 * second one would drift from the figures the Command Center is triaging.
 */
export default function StorePerformance() {
  return (
    <div data-page="store-performance" className={pulse.page}>
      <CommandCenterPageGate skeletonLabel="Loading store performance">
        {({ data, refetch }) => <PerformanceScreen data={data} refetch={refetch} />}
      </CommandCenterPageGate>
    </div>
  );
}

function PerformanceScreen({
  data,
  refetch,
}: {
  data: NonNullable<ReturnType<typeof useCommandCenter>["data"]>;
  refetch: (force?: boolean) => void | Promise<unknown>;
}) {
  const { failure, selectedPeriod, selectPeriod } = useCommandCenter();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<"all" | "ready" | "attention">("all");

  const model = useMemo(() => buildReadinessPerformanceModel(data), [data]);

  return (
    <>
      {/*
        The page header states the three things a reader needs before any figure:
        which store, which window, and that the numbers come from one verified
        read-only source. The design's "Re-Verify Sync" button is not reproduced:
        refresh already happens on a 60s poll and on window focus, and a manual
        control that could disagree with that polling was removed from this
        product on purpose.
      */}
      <header className="flex min-w-0 flex-wrap items-end justify-between gap-x-4 gap-y-3 border-b border-dc-surface-high pb-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="font-display text-[24px] font-semibold leading-tight tracking-[-0.02em] text-dc-on-surface sm:text-[27px]">
            Store readiness &amp; performance
          </h1>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            <StoreEyebrow data={data} className={pulse.eyebrow} />
            {model.periodLabel ? (
              <>
                <span aria-hidden="true" className="text-dc-on-surface-variant/40">·</span>
                <span className="font-mono text-[11.5px] text-dc-on-surface-variant">{model.periodLabel}</span>
              </>
            ) : null}
            <span aria-hidden="true" className="text-dc-on-surface-variant/40">·</span>
            <span className="text-[11.5px] text-dc-on-surface-variant">Read-only, verified evidence</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <PerformancePeriodSelector value={selectedPeriod} onChange={selectPeriod} />
        </div>
      </header>

      <BackgroundFailureNotice failure={failure} onRetry={() => void refetch(true)} />

      {/* A — readiness */}
      <ReadinessHero model={model.readiness} filter={filter} onFilter={setFilter} />

      {/* B — headline figures. Absent when business health is absent, with the
          reason stated rather than an empty grid. */}
      {model.headlines.length > 0 ? (
        <HeadlineFigures figures={model.headlines} />
      ) : (
        <section aria-labelledby="perf-heading" id="store-performance" className="min-w-0">
          <h2 id="perf-heading" className="font-display text-[19px] font-semibold tracking-[-0.01em] text-dc-on-surface">
            Store performance
          </h2>
          <div className="mt-3 rounded-xl border border-dc-outline-variant bg-dc-surface-lowest px-4 py-5">
            <p className="text-[13px] font-semibold text-dc-on-surface">No business health was reported</p>
            <p className="mt-1 text-[12px] leading-[1.55] text-dc-on-surface-variant">
              {model.noHealth
                ? "The backend returned no business-health contract, so no revenue or order figure can be stated. Nothing is shown rather than shown as zero."
                : "No figure passed its availability check for this window. Withheld, not zero."}
            </p>
          </div>
        </section>
      )}

      {/* E beside C — the design's asymmetric split, gaps wider than health. */}
      <div className="grid min-w-0 gap-6 lg:grid-cols-12 lg:items-start lg:gap-8">
        <div className="min-w-0 lg:col-span-7">
          <GapsPanel gaps={model.gaps} onOpenRoute={(route) => navigate(route)} />
        </div>
        <div className="min-w-0 lg:col-span-5">
          <ReadinessSideNote model={model} />
        </div>
      </div>

      {/* D — the backend's own dimensions */}
      <IndicatorTable rows={model.indicators} />

      {/* The bridge back to the work surface. Performance says what changed; the
          Command Center is where something is done about it. */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-dc-surface-high pt-3 text-[12px] text-dc-on-surface-variant">
        <span>Looking for what needs action first?</span>
        <Link
          to="/dashboard/overview?section=priority"
          className="inline-flex items-center gap-1 rounded font-semibold text-brand transition-colors hover:text-brand-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2"
        >
          Open Today's Priorities
          <ArrowRight className="h-3 w-3" aria-hidden="true" />
        </Link>
      </div>
    </>
  );
}

/**
 * The design's "Operational health" column asked for uptime, error rate and a
 * refresh interval. None of those fields exist in the contract — there is no
 * reliability telemetry at all — so this column carries the two operational
 * facts that do: how many sources are certified, and when the last successful
 * synchronization happened.
 */
function ReadinessSideNote({
  model,
}: {
  model: ReturnType<typeof buildReadinessPerformanceModel>;
}) {
  const { readiness } = model;
  const certified = readiness.checks.filter((check) => check.state === "ready").length;

  return (
    <section
      id="operational-health"
      aria-labelledby="operational-health-heading"
      className="min-w-0"
    >
      <h2
        id="operational-health-heading"
        className="font-display text-[19px] font-semibold tracking-[-0.01em] text-dc-on-surface"
      >
        Operational health
      </h2>

      <div className="mt-3 flex min-w-0 flex-col divide-y divide-dc-surface-high rounded-xl border border-dc-outline-variant bg-dc-surface-lowest px-4 sm:px-5">
        <div className="flex items-start justify-between gap-3 py-3.5">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-[13px] font-semibold text-dc-on-surface">Certified foundations</span>
            <span className="text-[12px] leading-5 text-dc-on-surface-variant">
              Checks whose evidence is readable and complete
            </span>
          </div>
          {/*
            "3/5" states a denominator without saying what happened to the sixth
            check, which invites the reader to read it as a pass rate. Naming the
            unassessed count keeps the missing check visible.
          */}
          <span className="shrink-0 rounded-full bg-dc-surface-container px-3 py-1 font-mono text-[12px] tabular-nums text-dc-on-surface">
            {readiness.graded === 0 && certified === 0
              ? "None assessed"
              : `${certified} of ${readiness.checks.length} certified`}
          </span>
        </div>

        <div className="flex items-start justify-between gap-3 py-3.5">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-[13px] font-semibold text-dc-on-surface">Evidence coverage</span>
            <span className="text-[12px] leading-5 text-dc-on-surface-variant">
              Sources reported as available
            </span>
          </div>
          <span className="shrink-0 rounded-full bg-dc-surface-container px-3 py-1 font-mono text-[12px] tabular-nums text-dc-on-surface">
            {readiness.checks.filter((check) => check.resources.length > 0).length} areas
          </span>
        </div>

        {/*
          Deliberately blank of "uptime", "error rate" and "sync interval": those
          are the design's inventions. Saying so is better than leaving a merchant
          to wonder why a panel they were promised is missing.
        */}
        <div className="py-3.5">
          <p className={cn("text-[11.5px] leading-[1.55] text-dc-on-surface-variant")}>
            Reliability metrics such as uptime and error rate are not reported by this workspace, so
            none are shown. Integration state is graded in the readiness checks above.
          </p>
        </div>
      </div>
    </section>
  );
}
