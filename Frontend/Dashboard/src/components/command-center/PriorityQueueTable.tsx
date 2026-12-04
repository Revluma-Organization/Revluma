import { cn } from "@/lib/utils";
import { dc } from "./tokens";
import { QueueInspectSheet } from "./QueueInspectSheet";
import type { Finding } from "./types";
import {
  categoryLabelFor,
  confidenceLabelFor,
  evidenceWindowLabelFor,
  money,
  periodLabelFor,
  relativeTime,
} from "./findingDisplay";

/**
 * Priority queue — the design's dense triage table.
 *
 * Columns: #, FINDING, CATEGORY, SEVERITY, DETECTED, ACTIONS.
 *
 * Responsive contract (per the skill's "Table Handling" guidance): the table is
 * the desktop presentation only. Below `lg` each row becomes a card carrying
 * the same information, so nothing is hidden behind horizontal scrolling.
 *
 * Actions are the design's two controls: Inspect (opens the evidence drawer)
 * and Ask Rev (hands the finding to Rev Intelligence). Both are real
 * destinations — no dead buttons.
 */

const SEVERITY_PILL: Record<Finding["severity"], { shell: string; dot: string; label: string }> = {
  critical: {
    shell: "bg-dc-error-container/70 text-dc-on-error-container",
    dot: "bg-dc-error",
    label: "Critical",
  },
  high: {
    shell: "bg-dc-error-container/70 text-dc-on-error-container",
    dot: "bg-dc-error",
    label: "High",
  },
  medium: {
    shell: "bg-dc-warning-container/80 text-dc-on-warning-container",
    dot: "bg-dc-warning",
    label: "Medium",
  },
  // Low is a *finding*, not good news. Painting it in the success ramp said
  // "healthy" about an open issue and put a green pill in every table, which
  // is exactly the "colour only on problems" rule being broken in reverse.
  // Low rides the neutral surface; severity is carried by the label.
  low: {
    shell: "bg-dc-surface-high text-dc-on-surface-variant",
    dot: "bg-dc-on-surface-variant/60",
    label: "Low",
  },
};

const RANK = (index: number) => String(index + 1).padStart(2, "0");

export interface PriorityQueueTableProps {
  findings: Finding[];
  onAskRev: (finding: Finding) => void;
  /** Drawer CTA. Receives the finding so the page can route it. */
  onInvestigate: (finding: Finding) => void;
  emptyState?: React.ReactNode;
}

function SeverityPill({ severity }: { severity: Finding["severity"] }) {
  const style = SEVERITY_PILL[severity];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-0.5 text-[11.5px] font-medium",
        style.shell,
      )}
    >
      <span aria-hidden="true" className={cn("h-1.5 w-1.5 rounded-full", style.dot)} />
      {style.label}
    </span>
  );
}

function QueueActions({
  finding,
  rank,
  onAskRev,
  onInvestigate,
  className,
}: {
  finding: Finding;
  rank: number;
  onAskRev: (finding: Finding) => void;
  onInvestigate: (finding: Finding) => void;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center gap-2", className)}>
      {/* Inspect opens the shared evidence drawer (same content as the card CTA). */}
      <QueueInspectSheet
        finding={finding}
        rank={rank}
        isPrimary={rank === 1}
        onInvestigate={() => onInvestigate(finding)}
      >
        <button
          type="button"
          className={cn(dc.secondary, "min-h-8 shrink-0 cursor-pointer whitespace-nowrap px-3 text-[11.5px]")}
        >
          Inspect
        </button>
      </QueueInspectSheet>
      <button
        type="button"
        onClick={() => onAskRev(finding)}
        className={cn(
          "inline-flex min-h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md bg-dc-on-background px-3 text-[11.5px] font-semibold text-dc-surface-lowest transition-colors hover:bg-dc-on-surface/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2",
        )}
      >
        Ask Rev
      </button>
    </div>
  );
}

/**
 * The design's impact caption: the finding's first available observation plus
 * a scope line, then "Confidence: High". Both values are recorded on the
 * finding — when the observation is unavailable the amount is omitted rather
 * than shown as zero.
 *
 * The comparison value and the full UTC period stay in the drawer (the design
 * does not print them in the row), so the row stays a single scannable line.
 */
function FindingSummary({ finding }: { finding: Finding }) {
  const observation = finding.evidence.observations.find(
    (item) => item.value !== null && item.availability === "available",
  );
  const amount =
    observation && observation.unit === "money" && observation.currency
      ? money(Number(observation.value), observation.currency)
      : observationTextValue(observation);

  const window = evidenceWindowLabelFor(finding);
  // evidenceWindowLabelFor already returns e.g. "7d window".
  const scope = observation
    ? `${observation.label}${window ? ` · ${window}` : ""}`
    : finding.description;

  return (
    <p className="mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0 text-[11.5px] leading-4 text-dc-on-surface-variant">
      {amount ? <span className="font-medium tabular-nums text-dc-on-surface">{amount}</span> : null}
      <span className="hidden min-w-0 truncate sm:inline">{scope}</span>
      <span aria-hidden="true" className="text-dc-outline-variant">·</span>
      <span className="whitespace-nowrap">{confidenceLabelFor(finding)} confidence</span>
      <span className="sr-only">{` Reporting period: ${periodLabelFor(finding)}.`}</span>
    </p>
  );
}

