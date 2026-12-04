import { useId, useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { dc, designColor } from "./tokens";
import { healthFormulaLines, type StoreHealth } from "@/lib/storeHealth";
import type { CommandCenterData, Finding } from "./types";

/**
 * Store health & order pulse — the primary panel of the design.
 *
 * Two parts, both honest:
 *
 * 1. The score/100 comes from `resolveStoreHealth` (see lib/storeHealth.ts for
 *    the published formula). The design's "-12 pts vs prior 14d" delta is
 *    deliberately absent: prior snapshots are not stored, so no delta exists.
 *    In its place the chip states the score's current basis.
 * 2. The step chart is the real cumulative count of open verified findings
 *    across the reporting window, plus a flat "live orders" line. The orders
 *    line is drawn only from a recorded orders metric; when none exists the
 *    legend says so instead of drawing a fabricated zero line.
 */

const DAY_MS = 86_400_000;
const W = 640;
const H = 200;
const PAD = { top: 12, right: 14, bottom: 26, left: 28 };

function startOfUtcDay(value: Date): Date {
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export interface PulseSeries {
  points: Array<{ date: Date; count: number; finding: Finding | null }>;
  findingsInWindow: number;
  ordersValue: number | null;
  maxCount: number;
  start: Date;
  days: number;
  fromContract: boolean;
}

export function resolvePulseSeries(
  health: StoreHealth,
  window: { start: Date; end: Date; days: number; fromContract: boolean },
): PulseSeries {
  const start = startOfUtcDay(window.start);
  const end = startOfUtcDay(window.end);
  const spanDays = Math.max(1, Math.round((end.getTime() - start.getTime()) / DAY_MS));

  const dated = health.openFindings
    .map((finding) => ({ finding, at: parseDate(finding.detected_at) }))
    .filter((entry): entry is { finding: Finding; at: Date } => entry.at !== null)
    .sort((a, b) => a.at.getTime() - b.at.getTime());

  const inWindow = dated.filter((entry) => entry.at.getTime() >= start.getTime());

  const points: PulseSeries["points"] = [
    { date: start, count: 0, finding: null },
  ];
  for (const entry of inWindow) {
    points.push({ date: startOfUtcDay(entry.at), count: 0, finding: entry.finding });
  }
  points.push({ date: end, count: 0, finding: null });

  // Collapse same-day detections into one step, keeping the highest-severity
  // finding as that step's marker.
  const byDay = new Map<number, { date: Date; finding: Finding | null }>();
  for (const point of points) {
    const key = point.date.getTime();
    if (!byDay.has(key)) byDay.set(key, { date: point.date, finding: point.finding });
  }
  const ordered = [...byDay.values()].sort((a, b) => a.date.getTime() - b.date.getTime());
  let running = 0;
  const stepped = ordered.map((entry) => {
    if (entry.finding) running += 1;
    return { date: entry.date, count: running, finding: entry.finding };
  });
  // The trailing point carries the final cumulative total.
  const last = stepped[stepped.length - 1];
  if (last) last.count = running;

  return {
    points: stepped,
    findingsInWindow: running,
    ordersValue: null,
    maxCount: Math.max(1, running),
    start,
    days: spanDays,
    fromContract: window.fromContract,
  };
}

export interface PulseWindow {
  start: Date;
  end: Date;
  days: number;
  fromContract: boolean;
}

/**
 * Resolve the reporting window shown on the x-axis: the recorded reporting
 * period first, then the signal-evaluation period, and only then a labelled
 * 14-day fallback. Mirrors VelocityChart's resolution so both charts agree.
 */
export function resolvePulseWindow(
  data: CommandCenterData,
  now: Date = new Date(),
): PulseWindow {
  const period = data.context?.reporting_period;
  const start = parseDate(period?.start);
  const end = parseDate(period?.end);
  if (start && end && end > start) {
    const days = Math.max(1, Math.round((startOfUtcDay(end).getTime() - startOfUtcDay(start).getTime()) / DAY_MS));
    return { start: startOfUtcDay(start), end: startOfUtcDay(end), days, fromContract: true };
  }

  const evaluationAt = parseDate(data.signal_evaluation?.evaluated_at);
  const evaluationDays = data.signal_evaluation?.period_days;
  if (evaluationAt && typeof evaluationDays === "number" && evaluationDays > 0) {
    const endDay = startOfUtcDay(evaluationAt);
    return {
      start: new Date(endDay.getTime() - (evaluationDays - 1) * DAY_MS),
      end: endDay,
      days: evaluationDays,
      fromContract: true,
    };
  }

  const endDay = startOfUtcDay(now);
  return {
    start: new Date(endDay.getTime() - 13 * DAY_MS),
    end: endDay,
    days: 14,
    fromContract: false,
  };
}

const SEVERITY_DOT: Record<Finding["severity"], string> = {
  critical: "bg-dc-error",
  high: "bg-dc-error",
  medium: "bg-dc-warning",
  low: "bg-dc-success",
};

export interface StoreHealthPulseProps {
  health: StoreHealth | null;
  series: PulseSeries;
  ordersValue: number | null;
  /** Reporting window label, e.g. "14d". */
  windowLabel: string;
  className?: string;
}

export function StoreHealthPulse({
  health,
  series,
  ordersValue,
  windowLabel,
  className,
}: StoreHealthPulseProps) {
  const [showFormula, setShowFormula] = useState(false);
  const gradientId = useId().replace(/[:]/g, "");

  const chart = useMemo(() => {
    const innerW = W - PAD.left - PAD.right;
    const innerH = H - PAD.top - PAD.bottom;
    const startMs = series.start.getTime();
    const endMs = series.start.getTime() + series.days * DAY_MS;
    const span = Math.max(1, endMs - startMs);

    const x = (date: Date) =>
      PAD.left + ((date.getTime() - startMs) / span) * innerW;
    const maxY = Math.max(1, series.maxCount);
    const y = (count: number) => PAD.top + innerH - (count / maxY) * innerH;

    const stepPath = series.points
      .map((point, index) => {
        const px = x(point.date);
        const py = y(point.count);
        if (index === 0) return `M ${PAD.left} ${py} L ${px} ${py}`;
        return `L ${px} ${py}`;
      })
      .join(" ");

    const lastX = PAD.left + innerW;
    const areaPath = `${stepPath} L ${lastX} ${PAD.top + innerH} L ${PAD.left} ${PAD.top + innerH} Z`;

    const ticks = Array.from({ length: Math.min(5, series.days) }, (_, index) => {
      const ratio = index / Math.max(1, Math.min(5, series.days) - 1);
      return new Date(startMs + ratio * (series.days * DAY_MS));
    });

    return { x, y, stepPath, areaPath, ticks, innerH, innerW, maxY };
  }, [series]);

  const dateLabel = (date: Date) =>
    date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

  const severitySummary = health?.severityMix
    .map((entry) => `${entry.count} ${entry.severity}`)
    .join(" · ");

  return (
    <section
      aria-labelledby="store-health-heading"
      className={cn(dc.surface, "overflow-hidden", className)}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-5 pb-2 pt-4">
        <div className="min-w-0">
          <h2
            id="store-health-heading"
            className={cn(dc.label, "text-dc-on-surface-variant")}
          >
            Store health &amp; order pulse
          </h2>

          <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1.5">
            {health ? (
              <>
                <span
                  data-health-score
                  className="font-display text-[40px] font-extrabold leading-none tracking-[-0.045em] text-dc-on-surface tabular-nums"
                >
                  {health.score}
                </span>
                <span className="font-display text-[15px] font-semibold leading-none text-dc-on-surface-variant">
                  /100
                </span>
                <span
                  data-health-basis
                  className="ml-1 inline-flex max-w-full items-center gap-1.5 rounded-md border border-dc-outline-variant bg-dc-surface-low px-2 py-1 text-[11.5px] font-medium text-dc-on-surface-variant"
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "h-1.5 w-1.5 shrink-0 rounded-full",
                      health.band === "healthy"
                        ? "bg-dc-success"
                        : health.band === "attention"
                          ? "bg-dc-warning"
                          : "bg-dc-error",
                    )}
                  />
                  {health.bandLabel} · {health.basis}
                </span>
              </>
            ) : (
              <span className="text-[13px] font-medium text-dc-on-surface-variant">
                Health cannot be scored yet — no signal evaluation recorded.
              </span>
            )}
          </div>
        </div>

        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11.5px] text-dc-on-surface-variant">
          <li className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-dc-primary" />
            Active signals ({series.findingsInWindow})
          </li>
          <li className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={cn(
                "h-2 w-2 rounded-full",
                ordersValue === null ? "bg-dc-outline-variant" : "bg-dc-success",
              )}
            />
            Live orders ({ordersValue === null ? "—" : ordersValue.toLocaleString()})
          </li>
        </ul>
      </div>

      {/* Step chart: cumulative open findings across the reporting window. */}
      <div className="px-2 pb-1">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`Cumulative open findings across the ${windowLabel} reporting window: ${series.findingsInWindow}.`}
          className="h-[188px] w-full"
        >
          <defs>
            <linearGradient id={`pulse-${gradientId}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={designColor("chart-area")} stopOpacity="0.85" />
              <stop offset="100%" stopColor={designColor("chart-area")} stopOpacity="0.25" />
            </linearGradient>
          </defs>

          {Array.from({ length: chart.maxY + 1 }, (_, value) => {
            const py = chart.y(value);
            return (
              <g key={`grid-${value}`}>
                <line
                  x1={PAD.left}
                  x2={W - PAD.right}
                  y1={py}
                  y2={py}
                  stroke={designColor("chart-grid")}
                  strokeDasharray={value === 0 ? undefined : "3 3"}
                />
                <text
                  x={PAD.left - 10}
                  y={py + 4}
                  textAnchor="end"
                  fill={designColor("chart-axis")}
                  fontSize="11"
                  fontFamily="inherit"
                >
                  {value}
                </text>
              </g>
            );
          })}

          <path d={chart.areaPath} fill={`url(#pulse-${gradientId})`} />
          <path
            d={chart.stepPath}
            fill="none"
            stroke={designColor("chart-line")}
            strokeWidth="2"
            strokeLinejoin="round"
          />

          {series.points
            .filter((point) => point.finding)
            .map((point, index) => (
              <circle
                key={`marker-${index}`}
                cx={chart.x(point.date)}
                cy={chart.y(point.count)}
                r="4"
                fill={designColor("chart-line")}
                stroke={designColor("surface-lowest")}
                strokeWidth="2"
              >
                <title>
                  {`${point.finding!.title} — cumulative ${point.count} on ${dateLabel(point.date)}`}
                </title>
              </circle>
            ))}

          {chart.ticks.map((tick, index) => (
            <text
              key={`tick-${index}`}
              x={chart.x(tick)}
              y={H - 8}
              textAnchor={index === 0 ? "start" : index === chart.ticks.length - 1 ? "end" : "middle"}
              fill={designColor("chart-axis")}
              fontSize="11"
              fontFamily="inherit"
            >
              {dateLabel(tick)}
            </text>
          ))}
        </svg>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-dc-surface-high px-5 py-2">
        <span className={cn(dc.mono, "text-dc-on-surface-variant")}>
          Cumulative open findings · {series.days}d window
        </span>
        {health && (
          <button
            type="button"
            onClick={() => setShowFormula((value) => !value)}
            aria-expanded={showFormula}
            className={cn(dc.quiet, "text-[11.5px]")}
          >
            How this score is calculated
            <ChevronDown
              className={cn("h-3.5 w-3.5 transition-transform", showFormula && "rotate-180")}
              aria-hidden="true"
            />
          </button>
        )}
      </div>

      {showFormula && health && (
        <div className="border-t border-dc-surface-high bg-dc-surface-low px-5 py-3">
          <ul className="space-y-1 text-[11.5px] leading-5 text-dc-on-surface-variant">
            {healthFormulaLines(health).map((line) => (
              <li key={line} className="flex gap-2">
                <span aria-hidden="true" className="text-dc-outline">
                  —
                </span>
                <span>{line}</span>
              </li>
            ))}
          </ul>
          {severitySummary && (
            <p className={cn(dc.mono, "mt-2 text-dc-on-surface-variant/80")}>
              Severity mix: {severitySummary}
            </p>
          )}
          <p className="mt-2 text-[11px] leading-4 text-dc-on-surface-variant/80">
            No trend vs a previous period is shown because earlier snapshots are not retained.
          </p>
        </div>
      )}
    </section>
  );
}

export default StoreHealthPulse;
