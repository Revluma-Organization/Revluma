import type { PerformanceBreakdown as Breakdown } from "@/lib/storePerformance";
import { cn } from "@/lib/utils";

/**
 * Sales composition.
 *
 * This is the one distribution the contract can honestly support: net sales,
 * refunds and discounts are parts of a single recorded whole, and they are
 * additive. The bar is a real part-to-whole, not a decorative chart.
 *
 * What it is *not*: a product, category or channel breakdown. Those need data
 * the payload does not carry, and a set of empty shells would be worse than
 * the absence.
 *
 * The bar is `role="img"` with a full text alternative, so a screen reader
 * gets the same information a sighted merchant does.
 */
const SEGMENT_FILL: Record<string, string> = {
  positive: "bg-brand",
  attention: "bg-warning-strong",
  neutral: "bg-ink-faint",
  negative: "bg-danger-strong",
};

export function PerformanceBreakdown({ breakdown }: { breakdown: Breakdown }) {
  const described = breakdown.rows
    .map((row) => `${row.label} ${row.value}${row.sharePct !== null ? ` (${row.sharePct}%)` : ""}`)
    .join(", ");

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h4 className="text-[11px] font-semibold text-dc-on-surface">{breakdown.title}</h4>
        {breakdown.total && (
          <span className="text-[11.5px] tabular-nums text-dc-on-surface-variant">
            Total {breakdown.total}
          </span>
        )}
      </div>
      <p className="mt-0.5 text-[11.5px] leading-[1.5] text-dc-on-surface-variant">
        {breakdown.description}
      </p>

      <div
        role="img"
        aria-label={described}
        className="mt-2.5 flex h-2 w-full min-w-0 overflow-hidden rounded-full bg-dc-surface-high"
      >
        {breakdown.rows.map((row) =>
          row.sharePct && row.sharePct > 0 ? (
            <span
              key={row.label}
              className={cn("h-full first:rounded-l-full last:rounded-r-full", SEGMENT_FILL[row.tone])}
              style={{ width: `${row.sharePct}%` }}
            />
          ) : null,
        )}
      </div>

      <dl
        className={cn(
          "mt-2.5 grid min-w-0 gap-x-4",
          // Two components in a three-column grid leaves an empty track that
          // reads as a missing segment.
          breakdown.rows.length === 2 ? "grid-cols-2" : "grid-cols-3",
        )}
      >
        {breakdown.rows.map((row) => (
          <div key={row.label} className="min-w-0">
            <dt className="flex items-center gap-1.5 text-[11.5px] text-dc-on-surface-variant">
              <span
                aria-hidden="true"
                className={cn("h-1.5 w-1.5 shrink-0 rounded-full", SEGMENT_FILL[row.tone])}
              />
              <span className="truncate">{row.label}</span>
            </dt>
            <dd className="mt-0.5 text-[12.5px] font-semibold tabular-nums text-dc-on-surface">
              {row.value}
              {row.sharePct !== null && (
                <span className="ml-1 text-[11px] font-normal text-dc-on-surface-variant">
                  {row.sharePct}%
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
