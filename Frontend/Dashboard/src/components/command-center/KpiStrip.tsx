import { Link } from "react-router-dom";
import { Activity, ArrowUpRight, Database, ListOrdered } from "lucide-react";
import { cn } from "@/lib/utils";
import { palette } from "./tokens";
import { selectQueueFindings } from "./findingDisplay";
import type { CommandCenterData, Finding } from "./types";

export interface KpiValues {
  /** Findings in the visible priority queue (primary + secondary, deduplicated). */
  openIssues: number;
  /**
   * Signals in the `verified` state. Null when no evaluation exists — callers
   * must render an honest unknown state, never 0.
   */
  actionableSignals: number | null;
  evaluatedSignals: number;
  totalSignals: number;
  signalWindowDays: number | null;
  availableSources: number;
  totalSources: number;
}

/**
 * KPI values derived from verified backend data only: finding counts, the
 * signal evaluation summary, and resource availability. No trend percentages,
 * sparklines, historical comparisons, or coverage scores exist in this model,
 * so none are computed here.
 */
export function resolveKpiValues(data: CommandCenterData): KpiValues {
  const evaluation = data.signal_evaluation ?? null;
  return {
    openIssues: selectQueueFindings(data).length,
    actionableSignals: evaluation
      ? evaluation.signals.filter((signal) => signal.state === "verified").length
      : null,
    evaluatedSignals: evaluation?.summary.evaluated_count ?? 0,
    totalSignals: evaluation?.summary.total_signals ?? 0,
    signalWindowDays: evaluation?.period_days ?? null,
    availableSources: data.evidence.resources.filter(
      (resource) => resource.availability === "available",
    ).length,
    totalSources: data.evidence.resources.length,
  };
}

type SeverityMix = {
  criticalHigh: number;
  medium: number;
  low: number;
  knownTotal: number;
};

function severityMixFor(findings: Finding[]): SeverityMix {
  const mix: SeverityMix = { criticalHigh: 0, medium: 0, low: 0, knownTotal: 0 };
  for (const finding of findings) {
    if (finding.severity === "critical" || finding.severity === "high") {
      mix.criticalHigh += 1;
      mix.knownTotal += 1;
    } else if (finding.severity === "medium") {
      mix.medium += 1;
      mix.knownTotal += 1;
    } else if (finding.severity === "low") {
      mix.low += 1;
      mix.knownTotal += 1;
    }
  }
  return mix;
}

type KpiVisual =
  | { kind: "severity"; mix: SeverityMix }
  | { kind: "progress"; value: number; total: number; tone: "brand" | "success" };

interface KpiCard {
  id: string;
  label: string;
  value: string;
  context: string;
  to: string;
  linkLabel: string;
  Icon: typeof Activity;
  visual: KpiVisual;
  caption: string;
}

function resolveKpiCards(values: KpiValues, data: CommandCenterData): KpiCard[] {
  const signalsValue = values.actionableSignals === null ? "—" : String(values.actionableSignals);
  const signalsContext =
    values.actionableSignals === null
      ? "Signal evaluation unavailable"
      : `${values.evaluatedSignals} of ${values.totalSignals} evaluated · ${values.signalWindowDays ?? "—"}d window`;
  const coverageValue =
    values.totalSources === 0 ? "—" : `${values.availableSources} of ${values.totalSources}`;
  const mix = severityMixFor(selectQueueFindings(data));
  const limitedSources = Math.max(0, values.totalSources - values.availableSources);
  const unevaluatedSignals =
    data.signal_evaluation
      ? data.signal_evaluation.summary.not_evaluated_count +
        data.signal_evaluation.summary.failed_count +
        data.signal_evaluation.summary.stale_count
      : 0;

  return [
    {
      id: "open-issues",
      label: "Open issues",
      value: String(values.openIssues),
      context: values.openIssues === 1 ? "Finding in the priority queue" : "Findings in the priority queue",
      to: "/dashboard/overview?section=priority",
      linkLabel: `Open issues: ${values.openIssues}. View priority queue`,
      Icon: ListOrdered,
      visual: { kind: "severity", mix },
      caption:
        mix.knownTotal > 0
          ? `${mix.criticalHigh} critical & high · ${mix.medium} medium · ${mix.low} low`
          : values.openIssues > 0
            ? "Severity is not reported for this queue"
            : "No findings in the priority queue",
    },
    {
      id: "actionable-signals",
      label: "Actionable signals",
      value: signalsValue,
      context: signalsContext,
      to: "/dashboard/overview?section=signals",
      linkLabel:
        values.actionableSignals === null
          ? "Actionable signals: not evaluated. View signals"
          : `Actionable signals: ${values.actionableSignals}. View signals`,
      Icon: Activity,
      visual: {
        kind: "progress",
        value: values.evaluatedSignals,
        total: values.totalSignals,
        tone: "brand",
      },
      caption:
        values.actionableSignals === null
          ? "No signal evaluation has been recorded"
          : unevaluatedSignals > 0
            ? `${unevaluatedSignals} ${unevaluatedSignals === 1 ? "check" : "checks"} not fully evaluated`
            : "Every signal check completed",
    },
    {
      id: "evidence-coverage",
      label: "Evidence coverage",
      value: coverageValue,
      context: values.totalSources === 0 ? "No sources reported" : "sources available",
      to: "/dashboard/overview?section=evidence",
      linkLabel:
        values.totalSources === 0
          ? "Evidence coverage: no sources reported. View data readiness"
          : `Evidence coverage: ${coverageValue} sources available. View data readiness`,
      Icon: Database,
      visual: {
        kind: "progress",
        value: values.availableSources,
        total: values.totalSources,
        tone: "success",
      },
      caption:
        values.totalSources === 0
          ? "Connect a store to begin collecting evidence"
          : limitedSources > 0
            ? `${limitedSources} ${limitedSources === 1 ? "source needs" : "sources need"} attention`
            : "All reported sources are available",
    },
  ];
}

