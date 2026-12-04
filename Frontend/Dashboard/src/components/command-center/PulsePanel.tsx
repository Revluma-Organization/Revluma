import { useId, useMemo } from "react";
import { cn } from "@/lib/utils";
import { palette, pulse } from "./tokens";
import type { Finding } from "./types";
import type { PulseMetric } from "./KpiStrip";

/**
 * Pulse — the composition chart the selected KPI card drives.
 *
 * Rebuilt as a **donut ring** to the reference the user supplied
 * (`image-8.png`): a thick ring with the number in the hub, and the full
 * circumference always allocated. The rule stated by the user is the encoding
 * contract:
 *
 *   > "it should be 100% every time, the colour with the highest number gets
 *   > the most space"
 *
 * So the ring is a *composition*, not a gauge: every arc sums to the whole,
 * and the largest count wins the largest arc. It never shows a "progress
 * toward a goal" — there is no goal — which is why the reference's 36% hub
 * fraction is not reproduced. Putting a percentage there would imply a target
 * that does not exist.
 *
 * The ui-ux-pro-max chart guidance is explicit that a donut is `risk:high`:
 * *"unlabeled color-only slices are inaccessible. Use direct labels and
 * patterns, with a non-pie fallback."* Three things satisfy that here:
 *
 * 1. **Direct labels.** Every arc is named in the legend with its count and
 *    share — nothing depends on matching a colour to a slice.
 * 2. **A non-pie fallback.** The legend carries the same numbers as text, so
 *    the data survives with the ring hidden entirely.
 * 3. **A screen-reader table.** The ring itself is `aria-hidden`; the real
 *    content is a visually-hidden list with every label, count and share.
 *
 * Colour is fixed per severity and *never* reassigned by rank — a category
 * that changed colour as it overtook another would be unreadable.
 */

export interface PulseRow {
  id: string;
  label: string;
  count: number;
  /** Highest severity in this bucket, for the arc's tint. */
  severity: Finding["severity"] | null;
}

const SEVERITY_ORDER: Finding["severity"][] = ["critical", "high", "medium", "low"];

function highestSeverity(findings: Finding[]): Finding["severity"] | null {
  for (const severity of SEVERITY_ORDER) {
    if (findings.some((finding) => finding.severity === severity)) return severity;
  }
  return null;
}

/**
 * Arc colours, fixed per severity.
 *
 * The user pinned these explicitly:
 *   High → Red, Medium → Grey, Low → Blue ("our blue").
 * Critical rides a deeper red because it is the same family and strictly
 * worse; it never borrows the blue reserved for Low.
 */
const ARC: Record<Finding["severity"], { stroke: string; label: string }> = {
  critical: { stroke: palette.arc.critical, label: "Critical" },
  high: { stroke: palette.arc.high, label: "High" },
  medium: { stroke: palette.arc.medium, label: "Medium" },
  low: { stroke: palette.arc.low, label: "Low" },
};

const FALLBACK = { stroke: palette.arc.fallback, label: "Other" };

function arcFor(row: PulseRow) {
  return row.severity ? ARC[row.severity] : FALLBACK;
}

