import { motion, useReducedMotion } from "framer-motion";
import { Check, AlertTriangle, CircleDashed, HelpCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ReadinessCheck, ReadinessModel, ReadinessState } from "@/lib/storeReadiness";

/**
 * The readiness hero.
 *
 * Dark obsidian panel, as the design specified — it is the one inverted surface
 * on the page, which is what makes the foundation matrix read as the page's
 * headline rather than another card in a stack.
 *
 * The ring shows the score over *assessable* checks. When nothing could be
 * graded there is no ring: an empty track reading "—" would imply a measurement
 * that does not exist.
 */

const RADIUS = 45;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/**
 * What each readiness state means, in the product's words.
 *
 * The matrix communicates state with a pill and a dot, which is colour plus a
 * word — but "Incomplete" and "Unknown" are easy to read as the same thing, and
 * they are not: one is a coverage gap, the other is a check that could not run
 * at all. The key states the difference once instead of leaving it to be
 * inferred from six rows.
 */
const LEGEND = [
  { state: "ready", label: "Ready", dot: "bg-[#34D399]", meaning: "Readable and certified complete." },
  { state: "attention", label: "Attention", dot: "bg-[#FBBF24]", meaning: "Complete, but carries a critical or high finding." },
  { state: "incomplete", label: "Incomplete", dot: "bg-white/40", meaning: "Readable, but coverage is not certified." },
  { state: "unknown", label: "Unknown", dot: "bg-white/20", meaning: "The check could not run — absence of data, not a clean bill." },
] as const;

const STATE_STYLE: Record<ReadinessState, { label: string; chip: string; icon: typeof Check }> = {
  ready: {
    label: "Ready",
    chip: "bg-[#ECFDF5] text-[#047857]",
    icon: Check,
  },
  attention: {
    label: "Attention",
    chip: "bg-[#FFDAD6] text-[#93000A]",
    icon: AlertTriangle,
  },
  incomplete: {
    label: "Incomplete",
    chip: "bg-[#EFF4FF] text-[#002682]",
    icon: CircleDashed,
  },
  unknown: {
    label: "Unknown",
    chip: "bg-white/10 text-white/70",
    icon: HelpCircle,
  },
};

type Filter = "all" | "ready" | "attention";

