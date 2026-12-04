import type { OperationalBriefingTone } from "@/lib/operationalBriefing";

/**
 * Tone → token maps for Today's Brief.
 *
 * Kept out of the component modules so each tone is defined exactly once and
 * a row's rule, badge and dot can never drift apart. Colour is semantic and
 * never the only signal — every tone also carries a word in the UI.
 */

/** A left rule marks the kind of a row without depending on colour alone. */
export const TONE_RULE: Record<OperationalBriefingTone, string> = {
  positive: "bg-success-bright",
  progress: "bg-brand",
  attention: "bg-warning-strong",
  negative: "bg-danger-strong",
  neutral: "bg-ink-faint",
};

export const TONE_BADGE: Record<OperationalBriefingTone, string> = {
  positive: "border-success-line bg-success-soft text-success",
  progress: "border-brand-line bg-brand-mist text-brand",
  attention: "border-warning-line bg-warning-soft text-warning",
  negative: "border-danger-line bg-danger-soft text-danger",
  neutral: "border-line bg-workspace text-ink-steel",
};

export const TONE_DOT: Record<OperationalBriefingTone, string> = {
  positive: "bg-success-bright",
  progress: "bg-brand",
  attention: "bg-warning-strong",
  negative: "bg-danger-strong",
  neutral: "bg-ink-faint",
};
