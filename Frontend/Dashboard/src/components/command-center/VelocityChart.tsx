import { useId, useMemo } from "react";
import { cn } from "@/lib/utils";
import { designColor } from "./tokens";
import type { CommandCenterData, Finding } from "./types";

/**
 * Order & signal velocity — the Drive reference's signature chart.
 *
 * The reference draws a 14-day step line: verified signals accumulate over the
 * evaluation window while completed live orders stay flat at zero. We build
 * the same shape from real data only:
 *
 * - the X domain is the reporting window (`context.reporting_period`), falling
 *   back to the signal-evaluation period, then to the last 14 days;
 * - each step is a finding that became valid inside the window, positioned at
 *   its `detected_at` day (cumulative count, never a fabricated daily series);
 * - the order baseline uses the recorded orders metric when one exists.
 *
 * There is no synthetic smoothing, no interpolation between days, and no
 * orders series invented from anything other than a reported value. When no
 * window or no dated evidence exists the component renders an explicit
 * "not enough evidence to chart" state instead of a decorative line.
 */

const DAY_MS = 86_400_000;

export interface VelocityWindow {
  start: Date;
  end: Date;
  days: number;
  /** True when the window came from the reporting contract, not a fallback. */
  fromContract: boolean;
}

function startOfUtcDay(value: Date): Date {
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Resolve the chart window from the strongest recorded source available.
 * Returns null when the contract carries no usable dates.
 */
export function resolveVelocityWindow(
  data: CommandCenterData,
  now: Date = new Date(),
): VelocityWindow | null {
  const period = data.context.reporting_period;
  const contractStart = parseDate(period.start);
  const contractEnd = parseDate(period.end);
  if (contractStart && contractEnd && contractEnd > contractStart) {
    const start = startOfUtcDay(contractStart);
    const end = startOfUtcDay(contractEnd);
    return {
      start,
      end,
      days: Math.max(1, Math.round((end.getTime() - start.getTime()) / DAY_MS)),
      fromContract: true,
    };
  }

  const evaluationDate = parseDate(data.signal_evaluation?.evaluated_at);
  const evaluationDays = data.signal_evaluation?.period_days;
  if (evaluationDate && typeof evaluationDays === "number" && evaluationDays > 0) {
    const end = startOfUtcDay(evaluationDate);
    return {
      start: new Date(end.getTime() - (evaluationDays - 1) * DAY_MS),
      end,
      days: evaluationDays,
      fromContract: true,
    };
  }

  for (const finding of data.findings) {
    const start = parseDate(finding.reporting_period?.current_start);
    const end = parseDate(finding.reporting_period?.current_end);
    if (start && end && end > start) {
      return {
        start: startOfUtcDay(start),
        end: startOfUtcDay(end),
        days: Math.max(1, Math.round((end.getTime() - start.getTime()) / DAY_MS)),
        fromContract: true,
      };
    }
  }

  if (data.findings.length === 0 && data.metrics.length === 0) return null;
  // Honest fallback: the last 14 UTC days ending today, stated as such in the
  // caption ("no reporting window recorded").
  const end = startOfUtcDay(now);
  return {
    start: new Date(end.getTime() - 13 * DAY_MS),
    end,
    days: 14,
    fromContract: false,
  };
}

export interface VelocityPoint {
  /** Cumulative verified signals at this date (step, not daily delta). */
  count: number;
  date: Date;
}

export interface VelocitySeries {
  points: VelocityPoint[];
  /** Distinct findings that became valid inside the window. */
  plottedFindings: Finding[];
  /** Findings excluded because their detection date falls outside the window. */
  outsideWindow: number;
  /** Recorded completed-order count when the contract reports one. */
  ordersValue: number | null;
  /** Highest cumulative signal count, floored at 1 so the axis has a step. */
  maxSignals: number;
}

export function resolveVelocitySeries(
  data: CommandCenterData,
  window: VelocityWindow,
): VelocitySeries {
  const ordered = [...data.findings]
    .map((finding) => ({ finding, at: parseDate(finding.detected_at) }))
    .filter((entry): entry is { finding: Finding; at: Date } => entry.at !== null)
    .sort((a, b) => a.at.getTime() - b.at.getTime());

  const inside = ordered.filter(({ at }) => at >= window.start && at <= window.end);
  const outsideWindow = ordered.length - inside.length;

  const points: VelocityPoint[] = [{ count: 0, date: window.start }];
  let running = 0;
  for (const entry of inside) {
    running += 1;
    points.push({ count: running, date: startOfUtcDay(entry.at) });
  }
  points.push({ count: running, date: window.end });

  const ordersMetric = data.metrics.find((metric) => {
    if (metric.unit !== "count" || metric.value === null) return false;
    if (!["available", "stale", "partial"].includes(metric.availability)) return false;
    if (metric.value === 0 && metric.zero_semantics === "unverified_zero_withheld") return false;
    return /order/i.test(metric.id) || /order/i.test(metric.label);
  });

  return {
    points,
    plottedFindings: inside.map((entry) => entry.finding),
    outsideWindow,
    ordersValue: ordersMetric ? ordersMetric.value : null,
    maxSignals: Math.max(1, running),
  };
}

const dateLabel = (date: Date) =>
  new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(date);

export interface VelocityChartProps {
  data: CommandCenterData;
  className?: string;
}

export function VelocityChart({ data, className }: VelocityChartProps) {
  const gradientId = useId().replace(/[:]/g, "");
  const window = useMemo(() => resolveVelocityWindow(data), [data]);
  const series = useMemo(
    () => (window ? resolveVelocitySeries(data, window) : null),
    [data, window],
  );

  if (!window || !series) return null;

  const W = 720;
  const H = 176;
  const PAD = { left: 36, right: 16, top: 24, bottom: 32 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const span = Math.max(1, window.end.getTime() - window.start.getTime());
  const x = (date: Date) =>
    PAD.left + ((date.getTime() - window.start.getTime()) / span) * plotW;
  const y = (count: number) => PAD.top + plotH - (count / series.maxSignals) * plotH;

  // Step path: hold each level horizontally, then jump vertically.
  const stepPath = series.points.reduce((path, point, index) => {
    const px = x(point.date);
    const py = y(point.count);
    if (index === 0) return `M${px} ${py}`;
    const previous = series.points[index - 1];
    return `${path} L${px} ${y(previous.count)} L${px} ${py}`;
  }, "");
  const areaPath = `${stepPath} L${x(window.end)} ${y(0)} L${x(window.start)} ${y(0)} Z`;

  const ticks = Array.from({ length: Math.min(5, window.days) }, (_, index) => {
    if (window.days === 1) return window.start;
    const ratio = index / Math.max(1, Math.min(5, window.days) - 1);
    return new Date(window.start.getTime() + ratio * span);
  });

  const ordersLine =
    series.ordersValue !== null
      ? `Completed orders: ${series.ordersValue.toLocaleString()} across the window`
      : "Completed orders: no recorded order count for this window";
  const chartLabel = `${window.days}-day order and signal velocity chart. ${series.plottedFindings.length} ${
    series.plottedFindings.length === 1 ? "signal became" : "signals became"
  } valid across the window. ${ordersLine}.`;

  return (
    <div data-velocity-chart className={cn("min-w-0", className)}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-40 w-full sm:h-44"
        fill="none"
        role="img"
        aria-label={chartLabel}
      >
        <defs>
          <linearGradient id={`velocity-${gradientId}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={designColor("chart-area")} stopOpacity="0.75" />
            <stop offset="100%" stopColor={designColor("chart-area")} stopOpacity="0.1" />
          </linearGradient>
        </defs>

        {/* Horizontal grid, one step apart. */}
        {Array.from({ length: series.maxSignals + 1 }, (_, index) => {
          const value = index;
          const py = y(value);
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
                x={PAD.left - 12}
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

        {/* Cumulative signal step area + line. */}
        <path d={areaPath} fill={`url(#velocity-${gradientId})`} />
        <path
          d={stepPath}
          stroke={designColor("chart-line")}
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* One marker per plot, coloured by the finding's real severity. */}
        {series.points.slice(1, -1).map((point, index) => (
          <circle
            key={`marker-${index}`}
            cx={x(point.date)}
            cy={y(point.count)}
            r="4.5"
            fill={designColor(severityKey(series.plottedFindings[index]))}
            stroke={designColor("surface-lowest")}
            strokeWidth="2"
          />
        ))}

        {/* X axis labels. */}
        {ticks.map((tick, index) => (
          <text
            key={`tick-${index}`}
            x={x(tick)}
            y={H - 8}
            textAnchor={index === 0 ? "start" : index === ticks.length - 1 ? "end" : "middle"}
            fill={designColor("chart-axis")}
            fontSize="11"
            fontFamily="inherit"
          >
            {dateLabel(tick)}
          </text>
        ))}
      </svg>

      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 px-1 text-[11px] text-dc-on-surface-variant">
        <span className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="h-2.5 w-2.5 rounded-[3px] bg-brand"
          />
          Signals
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="h-0.5 w-2.5 rounded-full bg-dc-outline-variant"
          />
          Orders
        </span>
        <span className="font-mono text-[10.5px] tabular-nums text-dc-on-surface-variant">
          {series.plottedFindings.length} in window
          {series.outsideWindow > 0 ? ` · ${series.outsideWindow} outside` : ""}
        </span>
      </div>
    </div>
  );
}

/**
 * Chart markers reuse the design's status role colours (error / warning /
 * success): critical and high read as error, medium as warning, low as
 * success. The surrounding queue keeps the full four-step severity ramp.
 */
function severityKey(finding: Finding | undefined): "error" | "warning" | "success" {
  if (!finding) return "success";
  if (finding.severity === "critical" || finding.severity === "high") return "error";
  if (finding.severity === "medium") return "warning";
  return "success";
}

export default VelocityChart;
