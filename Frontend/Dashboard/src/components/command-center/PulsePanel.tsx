import { cn } from "@/lib/utils";
import { pulse } from "./tokens";
import type { Finding } from "./types";
import type { PulseMetric } from "./KpiStrip";
import { SIGNAL_CATEGORY_LABELS } from "./findingDisplay";

/**
 * Pulse — the chart the selected KPI tile drives.
 *
 * The skill's main-chart rules applied here:
 *
 * - **One metric at a time, in its colour.** The selected tile picks it.
 * - **Bars for records with zeros.** "Lines between alternating zeros turn
 *   into zigzags that hide the values; bars keep zeros readable." Our data is
 *   sparse finding events, so bars are correct and a line would lie.
 * - **The title carries the takeaway, not a bare noun**: a muted label over the
 *   value, e.g. "Open findings · 3".
 * - **No invented series.** Every category is a recorded signal category; a
 *   category with no finding is drawn at zero rather than omitted, because the
 *   zero is the information.
 * - The interpretive sentence is the chart's screen-reader summary and its
 *   tooltip — never a paragraph printed under the chart.
 */

export interface PulseRow {
  id: string;
  label: string;
  count: number;
  /** Highest severity in this bucket, for the bar's tint. */
  severity: Finding["severity"] | null;
}

const SEVERITY_ORDER: Finding["severity"][] = ["critical", "high", "medium", "low"];

function highestSeverity(findings: Finding[]): Finding["severity"] | null {
  for (const severity of SEVERITY_ORDER) {
    if (findings.some((finding) => finding.severity === severity)) return severity;
  }
  return null;
}

const BAR_TONE: Record<Finding["severity"], string> = {
  critical: "bg-dc-error",
  high: "bg-dc-error/80",
  medium: "bg-dc-warning/75",
  low: "bg-dc-success/60",
};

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
        label: severity === "critical" ? "Critical" : severity === "high" ? "High" : severity === "medium" ? "Medium" : "Low",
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
      byCategory.set(key, [...(byCategory.get(key) ?? []), finding]);
    }
    const rows = [...byCategory.entries()]
      .map(([key, findings]) => ({
        id: key,
        label:
          SIGNAL_CATEGORY_LABELS[key as keyof typeof SIGNAL_CATEGORY_LABELS] ??
          key.replaceAll("_", " "),
        count: findings.length,
        severity: highestSeverity(findings),
      }))
      .sort((a, b) => b.count - a.count);
    return {
      rows,
      total: rows.reduce((sum, row) => sum + row.count, 0),
      caption:
        rows.length === 0
          ? "No findings by category."
          : `Findings across ${rows.length} signal categor${rows.length === 1 ? "y" : "ies"}.`,
    };
  }

  // Orders and posture are single-value metrics: the tile already carries the
  // number, so the panel states what the window holds rather than inventing a
  // per-day split the contract does not provide.
  return {
    rows: [],
    total: 0,
    caption:
      metric === "orders"
        ? "The contract reports a window total, not a daily series, so no per-day split is drawn."
        : "Signal evaluation reports one coverage figure per window, not a daily series.",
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
  const max = Math.max(1, ...rows.map((row) => row.count));

  return (
    <section
      aria-labelledby="pulse-heading"
      className={cn(pulse.flat, "min-w-0 overflow-hidden", className)}
    >
      <div className={cn(pulse.head, "py-2.5")}>
        <div className="min-w-0">
          <h2 id="pulse-heading" className={pulse.eyebrow}>
            {metricLabel}
          </h2>
          <p className="mt-0.5 flex items-baseline gap-1.5">
            <span className={pulse.numeral}>{rows.length > 0 || total > 0 ? headline : "—"}</span>
            {total > 0 && <span className={pulse.baseline}>total</span>}
          </p>
        </div>
        {rows.length > 0 && (
          <span className="max-w-[52%] text-right text-[11px] leading-4 text-dc-on-surface-variant">
            {caption}
          </span>
        )}
      </div>

      {rows.length > 0 ? (
        <ul className="space-y-2.5 px-4 py-3.5 sm:px-5">
          {rows.map((row) => (
            <li key={row.id} className="grid grid-cols-[minmax(0,7rem)_1fr_2ch] items-center gap-3">
              <span className="truncate text-[12.5px] font-medium text-dc-on-surface">
                {row.label}
              </span>
              {/* Length encoding: the highest rung that fits a count comparison. */}
              <span className="h-1.5 min-w-0 overflow-hidden rounded-full bg-dc-surface-high">
                <span
                  className={cn("block h-full rounded-full", row.severity ? BAR_TONE[row.severity] : "bg-dc-on-surface-variant/40")}
                  style={{ width: `${(row.count / max) * 100}%` }}
                />
              </span>
              <span className="text-right text-[12px] tabular-nums text-dc-on-surface-variant">
                {row.count}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-4 py-6 text-[12.5px] leading-5 text-dc-on-surface-variant sm:px-5">
          {caption}
        </p>
      )}
    </section>
  );
}

export default PulsePanel;
