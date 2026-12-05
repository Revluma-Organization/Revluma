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
 * The row's supporting caption: the finding's first available observation plus
 * its evidence window, then the confidence label.
 *
 * Two things were wrong here and are fixed:
 *
 * 1. **The separator was an orphan.** `·` sat as its own flex child with
 *    `flex-wrap`, so whenever the scope fragment wrapped it was left dangling
 *    alone on a line — which is exactly the stray dot users saw. Separators are
 *    now part of the text run they divide, so they can never be orphaned.
 * 2. **A recorded zero was printed bare.** An observation of `0` rendered as a
 *    lonely "0" with its label truncated away on narrow columns, reading as a
 *    page number. Zero is a real, meaningful value here ("0 orders"), so it is
 *    kept but always carries its unit label: "0 orders", not "0".
 *
 * The comparison value and the full UTC period stay in the drawer.
 */
function FindingSummary({ finding }: { finding: Finding }) {
  const observation = (finding.evidence?.observations ?? []).find(
    (item) => item.value !== null && item.availability === "available",
  );
  const amount =
    observation && observation.unit === "money" && observation.currency
      ? money(Number(observation.value), observation.currency)
      : observationTextValue(observation);

  const window = evidenceWindowLabelFor(finding);
  // The scenario line is built as one string so the separator cannot detach
  // when the row is narrow. A zero observation reads "0 orders" — the numeral
  // and its label stay together as one phrase, because a bare "0" stranded at
  // the end of a wrapped line looked like a stray digit.
  const zero = observation?.value === 0;
  const label = observation
    ? zero
      ? observation.label.charAt(0).toLowerCase() + observation.label.slice(1)
      : observation.label
    : "";
  // A bare "0" stranded at a line end reads as a stray digit, so the zero and
  // its noun are joined into the scope as one phrase instead of living in the
  // separate bold amount run.
  const scope = observation
    ? [zero ? `0 ${label}` : label, window].filter(Boolean).join(" · ")
    : finding.description;

  return (
    // Deliberately a plain text flow, not a flex row.
    //
    // Separators rendered as their own flex children get treated as atomic
    // items, so any wrap strands the `·` alone at the start or end of a line
    // — the stray dot in the original screenshot. Inside a single text flow a
    // separator is just a character between two words: it wraps with the words
    // and can never detach. Two lines maximum, then ellipsis; the full text is
    // on the row's title attribute and in the drawer.
    <p className="mt-1 line-clamp-2 min-w-0 text-[11.5px] leading-4 text-dc-on-surface-variant">
      {amount && !zero ? (
        <span className="font-medium tabular-nums text-dc-on-surface">{amount} </span>
      ) : null}
      <span>{scope}</span>
      <span aria-hidden="true" className="text-dc-outline-variant">
        {" · "}
      </span>
      <span>{confidenceLabelFor(finding)} confidence</span>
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
      {/* Desktop: three columns, not six.
          ────────────────────────────────────────────────────────────────
          The previous build put severity, category and detected time in
          their own fixed-width columns (104 + 132 + 92 + 196 = 524px of
          fixed track). The queue only ever occupies `lg:col-span-8` of the
          page — about two thirds of the viewport — so at a 1280px viewport
          the table was 649px wide and the Finding column was left with
          67px. Titles wrapped to eight lines and the row grew to 208px.
          The columns were keyed to the *viewport*, but the table is sized
          by its *card*, so the breakpoints were measuring the wrong thing.

          Severity, category and detected time now share a metadata line
          beneath the title inside the same cell. That drops the fixed
          track to 44px + actions, so the title always has the room it
          needs at any card width, and the row reads top-down: what, then
          how bad / where / when. */}
      <div className="hidden lg:block" data-queue-table>
        <table className="w-full table-fixed border-collapse">
          <caption className="sr-only">
            Priority queue: open verified findings, ordered by priority. Each row
            gives the finding, its severity, category, when it was detected, and
            the actions available on it.
          </caption>
          <thead>
            <tr className="border-y border-dc-surface-high bg-dc-surface-low/60 text-left">
              {[
                { label: "#", className: "w-[44px]" },
                { label: "Finding", className: "" },
                { label: "Actions", className: "w-[188px] text-right" },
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
                className="group border-b border-dc-surface-high align-top transition-colors last:border-b-0 hover:bg-dc-surface-low/50"
              >
                <td className="py-3.5 pl-4 pr-2 align-top">
                  <span className={cn(dc.mono, "text-dc-on-surface-variant")}>
                    {RANK(index)}
                  </span>
                </td>
                <td className="min-w-0 px-2 py-3.5">
                  <div className="flex min-w-0 items-start gap-x-2">
                    {/* Two lines, then ellipsis. A triage row must stay
                        scannable; the full title is in the drawer and on the
                        tooltip, so nothing is lost. */}
                    <span
                      title={finding.title}
                      className="line-clamp-2 min-w-0 text-[13.5px] font-semibold leading-5 text-dc-on-surface"
                    >
                      {finding.title}
                    </span>
                    {finding.priority.tie?.statement && (
                      <span
                        title={finding.priority.tie.statement}
                        className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded bg-dc-surface-high px-1.5 py-0.5 text-[10.5px] font-medium text-dc-on-surface-variant"
                      >
                        <span aria-hidden="true" className="h-1 w-1 rounded-full bg-dc-primary" />
                        Tiebreak applied
                      </span>
                    )}
                  </div>
                  <FindingSummary finding={finding} />
                  <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <SeverityPill severity={finding.severity} />
                    <span className="inline-flex max-w-full items-center truncate whitespace-nowrap rounded border border-dc-outline-variant px-1.5 py-0.5 text-[11px] font-medium text-dc-on-surface-variant">
                      {categoryLabelFor(finding)}
                    </span>
                    <span className={cn(dc.mono, "whitespace-nowrap text-dc-on-surface-variant")}>
                      {relativeTime(finding.detected_at)}
                    </span>
                  </div>
                </td>
                <td className="py-3.5 pl-2 pr-4">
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
              <span className={cn(dc.mono, "mt-1 shrink-0 text-dc-on-surface-variant")}>
                {RANK(index)}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-start gap-x-2">
                  <h3
                    title={finding.title}
                    className="line-clamp-2 min-w-0 text-[13.5px] font-semibold leading-5 text-dc-on-surface"
                  >
                    {finding.title}
                  </h3>
                  {finding.priority.tie?.statement && (
                    <span className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded bg-dc-surface-high px-1.5 py-0.5 text-[10.5px] font-medium text-dc-on-surface-variant">
                      Tiebreak applied
                    </span>
                  )}
                </div>
                <FindingSummary finding={finding} />
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                  <SeverityPill severity={finding.severity} />
                  <span className="inline-flex max-w-full items-center truncate whitespace-nowrap rounded border border-dc-outline-variant px-1.5 py-0.5 text-[11px] font-medium text-dc-on-surface-variant">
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
