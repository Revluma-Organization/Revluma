import { ArrowRight } from "lucide-react";
import type { StorePerformanceModel } from "@/lib/storePerformance";
import { statusTone } from "@/lib/storePerformance";
import type { ReportingPeriodKey } from "@/lib/overviewReporting";
import { cn } from "@/lib/utils";
import { PerformanceMetricGrid, PerformanceComparisonRail } from "./PerformanceMetricGrid";
import { PerformanceBreakdown } from "./PerformanceBreakdown";
import { PerformanceObservations } from "./PerformanceObservations";
import { PerformancePeriodSelector } from "./PerformancePeriodSelector";
import { PerformanceTrendUnavailable } from "./PerformanceTrendUnavailable";

/**
 * Store Performance — one section, answering four questions in order:
 *
 *   1. How much business was generated?      → the four primaries
 *   2. Is it improving or declining?        → the comparison rail
 *   3. What is driving the change?          → the composition bar
 *   4. What deserves attention?             → verified observations
 *
 * Every figure is read from `business_health`; nothing is derived here. The
 * layout is two columns from `lg` so the section reads as one instrument
 * rather than a wall of cards, and collapses to a single column below that.
 *
 * Honesty rules enforced by structure, not convention:
 *  - a metric the backend cannot evidence is absent, never zero
 *  - a comparison the backend did not compute is `null`, never `0%`
 *  - caveats render above the numbers, not below the fold
 */