/** Rows for the selected metric. Only categories the payload can support. */
export function resolvePulseRows(
  metric: PulseMetric,
  data: { findings: Finding[]; metrics: Array<{ id: string }> },
): { rows: PulseRow[]; caption: string; total: number } {
  if (metric === "signals") {
    // One row per severity tier present in the queue.
    const rows = SEVERITY_ORDER.map((severity) => {
      const inTier = data.findings.filter((finding) => finding.severity === severity);
      return {
        id: severity,
        label: ARC[severity].label,
        count: inTier.length,
        severity,
      };
    }).filter((row) => row.count > 0);
    const total = data.findings.length;
    return {
      rows,
      total,
      caption:
        total === 0
          ? "No open findings."
          : `${total} open finding${total === 1 ? "" : "s"} across ${rows.length} severity tier${rows.length === 1 ? "" : "s"}.`,
    };
  }

  if (metric === "coverage") {
    const byCategory = new Map<string, Finding[]>();
    for (const finding of data.findings) {
      const key = finding.signal_category ?? "other";
      const list = byCategory.get(key) ?? [];
      list.push(finding);
      byCategory.set(key, list);
    }
    const rows = [...byCategory.entries()].map(([key, list]) => ({
      id: key,
      label: key,
      count: list.length,
      severity: highestSeverity(list),
    }));
    const total = data.findings.length;
    return {
      rows,
      total,
      caption: total === 0 ? "No open findings." : `${total} findings across ${rows.length} categories.`,
    };
  }

  // Orders / posture / health have no distribution in the contract. Drawing
  // one would invent data, so the panel renders its empty state instead.
  return {
    rows: [],
    total: 0,
    caption: "No per-day split is drawn: the contract records no time series for this metric.",
  };
}

/**
 * Geometry for one arc, as a dash offset on a single circle.
 *
 * Drawing one `<circle>` per slice with `stroke-dasharray` keeps the ring to a
 * single element per slice and makes the entrance animation trivial: the dash
 * grows from zero, so the ring draws itself around the hub.
 */
function arcGeometry(startFraction: number, fraction: number, radius: number) {
  const circumference = 2 * Math.PI * radius;
  return {
    circumference,
    dash: `${Math.max(0, fraction * circumference)} ${circumference}`,
    // Negative offset walks clockwise from 12 o'clock, per the chart rule
    // "largest slice at 12 o'clock" — so we sort descending before drawing.
    offset: -(startFraction * circumference),
  };
}

export interface PulsePanelProps {
  metric: PulseMetric;
  metricLabel: string;
  headline: string;
  caption: string;
  rows: PulseRow[];
  total: number;
  className?: string;
}

