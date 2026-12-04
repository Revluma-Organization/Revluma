import { useId, useMemo, useState } from "react";
import { Activity, CircleAlert, Database, Gauge, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import { pulse } from "./tokens";
import type { CommandCenterData, Finding } from "./types";
import { selectQueueFindings } from "./findingDisplay";
import { healthFormulaLines, type StoreHealth } from "@/lib/storeHealth";

/**
 * KPI strip — the dashboard-design skill's "one card, tiles divided by
 * hairlines" pattern.
 *
 * Deliberate choices, each traceable to the skill:
 *
 * - **One card, not four floating cards.** "Tiles divided by hairlines, not
 *   seven floating cards." Separate cards only when tiles merely report; these
 *   select the metric the pulse chart draws, so they belong to one surface.
 * - **Selected = inner fill + faint ring.** "An underline or left edge to mark
 *   selection reads as a heavy marker. Use the fill."
 * - **Value at 21px, label at 14px, delta as a one- or two-word baseline.** No
 *   sub-line sentence; the explanation is the tile's `title` tooltip.
 * - **No invented deltas.** Three of these four metrics have no previous
 *   period in the payload, so their baseline is a recorded fact ("3 of 5
 *   evaluated") rather than a percentage. Only the explicit comparisons the
 *   contract carries are ever rendered as signed changes.
 * - **Selectability is honest.** A tile is `aria-pressed` and drives the chart
 *   only when the payload can actually draw that series.
 */

export type PulseMetric = "signals" | "orders" | "coverage" | "posture" | "health";

export interface PulseKpi {
  id: PulseMetric;
  label: string;
  value: string;
  /** Compact suffix rendered at a smaller size on the same baseline. */
  suffix: string | null;
  /** One- or two-word baseline; never a sentence. */
  baseline: string;
  /** Tooltip: the full explanation lives here, not on a sub-line. */
  title: string;
  /** True when the tile can drive the pulse chart. */
  selectable: boolean;
  tone: "neutral" | "attention" | "positive";
  /** Values for the tile's micro-sparkline (bare, no axes). */
  spark?: number[];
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

  // Severity mix per tier, used for the micro-bars on the "open issues" tile.
  const severitySpark = ["critical", "high", "medium", "low"].map(
    (severity) => queue.filter((finding) => finding.severity === severity).length,
  );

  return [
    {
      id: "signals",
      label: "Open issues",
      value: String(actionable),
      suffix: null,
      baseline:
        actionable === 0
          ? "none open"
          : `${queue.filter((finding) => finding.severity === "critical" || finding.severity === "high").length} high or critical`,
      title:
        actionable === 0
          ? "No open verified findings are recorded. This is not proof that none exist."
          : `${actionable} open verified finding${actionable === 1 ? "" : "s"}, ranked by priority. ` +
            "The baseline counts those rated high or critical.",
      selectable: actionable > 0,
      tone: actionable > 0 ? "attention" : "positive",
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
    },
    {
      id: "health",
      label: "Store health",
      value: health ? String(health.score) : "—",
      suffix: health ? "of 100" : null,
      baseline: health ? health.bandLabel : "not scoreable",
      // The documented formula, verbatim, in the tile's tooltip — the user's
      // Stage 7 decision was "show the formula on demand", and a tooltip is
      // that demand without spending page space on arithmetic.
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
    },
  ].map((kpi) => ({ ...kpi, spark: kpi.id === "signals" ? severitySpark : kpi.spark })) as PulseKpi[];
}

/**
 * One share bar, not four ticks.
 *
 * The first version drew each category as its own 3px column, so four tiers
 * with one finding each became four identical stubs — which reads as a dotted
 * rule ("....") rather than data. A single stacked bar encodes the total as
 * length and the mix as segments, which is the encoding ladder's first two
 * rungs and survives every combination of tiny counts.
 */
function ShareBar({ values, tone }: { values: number[]; tone: PulseKpi["tone"] }) {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total === 0) return null;
  const palette =
    tone === "attention"
      ? ["bg-dc-error", "bg-dc-error/75", "bg-dc-warning/80", "bg-dc-warning/45"]
      : ["bg-dc-on-surface-variant/45", "bg-dc-on-surface-variant/30"];
  return (
    <span
      aria-hidden="true"
      className="mb-1.5 mt-1 flex h-1 w-full overflow-hidden rounded-full bg-dc-surface-high"
    >
      {values.map((value, index) =>
        value === 0 ? null : (
          <span
            key={index}
            className={cn("h-full", palette[Math.min(index, palette.length - 1)])}
            style={{ width: `${(value / total) * 100}%` }}
          />
        ),
      )}
    </span>
  );
}