export function ReadinessHero({
  model,
  filter,
  onFilter,
  className,
}: {
  model: ReadinessModel;
  filter: Filter;
  onFilter: (next: Filter) => void;
  className?: string;
}) {
  const reduced = Boolean(useReducedMotion());
  const visible = model.checks.filter((check) => {
    if (filter === "all") return true;
    if (filter === "ready") return check.state === "ready";
    // "Gaps" means anything that is not ready — including unknown, because the
    // merchant's question is "what do I not know yet", not "what is broken".
    return check.state !== "ready";
  });

  // The ring always draws the proportion of assessable checks that are ready —
  // that is a fact about the checks that ran. The centre label is a count rather
  // than a percent, because a percentage is only claimed when every check was
  // assessed (see scorePct in the model).
  const hasScore = model.graded > 0;
  const dash = hasScore ? (model.ready / model.graded) * CIRCUMFERENCE : 0;

  return (
    <section
      id="readiness-assessment"
      aria-labelledby="readiness-heading"
      className={cn(
        "min-w-0 overflow-hidden rounded-2xl bg-[#0A0A0B] p-5 text-white sm:p-6 lg:p-8",
        className,
      )}
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#1D4ED8] text-white"
          >
            <Check className="h-4 w-4" strokeWidth={2.5} />
          </span>
          <div className="flex min-w-0 flex-col">
            <h2
              id="readiness-heading"
              className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#B7C4FF]"
            >
              Store readiness assessment
            </h2>
            <span className="mt-1 text-[12.5px] leading-5 text-white/60">
              Operational foundations, separated from commercial results
            </span>
          </div>
        </div>

        {/*
          Success green is reserved for a clean bill. When part of the assessment
          could not run, the badge is neutral: it reports coverage, and coverage
          is not an achievement.
        */}
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-semibold",
            model.graded > 0 && model.unknown === 0 && model.attention === 0 && model.incomplete === 0
              ? "bg-[#ECFDF5] text-[#047857]"
              : "bg-white/10 text-white/70",
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              model.graded > 0 && model.unknown === 0 && model.attention === 0 && model.incomplete === 0
                ? "bg-[#047857]"
                : "bg-white/40",
            )}
          />
          {model.graded === 0
            ? "Not assessable"
            : model.unknown > 0
              ? `${model.graded} of ${model.checks.length} assessed`
              : `${model.ready} of ${model.graded} ready`}
        </span>
      </div>

      <div className="mt-6 grid min-w-0 gap-5 lg:grid-cols-12 lg:items-start lg:gap-6">
        {/* Score */}
        <div className="min-w-0 rounded-xl border border-white/10 bg-white/[0.04] p-4 sm:p-5 lg:col-span-5">
          <div className="flex items-center gap-4">
            {hasScore ? (
              <div className="relative flex h-[104px] w-[104px] shrink-0 items-center justify-center">
                <svg viewBox="0 0 100 100" className="h-[104px] w-[104px] -rotate-90" aria-hidden="true">
                  <circle cx="50" cy="50" r={RADIUS} fill="none" strokeWidth="8" className="stroke-white/10" />
                  <motion.circle
                    cx="50"
                    cy="50"
                    r={RADIUS}
                    fill="none"
                    strokeWidth="8"
                    strokeLinecap="round"
                    strokeDasharray={CIRCUMFERENCE}
                    className="stroke-[#3B62F6]"
                    initial={reduced ? false : { strokeDashoffset: CIRCUMFERENCE }}
                    animate={{ strokeDashoffset: CIRCUMFERENCE - dash }}
                    transition={{ duration: 0.9, ease: [0.2, 0, 0, 1], delay: 0.15 }}
                  />
                </svg>
                <span className="absolute flex flex-col items-center leading-none">
                  <span className="font-display text-[24px] font-semibold tabular-nums tracking-[-0.03em]">
                    {model.ready}/{model.graded}
                  </span>
                  <span className="mt-0.5 text-[9.5px] font-medium uppercase tracking-[0.08em] text-white/45">
                    ready
                  </span>
                </span>
              </div>
            ) : (
              <div className="flex h-[104px] w-[104px] shrink-0 items-center justify-center rounded-full border border-dashed border-white/20">
                <span className="font-display text-[18px] font-semibold text-white/50">—</span>
              </div>
            )}

            <div className="flex min-w-0 flex-col gap-1">
              <span className="font-display text-[16px] font-semibold tracking-[-0.01em]">Verified readiness</span>
              <p className="text-[12.5px] leading-[1.55] text-white/60">{model.summary}</p>
            </div>
          </div>

          {/* Counts, stated rather than charted. */}
          <dl className="mt-4 flex flex-wrap gap-x-5 gap-y-1 border-t border-white/10 pt-3 text-[12px]">
            <div className="flex items-center gap-1.5">
              <dt className="text-white/50">Ready</dt>
              <dd className="font-semibold tabular-nums text-white">{model.ready}</dd>
            </div>
            <div className="flex items-center gap-1.5">
              <dt className="text-white/50">Attention</dt>
              <dd className="font-semibold tabular-nums text-white">{model.attention}</dd>
            </div>
            <div className="flex items-center gap-1.5">
              <dt className="text-white/50">Incomplete</dt>
              <dd className="font-semibold tabular-nums text-white">{model.incomplete}</dd>
            </div>
            {model.unknown > 0 ? (
              <div className="flex items-center gap-1.5">
                <dt className="text-white/50">Not assessed</dt>
                <dd className="font-semibold tabular-nums text-white">{model.unknown}</dd>
              </div>
            ) : null}
          </dl>

          <dl className="mt-4 grid gap-y-2 border-t border-white/10 pt-3 text-[11.5px] leading-[1.45]">
            {LEGEND.map((entry) => (
              <div key={entry.state} className="flex items-start gap-2">
                <dt className="flex w-[92px] shrink-0 items-center gap-1.5">
                  <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${entry.dot}`} />
                  <span className="font-semibold text-white/80">{entry.label}</span>
                </dt>
                <dd className="min-w-0 flex-1 text-white/50">{entry.meaning}</dd>
              </div>
            ))}
          </dl>
        </div>

        {/* Matrix */}
        <div className="min-w-0 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-[0.09em] text-white/50">
              Foundation checks
            </span>
            <div role="group" aria-label="Filter readiness checks" className="flex items-center gap-1">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "ready", label: "Ready" },
                  { id: "attention", label: "Gaps" },
                ] as const
              ).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={filter === option.id}
                  onClick={() => onFilter(option.id)}
                  className={cn(
                    "rounded-full px-3 py-1 text-[11.5px] font-semibold transition-colors duration-150 motion-reduce:transition-none",
                    filter === option.id
                      ? "bg-white text-[#0A0A0B]"
                      : "bg-white/10 text-white/70 hover:bg-white/15 hover:text-white",
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <ul className="mt-3 grid min-w-0 gap-2 sm:grid-cols-2">
            {visible.length === 0 ? (
              <li className="col-span-full rounded-lg border border-white/10 bg-white/[0.02] px-4 py-3 text-[12.5px] text-white/60">
                No checks match this filter.
              </li>
            ) : (
              visible.map((check, index) => (
                <CheckRow key={check.id} check={check} index={index} reduced={reduced} />
              ))
            )}
          </ul>
        </div>
      </div>
    </section>
  );
}

function CheckRow({ check, index, reduced }: { check: ReadinessCheck; index: number; reduced: boolean }) {
  const style = STATE_STYLE[check.state];
  return (
    <motion.li
      initial={reduced ? false : { opacity: 0, y: 6 }}
      animate={reduced ? {} : { opacity: 1, y: 0 }}
      transition={{ duration: 0.28, delay: index * 0.04, ease: [0.2, 0, 0, 1] }}
      className="flex min-w-0 flex-col gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-3.5 py-2.5"
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="min-w-0 text-[13px] font-medium leading-5 text-white">{check.label}</span>
        <span
          className={cn(
            "shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold leading-4",
            style.chip,
          )}
        >
          {style.label}
        </span>
      </div>
      {/* The reason is always visible: a coloured chip alone tells the merchant
          nothing about what to do next. */}
      <p className="text-[11.5px] leading-[1.5] text-white/55">{check.detail}</p>
    </motion.li>
  );
}
