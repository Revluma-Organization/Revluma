import { cn } from "@/lib/utils";
import { cc } from "./tokens";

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
  note: string;
  countKey: keyof SeveritySummaryDeckProps["counts"];
  dotClass: string;
  meterClass: string;
  activeClass: string;
}[] = [
  {
    id: "critical_high",
    label: "Critical & High",
    note: "Requires immediate attention",
    countKey: "criticalHigh",
    dotClass: "bg-severity-critical",
    meterClass: "bg-severity-critical",
    activeClass: "bg-danger-soft",
  },
  {
    id: "medium",
    label: "Medium",
    note: "Should be reviewed soon",
    countKey: "medium",
    dotClass: "bg-severity-medium",
    meterClass: "bg-severity-medium",
    activeClass: "bg-warning-soft",
  },
  {
    id: "low",
    label: "Low & Watch",
    note: "Early signal to monitor",
    countKey: "low",
    dotClass: "bg-severity-low",
    meterClass: "bg-severity-low",
    activeClass: "bg-veil",
  },
];

/**
 * Compact severity distribution + filter.
 *
 * One surface instead of three floating cards: a proportional distribution
 * bar gives the queue an at-a-glance shape, and the three segments below are
 * the filter controls. Counts remain the real backend queue counts.
 */
export function SeveritySummaryDeck({
  counts,
  totalCount,
  activeTier,
  onToggleTier,
}: SeveritySummaryDeckProps) {
  const canFilter = totalCount > 0;
  const distributionTotal = counts.criticalHigh + counts.medium + counts.low;

  return (
    <div
      className="min-w-0 overflow-hidden rounded-2xl border border-line-soft bg-white"
      role="group"
      aria-label="Priority counts by severity"
    >
      <div aria-hidden="true" className="flex h-1 w-full bg-wash">
        {distributionTotal > 0 ? (
          TIERS.map((tier) => {
            const count = counts[tier.countKey];
            if (count <= 0) return null;
            return (
              <span
                key={tier.id}
                className={cn("h-full", tier.meterClass)}
                style={{ width: `${(count / distributionTotal) * 100}%` }}
              />
            );
          })
        ) : (
          <span className="h-full w-full bg-line-soft" />
        )}
      </div>

      <div className="grid divide-y divide-line-soft sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {TIERS.map((tier) => {
          const count = counts[tier.countKey];
          const isSelected = activeTier === tier.id;
          const content = (
            <>
              <span className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "h-2 w-2 shrink-0 rounded-full",
                      count > 0 ? tier.dotClass : "bg-deck-ghost",
                    )}
                  />
                  <span
                    className={cn(
                      "truncate text-[12.5px] font-semibold tracking-[-0.01em]",
                      isSelected ? "text-ink" : "text-ink-soft",
                    )}
                  >
                    {tier.label}
                  </span>
                </span>
                <span
                  className={cn(
                    "font-display text-xl font-bold leading-none tracking-[-0.02em] tabular-nums",
                    count > 0 ? "text-ink" : "text-ink-muted",
                  )}
                >
                  {count}
                </span>
              </span>
              <span className="mt-1.5 flex items-center justify-between gap-2">
                <span className="text-[11px] leading-4 text-ink-muted">{tier.note}</span>
                {isSelected && (
                  <span className="shrink-0 rounded-full bg-brand-mist px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-brand-deep">
                    Filtered
                  </span>
                )}
              </span>
            </>
          );

          const sharedClass = cn(
            "min-w-0 px-4 py-3.5 text-left transition-colors sm:px-5",
            isSelected ? tier.activeClass : "bg-white",
            canFilter && "cursor-pointer hover:bg-subtle",
            canFilter && cc.focus,
          );

          if (!canFilter) {
            return (
              <div key={tier.id} className={sharedClass}>
                {content}
              </div>
            );
          }

          return (
            <button
              key={tier.id}
              type="button"
              aria-pressed={isSelected}
              onClick={() => onToggleTier(tier.id)}
              className={sharedClass}
            >
              {content}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default SeveritySummaryDeck;