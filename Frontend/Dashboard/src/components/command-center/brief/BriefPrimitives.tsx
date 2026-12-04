import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import type { OperationalBriefingTone } from "@/lib/operationalBriefing";
import { cn } from "@/lib/utils";
import { cc } from "../tokens";
import { TONE_BADGE, TONE_RULE } from "./tone";

/**
 * Shared vocabulary for Today's Brief.
 *
 * Colour is semantic and never the only signal: every tone that carries
 * meaning also carries a word or a shape, so the card survives greyscale,
 * colour-blindness and forced-colours mode.
 */

/**
 * Small caps section label — the card's editorial "kicker".
 *
 * Rendered as a <p>, not a heading: these are typographic labels for a reader
 * scanning visually, and promoting every one of them would put five or six
 * levels of noise into the outline a screen reader has to walk. The card's
 * real headings are the section title and the summary heading; each region
 * that needs an accessible name gets one explicitly.
 */
export function Kicker({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p
      className={cn(
        "text-[10px] font-semibold uppercase tracking-[0.08em] text-dc-on-surface-variant",
        className,
      )}
    >
      {children}
    </p>
  );
}

export function ToneBadge({ tone, children }: { tone: OperationalBriefingTone; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full border px-1.5 py-px text-[9.5px] font-semibold uppercase tracking-[0.05em]",
        TONE_BADGE[tone],
      )}
    >
      {children}
    </span>
  );
}

/**
 * A quiet inline action.
 *
 * `min-h-8` keeps it comfortably clickable on touch without the visual weight
 * of a button; it stays a real <button>/<a> so it is reachable and announces
 * itself. There are no decorative buttons in this card.
 */
export function BriefLink({
  children,
  onClick,
  href,
  className,
}: {
  children: ReactNode;
  onClick?: () => void;
  href?: string;
  className?: string;
}) {
  const classes = cn(
    "inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md text-[11.5px] font-semibold text-brand transition-colors hover:text-brand-strong",
    cc.focus,
    className,
  );
  if (href) {
    return (
      <a href={href} className={classes}>
        {children}
        <ArrowRight className="h-3 w-3 shrink-0" aria-hidden="true" />
      </a>
    );
  }
  return (
    <button type="button" onClick={onClick} className={classes}>
      {children}
      <ArrowRight className="h-3 w-3 shrink-0" aria-hidden="true" />
    </button>
  );
}