function VisualMeter({ visual }: { visual: KpiVisual }) {
  if (visual.kind === "severity") {
    const { mix } = visual;
    const segments = [
      { id: "critical-high", count: mix.criticalHigh, className: "bg-severity-critical" },
      { id: "medium", count: mix.medium, className: "bg-severity-medium" },
      { id: "low", count: mix.low, className: "bg-severity-low" },
    ];
    return (
      <div
        aria-hidden="true"
        className="flex h-1.5 w-full overflow-hidden rounded-full bg-white/10"
      >
        {mix.knownTotal > 0 ? (
          segments.map(
            (segment) =>
              segment.count > 0 && (
                <span
                  key={segment.id}
                  className={cn("h-full", segment.className)}
                  style={{ width: `${(segment.count / mix.knownTotal) * 100}%` }}
                />
              ),
          )
        ) : (
          <span className="h-full w-full bg-white/10" />
        )}
      </div>
    );
  }

  const ratio = visual.total > 0 ? Math.min(1, visual.value / visual.total) : 0;
  return (
    <div aria-hidden="true" className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
      <span
        className={cn(
          "block h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none",
          visual.tone === "brand" ? "bg-brand-bright" : "bg-success-bright",
        )}
        style={{ width: `${ratio * 100}%` }}
      />
    </div>
  );
}

export function KpiStrip({ data }: { data: CommandCenterData }) {
  const cards = resolveKpiCards(resolveKpiValues(data), data);
  return (
    <section
      aria-label="Key store indicators"
      className="relative min-w-0 overflow-hidden rounded-2xl border border-white/10"
      style={{ background: palette.gradient.band }}
    >
      {/* Restrained depth: two soft washes, no decorative chrome. */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -left-20 -top-28 h-72 w-72 rounded-full bg-brand-bright/20 blur-3xl"
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -right-16 -top-24 h-64 w-64 rounded-full bg-info-bright/10 blur-3xl"
      />

      <ul className="relative grid gap-3 p-3 sm:grid-cols-3 sm:gap-3.5 sm:p-4">
        {cards.map((card) => (
          <li key={card.id} className="min-w-0">
            <Link
              to={card.to}
              aria-label={card.linkLabel}
              className={cn(
                "group flex h-full cursor-pointer flex-col rounded-xl border border-line-soft/20 bg-white/[0.06] p-4 transition-colors hover:border-line-soft/40 hover:bg-white/[0.1] sm:p-5",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-2 focus-visible:ring-offset-transparent",
              )}
            >
              <span className="flex items-center justify-between gap-2.5">
                <span className="flex min-w-0 items-center gap-2.5">
                  <span
                    aria-hidden="true"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/10 text-white/80"
                  >
                    <card.Icon className="h-4 w-4" />
                  </span>
                  <span className="truncate text-[11px] font-semibold uppercase tracking-[0.1em] text-white/70">
                    {card.label}
                  </span>
                </span>
                <ArrowUpRight
                  className="h-4 w-4 shrink-0 text-white/35 transition-colors group-hover:text-white/80"
                  aria-hidden="true"
                />
              </span>

              <span className="mt-4 font-display text-[2rem] font-bold leading-none tracking-[-0.03em] text-white tabular-nums">
                {card.value}
              </span>
              <span className="mt-2 text-xs leading-5 text-white/65">{card.context}</span>

              <span className="mt-auto block pt-4">
                <VisualMeter visual={card.visual} />
                <span className="mt-2 block text-[11px] leading-4 text-white/60">
                  {card.caption}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default KpiStrip;