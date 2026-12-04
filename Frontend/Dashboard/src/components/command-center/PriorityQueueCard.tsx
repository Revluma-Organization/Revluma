import { useMemo, useState } from "react";
import { AlertTriangle, Info, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import { dc } from "./tokens";
import type { CommandCenterData, Finding } from "./types";
import { selectQueueFindings } from "./findingDisplay";
import { SeveritySummaryDeck } from "./SeveritySummaryDeck";
import type { SeverityFilterTier } from "./SeveritySummaryDeck";
import { PriorityQueueTable } from "./PriorityQueueTable";

/**
 * Priority queue surface — the design's central panel.
 *
 * One card: header (title, open count, severity filter tabs), then the dense
 * triage table. The card is the single source of truth for the queue; the
 * per-row evidence lives in the drawer that `onInspect` opens.
 *
 * Honesty states preserved from the previous build: incomplete assessment,
 * stale evidence, empty queue, and fetch error all render explicitly rather
 * than as an empty table.
 */

export interface PriorityQueueCardProps {
  data: CommandCenterData;
  onAskRev: (finding: Finding) => void;
  onInvestigate: (finding: Finding) => void;
  refreshing?: boolean;
  className?: string;
  /** Visible card title. Defaults to the design's "Priority queue". */
  title?: string;
}

const ORDER: Record<Finding["severity"], number> = { critical: 0, high: 1, medium: 2, low: 3 };

export function PriorityQueueCard({
  data,
  onAskRev,
  onInvestigate,
  refreshing = false,
  className,
  title = "Priority queue",
}: PriorityQueueCardProps) {
  const [activeTier, setActiveTier] = useState<SeverityFilterTier>("all");

  const findings = useMemo(() => selectQueueFindings(data) as Finding[], [data]);

  const counts = useMemo(() => {
    const tally = { criticalHigh: 0, medium: 0, low: 0 };
    for (const finding of findings) {
      if (finding.severity === "critical" || finding.severity === "high") tally.criticalHigh += 1;
      else if (finding.severity === "medium") tally.medium += 1;
      else tally.low += 1;
    }
    return tally;
  }, [findings]);

  const visible = useMemo(() => {
    const filtered =
      activeTier === "all"
        ? findings
        : findings.filter((finding) =>
            activeTier === "critical_high"
              ? finding.severity === "critical" || finding.severity === "high"
              : activeTier === "medium"
                ? finding.severity === "medium"
                : finding.severity === "low",
          );
    return [...filtered].sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  }, [findings, activeTier]);

  const evaluation = data.signal_evaluation ?? null;
  const incomplete = Boolean(evaluation?.incomplete);
  const stale = Boolean(data.business_state?.stale);

  const openLabel =
    findings.length === 1 ? "1 open" : `${findings.length} open`;

  const exclusions = data.priority_selection?.exclusions ?? [];

  const emptyState = (
    <div className="px-4 py-8 sm:px-5">
      <div className="mx-auto max-w-[680px]">
        <div className="flex flex-col items-center text-center">
          <div
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-dc-outline-variant bg-dc-surface-low text-dc-primary"
            aria-hidden="true"
          >
            <ShieldCheck className="h-5 w-5" />
          </div>
          <p className="mt-3 text-[15px] font-semibold text-dc-on-surface">
            {incomplete ? "Assessment incomplete" : "No verified priorities right now"}
          </p>
          <p className="mx-auto mt-1.5 max-w-[540px] text-[12.5px] leading-5 text-dc-on-surface-variant">
            {incomplete && evaluation
              ? `${evaluation.summary.evaluated_count} of ${evaluation.summary.total_signals} business signal categories were evaluated. Revluma cannot rule out issues in the categories it could not evaluate.`
              : "No findings currently meet the evidence threshold. This doesn't mean there are no business problems. Further investigation may uncover issues."}
          </p>
        </div>

        {/* What this means: the backend's recorded reason, never a reassurance. */}
        <div className="mt-5 flex items-start gap-3 rounded-lg border border-dc-outline-variant bg-dc-info-container/40 p-3.5">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-dc-on-info-container" aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-[11.5px] font-semibold text-dc-on-surface">What this means</p>
            <p className="mt-0.5 text-[12px] leading-5 text-dc-on-surface-variant">
              {data.priority_selection?.reason ||
                "Revluma has not established a sufficiently supported priority from the available evidence."}
            </p>
          </div>
        </div>

        {/* Findings the backend excluded stay visible, and stay non-headings. */}
        {exclusions.length > 0 && (
          <div className="mt-3 rounded-lg border border-dc-outline-variant bg-dc-surface-low/60 p-3.5">
            <p className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-dc-on-surface-variant">
              Excluded from current priorities
            </p>
            <ul className="mt-2 space-y-1.5">
              {exclusions.map((item) => (
                <li
                  key={item.finding_id}
                  className="flex flex-wrap items-baseline justify-between gap-2 text-[12px]"
                >
                  <span className="font-medium text-dc-on-surface">{item.title}</span>
                  <span className="text-[11px] text-dc-on-surface-variant">
                    not current: {item.reason.replaceAll("_", " ")}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <section
      id="priority-finding"
      aria-labelledby="priority-findings-heading"
      className={cn(dc.surface, "min-w-0 overflow-hidden", className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <h2
            id="priority-findings-heading"
            className="font-display text-[16px] font-bold leading-6 tracking-[-0.02em] text-dc-on-surface"
          >
            {title}
          </h2>
          <span
            data-open-count
            className={cn(dc.mono, "rounded bg-dc-surface-low px-2 py-0.5 text-dc-on-surface-variant")}
          >
            {openLabel}
          </span>
          {refreshing && (
            <span className="text-[11px] font-medium text-dc-on-surface-variant">Updating…</span>
          )}
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <SeveritySummaryDeck
            counts={counts}
            totalCount={findings.length}
            activeTier={activeTier}
            onToggleTier={(tier) =>
              setActiveTier((current) => (current === tier ? "all" : tier))
            }
          />
        </div>
      </div>

      {stale && (
        <div
          role="status"
          className="flex items-start gap-2.5 border-y border-dc-warning-container bg-dc-warning-container/60 px-4 py-2 text-[11.5px] leading-5 text-dc-on-warning-container sm:px-5"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            Underlying store data is stale. Findings reflect the last synchronized state rather
            than live current performance.
          </span>
        </div>
      )}

      {visible.length > 0 ? (
        <>
          <PriorityQueueTable
            findings={visible}
            onAskRev={onAskRev}
            onInvestigate={onInvestigate}
          />
          {visible.length > 1 && (
            <p className="sr-only">Other eligible findings are listed below the top priority.</p>
          )}
        </>
      ) : (
        <>
          {findings.length > 0 ? (
            <div className="px-5 py-10 text-center">
              <p className="text-[13.5px] font-medium text-dc-on-surface">
                No findings in this severity category.
              </p>
              <button
                type="button"
                onClick={() => setActiveTier("all")}
                className={cn("mt-3", dc.secondary)}
              >
                Show all priorities
              </button>
            </div>
          ) : (
            emptyState
          )}
        </>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-dc-surface-high bg-dc-surface-low/40 px-4 py-2 sm:px-5">
        <span className={cn(dc.mono, "text-dc-on-surface-variant")}>
          {evaluation
            ? `${evaluation.summary.evaluated_count}/${evaluation.summary.total_signals} signals evaluated · ${evaluation.period_days}d window`
            : "Signal evaluation unavailable"}
        </span>
      </div>
    </section>
  );
}

export default PriorityQueueCard;
