import { ArrowRight } from "lucide-react";
import type { PerformanceObservation } from "@/lib/storePerformance";
import { cn } from "@/lib/utils";
import { cc } from "../tokens";

/**
 * What Revluma has established about performance.
 *
 * These are **verified findings**, not a second opinion. The section does not
 * run its own anomaly detection: findings arrive already deduplicated by
 * canonical identity, confidence-filtered, and coverage-gated by the
 * intelligence pipeline. Re-deriving "insights" from the metrics here would
 * create a parallel judgment engine that could contradict the rest of the
 * product — and would be exactly the sort of invented intelligence the brief
 * forbids.
 *
 * Each row states what changed, how sure the backend is, and why it matters
 * (only when a rationale was authored). Findings the pipeline could not
 * establish never reach this component; the empty state says so plainly
 * instead of manufacturing urgency.
 */

const SEVERITY_TONE = {
  critical: "negative",
  high: "negative",
  medium: "attention",
  low: "neutral",
} as const;

const TONE_RULE = {
  negative: "bg-danger-strong",
  attention: "bg-warning-strong",
  positive: "bg-success-bright",
  neutral: "bg-ink-faint",
} as const;

const TONE_LABEL = {
  negative: "text-danger",
  attention: "text-warning",
  positive: "text-success",
  neutral: "text-dc-on-surface-variant",
} as const;

export function PerformanceObservations({
  observations,
  onOpen,
}: {
  observations: PerformanceObservation[];
  onOpen: (route: string) => void;
}) {
  if (observations.length === 0) {
    return (
      <p className="text-[12px] leading-[1.55] text-dc-on-surface-variant">
        No verified performance issue has been established for this store. This is not proof that
        nothing is wrong — only that nothing has been verified from the evidence available.
      </p>
    );
  }

  return (
    <ul className="min-w-0 divide-y divide-dc-surface-high">
      {observations.map((observation) => (
        <li key={observation.id} className="relative min-w-0 py-2.5 first:pt-0 last:pb-0">
          <span
            aria-hidden="true"
            className={cn(
              "absolute inset-y-2.5 left-0 w-[3px] rounded-full",
              TONE_RULE[SEVERITY_TONE[observation.severity ?? "low"] ?? "neutral"],
            )}
          />
          <div className="min-w-0 pl-3">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="text-[12.5px] font-semibold leading-snug text-dc-on-surface">
                {observation.title}
              </span>
              {observation.confidence && (
                <span
                  className={cn(
                    "text-[11px] font-medium uppercase tracking-[0.03em]",
                    TONE_LABEL[SEVERITY_TONE[observation.severity ?? "low"] ?? "neutral"],
                  )}
                >
                  {observation.confidence}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[11.5px] leading-[1.55] text-dc-on-surface-variant">
              {observation.detail}
            </p>
            {observation.whyItMatters && (
              <p className="mt-1 text-[11.5px] leading-[1.55] text-dc-on-surface-variant">
                <span className="font-semibold text-dc-on-surface">Why it matters: </span>
                {observation.whyItMatters}
              </p>
            )}
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
              {observation.route && (
                <button
                  type="button"
                  onClick={() => onOpen(observation.route!)}
                  className={cn(
                    "inline-flex min-h-7 cursor-pointer items-center gap-1 rounded-md text-[11.5px] font-semibold text-brand transition-colors hover:text-brand-strong",
                    cc.focus,
                  )}
                >
                  Investigate with Rev
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </button>
              )}
              {observation.when && (
                <span className="text-[11px] text-dc-on-surface-variant/80">
                  {observation.when}
                </span>
              )}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
