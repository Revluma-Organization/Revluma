import { cn } from "@/lib/utils";
import { dc } from "./tokens";

export type SeverityFilterTier = "all" | "critical_high" | "medium" | "low";

export interface SeveritySummaryDeckProps {
  counts: {
    criticalHigh: number;
    medium: number;
    low: number;
  };
  totalCount: number;
  activeTier: SeverityFilterTier;
  onToggleTier: (tier: Exclude<SeverityFilterTier, "all">) => void;
}

type TierId = Exclude<SeverityFilterTier, "all">;

const TIERS: {
  id: TierId;
  label: string;
  countKey: keyof SeveritySummaryDeckProps["counts"];
}[] = [
  { id: "critical_high", label: "High", countKey: "criticalHigh" },
  { id: "medium", label: "Medium", countKey: "medium" },
  { id: "low", label: "Low", countKey: "low" },
];

/**
 * Queue severity filter — the Drive reference's tabs-horizontal component.
 *
 * A single inset track holding four equal tabs (All + one per severity tier),
 * each labelled with its live backend count. The active tab is the raised
 * lowest-surface chip; inactive tabs are quiet text. Toggling the active
 * severity tab returns to All, so the control is always escapable.
 */
export function SeveritySummaryDeck({
  counts,
  totalCount,
  activeTier,
  onToggleTier,
}: SeveritySummaryDeckProps) {
  const canFilter = totalCount > 0;

  return (
    <div
      role="group"
      aria-label="Priority counts by severity"
      className="inline-flex min-w-0 items-center gap-0.5 rounded-lg border border-dc-outline-variant bg-dc-surface-low p-0.5"
    >
      <button
        type="button"
        aria-pressed={activeTier === "all"}
        disabled={!canFilter}
        onClick={() => {
          if (activeTier !== "all") onToggleTier(activeTier);
        }}
        className={tabClass(activeTier === "all")}
      >
        All
        <span className="font-mono text-[10.5px] tabular-nums opacity-80">({totalCount})</span>
      </button>

      {TIERS.map((tier) => {
        const count = counts[tier.countKey];
        const selected = activeTier === tier.id;
        return (
          <button
            key={tier.id}
            type="button"
            aria-pressed={selected}
            disabled={!canFilter}
            onClick={() => onToggleTier(tier.id)}
            className={cn(tabClass(selected), count === 0 && !selected && "opacity-55")}
          >
            {tier.label}
            <span className="font-mono text-[10.5px] tabular-nums opacity-80">({count})</span>
          </button>
        );
      })}
    </div>
  );
}

function tabClass(selected: boolean): string {
  return cn(
    "inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-semibold transition-colors disabled:cursor-not-allowed",
    selected
      ? "bg-dc-surface-lowest text-dc-on-surface shadow-sm"
      : "text-dc-on-surface-variant hover:text-dc-on-surface",
    dc.focus,
  );
}

export default SeveritySummaryDeck;
