import type { ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";
import type { BriefTone } from "@/lib/operationalBriefModel";

/**
 * Shared surfaces for the Operational Brief.
 *
 * The brief is laid out as a document, not a dashboard: sections are separated
 * by whitespace and a ruled heading rather than by nested cards, and only the
 * things you can act on get elevation. That is why there is exactly one raised
 * surface here (`BriefSurface`) and it is used sparingly.
 */

export const TONE_TEXT: Record<BriefTone, string> = {
  neutral: "text-dc-on-surface-variant",
  positive: "text-dc-success",
  attention: "text-dc-warning",
  negative: "text-dc-error",
  progress: "text-dc-primary",
};

export const TONE_CHIP: Record<BriefTone, string> = {
  neutral: "bg-dc-surface-container text-dc-on-surface-variant",
  positive: "bg-dc-success-container text-dc-on-success-container",
  attention: "bg-dc-warning-container text-dc-on-warning-container",
  negative: "bg-dc-error-container text-dc-on-error-container",
  progress: "bg-dc-secondary-container text-dc-on-secondary-container",
};

/**
 * A small status pill.
 *
 * Tone is never the only signal: the label always states the condition in words,
 * so the pill is readable in greyscale and to a screen reader that never sees
 * the colour.
 */
export function Chip({
  tone = "neutral",
  children,
  className,
  mono = false,
}: {
  tone?: BriefTone;
  children: ReactNode;
  className?: string;
  mono?: boolean;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold leading-4 tracking-[0.01em]",
        mono && "font-mono tabular-nums",
        TONE_CHIP[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/**
 * A section heading with an optional rule and trailing metadata.
 *
 * `kicker` is the lettered label ("B. Performance Overview"); `title` is the
 * heading proper. Keeping them separate is what lets the document read as a
 * brief while the outline stays h2 → h3.
 */
export function SectionHeading({
  id,
  title,
  description,
  aside,
  className,
}: {
  id?: string;
  title: ReactNode;
  description?: ReactNode;
  aside?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-wrap items-end justify-between gap-x-6 gap-y-2", className)}>
      <div className="min-w-0">
        <h2
          id={id}
          className="font-display text-[20px] font-semibold leading-7 tracking-[-0.02em] text-dc-on-surface sm:text-[22px]"
        >
          {title}
        </h2>
        {description ? (
          <p className="mt-1 max-w-[62ch] text-[12.5px] leading-5 text-dc-on-surface-variant">
            {description}
          </p>
        ) : null}
      </div>
      {aside ? <div className="flex shrink-0 items-center gap-2">{aside}</div> : null}
    </div>
  );
}

const ENTER_EASE = [0.2, 0, 0, 1] as const;

/**
 * A section that rises into place as it enters the viewport — once.
 *
 * Motion budget: the brief has six sections, and animating all six would be
 * noise that fights the reading. Only the section wrapper uses this, at a
 * shallow 10px offset, and it fires once per section rather than on every
 * scroll direction change. `prefers-reduced-motion` renders the final state
 * immediately with no transform at all.
 */
export function Reveal({
  children,
  delay = 0,
  className,
  as = "div",
  "aria-labelledby": ariaLabelledBy,
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
  as?: "div" | "section";
  /**
   * The heading that names this section.
   *
   * This is a declared prop rather than a spread of `...rest` because passing
   * it implicitly is how it got dropped the first time: a `<section>` without an
   * accessible name is not a landmark, so a screen reader cannot navigate to
   * "Critical developments" at all. Making it explicit means the type system
   * catches the omission.
   */
  "aria-labelledby"?: string;
}) {
  const reduced = Boolean(useReducedMotion());
  if (reduced) {
    const Tag = as;
    return (
      <Tag className={className} aria-labelledby={ariaLabelledBy}>
        {children}
      </Tag>
    );
  }
  const MotionTag = as === "section" ? motion.section : motion.div;
  return (
    <MotionTag
      className={className}
      aria-labelledby={ariaLabelledBy}
      initial={{ opacity: 0, y: 10 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "-40px" }}
      transition={{ duration: 0.34, delay, ease: ENTER_EASE }}
    >
      {children}
    </MotionTag>
  );
}

/**
 * The raised surface. One elevation level, used for the executive summary and
 * for finding panels — the two things the merchant actually acts on.
 */
export function BriefSurface({
  children,
  className,
  as = "div",
}: {
  children: ReactNode;
  className?: string;
  as?: "div" | "section" | "article";
}) {
  const Tag = as;
  return (
    <Tag
      className={cn(
        "min-w-0 rounded-xl border border-dc-outline-variant bg-dc-surface-lowest",
        className,
      )}
      style={{
        boxShadow:
          "0 1px 2px rgb(var(--dc-on-surface) / 0.03), 0 14px 34px -26px rgb(var(--dc-on-surface) / 0.20)",
      }}
    >
      {children}
    </Tag>
  );
}

/** A quiet bordered surface with no elevation — for evidence and unknowns. */
export function QuietSurface({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-lg border border-dc-outline-variant/70 bg-dc-surface-low p-4",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** An uppercase kicker above a value, used on cards and panels. */
export function Kicker({ children, tone, className }: { children: ReactNode; tone?: BriefTone; className?: string }) {
  return (
    <span
      className={cn(
        "block text-[10.5px] font-semibold uppercase leading-4 tracking-[0.08em]",
        tone ? TONE_TEXT[tone] : "text-dc-on-surface-variant",
        className,
      )}
    >
      {children}
    </span>
  );
}
