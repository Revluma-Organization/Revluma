import { useId, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowRight, Info } from "lucide-react";
import { cn } from "@/lib/utils";
import { ConfidenceGauge } from "./ConfidenceGauge";
import type { OperationalBriefModel } from "@/lib/operationalBriefModel";
import { formatMoney } from "@/lib/briefPresentation";
import {
  BriefSurface,
  Chip,
  Kicker,
  QuietSurface,
  Reveal,
  SectionHeading,
  TONE_TEXT,
} from "./BriefDocumentPrimitives";

/**
 * The Operational Brief, as a document.
 *
 * Reading order is deliberate and is the whole point of this screen:
 *
 *   A. Executive summary   — the story, in three sentences and three cards
 *   B. Performance         — the numbers that story is made of
 *   C. Developments        — what changed, chronologically
 *   D/E. Priorities and findings — the asymmetric split: what to do, and the
 *                                  evidence behind each claim
 *   F. History             — the continuity log
 *
 * Everything is rendered from `resolveOperationalBrief`. Nothing here reads the
 * raw payload, and nothing here invents a value: a missing section is absent
 * from the page rather than present and empty.
 */
export function OperationalBriefDocument({
  model,
  className,
  onShare,
  onOpenRoute,
}: {
  model: OperationalBriefModel;
  className?: string;
  onShare?: () => void;
  onOpenRoute?: (route: string) => void;
}) {
  const { window, assessment, signals, metrics } = model;
  const openRoute = (route: string | null) => {
    if (!route) return;
    if (onOpenRoute) onOpenRoute(route);
  };

  return (
    <div className={cn("flex min-w-0 flex-col gap-10 sm:gap-12", className)}>
      {/* ── Masthead ────────────────────────────────────────────────────────
          Title, the verification percentage and the window this brief covers.
          The window is stated next to the title because every number below it
          is only true for that window, and a reader who scrolls has to be able
          to see it without scrolling back. */}
      <header className="flex min-w-0 flex-wrap items-end justify-between gap-x-6 gap-y-4 border-b border-dc-outline-variant pb-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h1 className="font-display text-[26px] font-semibold leading-8 tracking-[-0.03em] text-dc-on-surface sm:text-[32px] sm:leading-10">
              Operational Brief
            </h1>
            {window.verifiedChip ? (
              <Chip tone={window.verifiedChip.tone} className="mt-1 px-3 py-1 text-[11.5px]">
                {window.verifiedChip.label}
              </Chip>
            ) : null}
          </div>
          {window.currentLabel ? (
            <p className="mt-1.5 max-w-[70ch] text-[12.5px] leading-5 text-dc-on-surface-variant">
              <span className="font-medium text-dc-on-surface">Window: </span>
              {window.currentLabel}
              {window.comparisonLabel ? (
                <span className="text-dc-on-surface-variant"> compared against {window.comparisonLabel}</span>
              ) : null}
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {onShare ? (
            <button
              type="button"
              onClick={onShare}
              className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border border-dc-outline-variant bg-dc-surface-lowest px-4 text-[12.5px] font-semibold text-dc-on-surface transition-colors hover:bg-dc-surface-low focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2"
            >
              Share brief
            </button>
          ) : null}
          {assessment.primaryAction ? (
            <button
              type="button"
              onClick={() => openRoute(assessment.primaryAction!.href)}
              className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full bg-dc-primary px-4 text-[12.5px] font-semibold text-dc-on-primary transition-colors hover:bg-dc-primary-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2"
            >
              {assessment.primaryAction.label === "Review priority"
                ? "Review top priority"
                : assessment.primaryAction.label}
            </button>
          ) : null}
        </div>
      </header>

      {/* ── A. Executive summary ──────────────────────────────────────────── */}
      <Reveal as="section" aria-labelledby="brief-exec-heading" className="min-w-0">
        <BriefSurface className="bg-dc-surface-low p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="flex items-center gap-2">
              <span aria-hidden="true" className="h-2 w-2 rounded-full bg-dc-primary" />
              <h2
                id="brief-exec-heading"
                className="text-[11px] font-semibold uppercase tracking-[0.09em] text-dc-on-surface-variant"
              >
                A. Executive briefing
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Chip tone={assessment.tone === "attention" ? "negative" : assessment.tone}>
                {assessment.label}
              </Chip>
              {/*
                The evidence-quality chip is always present. Hiding it when the
                news is good would teach a merchant that its absence means
                "verified", which is exactly the inference a stale brief must
                not invite.
              */}
              <Chip
                tone={assessment.dataQuality.tone}
                className="border border-dc-outline-variant bg-dc-surface-lowest"
              >
                {assessment.dataQuality.label}
              </Chip>
            </div>
          </div>

          <div className="mt-4 flex flex-col gap-3">
            <p className="max-w-[68ch] text-balance font-display text-[22px] font-semibold leading-[1.35] tracking-[-0.02em] text-dc-on-surface sm:text-[26px] sm:leading-[1.32]">
              {assessment.headline}
            </p>
            <p className="max-w-[74ch] text-pretty text-[14px] leading-[1.65] text-dc-on-surface-variant sm:text-[15px]">
              {assessment.summary}
            </p>
            {assessment.isStale ? (
              <p role="status" className="max-w-[74ch] text-[12.5px] leading-5 font-medium text-dc-on-warning-container">
                These figures describe the last successful synchronization, not current trading.
              </p>
            ) : null}
          </div>

          {signals.length > 0 ? <SignalRow signals={signals} /> : null}
        </BriefSurface>
      </Reveal>

      {/* ── B. Performance overview ───────────────────────────────────────── */}
      {metrics.length > 0 ? (
        <Reveal as="section" delay={0.04} aria-labelledby="brief-perf-heading" className="min-w-0">
          <SectionHeading
            id="brief-perf-heading"
            title="B. Performance overview"
            description="Verified commercial indicators with explicit scope and data limits."
            aside={
              model.sessionsNote ? (
                <span className="font-mono text-[11.5px] tabular-nums text-dc-on-surface-variant">
                  {model.sessionsNote}
                </span>
              ) : null
            }
          />
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {metrics.map((metric, index) => (
              <MetricCard key={metric.id} metric={metric} index={index} />
            ))}
          </div>
        </Reveal>
      ) : null}

      {/* ── The single transparency strip ─────────────────────────────────── */}
      {model.limitation ? (
        <div className="flex min-w-0 items-start gap-2.5 rounded-lg border border-dc-outline-variant bg-dc-surface-low px-4 py-3">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-dc-primary" aria-hidden="true" />
          <p className="min-w-0 text-[12.5px] leading-5 text-dc-on-surface-variant">
            <span className="font-semibold text-dc-on-surface">Data limitation: </span>
            {model.limitation}
          </p>
        </div>
      ) : null}

      {/* ── C + E. Priorities and developments ──────────────────────────────
          The asymmetric split. Priorities take the wider column because that is
          where the work is; developments take the narrower one because they are
          read, not acted on. On mobile the priorities come first for the same
          reason. */}
      <div className="grid min-w-0 grid-cols-1 gap-10 lg:grid-cols-12 lg:gap-8">
        <Reveal
          as="section"
          delay={0.05}
          aria-labelledby="brief-priorities-heading"
          className="min-w-0 lg:col-span-7"
        >
          <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
            <h2
              id="brief-priorities-heading"
              className="font-display text-[20px] font-semibold leading-7 tracking-[-0.02em] text-dc-on-surface sm:text-[22px]"
            >
              E. Recommended priorities
            </h2>
            <span className="text-[11.5px] font-medium text-dc-on-surface-variant">
              Ranked by impact &amp; confidence
            </span>
          </div>

          {model.priorities.length > 0 ? (
            <div className="mt-4 flex flex-col gap-3">
              {model.priorities.map((priority, index) => (
                <PriorityCard
                  key={`${priority.rank}-${priority.title}`}
                  priority={priority}
                  index={index}
                  onOpen={() => openRoute(priority.route)}
                />
              ))}
            </div>
          ) : model.prioritiesEmpty ? (
            <div className="mt-4 rounded-xl border border-dashed border-dc-outline-variant bg-dc-surface-lowest px-4 py-5">
              <p className="text-[13.5px] font-semibold text-dc-on-surface">
                {model.prioritiesEmpty.headline}
              </p>
              <p className="mt-1 max-w-[62ch] text-[12.5px] leading-5 text-dc-on-surface-variant">
                {model.prioritiesEmpty.explanation}
              </p>
            </div>
          ) : null}
        </Reveal>

        <Reveal
          as="section"
          delay={0.1}
          aria-labelledby="brief-developments-heading"
          className="min-w-0 lg:col-span-5"
        >
          <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
            <h2
              id="brief-developments-heading"
              className="font-display text-[20px] font-semibold leading-7 tracking-[-0.02em] text-dc-on-surface sm:text-[22px]"
            >
              C. Critical developments
            </h2>
            <span className="text-[11.5px] font-medium text-dc-on-surface-variant">Chronological</span>
          </div>

          {model.developments.length > 0 ? (
            <BriefSurface className="mt-4 divide-y divide-dc-outline-variant/70">
              {model.developments.map((dev, index) => (
                <DevelopmentRow
                  key={dev.id}
                  dev={dev}
                  index={index}
                  onOpen={() => openRoute(dev.route)}
                />
              ))}
            </BriefSurface>
          ) : model.developmentsEmpty ? (
            <div className="mt-4 rounded-xl border border-dashed border-dc-outline-variant bg-dc-surface-lowest px-4 py-5">
              <p className="text-[13.5px] font-semibold text-dc-on-surface">
                {model.developmentsEmpty.headline}
              </p>
              <p className="mt-1 text-[12.5px] leading-5 text-dc-on-surface-variant">
                {model.developmentsEmpty.explanation}
              </p>
            </div>
          ) : null}
        </Reveal>
      </div>

      {/* ── D. Intelligence findings ──────────────────────────────────────── */}
      {model.findings.length > 0 ? (
        <Reveal as="section" aria-labelledby="brief-findings-heading" className="min-w-0">
          <FindingsSection findings={model.findings} onOpenRoute={openRoute} />
        </Reveal>
      ) : null}

      {/* ── F. Monitoring & history ───────────────────────────────────────── */}
      {model.history.length > 0 ? (
        <Reveal as="section" delay={0.04} aria-labelledby="brief-history-heading" className="min-w-0">
          <SectionHeading
            id="brief-history-heading"
            title="F. Monitoring &amp; history"
            description="Continuity log of recorded detections and their current trajectory."
          />
          <BriefSurface className="mt-4 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-dc-outline-variant bg-dc-surface-low">
                    {["Detected issue / signal", "First seen", "Trajectory", "Recorded detail"].map((label, i) => (
                      <th
                        key={label}
                        scope="col"
                        className={cn(
                          "px-4 py-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-dc-on-surface-variant",
                          i === 1 && "hidden sm:table-cell",
                        )}
                      >
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-dc-outline-variant/70">
                  {model.history.map((row) => (
                    <tr key={row.id} className="transition-colors hover:bg-dc-surface-low">
                      <td className="px-4 py-3.5">
                        <span className="text-[13px] font-medium text-dc-on-surface">{row.title}</span>
                      </td>
                      <td className="hidden px-4 py-3.5 sm:table-cell">
                        <span className="font-mono text-[11.5px] tabular-nums text-dc-on-surface-variant">
                          {row.firstSeen ?? "—"}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <Chip tone={row.trajectory.tone}>{row.trajectory.label}</Chip>
                      </td>
                      <td className="px-4 py-3.5">
                        <span className="text-[12.5px] text-dc-on-surface-variant">{row.outcome}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </BriefSurface>
        </Reveal>
      ) : null}

      {/* ── Footnotes ───────────────────────────────────────────────────────
          The disclosures that must not be lost. They are plain sentences under
          the document, not a card, because they are qualifications of the whole
          brief rather than a section of it. */}
      {model.footerNotes.length > 0 ? (
        <footer className="flex min-w-0 flex-col gap-1.5 border-t border-dc-outline-variant pt-4">
          {model.footerNotes.map((note, index) => (
            <p key={index} className="max-w-[80ch] text-[11.5px] leading-[1.7] text-dc-on-surface-variant">
              {note}
            </p>
          ))}
        </footer>
      ) : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Cards
// ─────────────────────────────────────────────────────────────────────────────

type Signal = OperationalBriefModel["signals"][number];

/**
 * The signals under the executive summary.
 *
 * The brief can carry up to three (friction, opportunity, priority) and as few
 * as one, so the layout cannot be a fixed three-column grid: a missing signal
 * left a dead column, and equal-height rows stretched a two-line card to the
 * height of a six-line one, stranding its text at the top of a large empty box.
 *
 * Instead the split is proportional to how many signals actually arrived, and
 * the priority — the only one you can act on — is given the wide column and the
 * only raised surface. The others are set as type on the page, because they are
 * context, not actions.
 */
function SignalRow({ signals }: { signals: Signal[] }) {
  const priority = signals.find((s) => s.isPriority) ?? null;
  const context = signals.filter((s) => !s.isPriority);

  // With no priority there is nothing to elevate, so the context signals share
  // the full width evenly rather than leaving a gap where a hero should be.
  if (!priority) {
    return (
      <div className={cn("mt-5 grid gap-4", context.length > 1 && "sm:grid-cols-2")}>
        {context.map((signal, index) => (
          <ContextSignal key={signal.id} signal={signal} index={index} />
        ))}
      </div>
    );
  }

  return (
    <div className="mt-5 grid gap-x-6 gap-y-5 lg:grid-cols-12 lg:items-start">
      {context.length > 0 ? (
        <div className="flex min-w-0 flex-col lg:col-span-4">
          {context.map((signal, index) => (
            <ContextSignal
              key={signal.id}
              signal={signal}
              index={index}
              divided={index > 0}
            />
          ))}
        </div>
      ) : null}

      <div className={cn("min-w-0", context.length > 0 ? "lg:col-span-8" : "lg:col-span-12")}>
        <PrioritySignal signal={priority} />
      </div>
    </div>
  );
}

/** A context signal: rule-marked type, deliberately without a card. */
function ContextSignal({ signal, index, divided }: { signal: Signal; index: number; divided?: boolean }) {
  const reduced = Boolean(useReducedMotion());
  return (
    <motion.div
      initial={reduced ? false : { opacity: 0, y: 6 }}
      animate={reduced ? {} : { opacity: 1, y: 0 }}
      transition={{ duration: 0.34, delay: 0.06 * index + 0.08, ease: [0.2, 0, 0, 1] }}
      className={cn(
        "flex min-w-0 flex-col gap-1.5 border-l-2 pl-3.5",
        signal.tone === "negative" ? "border-dc-error" : "border-dc-success",
        divided && "mt-4",
      )}
    >
      <Kicker tone={signal.tone}>{signal.kicker}</Kicker>
      <span className="text-[14px] font-semibold leading-[1.4] text-dc-on-surface">{signal.title}</span>
      <span className="text-[12.5px] leading-[1.6] text-dc-on-surface-variant">{signal.detail}</span>
    </motion.div>
  );
}

/**
 * The recommended priority: the one raised surface, and the only signal with a
 * confidence reading.
 *
 * Layout is a two-track split at wide sizes so the action text and the gauge
 * sit side by side; the gauge drops under the text rather than shrinking when
 * space runs out, because a squeezed ring is unreadable at exactly the moment
 * it matters.
 */
function PrioritySignal({ signal }: { signal: Signal }) {
  const reduced = Boolean(useReducedMotion());
  return (
    <motion.div
      initial={reduced ? false : { opacity: 0, y: 8 }}
      animate={reduced ? {} : { opacity: 1, y: 0 }}
      transition={{ duration: 0.38, delay: 0.12, ease: [0.2, 0, 0, 1] }}
      className="flex min-w-0 flex-col gap-4 rounded-xl border border-dc-primary/35 bg-dc-surface-lowest p-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)] sm:flex-row sm:items-center sm:gap-5 sm:p-5"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Kicker tone={signal.tone}>{signal.kicker}</Kicker>
          <span className="font-mono text-[10px] font-semibold tabular-nums text-dc-primary/80">01</span>
        </div>
        <span className="text-[14.5px] font-semibold leading-[1.5] text-dc-on-surface">{signal.title}</span>
        <span className="mt-0.5 border-t border-dc-outline-variant/70 pt-2.5 text-[12.5px] leading-[1.6] text-dc-on-surface-variant">
          {signal.detail}
        </span>
      </div>
      {signal.confidence ? (
        <ConfidenceGauge
          score={signal.confidence.score}
          band={signal.confidence.band}
          className="self-start sm:self-center"
        />
      ) : null}
    </motion.div>
  );
}

function MetricCard({ metric, index }: { metric: OperationalBriefModel["metrics"][number]; index: number }) {
  const reduced = Boolean(useReducedMotion());
  return (
    <motion.article
      initial={reduced ? false : { opacity: 0, y: 8 }}
      animate={reduced ? {} : { opacity: 1, y: 0 }}
      transition={{ duration: 0.3, delay: 0.04 * index, ease: [0.2, 0, 0, 1] }}
      title={metric.definition ?? undefined}
      className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-dc-outline-variant bg-dc-surface-lowest p-4 sm:p-5"
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="truncate text-[11.5px] font-semibold text-dc-on-surface-variant">
          {metric.label}
        </span>
        {metric.change ? <Chip tone={metric.change.tone} mono>{metric.change.label}</Chip> : null}
      </div>
      <p className="font-display text-[28px] font-semibold leading-9 tracking-[-0.03em] tabular-nums text-dc-on-surface sm:text-[32px] sm:leading-10">
        {metric.value}
      </p>
      {metric.note ? (
        <p className="text-[11.5px] leading-4 text-dc-on-surface-variant">{metric.note}</p>
      ) : null}
    </motion.article>
  );
}

function PriorityCard({
  priority,
  index,
  onOpen,
}: {
  priority: OperationalBriefModel["priorities"][number];
  index: number;
  onOpen: () => void;
}) {
  const reduced = Boolean(useReducedMotion());
  return (
    <motion.article
      initial={reduced ? false : { opacity: 0, y: 10 }}
      animate={reduced ? {} : { opacity: 1, y: 0 }}
      transition={{ duration: 0.32, delay: 0.05 * index, ease: [0.2, 0, 0, 1] }}
      className="group flex min-w-0 flex-col gap-3 rounded-xl border border-dc-outline-variant bg-dc-surface-lowest p-4 transition-colors hover:border-dc-outline sm:p-5"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 items-start gap-2.5">
          <span
            aria-hidden="true"
            className={cn(
              "mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-semibold tabular-nums",
              index === 0
                ? "bg-dc-primary text-dc-on-primary"
                : index === 1
                  ? "bg-dc-inverse-surface text-dc-inverse-on-surface"
                  : "bg-dc-surface-container text-dc-on-surface",
            )}
          >
            {priority.rank}
          </span>
          <h3 className="min-w-0 text-[14.5px] font-semibold leading-6 text-dc-on-surface">
            {priority.title}
          </h3>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Chip tone={priority.severity.tone === "negative" ? "negative" : "neutral"}>
            {priority.severity.label}
          </Chip>
          <Chip tone="progress" mono>
            {priority.confidence.label}
          </Chip>
        </div>
      </div>

      {priority.whyItMatters ? (
        <p className="text-[12.5px] leading-[1.6] text-dc-on-surface-variant">
          <span className="font-semibold text-dc-on-surface">Why it matters: </span>
          {priority.whyItMatters}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-dc-outline-variant/70 pt-2.5">
        <span className="min-w-0 text-[12px] leading-5 text-dc-on-surface">
          {priority.nextStep ? (
            <>
              <span className="text-dc-on-surface-variant">Next: </span>
              {priority.nextStep}
            </>
          ) : (
            <span className="text-dc-on-surface-variant">No next step is recorded for this finding.</span>
          )}
        </span>
        <button
          type="button"
          onClick={onOpen}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded text-[12px] font-semibold text-dc-primary transition-colors hover:text-dc-primary-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2"
        >
          {priority.findingCode ? `Inspect ${priority.findingCode}` : "Investigate"}
          <ArrowRight className="h-3.5 w-3.5 transition-transform duration-200 group-hover:translate-x-0.5 motion-reduce:transform-none" aria-hidden="true" />
        </button>
      </div>
    </motion.article>
  );
}

function DevelopmentRow({
  dev,
  index,
  onOpen,
}: {
  dev: OperationalBriefModel["developments"][number];
  index: number;
  onOpen: () => void;
}) {
  const reduced = Boolean(useReducedMotion());
  const Wrapper = dev.route ? motion.button : motion.div;
  return (
    <Wrapper
      {...(dev.route
        ? { type: "button" as const, onClick: onOpen }
        : {})}
      initial={reduced ? false : { opacity: 0, x: 6 }}
      animate={reduced ? {} : { opacity: 1, x: 0 }}
      transition={{ duration: 0.3, delay: 0.04 * index, ease: [0.2, 0, 0, 1] }}
      className={cn(
        "flex w-full min-w-0 flex-col gap-1 px-4 py-3.5 text-left",
        dev.route && "cursor-pointer transition-colors hover:bg-dc-surface-low focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-dc-primary",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span
          className="font-mono text-[11px] tabular-nums text-dc-on-surface-variant"
          title={dev.exactTime ?? undefined}
        >
          {dev.when}
        </span>
        <Chip tone={dev.lifecycle.tone}>{dev.lifecycle.label}</Chip>
      </div>
      <span className="text-[13px] font-semibold leading-5 text-dc-on-surface">{dev.title}</span>
      <span className="text-[12px] leading-[1.55] text-dc-on-surface-variant">{dev.detail}</span>
    </Wrapper>
  );
}

/**
 * D. Intelligence findings — tabs over the evidence.
 *
 * The tab set is built from findings that actually carry verified observations,
 * so a tab can never open onto an empty panel. Each panel separates what was
 * measured from what is only suspected, which is the reason this layer exists.
 */
function FindingsSection({
  findings,
  onOpenRoute,
}: {
  findings: OperationalBriefModel["findings"];
  onOpenRoute: (route: string | null) => void;
}) {
  const [active, setActive] = useState(findings[0]?.key ?? "");
  const reduced = Boolean(useReducedMotion());
  const baseId = useId();
  const panel = findings.find((f) => f.key === active) ?? findings[0];

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <SectionHeading
          title="D. Intelligence findings"
          description="Verified evidence, kept separate from unconfirmed hypotheses and open unknowns."
        />
        <div role="tablist" aria-label="Select finding" className="flex flex-wrap items-center gap-1.5">
          {findings.map((finding) => {
            const selected = finding.key === panel?.key;
            return (
              <button
                key={finding.key}
                type="button"
                role="tab"
                id={`${baseId}-tab-${finding.code}`}
                aria-selected={selected}
                aria-controls={`${baseId}-panel-${finding.code}`}
                onClick={() => setActive(finding.key)}
                className={cn(
                  "inline-flex min-h-8 cursor-pointer items-center rounded-full px-3 text-[11.5px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2",
                  selected
                    ? "bg-dc-inverse-surface text-dc-inverse-on-surface"
                    : "border border-dc-outline-variant bg-dc-surface-lowest text-dc-on-surface-variant hover:text-dc-on-surface",
                )}
              >
                {finding.tabLabel}
              </button>
            );
          })}
        </div>
      </div>

      {panel ? (
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={panel.key}
            role="tabpanel"
            id={`${baseId}-panel-${panel.code}`}
            aria-labelledby={`${baseId}-tab-${panel.code}`}
            initial={reduced ? false : { opacity: 0, y: 6 }}
            animate={reduced ? {} : { opacity: 1, y: 0 }}
            exit={reduced ? {} : { opacity: 0, y: -4 }}
            transition={{ duration: 0.22, ease: [0.2, 0, 0, 1] }}
            className="mt-4"
          >
            <BriefSurface className="p-4 sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-dc-outline-variant pb-3.5">
                <div className="min-w-0">
                  <span className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-dc-primary">
                    Finding {panel.code} · {panel.categoryLabel}
                  </span>
                  <h3 className="mt-1 text-[15px] font-semibold leading-6 text-dc-on-surface">
                    {panel.title}
                  </h3>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <Chip tone={panel.confidence.tone}>{panel.confidence.label}</Chip>
                  {panel.quantum ? <Chip tone="neutral" mono>{panel.quantum}</Chip> : null}
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="min-w-0">
                  <Kicker>Verified evidence</Kicker>
                  <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-4 text-[12.5px] leading-[1.6] text-dc-on-surface-variant">
                    {panel.verifiedEvidence.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>

                {panel.possibleFactors.length > 0 ? (
                  <div className="min-w-0">
                    <Kicker>Possible factors (unconfirmed)</Kicker>
                    <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-4 text-[12.5px] leading-[1.6] text-dc-on-surface-variant">
                      {panel.possibleFactors.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {panel.unknowns.length > 0 ? (
                  <QuietSurface>
                    <Kicker>What remains unknown</Kicker>
                    <p className="mt-1.5 text-[12.5px] leading-[1.6] text-dc-on-surface-variant">
                      {panel.unknowns.join(" ")}
                    </p>
                  </QuietSurface>
                ) : null}

                {panel.steps.length > 0 ? (
                  <div className="min-w-0 rounded-lg bg-dc-secondary-container p-4">
                    <span className={cn("block text-[10.5px] font-semibold uppercase leading-4 tracking-[0.08em]", TONE_TEXT.progress)}>
                      Recommended investigation
                    </span>
                    <ol className="mt-1.5 flex flex-col gap-1 pl-4 text-[12.5px] leading-[1.6] text-dc-on-secondary-container" style={{ listStyle: "decimal" }}>
                      {panel.steps.map((step, i) => (
                        <li key={i}>{step}</li>
                      ))}
                    </ol>
                  </div>
                ) : null}
              </div>

              {panel.route ? (
                <div className="mt-4 flex justify-end border-t border-dc-outline-variant pt-3">
                  <button
                    type="button"
                    onClick={() => onOpenRoute(panel.route)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded text-[12px] font-semibold text-dc-primary transition-colors hover:text-dc-primary-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2"
                  >
                    Open full investigation
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              ) : null}
            </BriefSurface>
          </motion.div>
        </AnimatePresence>
      ) : null}
    </>
  );
}

// Re-exported so the page can keep formatting in one place.
export { formatMoney };