function observationTextValue(observation: Finding["evidence"]["observations"][number] | undefined): string | null {
  if (!observation) return null;
  if (observation.value === null) return null;
  if (observation.unit === "percent" && typeof observation.value === "number") {
    return `${observation.value}%`;
  }
  return String(observation.value);
}

export function PriorityQueueTable({
  findings,
  onAskRev,
  onInvestigate,
  emptyState,
}: PriorityQueueTableProps) {
  if (findings.length === 0) {
    return <>{emptyState}</>;
  }

  return (
    <>
      {/* Desktop: the design's table. */}
      <div className="hidden lg:block" data-queue-table>
        <table className="w-full table-fixed border-collapse">
          <caption className="sr-only">
            Priority queue: open verified findings, ordered by priority.
          </caption>
          <thead>
            <tr className="border-y border-dc-surface-high bg-dc-surface-low/60 text-left">
              {[
                { label: "#", className: "w-[44px]" },
                { label: "Finding", className: "" },
                { label: "Category", className: "hidden w-[132px] xl:table-cell" },
                { label: "Severity", className: "w-[104px]" },
                { label: "Detected", className: "hidden w-[92px] xl:table-cell" },
                { label: "Actions", className: "hidden w-[196px] text-right sm:table-cell" },
              ].map((column) => (
                <th
                  key={column.label}
                  scope="col"
                  className={cn(
                    "px-4 py-2 text-[10.5px] font-semibold uppercase tracking-[0.07em] text-dc-on-surface-variant",
                    column.className,
                  )}
                >
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {findings.map((finding, index) => (
              <tr
                key={finding.id}
                data-queue-row
                data-severity={finding.severity}
                data-priority-primary={index === 0 ? "true" : "false"}
                className="border-b border-dc-surface-high align-top transition-colors last:border-b-0 hover:bg-dc-surface-low/50"
              >
                <td className="py-4 pl-4 pr-2 align-top">
                  <span className={cn(dc.mono, "text-dc-on-surface-variant")}>
                    {RANK(index)}
                  </span>
                </td>
                <td className="min-w-0 px-2 py-4">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="min-w-0 text-[13.5px] font-semibold leading-5 text-dc-on-surface">
                      {finding.title}
                    </span>
                    {finding.priority.tie?.statement && (
                      <span
                        title={finding.priority.tie.statement}
                        className="inline-flex shrink-0 items-center gap-1 rounded bg-dc-surface-high px-1.5 py-0.5 text-[10.5px] font-medium text-dc-on-surface-variant"
                      >
                        <span aria-hidden="true" className="h-1 w-1 rounded-full bg-dc-primary" />
                        Tiebreak applied
                      </span>
                    )}
                  </div>
                  <FindingSummary finding={finding} />
                </td>
                <td className="hidden px-2 py-4 xl:table-cell">
                  <span className="inline-flex max-w-full truncate whitespace-nowrap rounded border border-dc-outline-variant px-2 py-0.5 text-[11.5px] font-medium text-dc-on-surface-variant">
                    {categoryLabelFor(finding)}
                  </span>
                </td>
                <td className="px-2 py-4">
                  <SeverityPill severity={finding.severity} />
                </td>
                <td className="hidden px-2 py-4 xl:table-cell">
                  <span className={cn(dc.mono, "whitespace-nowrap text-dc-on-surface-variant")}>
                    {relativeTime(finding.detected_at)}
                  </span>
                </td>
                <td className="py-4 pl-2 pr-4">
                  <QueueActions
                    finding={finding}
                    rank={index + 1}
                    onAskRev={onAskRev}
                    onInvestigate={onInvestigate}
                    className="justify-end"
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mobile / tablet: the same row as a card, no hidden columns. */}
      <ul className="divide-y divide-dc-surface-high lg:hidden">
        {findings.map((finding, index) => (
          <li
            key={finding.id}
            data-severity={finding.severity}
            data-priority-primary={index === 0 ? "true" : "false"}
            className="px-4 py-3.5 sm:px-5"
          >
            <div className="flex items-start gap-3">
              <span className={cn(dc.mono, "mt-0.5 shrink-0 text-dc-on-surface-variant")}>
                {RANK(index)}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <h3 className="min-w-0 text-[13.5px] font-semibold leading-5 text-dc-on-surface">
                    {finding.title}
                  </h3>
                  {finding.priority.tie?.statement && (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded bg-dc-surface-high px-1.5 py-0.5 text-[10.5px] font-medium text-dc-on-surface-variant">
                      Tiebreak applied
                    </span>
                  )}
                </div>
                <FindingSummary finding={finding} />
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <SeverityPill severity={finding.severity} />
                  <span className="inline-flex max-w-full truncate whitespace-nowrap rounded border border-dc-outline-variant px-2 py-0.5 text-[11.5px] font-medium text-dc-on-surface-variant">
                    {categoryLabelFor(finding)}
                  </span>
                  <span className={cn(dc.mono, "text-dc-on-surface-variant")}>
                    {relativeTime(finding.detected_at)}
                  </span>
                </div>
                <QueueActions
                  finding={finding}
                  rank={index + 1}
                  onAskRev={onAskRev}
                  onInvestigate={onInvestigate}
                  className="mt-2.5"
                />
              </div>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

export default PriorityQueueTable;
