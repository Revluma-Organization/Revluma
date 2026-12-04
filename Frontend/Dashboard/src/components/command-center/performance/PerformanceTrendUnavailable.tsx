import { Info } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The trend area — and why there is no chart in it.
 *
 * ## The decision
 *
 * A trend line is the centrepiece of every analytics dashboard, and drawing one
 * here would have been easy and wrong. The command-center contract carries
 * **one current value and one comparison value per metric**. It carries no
 * daily series: there is no `daily`, `series`, `by_day` or `timeseries` field
 * anywhere in `commandCenterService` or `businessHealth`.
 *
 * A line drawn from two points is not a trend, it is a slope drawn through
 * invention. The dashboard-design guidance is explicit on this — for time
 * series it says *"When NOT to Use: … no time dimension exists"*.
 *
 * ## What replaced it
 *
 * A real, honest comparison view (`PerformanceComparisonRail`) plus this
 * statement, which tells the merchant what the section *can* see and what it
 * would need to see more. That is more useful than a beautiful lie, and it is
 * the difference between a product that respects its user and one that
 * performs intelligence.
 *
 * ## When this goes away
 *
 * The moment the backend books a per-day series onto the payload, a
 * Recharts line chart (already a dependency) renders here and nothing else in
 * this section changes. The dependency is documented in the PR rather than
 * worked around.
 */
export function PerformanceTrendUnavailable({
  periodLabel,
  hasComparison,
  className,
}: {
  periodLabel: string;
  /**
   * When false, the section must not claim it holds "the period before it".
   * The copy is derived from what is actually present, never from the period
   * the merchant selected.
   */
  hasComparison: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 items-start gap-2.5 rounded-lg border border-dashed border-dc-outline-variant bg-dc-surface-low px-3 py-2.5",
        className,
      )}
    >
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-dc-on-surface-variant" aria-hidden="true" />
      <p className="min-w-0 text-[11px] leading-[1.55] text-dc-on-surface-variant">
        <span className="font-semibold text-dc-on-surface">
          Day-by-day history isn&rsquo;t available yet.
        </span>{" "}
        {hasComparison
          ? `Revluma has verified totals for ${periodLabel.toLowerCase()} and the period before it, so you get an exact comparison rather than a drawn line.`
          : `Revluma has verified totals for ${periodLabel.toLowerCase()}, but not a comparable earlier period, so no trend can be drawn.`}{" "}
        A daily history appears here once enough days have been certified for this store.
      </p>
    </div>
  );
}
