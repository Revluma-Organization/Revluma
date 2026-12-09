import { type MouseEvent, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowRight, BadgeCheck, Loader2, PanelRightOpen, ShieldAlert, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { Sheet, SheetTrigger } from "@/components/ui/sheet";
import { FindingDetailsDrawer } from "./FindingDetailsDrawer";
import { dc, palette, roleColor } from "./tokens";
import {
  categoryLabelFor,
  confidenceLabelFor,
  evidenceWindowLabelFor,
  findingEvidenceAppState,
  getSeverityMeta,
  isVerifiedFinding,
  money,
  observationText,
  relativeTime,
  verificationLabelFor,
  type Observation,
  type SeverityMeta,
} from "./findingDisplay";
import type { Finding } from "./types";

/**
 * PriorityFindingCard: the Drive reference's triage row.
 *
 * Anatomy (borderless row on the queue surface, matching the design asset):
 * - meta line: `#rank`, severity chip (container colour + dot), category,
 *   verification state, and the detected timestamp;
 * - verbatim title (h3 primary / h4 secondary) and two-line description;
 * - a quiet evidence line (key recorded metric, confidence, impact meter);
 * - trailing actions: `Inspect` opens the existing FindingDetailsDrawer and
 *   the violet `Ask Rev` handoff opens the recorded investigation route.
 *
 * Contract notes (do not break):
 * - Root stays a motion.article carrying data-severity / data-priority-primary.
 * - Rank renders zero-padded ("01"); verification states keep exact labels.
 * - Primary title is h3, secondary titles are h4.
 * - Title and description stay verbatim in the DOM.
 * - Impact meter keeps its "Impact level N of 3" accessible label; detection
 *   time keeps its "Detected …" text; the key metric keeps the exact recorded
 *   value text.
 * - Exactly one primary CTA per row is the Rev handoff; the drawer trigger
 *   keeps the tested "View full details" name and shows the design's "Inspect"
 *   as its visible label.
 * - Card body click navigates; button interactions never trigger navigation.
 */
const EASE_OUT_EXPO: [number, number, number, number] = [0.16, 1, 0.3, 1];

/** Backend CTA labels considered generic; replaced by the designed default. */
const GENERIC_NEXT_STEP_LABELS = new Set(["Investigate with Rev"]);

export interface PriorityFindingCardProps {
  finding: Finding;
  rank: number;
  isPrimary: boolean;
  onInvestigate: (route: string) => void;
}

/**
 * Accessible impact meter: three bars filled to the severity's impact level.
 * The aria-label is a tested contract ("Impact level N of 3").
 */
function ImpactMeter({ level, severity }: { level: number; severity: SeverityMeta }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 whitespace-nowrap"
      aria-label={`Impact level ${level} of 3`}
    >
      <span>Impact</span>
      <span className="inline-flex items-center gap-[3px]" aria-hidden="true">
        {[1, 2, 3].map((bar) => (
          <i
            key={bar}
            className="block h-[5px] w-[12px] rounded-full"
            style={
              bar <= level
                ? { background: `linear-gradient(90deg, ${severity.base}, ${severity.deep})` }
                : { backgroundColor: roleColor("line") }
            }
          />
        ))}
      </span>
    </span>
  );
}

/** Key recorded metric text: money renders full currency, everything verbatim. */
function recordedMetric(item: Observation): string {
  if (item.availability !== "available" || item.value === null) return "Unavailable";
  if (typeof item.value === "number" && item.unit === "money" && item.currency) {
    return money(item.value, item.currency);
  }
  return observationText(item);
}

