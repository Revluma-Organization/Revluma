import { ArrowRight } from "lucide-react";
import type { BriefDevelopment } from "@/lib/briefPresentation";
import { cn } from "@/lib/utils";
import { cc } from "../tokens";
import { ToneBadge } from "./BriefPrimitives";
import { TONE_RULE } from "./tone";

/**
 * One development, in the brief's editorial list.
 *
 * The row answers three questions in reading order: *what* (title), *what
 * happened* (explanation), *why it matters* (rationale, only when the backend
 * authored one). It does not add a fourth guess.
 *
 * Rows with a route become a single button covering the whole row so the tap
 * target is generous; rows without one are static text, never a dead button.
 */
export function BriefDevelopmentRow({
  development,
  onOpen,
  showDetail,
}: {
  development: BriefDevelopment;
  onOpen: (route: string) => void;
  /** Expanded-brief affordance: reveal rationale, evidence and limits. */
  showDetail?: boolean;
}) {
  const interactive = Boolean(development.route);

  const body = (
    <>
      <span
        aria-hidden="true"
        className={cn("absolute inset-y-2.5 left-0 w-[3px] rounded-full", TONE_RULE[development.tone])}
      />
      <span className="flex min-w-0 flex-col gap-0.5 pl-3">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <ToneBadge tone={development.tone}>{development.badgeLabel}</ToneBadge>
          <span className="text-[13px] font-semibold leading-snug text-dc-on-surface">
            {development.title}
          </span>
        </span>
        <span className="text-[12px] leading-[1.5] text-dc-on-surface-variant">
          {development.explanation}
        </span>

        {showDetail && development.whyItMatters && (
          <span className="mt-1 block text-[11.5px] leading-[1.5] text-dc-on-surface-variant">
            <span className="font-semibold text-dc-on-surface">Why it matters: </span>
            {development.whyItMatters}
          </span>
        )}
        {showDetail && development.evidence && (
          <span className="mt-1 block text-[11.5px] leading-[1.5] text-dc-on-surface-variant">
            <span className="font-semibold text-dc-on-surface">What we looked at: </span>
            {development.evidence}
          </span>
        )}
        {showDetail && development.limitations.length > 0 && (
          <span className="mt-1 block text-[11.5px] leading-[1.5] text-dc-on-surface-variant">
            <span className="font-semibold text-dc-on-surface">Limit: </span>
            {development.limitations[0]}
          </span>
        )}

        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
          {development.timeLabel && (
            <span
              className="text-[10.5px] text-dc-on-surface-variant/80"
              title={development.exactTimeTitle ?? undefined}
            >
              {development.timeLabel}
            </span>
          )}
          {showDetail && development.confidence && (
            <span className="text-[10.5px] text-dc-on-surface-variant/80">
              {development.confidence}
            </span>
          )}
        </span>
      </span>
      {interactive && (
        <span className="mt-1 inline-flex items-center gap-1 pl-3 text-[11.5px] font-semibold text-brand">
          {development.actionLabel ?? "Take a closer look"}
          <ArrowRight className="h-3 w-3" aria-hidden="true" />
        </span>
      )}
    </>
  );

  if (!interactive) {
    return <li className="relative min-w-0 py-2.5 first:pt-0 last:pb-0">{body}</li>;
  }

  return (
    <li className="relative min-w-0 py-2.5 first:pt-0 last:pb-0">
      <button
        type="button"
        onClick={() => onOpen(development.route!)}
        className={cn(
          "group relative block w-full min-w-0 cursor-pointer rounded-md text-left transition-colors hover:bg-dc-surface-low",
          cc.focus,
        )}
      >
        {body}
      </button>
    </li>
  );
}
