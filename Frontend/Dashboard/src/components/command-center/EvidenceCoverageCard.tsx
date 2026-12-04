import { cn } from "@/lib/utils";
import { dc } from "./tokens";
import type { CommandCenterData, EvidenceResource } from "./types";

/**
 * Evidence coverage — the design's bottom-left card.
 *
 * One tile per covered resource domain, showing the resource name and how
 * recently it was successfully synchronized ("8m").
 *
 * The tile list is driven by `evidence.resources`, which is per *capability*
 * (orders, products, inventory, …), not the four marketing domains the design
 * happens to show. Tiles therefore carry the real capability label. Resources
 * that have never synchronized show "never" rather than a fabricated recency.
 */

export interface CoverageTile {
  id: string;
  label: string;
  recency: string;
  verified: boolean;
}

function shortRecency(value: string | null, now: Date): string {
  if (!value) return "never";
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return "never";
  const minutes = Math.max(0, Math.round((now.getTime() - then) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

export function resolveCoverageTiles(
  data: CommandCenterData,
  now: Date = new Date(),
): CoverageTile[] {
  const resources: EvidenceResource[] = data.evidence?.resources ?? [];
  return resources.map((resource) => ({
    id: resource.resource,
    label: resource.label || resource.resource,
    recency: shortRecency(resource.last_success_at, now),
    verified: resource.availability === "available",
  }));
}

export interface EvidenceCoverageCardProps {
  data: CommandCenterData;
  now?: Date;
  className?: string;
}

export function EvidenceCoverageCard({
  data,
  now = new Date(),
  className,
}: EvidenceCoverageCardProps) {
  const tiles = resolveCoverageTiles(data, now);
  const verified = tiles.filter((tile) => tile.verified).length;
  const total = tiles.length;
  const complete = total > 0 && verified === total;

  return (
    <section
      id="evidence-coverage"
      aria-labelledby="evidence-coverage-card-heading"
      className={cn(dc.surface, "min-w-0", className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 pb-1 pt-3.5">
        <h2
          id="evidence-coverage-card-heading"
          className="font-display text-[15px] font-bold leading-6 tracking-[-0.02em] text-dc-on-surface"
        >
          Evidence coverage
        </h2>
        {total > 0 ? (
          <span
            data-coverage-pill
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11.5px] font-medium tabular-nums",
              complete
                ? "bg-dc-success-container/70 text-dc-on-success-container"
                : "bg-dc-warning-container/70 text-dc-on-warning-container",
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                complete ? "bg-dc-success" : "bg-dc-warning",
              )}
            />
            {verified} / {total} verified
          </span>
        ) : (
          <span className="text-[11.5px] text-dc-on-surface-variant">No sources reported</span>
        )}
      </div>

      {total > 0 ? (
        <ul className="grid grid-cols-1 gap-2 px-5 pb-4 pt-3 sm:grid-cols-2">
          {tiles.map((tile) => (
            <li
              key={tile.id}
              className="flex items-center justify-between gap-3 rounded-md border border-dc-outline-variant bg-dc-surface-low/60 px-3 py-2"
            >
              <span className="min-w-0 truncate text-[12px] font-medium text-dc-on-surface">
                {tile.label}
              </span>
              <span
                className={cn(
                  dc.mono,
                  "shrink-0",
                  tile.verified ? "text-dc-on-success-container" : "text-dc-on-warning-container",
                )}
              >
                {tile.recency}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-5 pb-4 pt-2 text-[12.5px] leading-5 text-dc-on-surface-variant">
          No resources are reported, so coverage cannot be assessed.
        </p>
      )}
    </section>
  );
}

export default EvidenceCoverageCard;
