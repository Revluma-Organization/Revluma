import { useId, useMemo, useState } from "react";
import { Activity, CircleAlert, Database, Gauge, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import type { CommandCenterData, Finding } from "./types";
import { selectQueueFindings } from "./findingDisplay";
import { healthFormulaLines, type StoreHealth } from "@/lib/storeHealth";

/**
 * KPI cards — rebuilt to the supplied reference (image-4.png).
 *
 * The reference is the ui-ux-pro-max skill's **Bento Box Grid** style: separate
 * modular cards, rounded corners, soft shadows, an icon chip, a label/value
 * pair, a small chart mark, and one card filled with the accent colour to mark
 * the active one.
 *
 * That replaces the previous treatment — a single card divided by hairlines —
 * which read as a table row rather than a dashboard. The user's note was exact:
 * "just separated by lines, and no real dashboard design".
 *
 * What is kept from the previous build, deliberately:
 *
 * - **No invented deltas.** There is no previous-period series in the contract,
 *   so no card shows a signed percentage. The baseline is a recorded fact
 *   ("7 limited", "1 not evaluated") or nothing.
 * - **No fake time series.** The contract carries distributions, not daily
 *   points, so the chart mark is a *categorical* bar group or a ratio track —
 *   never a line, which would imply a time axis that does not exist.
 * - **Missing is not zero.** A metric with no value shows a muted em dash.
 * - Selection is `aria-pressed` and still drives the pulse panel.
 */

export type PulseMetric = "signals" | "orders" | "coverage" | "posture" | "health";

export interface PulseKpi {
  id: PulseMetric;
  label: string;
  value: string;
  /** Compact suffix rendered smaller on the same baseline. */
  suffix: string | null;
  /** One- or two-word baseline; never a sentence. */
  baseline: string;
  /** Tooltip: the full explanation lives here, not on a sub-line. */
  title: string;
  /** True when the card can drive the pulse panel. */
  selectable: boolean;
  tone: "neutral" | "attention" | "positive";
  /** Categorical distribution drawn as mini bars. */
  spark?: number[];
  /** Ratio drawn as a thin progress track (0–1). */
  ratio?: number;
}

const TILE_ICON = {
  signals: Activity,
  orders: CircleAlert,
  coverage: Database,
  posture: ShieldCheck,
  health: Gauge,
} as const;

/** The recorded orders metric, if the contract carries one. */
function ordersMetric(data: CommandCenterData) {
  return (
    data.metrics.find((metric) => metric.id === "orders_today" || metric.id === "net_orders") ?? null
  );
}

export function resolvePulseKpis(
  data: CommandCenterData,
  health: StoreHealth | null,
): PulseKpi[] {
  const queue = selectQueueFindings(data) as Finding[];
  const evaluation = data.signal_evaluation ?? null;

  const actionable = queue.length;
  const orders = ordersMetric(data);
  const ordersValue =
    orders && typeof orders.value === "number" && orders.availability === "available"
      ? orders.value
      : null;

  const resources = data.evidence?.resources ?? [];
  const verified = resources.filter((resource) => resource.availability === "available").length;
  const total = resources.length;

  const evaluated = evaluation?.summary.evaluated_count ?? 0;
  const totalSignals = evaluation?.summary.total_signals ?? 0;

  const highCritical = queue.filter(
    (finding) => finding.severity === "critical" || finding.severity === "high",
  ).length;

  // Severity mix per tier, used for the mini bar chart on "Open issues".
  const severitySpark = ["critical", "high", "medium", "low"].map(
    (severity) => queue.filter((finding) => finding.severity === severity).length,
  );

  return [
    {
      id: "signals",
      label: "Open issues",
      value: String(actionable),
      suffix: null,
      baseline: highCritical > 0 ? `${highCritical} high or critical` : actionable > 0 ? "none critical" : "",
      title:
        actionable === 0
          ? "No open verified findings are recorded. This is not proof that none exist."
          : `${actionable} open verified finding${actionable === 1 ? "" : "s"}, ranked by priority.`,
      selectable: actionable > 0,
      tone: highCritical > 0 ? "attention" : actionable > 0 ? "neutral" : "positive",
      spark: severitySpark.some((count) => count > 0) ? severitySpark : undefined,
    },
    {
      id: "orders",
      label: "Live orders",
      value: ordersValue === null ? "—" : ordersValue.toLocaleString(),
      suffix: null,
      baseline: ordersValue === null ? "not recorded" : "this window",
      title:
        ordersValue === null
          ? "No orders metric is available for this window, so no value is shown."
          : `${ordersValue.toLocaleString()} recorded orders in the reporting window.`,
      selectable: ordersValue !== null,
      tone: "neutral",
    },
    {
      id: "coverage",
      label: "Evidence coverage",
      value: total === 0 ? "—" : `${verified}/${total}`,
      suffix: total === 0 ? null : "sources",
      baseline:
        total === 0 ? "none reported" : verified === total ? "all verified" : `${total - verified} limited`,
      title:
        total === 0
          ? "No resources are reported, so coverage cannot be assessed."
          : `${verified} of ${total} monitored sources are verified as available.`,
      selectable: total > 0,
      tone: total > 0 && verified === total ? "positive" : total === 0 ? "neutral" : "attention",
      ratio: total > 0 ? verified / total : undefined,
    },
    {
      id: "posture",
      label: "Signal evaluation",
      value: evaluation ? `${evaluated}/${totalSignals}` : "—",
      suffix: evaluation ? "signals" : null,
      baseline: evaluation
        ? evaluation.incomplete
          ? `${totalSignals - evaluated} not evaluated`
          : "complete"
        : "unavailable",
      title: evaluation
        ? `${evaluated} of ${totalSignals} business signal categories were evaluated over a ${evaluation.period_days}-day window.`
        : "No signal evaluation is recorded for this store yet.",
      selectable: Boolean(evaluation),
      tone: !evaluation ? "neutral" : evaluation.incomplete ? "attention" : "positive",
      ratio: evaluation && totalSignals > 0 ? evaluated / totalSignals : undefined,
    },
    {
      id: "health",
      label: "Store health",
      value: health ? String(health.score) : "—",
      suffix: health ? "of 100" : null,
      baseline: health ? health.bandLabel : "not scoreable",
      // The documented formula, verbatim, in the card's tooltip — the user's
      // Stage 7 decision was "show the formula on demand".
      title: health
        ? `Documented 0–100 composite. ${healthFormulaLines(health).join(" ")}`
        : "No signal evaluation is recorded, so a score cannot be computed without inventing one.",
      selectable: false,
      tone: health
        ? health.band === "healthy"
          ? "positive"
          : health.band === "attention"
            ? "neutral"
            : "attention"
        : "neutral",
      ratio: health ? health.score / 100 : undefined,
    },
  ];
}

/**
 * Categorical mini bars — a distribution, not a trend.
 *
 * The reference card shows a small bar chart. We only draw one where the
 * payload actually carries a distribution (severity counts); a line would
 * imply a time axis the contract does not provide.
 */
function MiniBars({ values, active }: { values: number[]; active: boolean }) {
  const max = Math.max(1, ...values);
  return (
    <span aria-hidden="true" className="flex h-6 items-end gap-[2.5px]">
      {values.map((value, index) => (
        <span
          key={index}
          className={cn(
            "w-[4px] rounded-[1.5px]",
            active
              ? "bg-white/45"
              : index === 0 && value > 0
                ? "bg-dc-error/80"
                : index === 1 && value > 0
                  ? "bg-dc-error/50"
                  : index === 2 && value > 0
                    ? "bg-dc-warning/70"
                    : "bg-dc-on-surface-variant/25",
          )}
          style={{ height: value > 0 ? Math.max(5, (value / max) * 24) : 2 }}
        />
      ))}
    </span>
  );
}

/**
 * The reference's cards carry a small mark; ours carries the ratio it is
 * already stating ("15/22"). Rather than draw a progress bar — which reads as
 * "how far through a task" — the fraction is shown as a hairline divider and
 * the count stands on its own. The `ratio` field is kept for callers that want
 * it, but is no longer rendered as a filled track.
 */
export interface KpiStripProps {
  data: CommandCenterData;
  health?: StoreHealth | null;
  /** Selected card; the pulse panel draws this metric. */
  selected?: PulseMetric;
  onSelect?: (metric: PulseMetric) => void;
  className?: string;
}

export function KpiStrip({ data, health = null, selected, onSelect, className }: KpiStripProps) {
  const [internal, setInternal] = useState<PulseMetric>("signals");
  const active = selected ?? internal;
  const idBase = useId().replace(/:/g, "");
  const kpis = useMemo(() => resolvePulseKpis(data, health), [data, health]);

  const choose = (metric: PulseMetric) => {
    if (onSelect) onSelect(metric);
    else setInternal(metric);
  };

  return (
    <section aria-label="Key store indicators" className={cn("min-w-0", className)}>
      <ul
        role="list"
        className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-5"
      >
        {kpis.map((kpi, index) => {
          const Icon = TILE_ICON[kpi.id];
          const isActive = kpi.selectable && active === kpi.id;
          const Inner = kpi.selectable ? "button" : "div";
          const missing = kpi.value === "—";
          return (
            <li
              key={kpi.id}
              className={cn(
                "relative min-w-0",
                // Two up on phones with the last card spanning the row, so no
                // blank filler cell is left behind.
                index === 4 && "col-span-2 lg:col-span-1",
              )}
            >
              <Inner
                {...(kpi.selectable
                  ? {
                      type: "button" as const,
                      onClick: () => choose(kpi.id),
                      "aria-pressed": isActive,
                      "aria-describedby": `${idBase}-${kpi.id}-tip`,
                    }
                  : {})}
                title={kpi.title}
                className={cn(
                  "group flex h-full w-full min-w-0 flex-col rounded-2xl p-3.5 text-left transition-shadow sm:p-4",
                  isActive
                    ? // The filled card marks the selected metric, exactly as the
                      // reference's active card does. It is state, not decoration.
                      "bg-dc-primary text-white shadow-[0_6px_16px_-4px_rgb(42_20_180_/_0.35)]"
                    : "border border-dc-outline-variant/60 bg-dc-surface-lowest shadow-[0_1px_2px_rgb(16_24_40_/_0.05),0_2px_8px_-2px_rgb(16_24_40_/_0.04)]",
                  kpi.selectable &&
                    !isActive &&
                    "cursor-pointer hover:-translate-y-px hover:shadow-[0_2px_4px_rgb(16_24_40_/_0.06),0_8px_20px_-6px_rgb(16_24_40_/_0.10)] motion-safe:transition-transform",
                  kpi.selectable &&
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2",
                )}
              >
                <span className="flex min-w-0 items-start justify-between gap-2">
                  <span
                    className={cn(
                      "flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
                      isActive
                        ? "bg-white/20 text-white"
                        : kpi.tone === "attention"
                          ? "bg-dc-warning-container/70 text-dc-on-warning-container"
                          : kpi.tone === "positive"
                            ? "bg-dc-success-container/60 text-dc-on-success-container"
                            : "bg-dc-surface-low text-dc-on-surface-variant",
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                  </span>

                  {kpi.spark && kpi.spark.some((value) => value > 0) && (
                    <MiniBars values={kpi.spark} active={isActive} />
                  )}
                </span>

                <span
                  className={cn(
                    "mt-3 block truncate text-[11.5px] font-medium",
                    isActive ? "text-white/75" : "text-dc-on-surface-variant",
                  )}
                >
                  {kpi.label}
                </span>

                <span className="mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-1.5">
                  <span
                    className={cn(
                      "font-display tabular-nums",
                      missing
                        ? cn(
                            "text-[20px] font-medium leading-none",
                            isActive ? "text-white/50" : "text-dc-on-surface-variant/60",
                          )
                        : cn(
                            "text-[26px] font-semibold leading-none tracking-[-0.03em]",
                            isActive ? "text-white" : "text-dc-on-surface",
                          ),
                    )}
                  >
                    {kpi.value}
                  </span>
                  {kpi.suffix && !missing && (
                    <span
                      className={cn(
                        "text-[11.5px] font-medium",
                        isActive ? "text-white/70" : "text-dc-on-surface-variant",
                      )}
                    >
                      {kpi.suffix}
                    </span>
                  )}
                </span>

                {kpi.baseline && (
                  <span
                    className={cn(
                      "mt-1.5 block truncate text-[11px] leading-4",
                      isActive
                        ? "text-white/70"
                        : kpi.tone === "attention"
                          ? "text-dc-on-warning-container"
                          : "text-dc-on-surface-variant",
                    )}
                  >
                    {kpi.baseline}
                  </span>
                )}
              </Inner>
              <span id={`${idBase}-${kpi.id}-tip`} className="sr-only">
                {kpi.title}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default KpiStrip;
