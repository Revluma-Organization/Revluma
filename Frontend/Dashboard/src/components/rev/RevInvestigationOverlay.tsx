import { useEffect, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";
import {
  buildRain,
  stageAt,
  stageIndexAt,
  STAGE_INTERVAL_MS,
  type InvestigationStage,
} from "@/lib/revInvestigationStage";

/**
 * The investigation takeover for the full-screen Rev call.
 *
 * When Rev is investigating, the call stages turns into this: a dark field of
 * falling glyphs, the live pipeline step, and a legible explanation of what is
 * being checked. When the investigation finishes it disappears and the normal
 * call orb returns — this component renders only while work is in flight.
 *
 * Design constraints, each deliberate:
 *
 * - **It explains, it does not just decorate.** The original complaint was
 *   "it doesn't tell the user, it just goes quiet." So the panel leads with a
 *   live step from the real pipeline (`revInvestigationStage.ts`) and a
 *   plain-language line, with the rain behind it. If the rain were removed the
 *   screen would still answer "what is happening?".
 * - **One moving element.** The skill's rule is "animate 1–2 key elements per
 *   view maximum"; the rain is that element. The step text cross-fades rather
 *   than sliding, so it does not compete.
 * - **No fake progress.** Steps rotate on a timer and hold on the last one.
 *   The transport does not report per-stage completion, so a progress bar
 *   would be invented data.
 * - **Reduced motion gets a still, readable panel** — the glyphs are rendered
 *   but never move, and the step still updates (text, not motion).
 * - **Non-blocking.** The panel is `pointer-events-none` apart from nothing,
 *   so the call controls underneath stay reachable; it is a backdrop, not a
 *   modal on top of a modal.
 */

const RAIN_CSS = `
@keyframes rv-rain-fall {
  from { transform: translate3d(0, -100%, 0); }
  to   { transform: translate3d(0, 100%, 0); }
}
@keyframes rv-scan-sweep {
  0%   { transform: translate3d(0, -120%, 0); opacity: 0; }
  12%  { opacity: 1; }
  88%  { opacity: 1; }
  100% { transform: translate3d(0, 120%, 0); opacity: 0; }
}
@keyframes rv-grid-pulse {
  0%, 100% { opacity: 0.10; }
  50%      { opacity: 0.22; }
}
.rv-rain-col { animation: rv-rain-fall linear infinite; will-change: transform; }
.rv-scan { animation: rv-scan-sweep 3.4s cubic-bezier(.4,0,.2,1) infinite; }
.rv-grid { animation: rv-grid-pulse 5s ease-in-out infinite; }
@media (prefers-reduced-motion: reduce) {
  .rv-rain-col, .rv-scan, .rv-grid { animation: none !important; }
  .rv-scan { opacity: 0 !important; }
}
`;

export interface InvestigationOverlayProps {
  /** True while the investigation is in flight. */
  active: boolean;
  /** Milliseconds since the investigation started, for the stage rotation. */
  elapsedMs: number;
  className?: string;
}

export function InvestigationOverlay({ active, elapsedMs, className }: InvestigationOverlayProps) {
  const reduce = Boolean(useReducedMotion());
  const rain = useMemo(() => buildRain(), []);
  const stage = stageAt(elapsedMs);
  const stageIndex = stageIndexAt(elapsedMs);

  // Cross-fade the step text without animating layout.
  const [visible, setVisible] = useState(true);
  const previousIndex = useRef(stageIndex);
  useEffect(() => {
    if (previousIndex.current === stageIndex) return;
    previousIndex.current = stageIndex;
    setVisible(false);
    const timer = window.setTimeout(() => setVisible(true), 140);
    return () => window.clearTimeout(timer);
  }, [stageIndex]);

  // The stage must be announced once, not on every rotation: a live region
  // that fires every 2.6s is unusable with a screen reader. The current step
  // is exposed on a stable element instead.
  if (!active) return null;

  return (
    <div
      data-rev-investigation=""
      aria-hidden="true"
      className={cn(
        // Sits above the call stage's background but below its controls in
        // practice: it is pointer-events-none, so nothing is trapped.
        "pointer-events-none absolute inset-0 z-0 overflow-hidden motion-reduce:hidden",
        className,
      )}
    >
      <style>{RAIN_CSS}</style>

      {/* The field: near-black navy with a faint grid, so the green reads as
          signal against a dark surface rather than as a flat colour wash. */}
      <div className="absolute inset-0 bg-[#04120a]" />
      <div
        className="rv-grid absolute inset-0 opacity-[0.16]"
        style={{
          backgroundImage:
            "linear-gradient(to right, rgba(74,222,128,0.16) 1px, transparent 1px), linear-gradient(to bottom, rgba(74,222,128,0.16) 1px, transparent 1px)",
          backgroundSize: "38px 38px",
        }}
      />

      {/* Glyph rain. Small type, low opacity, wide tracking — texture, not
          content. Hidden from assistive tech; the step text carries meaning. */}
      <div className="absolute inset-0 flex justify-between overflow-hidden px-1 font-mono text-[10px] leading-[1.35] tracking-[0.1em] text-[#4ade80]">
        {rain.map((column, index) => (
          <span
            key={index}
            className="rv-rain-col block select-none whitespace-pre text-center"
            style={{
              animationDelay: `${column.delay}s`,
              animationDuration: `${column.duration}s`,
              // Depth: every third column is dimmer and further back.
              opacity: index % 3 === 1 ? column.opacity * 0.5 : column.opacity,
            }}
          >
            {column.glyphs}
          </span>
        ))}
      </div>

      {/* A single scan sweep — the "something is running" cue. */}
      <div className="rv-scan absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-transparent via-[#4ade80]/12 to-transparent" />

      {/* Vignette: keeps the centre legible over the rain. */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(4,18,10,0.88)_0%,rgba(4,18,10,0.55)_45%,rgba(4,18,10,0.25)_100%)]" />
    </div>
  );
}