export function PulsePanel({
  metric,
  metricLabel,
  headline,
  caption,
  rows,
  total,
  className,
}: PulsePanelProps) {
  const titleId = `${useId().replace(/:/g, "")}-ring-title`;

  /**
   * Descending by count, so the largest arc starts at 12 o'clock and runs
   * clockwise — and so the ring reads biggest-first. Ties keep severity order
   * (critical before high before medium before low) because the array arrives
   * in that order and `sort` is stable.
   */
  const ordered = useMemo(
    () => [...rows].sort((a, b) => b.count - a.count),
    [rows],
  );

  const sum = ordered.reduce((acc, row) => acc + row.count, 0);
  const empty = ordered.length === 0 || sum === 0;

  // Ring geometry. The stroke sits inside the viewBox so nothing clips.
  const SIZE = 120;
  const STROKE = 18;
  const RADIUS = (SIZE - STROKE) / 2;
  const CENTER = SIZE / 2;

  const circumference = 2 * Math.PI * RADIUS;
  let cursor = 0;
  const arcs = ordered.map((row) => {
    const fraction = row.count / sum;
    const geometry = arcGeometry(cursor, fraction, RADIUS);
    cursor += fraction;
    return { row, fraction, ...geometry };
  });

  return (
    <section
      aria-labelledby="pulse-heading"
      className={cn(pulse.flat, "min-w-0 overflow-hidden", className)}
    >
      <div className={cn(pulse.head, "relative", empty ? "py-2" : "py-2.5")}>
        <span className="sr-only">{caption}</span>
        <div className="min-w-0">
          <h2 id="pulse-heading" className={pulse.eyebrow}>
            {metricLabel}
          </h2>
          <p className="mt-0.5 flex items-baseline gap-1.5">
            {ordered.length > 0 ? (
              <span className={pulse.numeral}>{headline}</span>
            ) : (
              <span className="text-[13px] font-medium text-dc-on-surface-variant">
                No open findings
              </span>
            )}
            {total > 0 && <span className={pulse.baseline}>total</span>}
          </p>
        </div>
      </div>

      {!empty ? (
        <div className="px-4 py-4 sm:px-5">
          {/*
            The reference's composition: ring on the left, legend beneath,
            numbers in the hub. Laid out as a row at comfortable widths and
            stacked where the rail is narrow.
          */}
          <div className="flex min-w-0 flex-col items-center gap-4 sm:flex-row sm:items-center sm:gap-5">
            <div className="relative shrink-0" aria-hidden="true">
              <svg
                viewBox={`0 0 ${SIZE} ${SIZE}`}
                width={SIZE}
                height={SIZE}
                className="block motion-safe:animate-[fade-up_0.32s_cubic-bezier(0.4,0,0.2,1)_both] motion-reduce:animate-none"
                role="presentation"
              >
                {/* The unfilled track. Visible only if a slice is missing,
                    which cannot happen while every count is counted — but it
                    keeps the ring's silhouette honest if the payload is short. */}
                <circle
                  cx={CENTER}
                  cy={CENTER}
                  r={RADIUS}
                  fill="none"
                  stroke="rgb(var(--dc-surface-high))"
                  strokeWidth={STROKE}
                />
                <g transform={`rotate(-90 ${CENTER} ${CENTER})`}>
                  {arcs.map((arc, index) => (
                    <circle
                      key={arc.row.id}
                      cx={CENTER}
                      cy={CENTER}
                      r={RADIUS}
                      fill="none"
                      stroke={arcFor(arc.row).stroke}
                      strokeWidth={STROKE}
                      // Butt caps: rounded caps would overlap the neighbouring
                      // arc and misstate a tiny slice's share.
                      strokeLinecap="butt"
                      strokeDasharray={arc.dash}
                      strokeDashoffset={arc.offset}
                      className="motion-safe:animate-[ring-draw_0.55s_cubic-bezier(0.4,0,0.2,1)_both] motion-reduce:animate-none"
                      style={
                        {
                          // The sweep starts a full turn back, so the keyframe
                          // needs the circumference in user units.
                          "--ring-circumference": `${circumference}px`,
                          animationDelay: `${index * 110}ms`,
                        } as React.CSSProperties
                      }
                    />
                  ))}
                </g>
              </svg>

              {/* The hub. The total lives here, mirroring the reference's
                  centred figure — but it is the count, not a percentage, since
                  the ring is a composition and 100% would be a tautology. */}
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <span className="font-display text-[26px] font-semibold leading-none tracking-[-0.03em] tabular-nums text-dc-on-surface">
                  {sum}
                </span>
                <span className="mt-0.5 text-[10px] font-medium uppercase tracking-[0.08em] text-dc-on-surface-variant">
                  {sum === 1 ? "issue" : "issues"}
                </span>
              </div>
            </div>

            {/* Legend — the non-pie fallback. Every slice is named with its
                count, so nothing relies on colour alone. */}
            <ul className="min-w-0 flex-1 space-y-1.5">
              {arcs.map((arc) => {
                const share = Math.round(arc.fraction * 100);
                return (
                  <li key={arc.row.id} className="flex min-w-0 items-center gap-2 text-[12px] leading-4">
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: arcFor(arc.row).stroke }}
                    />
                    <span className="min-w-0 flex-1 truncate text-dc-on-surface">
                      {arc.row.label}
                    </span>
                    <span className="shrink-0 tabular-nums text-dc-on-surface-variant">
                      {arc.row.count}
                    </span>
                    <span className="w-8 shrink-0 text-right tabular-nums text-dc-on-surface-variant/70">
                      {share}%
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* The ring's real content for assistive tech: every slice, its
              count and its share, as text. */}
          <ul className="sr-only" aria-labelledby="pulse-heading">
            {arcs.map((arc) => (
              <li key={arc.row.id}>
                {`${arc.row.label}: ${arc.row.count} of ${sum} (${Math.round(arc.fraction * 100)}%).`}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

export default PulsePanel;
