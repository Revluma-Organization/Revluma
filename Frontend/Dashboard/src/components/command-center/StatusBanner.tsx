import { ArrowRight, CircleAlert, CircleCheck, MinusCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { pulse } from "./tokens";
import type { PulseStatus } from "./statusBoard";

/**
 * The status banner — the layout-ideas skill's "Status board", element 1:
 *
 *   [ ● All systems operational · 09:45 UTC ]
 *
 * It is deliberately the only element on the page with a full-bleed tinted
 * ground, because it is the answer to the screen's question ("is anything
 * broken right now, and since when?"). Everything below it is white.
 *
 * Doctrines applied:
 * - **Quiet**: the ground is tinted only when the state is *not* healthy. A
 *   calm store gets a white surface with a green dot; a broken one gets the
 *   attention ground. Colour therefore always means something.
 * - **Wordless**: the state is three words ("Attention needed"), the detail is
 *   a count and a timestamp, and the only sentence is the aria description.
 * - **Honest**: the timestamp is the last successful synchronization, or the
 *   explicit words "sync time not recorded" — never "just now".
 */

const TONE = {
  healthy: {
    ground: "bg-dc-surface-lowest",
    border: "border-dc-outline-variant",
    Icon: CircleCheck,
    dot: "bg-dc-success",
    label: "text-dc-on-surface",
    detail: "text-dc-on-surface-variant",
  },
  attention: {
    ground: "bg-dc-warning-container/40",
    border: "border-dc-warning/40",
    Icon: CircleAlert,
    dot: "bg-dc-warning",
    label: "text-dc-on-warning-container",
    detail: "text-dc-on-warning-container/85",
  },
  blocked: {
    ground: "bg-dc-error-container/35",
    border: "border-dc-error/40",
    Icon: CircleAlert,
    dot: "bg-dc-error",
    label: "text-dc-on-error-container",
    detail: "text-dc-on-error-container/85",
  },
  unknown: {
    ground: "bg-dc-surface-low",
    border: "border-dc-outline-variant",
    Icon: MinusCircle,
    dot: "bg-dc-on-surface-variant/50",
    label: "text-dc-on-surface-variant",
    detail: "text-dc-on-surface-variant",
  },
} as const;

export interface StatusBannerProps {
  status: PulseStatus;
  /** Last successful synchronization, rendered as the banner's timestamp. */
  syncedLabel: string;
  /** Optional single action: jump to the worst finding. */
  onReview?: () => void;
  className?: string;
}

export function StatusBanner({ status, syncedLabel, onReview, className }: StatusBannerProps) {
  const tone = TONE[status.tone];
  const { Icon } = tone;

  return (
    <section
      aria-labelledby="store-status-label"
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3.5 py-2.5 sm:px-4",
        tone.ground,
        tone.border,
        className,
      )}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <span className="relative flex h-2 w-2 shrink-0" aria-hidden="true">
          {status.tone !== "healthy" && (
            <span
              className={cn(
                "absolute inline-flex h-full w-full rounded-full opacity-60 motion-safe:animate-ping",
                tone.dot,
              )}
            />
          )}
          <span className={cn("relative inline-flex h-2 w-2 rounded-full", tone.dot)} />
        </span>
        <Icon
          className={cn("h-4 w-4 shrink-0", status.tone === "healthy" ? "text-dc-success" : tone.label)}
          strokeWidth={1.5}
          aria-hidden="true"
        />
        <span id="store-status-label" className={cn("text-[13.5px] font-semibold", tone.label)}>
          {status.label}
        </span>
        <span aria-hidden="true" className="h-3.5 w-px bg-current opacity-15" />
        <span className={cn("truncate text-[12px] tabular-nums", tone.detail)}>
          {status.detail}
        </span>
      </span>

      <span className="ml-auto flex min-w-0 items-center gap-3">
        <span className={cn("truncate text-[11.5px] tabular-nums", tone.detail)} title={syncedLabel}>
          {syncedLabel}
        </span>
        {onReview && status.tone !== "healthy" && (
          <button
            type="button"
            onClick={onReview}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded text-[12px] font-semibold underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2",
              tone.label,
            )}
          >
            Review
            <ArrowRight className="h-3 w-3" strokeWidth={1.5} aria-hidden="true" />
          </button>
        )}
      </span>

      <span className="sr-only">{status.description}</span>
    </section>
  );
}

export default StatusBanner;