export function StorePerformanceSection({
  model,
  periodKey,
  onSelectPeriod,
  periodPending,
  onOpenRoute,
  onRefresh,
  refreshing,
  lastUpdated,
  level = 2,
}: {
  model: StorePerformanceModel;
  periodKey: ReportingPeriodKey;
  onSelectPeriod: (next: ReportingPeriodKey) => void;
  periodPending?: boolean;
  onOpenRoute: (route: string) => void;
  onRefresh?: () => void;
  refreshing?: boolean;
  lastUpdated?: string | null;
  /**
   * `1` when this section is the whole page (its title is the page title),
   * `2` when it is a band under a page heading. Same visual weight either way;
   * this only keeps the document outline honest.
   */
  level?: 1 | 2;
}) {
  const tone = statusTone(model.status);

  const statusClass =
    tone === "positive"
      ? "text-success"
      : tone === "negative"
        ? "text-danger"
        : tone === "attention"
          ? "text-warning"
          : "text-ink-steel";

  const statusDot =
    tone === "positive"
      ? "bg-success-bright"
      : tone === "negative"
        ? "bg-danger-strong"
        : tone === "attention"
          ? "bg-warning-strong"
          : "bg-ink-faint";

  return (
    <section
      aria-labelledby="store-performance-heading"
      data-section="store-performance"
      className="min-w-0"
    >
      {/* A. Header — one line of identity, one line of context, controls right. */}
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          {level === 1 ? (
            <h1
              id="store-performance-heading"
              className="font-display text-[24px] font-semibold leading-7 tracking-[-0.025em] text-dc-on-surface sm:text-[26px]"
            >
              Store Performance
            </h1>
          ) : (
            <h2
              id="store-performance-heading"
              className="text-[15px] font-semibold leading-6 tracking-[-0.01em] text-dc-on-surface"
            >
              Store Performance
            </h2>
          )}
          <p
            className={cn(
              "mt-0.5 max-w-[62ch] leading-[1.55] text-dc-on-surface-variant",
              level === 1 ? "text-[12.5px]" : "text-[11.5px]",
            )}
          >
            How your store is performing, and what is changing.
          </p>
          {/*
            Each fact is its own nowrap item. Joining them with separator dots
            inside one flowing line let "31 Oct – 7 Nov" break across the dash at
            320px, which read as two different dates.
          */}
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-dc-on-surface-variant">
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span aria-hidden="true" className={cn("h-1.5 w-1.5 rounded-full", statusDot)} />
              <span className={cn("font-semibold", statusClass)}>{model.statusLabel}</span>
            </span>
            {model.dateRange && (
              <span className="whitespace-nowrap">
                <span aria-hidden="true" className="mr-2 text-ink-ghost">
                  ·
                </span>
                {model.dateRange}
              </span>
            )}
            {model.comparisonLabel && (
              <span className="whitespace-nowrap">
                <span aria-hidden="true" className="mr-2 text-ink-ghost">
                  ·
                </span>
                vs {model.comparisonLabel}
              </span>
            )}
            <span className="whitespace-nowrap">
              <span aria-hidden="true" className="mr-2 text-ink-ghost">
                ·
              </span>
              {model.timezone}
            </span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <PerformancePeriodSelector
            value={periodKey}
            onChange={onSelectPeriod}
            disabled={periodPending}
          />
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              className={cn(
                "inline-flex min-h-7 cursor-pointer items-center gap-1 rounded-md border border-dc-outline-variant bg-dc-surface-lowest px-2 text-[11px] font-semibold text-dc-on-surface transition-colors hover:bg-dc-surface-low disabled:cursor-not-allowed disabled:opacity-55",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2",
              )}
            >
              {refreshing ? "Checking…" : "Refresh"}
            </button>
          )}
        </div>
      </div>

      {lastUpdated && (
        <p className="mt-1 text-[11.5px] text-dc-on-surface-variant/80">
          Figures as of {lastUpdated}
        </p>
      )}

      {/* Data-integrity caveats sit above the numbers they qualify. */}
      {model.caveats.length > 0 && (
        <ul className="mt-2.5 space-y-1 rounded-md border border-warning-line/60 bg-warning-soft/60 px-2.5 py-2">
          {model.caveats.map((caveat) => (
            <li key={caveat} className="text-[11.5px] leading-[1.5] text-warning">
              {caveat}
            </li>
          ))}
        </ul>
      )}

      {model.empty ? (
        <div className="mt-4 rounded-lg border border-dashed border-dc-outline-variant bg-dc-surface-low px-3 py-4">
          <p className="text-[12px] leading-[1.6] text-dc-on-surface-variant">
            {model.emptyReason}
          </p>
        </div>
      ) : (
        <div className="mt-4 grid min-w-0 gap-x-6 gap-y-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,320px)]">
          {/* Left: the numbers, then how they moved. */}
          <div className="min-w-0 space-y-4">
            <PerformanceMetricGrid metrics={model.metrics} />

            {model.hasComparisons ? (
              <PerformanceComparisonRail metrics={model.metrics} />
            ) : (
              <p className="rounded-lg border border-dc-surface-high bg-dc-surface-low px-3 py-2 text-[11px] leading-[1.55] text-dc-on-surface-variant">
                {model.comparisonUnavailableReason ??
                  "No comparable previous period is available, so this section shows current figures only."}
              </p>
            )}

            {model.breakdown && <PerformanceBreakdown breakdown={model.breakdown} />}

            {/*
              The trend belongs to the wide column: it is the slot a chart
              would occupy. Keeping it in the rail left 400px of dead space
              under the breakdown at 1440 and split the section's reasoning
              across two columns for no gain.
            */}
            <PerformanceTrendUnavailable
              periodLabel={model.periodLabel}
              hasComparison={model.hasComparisons}
            />
          </div>

          {/* Right: what it means, and what to do about it. */}
          <div className="min-w-0 space-y-3 lg:border-l lg:border-dc-surface-high lg:pl-6">
            <div>
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-dc-on-surface-variant">
                What we can see
              </h3>
              <p className="mt-1 text-[11.5px] leading-[1.55] text-dc-on-surface-variant">
                {model.statusExplanation}
              </p>
            </div>

            <div className="min-w-0">
              <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-dc-on-surface-variant">
                Worth your attention
              </h3>
              <PerformanceObservations
                observations={model.observations}
                onOpen={onOpenRoute}
              />
            </div>

            {model.observations.length > 0 && (
              <button
                type="button"
                onClick={() => onOpenRoute("/dashboard/intelligence")}
                className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded text-[11.5px] font-semibold text-brand transition-colors hover:text-brand-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2"
              >
                See all findings
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