export interface KpiStripProps {
  data: CommandCenterData;
  health?: StoreHealth | null;
  /** Selected tile; the pulse chart draws this metric. */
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
    <section
      aria-label="Key store indicators"
      className={cn("min-w-0", pulse.flat, className)}
    >
      {/* Hairline grid without per-cell border bookkeeping: a 1px gap over a
          rule-coloured ground, so any wrap pattern keeps exact hairlines. */}
      <ul
        role="list"
        className="grid grid-cols-2 gap-px overflow-hidden rounded-[7px] bg-dc-surface-high lg:grid-cols-5"
      >
        {kpis.map((kpi, index) => {
          const Icon = TILE_ICON[kpi.id];
          const isActive = kpi.selectable && active === kpi.id;
          const Inner = kpi.selectable ? "button" : "div";
          return (
            <li
              key={kpi.id}
              // Two up on phones, five across at lg. At the 3-column step the
              // last two tiles each take 1.5 columns so the row never ends in
              // an empty cell painted with the hairline colour.
              // Two up on phones with the fifth spanning the full row (no
              // blank filler cell), five across from lg. The 3-column step is
              // skipped: five never divides into three. `relative` anchors the
              // sr-only tooltip below.
              className={cn(
                "relative min-w-0 bg-dc-surface-lowest",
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
                  "flex h-full w-full min-w-0 flex-col gap-2 p-2.5 text-left sm:p-3",
                  kpi.selectable &&
                    "cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-dc-primary",
                )}
              >
                <span
                  className={cn(
                    "flex min-w-0 items-center justify-between gap-2 rounded-md px-1.5 py-1 transition-colors",
                    isActive
                      ? pulse.selected
                      : kpi.selectable
                        ? "hover:bg-dc-surface-low"
                        : undefined,
                  )}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Icon
                      className={cn(
                        "h-3.5 w-3.5 shrink-0",
                        kpi.tone === "attention"
                          ? "text-dc-warning"
                          : kpi.tone === "positive"
                            ? "text-dc-success"
                            : "text-dc-on-surface-variant",
                      )}
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    <span className="truncate text-[12.5px] font-medium text-dc-on-surface-variant">
                      {kpi.label}
                    </span>
                  </span>
                </span>

                {kpi.spark && kpi.spark.some((value) => value > 0) && (
                  <span className="block w-full px-1.5">
                    <ShareBar values={kpi.spark} tone={kpi.tone} />
                  </span>
                )}

                <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 px-1.5">
                  <span
                    className={cn(
                      kpi.value === "—"
                        ? "text-[19px] font-medium leading-none text-dc-on-surface-variant/70"
                        : pulse.stat,
                      !kpi.selectable && kpi.value !== "—" && "text-dc-on-surface-variant",
                    )}
                  >
                    {kpi.value}
                  </span>
                  {kpi.suffix && (
                    <span className="text-[12px] font-medium text-dc-on-surface-variant">
                      {kpi.suffix}
                    </span>
                  )}
                </span>

                <span
                  className={cn(
                    "px-1.5",
                    pulse.baseline,
                    kpi.tone === "attention" && kpi.selectable
                      ? "text-dc-on-warning-container"
                      : undefined,
                  )}
                >
                  {kpi.baseline}
                </span>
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
