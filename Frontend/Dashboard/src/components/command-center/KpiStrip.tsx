import { Link } from "react-router-dom";
import { Activity, Database, ListOrdered, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import { dc } from "./tokens";
import { selectQueueFindings } from "./findingDisplay";
import type { BusinessStatus } from "@/lib/businessHealth";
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

type BadgeTone = "neutral" | "danger" | "warning" | "success" | "secondary";

interface KpiCard {
  id: string;
  label: string;
  value: string;
  /** Unit rendered smaller beside the value (e.g. "/ 22"). */
  suffix: string | null;
  badge: { label: string; tone: BadgeTone } | null;
  context: string;
  to: string;
  linkLabel: string;
  Icon: typeof Activity;
  visual:
    | { kind: "severity"; mix: SeverityMix }
    | { kind: "progress"; value: number; total: number; tone: "brand" | "success" };
  caption: string;
}

/**
 * The design's fourth KPI is "Store health", a 0–100 posture. Revluma has no
 * aggregate health score and must not invent one, so the same slot carries the
 * recorded business status of the authoritative health contract (or the
 * evidence-availability posture when that contract is absent). The score is
 * never synthesised — the card shows a recorded state and says so.
 */
function resolveHealthCard(data: CommandCenterData, values: KpiValues): KpiCard {
  const contract = data.business_health ?? null;
  const tones: Record<BusinessStatus, BadgeTone> = {
    healthy: "success",
    attention: "warning",
    deteriorating: "danger",
    critical: "danger",
    insufficient_history: "neutral",
  };
  const labels: Record<BusinessStatus, string> = {
    healthy: "Healthy",
    attention: "Attention",
    deteriorating: "Deteriorating",
    critical: "Critical",
    insufficient_history: "Insufficient history",
  };
  const limited = Math.max(0, values.totalSources - values.availableSources);

  if (contract) {
    return {
      id: "store-health",
      label: "Store health",
      value: labels[contract.business_status],
      suffix: null,
      badge: { label: contract.reporting_period.current.label, tone: tones[contract.business_status] },
      context: "Recorded business status",
      to: "/dashboard/overview?section=health",
      linkLabel: `Store health: ${labels[contract.business_status]}. View supporting intelligence`,
      Icon: ShieldCheck,
      visual: {
        kind: "progress",
        value: values.availableSources,
        total: Math.max(1, values.totalSources),
        tone: "success",
      },
      caption: contract.business_status_explanation,
    };
  }

  return {
    id: "store-health",
    label: "Data posture",
    value: values.totalSources === 0 ? "—" : String(limited),
    suffix: values.totalSources === 0 ? null : `of ${values.totalSources}`,
    badge:
      values.totalSources === 0
        ? null
        : limited > 0
          ? { label: "Limited", tone: "warning" }
          : { label: "Verified", tone: "success" },
    context: limited === 1 ? "Source needs attention" : "Sources need attention",
    to: "/dashboard/overview?section=evidence",
    linkLabel: `Data posture: ${limited} of ${values.totalSources} sources limited. View data readiness`,
    Icon: ShieldCheck,
    visual: {
      kind: "progress",
      value: values.availableSources,
      total: Math.max(1, values.totalSources),
      tone: "success",
    },
    caption:
      values.totalSources === 0
        ? "Connect a store to begin collecting evidence"
        : limited > 0
          ? `${limited} ${limited === 1 ? "source needs" : "sources need"} attention`
          : "All reported sources are available",
  };
}

function resolveKpiCards(values: KpiValues, data: CommandCenterData): KpiCard[] {
  const signalsValue = values.actionableSignals === null ? "—" : String(values.actionableSignals);
  const signalsContext =
    values.actionableSignals === null
      ? "Signal evaluation unavailable"
      : `${values.evaluatedSignals} of ${values.totalSignals} evaluated · ${values.signalWindowDays ?? "—"}d window`;
  const coverageValue =
    values.totalSources === 0 ? "—" : `${values.availableSources} of ${values.totalSources}`;

  const coverageContext =
    values.totalSources === 0
      ? "No sources reported"
      : values.availableSources === values.totalSources
        ? `${values.totalSources} sources available`
        : `${values.availableSources} of ${values.totalSources} sources available`;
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
      suffix: null,
      badge:
        mix.criticalHigh > 0
          ? { label: `${mix.criticalHigh} High`, tone: "danger" }
          : null,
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
      suffix: values.actionableSignals === null ? null : `/ ${values.totalSignals}`,
      badge:
        values.actionableSignals === null
          ? null
          : unevaluatedSignals > 0
            ? { label: `${unevaluatedSignals} pending`, tone: "neutral" }
            : { label: "Evaluated", tone: "secondary" },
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
      caption: signalsContext,
    },
    {
      id: "evidence-coverage",
      label: "Evidence coverage",
      value: coverageValue,
      suffix: null,
      badge:
        values.totalSources === 0
          ? null
          : limitedSources > 0
            ? { label: `${limitedSources} limited`, tone: "warning" }
            : { label: "Verified", tone: "success" },
      context: coverageContext,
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

const BADGE_TONE: Record<BadgeTone, string> = {
  neutral: "bg-dc-surface-container text-dc-on-surface-variant",
  danger: "bg-dc-error-container text-dc-on-error-container",
  warning: "bg-dc-warning-container text-dc-on-warning-container",
  success: "bg-dc-success-container text-dc-on-success-container",
  secondary: "bg-dc-secondary-container text-dc-on-secondary-container",
};

function VisualMeter({ visual }: { visual: KpiCard["visual"] }) {
  if (visual.kind === "severity") {
    const { mix } = visual;
    return (
      <div aria-hidden="true" className="flex h-1.5 w-full overflow-hidden rounded-full bg-dc-surface-high">
        {mix.knownTotal > 0 ? (
          (
            [
              { id: "critical-high", count: mix.criticalHigh, className: "bg-dc-error" },
              { id: "medium", count: mix.medium, className: "bg-dc-warning" },
              { id: "low", count: mix.low, className: "bg-severity-low" },
            ] as const
          ).map(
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
          <span className="h-full w-full bg-dc-surface-highest" />
        )}
      </div>
    );
  }

  const ratio = visual.total > 0 ? Math.min(1, visual.value / visual.total) : 0;
  return (
    <div aria-hidden="true" className="h-1.5 w-full overflow-hidden rounded-full bg-dc-surface-high">
      <span
        className={cn(
          "block h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none",
          visual.tone === "brand" ? "bg-dc-primary" : "bg-dc-success",
        )}
        style={{ width: `${ratio * 100}%` }}
      />
    </div>
  );
}

/**
 * Executive KPI strip — four flat cards on the raised surface, exactly the
 * reference's card-elevated anatomy: uppercase caption, oversized tabular
 * value with a status chip on the right, and one honest encoding underneath
 * (severity mix / evaluation progress / coverage progress).
 */
export function KpiStrip({ data }: { data: CommandCenterData }) {
  const values = resolveKpiValues(data);
  const cards = [
    resolveHealthCard(data, values),
    ...resolveKpiCards(values, data),
  ].slice(0, 4);

  return (
    <section aria-label="Key store indicators" className="min-w-0">
      <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        {cards.map((card) => (
          <li key={card.id} className="min-w-0">
            <Link
              to={card.to}
              aria-label={card.linkLabel}
              className={cn(
                "group flex h-full cursor-pointer flex-col justify-between gap-3 rounded-xl border border-dc-outline-variant bg-dc-surface-lowest p-4 transition-colors hover:border-dc-outline hover:bg-dc-surface-low sm:p-5",
                dc.focus,
              )}
            >
              <span className="flex items-start justify-between gap-2">
                <span className={cn(dc.label, "truncate text-dc-on-surface-variant")}>
                  {card.label}
                </span>
                {card.badge && (
                  <span className={cn(dc.chip, "shrink-0", BADGE_TONE[card.badge.tone])}>
                    {card.badge.label}
                  </span>
                )}
              </span>

              <span className="flex items-end justify-between gap-2">
                <span className="flex min-w-0 items-baseline gap-1.5">
                  <span
                    className={cn(
                      "font-display font-bold leading-none tracking-[-0.03em] text-dc-on-surface tabular-nums",
                      card.value.length > 7
                        ? "text-[1.05rem] leading-tight"
                        : "text-[1.9rem] sm:text-[2.1rem]",
                    )}
                  >
                    {card.value}
                  </span>
                  {card.suffix && (
                    <span className="font-mono text-[12px] tabular-nums text-dc-on-surface-variant">
                      {card.suffix}
                    </span>
                  )}
                </span>
                <card.Icon
                  className="mb-0.5 h-4 w-4 shrink-0 text-dc-on-surface-variant opacity-60"
                  aria-hidden="true"
                />
              </span>

              <span className="flex flex-col gap-1.5">
                <VisualMeter visual={card.visual} />
                <span className="text-[11px] leading-4 text-dc-on-surface-variant">
                  {card.context}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
