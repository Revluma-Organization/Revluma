import { motion, useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";

/**
 * A confidence meter.
 *
 * Two honest modes:
 *
 *   scored — the backend recorded `confidence.numerical_score`, so the ring
 *            fills to that value and the figure is printed. The number shown is
 *            the number received.
 *
 *   banded — no score was recorded. The ring fills to the classification's own
 *            range midpoint for visual proportion, but prints *no number*: the
 *            band name is the whole truth, and a ring that silently implies
 *            "90%" would be inventing evidence.
 *
 * The band the ring draws in banded mode is deliberately unlabelled by digits
 * for the same reason a bar chart without an axis is worse than no bar chart.
 */

export type ConfidenceBand = "high" | "moderate" | "low";

/** Visual fill for a band when no score exists. Never rendered as a number. */
const BAND_FILL: Record<ConfidenceBand, number> = {
  high: 0.78,
  moderate: 0.55,
  low: 0.32,
};

const BAND_TEXT: Record<ConfidenceBand, string> = {
  high: "High",
  moderate: "Moderate",
  low: "Low",
};

export function ConfidenceGauge({
  score,
  band,
  size = 88,
  className,
}: {
  /** 0-100, or null when the backend recorded no numerical score. */
  score: number | null;
  band: string;
  size?: number;
  className?: string;
}) {
  const reduced = Boolean(useReducedMotion());
  const stroke = size < 72 ? 4 : 5;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;

  const key = band.toLowerCase() as ConfidenceBand;
  const normalised = BAND_TEXT[key] ? key : "moderate";
  const hasScore = typeof score === "number" && Number.isFinite(score);
  const fraction = hasScore ? Math.max(0, Math.min(100, score)) / 100 : BAND_FILL[normalised];
  const dash = circumference * fraction;

  // Tone follows the band, so the ring's colour and its label can never
  // disagree — a green ring reading "Low" would be a contradiction on screen.
  const ringColor =
    normalised === "high" ? "text-dc-success" : normalised === "moderate" ? "text-dc-primary" : "text-dc-warning";

  return (
    <div
      className={cn("relative inline-flex shrink-0 items-center justify-center", className)}
      style={{ width: size, height: size }}
      role="img"
      aria-label={
        hasScore
          ? `${BAND_TEXT[normalised]} confidence, ${Math.round(score)} percent`
          : `${BAND_TEXT[normalised]} confidence`
      }
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden="true">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={stroke}
          className="stroke-dc-outline-variant/60"
        />
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          className={cn("stroke-current", ringColor)}
          initial={reduced ? false : { strokeDashoffset: circumference }}
          animate={{ strokeDashoffset: circumference - dash }}
          transition={{ duration: 0.9, ease: [0.2, 0, 0, 1], delay: 0.15 }}
        />
      </svg>

      <div className="absolute inset-0 flex flex-col items-center justify-center gap-0.5 leading-none">
        {hasScore ? (
          <span className="font-display text-[20px] font-semibold tabular-nums tracking-[-0.03em] text-dc-on-surface">
            {Math.round(score)}
            <span className="text-[11px] font-medium text-dc-on-surface-variant">%</span>
          </span>
        ) : (
          // No number: the band word itself is the reading.
          <span className="font-display text-[13px] font-semibold tracking-[-0.01em] text-dc-on-surface">
            {BAND_TEXT[normalised]}
          </span>
        )}
        <span className="text-[8.5px] font-semibold uppercase tracking-[0.11em] text-dc-on-surface-variant">
          Confidence
        </span>
      </div>
    </div>
  );
}