export function PriorityFindingCard({
  finding,
  rank,
  isPrimary,
  onInvestigate,
}: PriorityFindingCardProps) {
  const reducedMotion = Boolean(useReducedMotion());
  const [pending, setPending] = useState(false);

  const severity = getSeverityMeta(finding.severity);
  const verified = isVerifiedFinding(finding);
  const evidenceState = findingEvidenceAppState(finding);
  const confidenceLabel = confidenceLabelFor(finding);
  const detectedIso = finding.detected_at || finding.last_verified_at;
  const categoryLabel = categoryLabelFor(finding);
  const stateLabel = verificationLabelFor(finding, isPrimary);
  const windowLabel = evidenceWindowLabelFor(finding);

  const primaryObservation = finding.evidence?.observations?.[0];
  const hasPrimaryImpact = Boolean(
    primaryObservation &&
      primaryObservation.value !== null &&
      primaryObservation.availability === "available",
  );
  const supportsTieBreak = isPrimary && finding.priority.tie?.statement;

  const ctaLabel = isPrimary
    ? "Ask Rev about this"
    : finding.next_step?.label && !GENERIC_NEXT_STEP_LABELS.has(finding.next_step.label)
      ? finding.next_step.label
      : "Investigate with Rev";

  const handleRowClick = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest("button, a, summary, details, input, select, textarea")) return;
    onInvestigate(finding.investigation.route);
  };

  const handleCtaClick = () => {
    setPending(true);
    onInvestigate(finding.investigation.route);
  };

  const delayIndex = Math.min(rank - 1, 5);

  return (
    <Sheet>
      <motion.article
        data-severity={finding.severity}
        data-priority-primary={isPrimary ? "true" : "false"}
        onClick={handleRowClick}
        initial={reducedMotion ? false : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{
          duration: reducedMotion ? 0 : 0.4,
          delay: reducedMotion ? 0 : delayIndex * 0.05,
          ease: EASE_OUT_EXPO,
        }}
        className="group min-w-0 cursor-pointer"
      >
        <div
          className={cn(
            "flex flex-col gap-3 border-l-[3px] px-4 py-4 transition-colors motion-reduce:transition-none sm:px-5 sm:py-5",
            isPrimary
              ? "border-l-brand bg-veil/60 hover:bg-brand-soft/60"
              : "border-l-transparent hover:bg-dc-surface-low",
          )}
        >
          <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between lg:gap-5">
            <div className="min-w-0 flex-1">
              {/* Identity row: rank, severity chip, category, verification, time */}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                <span className={cn(dc.mono, "text-dc-on-surface-variant")}>
                  {String(rank).padStart(2, "0")}
                </span>
                <span
                  className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-semibold leading-4"
                  style={{
                    backgroundColor: severity.softBg,
                    color: severity.deep,
                  }}
                >
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: severity.base }}
                  />
                  <span>{severity.longLabel}</span>
                </span>
                <span className="text-[12px] text-dc-on-surface-variant">{categoryLabel}</span>
                <span aria-hidden="true" className="text-dc-on-surface-variant/60">
                  ·
                </span>
                <span
                  className={cn(
                    "inline-flex items-center gap-1 text-[12px] font-medium",
                    verified ? "text-dc-on-success-container" : "text-dc-on-warning-container",
                  )}
                  data-evidence-state={evidenceState}
                >
                  {verified ? (
                    <BadgeCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  {stateLabel}
                </span>
                <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-[11.5px] tabular-nums text-dc-on-surface-variant">
                  Detected {relativeTime(detectedIso)}
                </span>
              </div>

              <div className="mt-2 min-w-0">
                {isPrimary ? (
                  <h3 className="text-balance text-[15.5px] font-semibold leading-[1.35] tracking-[-0.015em] text-dc-on-surface">
                    {finding.title}
                  </h3>
                ) : (
                  <h4 className="text-balance text-[14.5px] font-semibold leading-[1.35] tracking-[-0.012em] text-dc-on-surface">
                    {finding.title}
                  </h4>
                )}
                <p className="mt-1 line-clamp-2 max-w-prose text-[13px] leading-[1.55] text-dc-on-surface-variant">
                  {finding.description}
                </p>
              </div>

              {/* Quiet evidence line: recorded value, confidence, impact */}
              <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11.5px] text-dc-on-surface-variant">
                {hasPrimaryImpact && primaryObservation && (
                  <span className="inline-flex min-w-0 items-baseline gap-1.5">
                    <span
                      className={cn(dc.mono, "truncate text-[12px] font-semibold text-dc-on-surface")}
                      title={windowLabel ?? undefined}
                    >
                      {recordedMetric(primaryObservation)}
                    </span>
                    <span className="truncate">{primaryObservation.label}</span>
                    {windowLabel && (
                      <span className="hidden shrink-0 font-mono text-[10.5px] tabular-nums sm:inline">
                        {windowLabel}
                      </span>
                    )}
                  </span>
                )}
                <span className="inline-flex items-center gap-1.5">
                  <span aria-hidden="true" className="font-semibold text-dc-outline">
                    ·
                  </span>
                  <span>
                    Confidence:{" "}
                    <strong className="font-semibold text-dc-on-surface">{confidenceLabel}</strong>
                  </span>
                </span>
                <ImpactMeter level={severity.impactBars} severity={severity} />
                {finding.margin_impact &&
                  finding.margin_impact.margin_low !== null &&
                  finding.margin_impact.currency && (
                    <span
                      className="inline-flex items-center gap-1 rounded bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-emerald-800 dark:text-emerald-300"
                      title={finding.margin_impact.note}
                    >
                      True margin impact: {money(finding.margin_impact.margin_low, finding.margin_impact.currency)}
                      {finding.margin_impact.gross_margin_pct !== null
                        ? ` (${finding.margin_impact.gross_margin_pct}% margin)`
                        : ""}
                    </span>
                  )}
                {supportsTieBreak && (
                  <span
                    className="inline-flex items-center gap-1 rounded bg-brand-soft px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-brand-deeper"
                    title={finding.priority.tie!.statement}
                  >
                    <span aria-hidden="true" className="h-1 w-1 rounded-full bg-current" />
                    Tiebreak applied
                  </span>
                )}
              </div>
            </div>

            {/* Trailing actions: Inspect (drawer) + Ask Rev (handoff) */}
            <div className="flex shrink-0 items-center gap-2">
              <SheetTrigger asChild>
                <button type="button" className={dc.secondary} aria-label="View full details">
                  <PanelRightOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Inspect</span>
                </button>
              </SheetTrigger>

              <button
                type="button"
                onClick={handleCtaClick}
                disabled={pending}
                className={cn(
                  dc.primary,
                  isPrimary
                    ? ""
                    : "border-line bg-white text-ink hover:border-line-strong hover:bg-workspace",
                )}
                style={
                  isPrimary
                    ? {
                        background: palette.gradient.cta,
                        boxShadow:
                          "0 6px 18px -4px rgba(31, 6, 172, 0.5), inset 0 1px 0 rgba(255, 255, 255, 0.25)",
                      }
                    : undefined
                }
              >
                {pending ? (
                  <Loader2
                    className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : (
                  <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>{ctaLabel}</span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </motion.article>

      <FindingDetailsDrawer
        finding={finding}
        rank={rank}
        isPrimary={isPrimary}
        onInvestigate={onInvestigate}
      />
    </Sheet>
  );
}

export default PriorityFindingCard;
