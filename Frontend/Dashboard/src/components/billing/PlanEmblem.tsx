import type { FC } from "react";
import { cn } from "@/lib/utils";

/**
 * Tier mark for a plan: one, two or three stacked isometric layers, so the
 * plan ladder reads at a glance (Starter, Premium, Enterprise) without
 * borrowing a generic stock icon.
 */
interface PlanEmblemProps {
  tier: 1 | 2 | 3;
  tone?: "brand" | "inverse" | "ink";
  className?: string;
}

const TONES = {
  brand: "bg-brand-soft text-brand-strong ring-1 ring-inset ring-brand-line",
  inverse: "bg-white/15 text-white ring-1 ring-inset ring-white/25",
  ink: "bg-ink text-panel ring-1 ring-inset ring-line",
} as const;

export const PlanEmblem: FC<PlanEmblemProps> = ({ tier, tone = "brand", className }) => {
  // Centre the stack vertically: each extra layer adds 4 units of height.
  const offset = (3 - tier) * 2;
  return (
    <span className={cn("inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl", TONES[tone], className)} aria-hidden="true">
      <svg viewBox="0 0 24 24" className="h-[22px] w-[22px]" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
        <g transform={`translate(0 ${offset})`}>
          <path d="M12 3.5 20 8l-8 4.5L4 8Z" fill="currentColor" fillOpacity="0.22" />
          {tier >= 2 ? <path d="m4 12 8 4.5 8-4.5" /> : null}
          {tier >= 3 ? <path d="m4 16 8 4.5 8-4.5" /> : null}
        </g>
      </svg>
    </span>
  );
};