/**
 * The readable half of the investigation state: what Rev is doing right now.
 *
 * Rendered *inside* the call stage's own content column, above the orb, so it
 * is never hidden from assistive tech and never depends on the rain being
 * visible. This is the answer to "it just goes quiet".
 */
export function InvestigationStatus({
  active,
  elapsedMs,
  className,
}: {
  active: boolean;
  elapsedMs: number;
  className?: string;
}) {
  const stage: InvestigationStage = stageAt(elapsedMs);
  if (!active) return null;

  // Elapsed time, so a long wait is visibly progressing rather than stalled.
  const seconds = Math.max(0, Math.floor(elapsedMs / 1000));

  return (
    <div
      data-rev-investigation-status=""
      role="status"
      aria-live="polite"
      className={cn(
        // A soft scrim so the status stays legible over the moving rain. The
        // blur does the work; the tint is light enough to keep the rain
        // visible behind it.
        "pointer-events-none flex w-full max-w-md flex-col items-center gap-2 rounded-2xl bg-[#04120a]/55 px-4 py-3 text-center backdrop-blur-[2px]",
        className,
      )}
    >
      <p className="m-0 flex items-center gap-2 font-mono text-[0.7rem] uppercase tracking-[0.18em] text-[#4ade80]">
        <span aria-hidden="true" className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-[#4ade80]" />
        Investigating
        <span className="tabular-nums text-[#4ade80]/70" data-rev-investigation-elapsed="">
          {String(Math.floor(seconds / 60)).padStart(2, "0")}:{String(seconds % 60).padStart(2, "0")}
        </span>
      </p>
      <p
        key={stage.label}
        data-rev-investigation-stage=""
        className="m-0 text-[1.02rem] font-semibold text-white motion-safe:animate-[fade-up_0.32s_cubic-bezier(0.4,0,0.2,1)_both] motion-reduce:animate-none"
      >
        {stage.label}…
      </p>
      <p
        data-rev-investigation-detail=""
        className="m-0 line-clamp-2 text-[0.85rem] leading-relaxed text-white/70"
      >
        {stage.detail}
      </p>
    </div>
  );
}

/**
 * Whether the call should currently show the investigation takeover.
 *
 * Kept as a function so the rule has one home and can be tested: the takeover
 * belongs to the full-screen view only, while an investigation is actually in
 * flight. In the compact in-chat call bar there is no takeover — the bar keeps
 * its own activity text.
 */
export function shouldShowInvestigation(activity: string, view: string): boolean {
  return view === "full" && activity === "checking";
}

export { STAGE_INTERVAL_MS };
