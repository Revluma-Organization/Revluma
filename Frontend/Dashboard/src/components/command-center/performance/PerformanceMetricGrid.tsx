import type { PerformanceMetric } from "@/lib/storePerformance";
import { cn } from "@/lib/utils";

/**
 * Tone → text colour for a *change*.
 *
 * Only applied when the backend asserted a business status or supplied a
 * comparison. A neutral metric keeps neutral ink: colouring a number the
 * backend did not judge would imply a verdict nobody made.
 */
const TONE_TEXT = {
  positive: "text-success",
  negative: "text-danger",
  attention: "text-warning",
  neutral: "text-dc-on-surface-variant",
} as const;

const DIRECTION_GLYPH = {
  up: "\u2191",
  down: "\u2193",
  flat: "\u2192",
  null: "",
} as const;

/**
 * The four primary figures.
 *
 * A definition list, not four cards: the labels are the same weight as the
 * numbers' context, so the eye lands on the number first and the meaning
 * second. Hairline dividers carry the grouping so no nested containers are
 * needed.
 *
 * Accessibility: the direction is conveyed by an arrow glyph *and* by the
 * signed percentage *and* by colour, so it survives greyscale and
 * colour-blindness. The full value is exposed via `title`.
 */
export function PerformanceMetricGrid({ metrics }: { metrics: PerformanceMetric[] }) {
  return (
    <dl
      data-performance-metrics=""
      className={cn(
        "grid min-w-0 gap-x-6 gap-y-5",
        metrics.length >= 4 ? "grid-cols-2 lg:grid-cols-4" : metrics.length === 3 ? "grid-cols-3" : "grid-cols-2",
      )}
    >
      {metrics.map((metric) => {
        const showChange = metric.deltaPct !== null && metric.direction !== null;
        return (
          <div key={metric.id} className="min-w-0">
            <dt className="flex items-baseline gap-1.5 text-[11px] font-medium text-dc-on-surface-variant">
              <span>{metric.label}</span>
              {metric.limited && (
                <span
                  className="inline-flex shrink-0 items-center rounded-full border border-line bg-workspace px-1 py-px text-[9px] font-semibold uppercase tracking-[0.04em] text-ink-steel"
                  title={metric.limitation ?? "Coverage is incomplete for this figure."}
                >
                  Partial
                </span>
              )}
            </dt>
            <dd className="mt-1 min-w-0">
              {/*
                The amount and its ISO code are separate inline items. Combined
                into one string they cannot break, so at 320px "$42,510.50 USD"
                collides with the next column; split, the code drops to its own
                line and the number stays whole. Both halves stay on one
                baseline at every width that fits them.
              */}
              <span
                className="block text-[19px] font-semibold leading-[1.15] tracking-[-0.025em] text-dc-on-surface sm:text-[24px]"
                title={metric.exact !== metric.value ? metric.exact : undefined}
              >
                <span className="whitespace-nowrap tabular-nums">{metric.amount}</span>
                {metric.currency && (
                  <span className="block whitespace-nowrap text-[11.5px] font-medium text-dc-on-surface-variant sm:ml-1 sm:inline sm:text-[11px]">
                    {metric.currency}
                  </span>
                )}
              </span>

              {showChange ? (
                <span className="mt-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                  <span
                    className={cn(
                      "inline-flex items-center gap-0.5 text-[11.5px] font-semibold tabular-nums",
                      TONE_TEXT[metric.tone],
                    )}
                  >
                    <span aria-hidden="true">{DIRECTION_GLYPH[metric.direction!]}</span>
                    <span>{metric.deltaPct}</span>
                  </span>
                  {metric.delta && (
                    <span className="text-[11.5px] tabular-nums text-dc-on-surface-variant">
                      {metric.delta}
                    </span>
                  )}
                </span>
              ) : (
                <span className="mt-1 block text-[11px] text-dc-on-surface-variant/85">
                  {metric.limited ? "No comparison available" : "Current period"}
                </span>
              )}

              {metric.previousValue && showChange && (
                <span className="mt-0.5 block text-[11px] text-dc-on-surface-variant">
                  {metric.previousValue} previously
                </span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/**
 * The comparison rail.
 *
 * This is deliberately a table-like readout rather than a chart. The contract
 * carries one current value and one comparison value per metric — not a daily
 * series — so a trend line would have to be fabricated. See
 * `PerformanceTrendUnavailable` for how that gap is stated honestly.
 */
export function PerformanceComparisonRail({ metrics }: { metrics: PerformanceMetric[] }) {
  const comparable = metrics.filter((metric) => metric.deltaPct !== null);
  if (comparable.length === 0) return null;

  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-dc-surface-high">
      {/* Below md, four columns cannot fit at 320px without clipping the
          Change column, so the same three values stack per metric instead. */}
      <ul className="divide-y divide-dc-surface-high md:hidden">
        {comparable.map((metric) => (
          <li key={`pair-${metric.id}`} className="px-3 py-2.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 text-[11.5px] font-medium text-dc-on-surface">{metric.label}</span>
              <span
                className={cn(
                  "shrink-0 text-[11.5px] font-semibold tabular-nums",
                  TONE_TEXT[metric.tone],
                )}
              >
                <span aria-hidden="true">{DIRECTION_GLYPH[metric.direction ?? "null"]} </span>
                {metric.deltaPct}
              </span>
            </div>
            <p className="mt-0.5 text-[11.5px] tabular-nums text-dc-on-surface-variant">
              {metric.previousValue ?? "—"} before, now{" "}
              <span className="font-semibold text-dc-on-surface">{metric.value}</span>
            </p>
          </li>
        ))}
      </ul>
      <table className="hidden w-full min-w-0 border-collapse text-left md:table">
        <caption className="sr-only">
          Current and previous period values for each performance metric
        </caption>
        <thead>
          <tr className="border-b border-dc-surface-high bg-dc-surface-low">
            <th scope="col" className="px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.05em] text-dc-on-surface-variant">
              Metric
            </th>
            <th scope="col" className="px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-[0.05em] text-dc-on-surface-variant">
              Previous
            </th>
            <th scope="col" className="px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-[0.05em] text-dc-on-surface-variant">
              Current
            </th>
            <th scope="col" className="px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-[0.05em] text-dc-on-surface-variant">
              Change
            </th>
          </tr>
        </thead>
        <tbody>
          {comparable.map((metric) => (
            <tr key={metric.id} className="border-b border-dc-surface-high last:border-b-0">
              <th scope="row" className="px-3 py-2 text-[11.5px] font-medium text-dc-on-surface">
                {metric.label}
              </th>
              <td className="px-3 py-2 text-right text-[11.5px] tabular-nums text-dc-on-surface-variant">
                {metric.previousValue ?? "—"}
              </td>
              <td className="px-3 py-2 text-right text-[11.5px] font-semibold tabular-nums text-dc-on-surface">
                {metric.value}
              </td>
              <td className="px-3 py-2 text-right">
                <span
                  className={cn(
                    "inline-flex items-center gap-0.5 text-[11.5px] font-semibold tabular-nums",
                    TONE_TEXT[metric.tone],
                  )}
                >
                  <span aria-hidden="true">{DIRECTION_GLYPH[metric.direction ?? "null"]}</span>
                  {metric.deltaPct}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="border-t border-dc-surface-high bg-dc-surface-low px-3 py-1.5 text-[11.5px] text-dc-on-surface-variant">
        Each change compares equivalent periods, calculated by Revluma rather than in this view.
      </p>
    </div>
  );
}
