import type { BriefNextFocus as NextFocus } from "@/lib/briefPresentation";
import { cn } from "@/lib/utils";
import { Kicker } from "./BriefPrimitives";
import { TONE_RULE } from "./tone";

/**
 * The brief's single recommendation.
 *
 * This is the one place the card is allowed to raise its voice, so it gets a
 * tinted surface and a rule rather than another row in the list. It is still
 * quiet: no urgency copy, no countdown, no red unless the evidence is red.
 *
 * The action is rendered by the caller so this component stays presentational
 * and the navigation contract (anchor vs. route, finding id preservation)
 * lives in one place.
 */
export function BriefNextFocus({
  focus,
  action,
}: {
  focus: NextFocus;
  action: React.ReactNode;
}) {
  return (
    <div
      data-brief-next-focus={focus.tone}
      className={cn(
        "relative min-w-0 overflow-hidden rounded-lg border border-dc-surface-high bg-dc-surface-low px-3.5 py-3",
      )}
    >
      <span
        aria-hidden="true"
        className={cn("absolute inset-y-0 left-0 w-[3px]", TONE_RULE[focus.tone])}
      />
      <div className="min-w-0 pl-2">
        <Kicker>{focus.eyebrow}</Kicker>
        <p className="mt-1 text-[13px] font-semibold leading-snug text-dc-on-surface">
          {focus.title}
        </p>
        <p className="mt-1 text-[12px] leading-[1.55] text-dc-on-surface-variant">{focus.reason}</p>
        <div className="mt-1.5">{action}</div>
      </div>
    </div>
  );
}
