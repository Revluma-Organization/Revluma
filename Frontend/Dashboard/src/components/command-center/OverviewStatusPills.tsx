import { CheckCircle2, CircleAlert, Clock3, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { dc } from "./tokens";
import type { CommandCenterData } from "./types";

/**
 * The two status pills that sit on the Operational overview title row.
 *
 * - Readiness: how much of the evidence set is verified (`N / M sources verified`).
 *   Built from `evidence.resources` availability, so it can never claim more
 *   verification than the payload records.
 * - Snapshot: when the authoritative snapshot was generated, and whether it is
 *   syncing. The tone turns amber while a synchronization is in progress and
 *   red when no snapshot exists at all.
 */

const VERIFIED_AVAILABILITY = new Set(["available"]);

export interface ReadinessSummary {
  verified: number;
  total: number;
  complete: boolean;
}

export function readinessSummary(data: CommandCenterData): ReadinessSummary {
  const resources = data.evidence?.resources ?? [];
  const verified = resources.filter((resource) =>
    VERIFIED_AVAILABILITY.has(resource.availability),
  ).length;
  return { verified, total: resources.length, complete: resources.length > 0 && verified === resources.length };
}

function relativeSnapshot(value: string | null | undefined, now: Date): string | null {
  if (!value) return null;
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return null;
  const minutes = Math.max(0, Math.round((now.getTime() - then) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function ReadinessPill({
  data,
  className,
}: {
  data: CommandCenterData;
  className?: string;
}) {
  const { verified, total, complete } = readinessSummary(data);

  if (total === 0) {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1.5 rounded-md border border-dc-outline-variant bg-dc-surface-low px-2.5 py-1 text-[11.5px] font-medium text-dc-on-surface-variant",
          className,
        )}
      >
        <CircleAlert className="h-3.5 w-3.5" aria-hidden="true" />
        No sources reported
      </span>
    );
  }

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11.5px] font-medium tabular-nums",
        complete
          ? "border-dc-success-container bg-dc-success-container/70 text-dc-on-success-container"
          : "border-dc-warning-container bg-dc-warning-container/70 text-dc-on-warning-container",
        className,
      )}
    >
      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
      {verified} / {total} sources verified
    </span>
  );
}

export function SnapshotPill({
  data,
  refreshing = false,
  now = new Date(),
  className,
}: {
  data: CommandCenterData;
  refreshing?: boolean;
  now?: Date;
  className?: string;
}) {
  const syncing =
    refreshing ||
    data.integration?.overall_status === "synchronizing" ||
    data.integration?.synchronization?.state === "running" ||
    data.integration?.synchronization?.state === "in_progress";

  // A store that already completed a sync is only refreshing in the
  // background; its verified data stays usable, so say so.
  const previouslySynced = Boolean(
    data.integration?.store?.last_synced_at || data.evidence?.last_successful_sync_at,
  );

  const generatedAt =
    data.evidence?.snapshot_generated_at ?? data.business_state?.generated_at ?? null;
  const relative = relativeSnapshot(generatedAt, now);

  const tone = syncing
    ? "border-dc-info-container bg-dc-info-container/70 text-dc-on-info-container"
    : "border-dc-warning-container bg-dc-warning-container/70 text-dc-on-warning-container";

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11.5px] font-medium tabular-nums",
        tone,
        className,
      )}
    >
      {syncing ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
      ) : (
        <Clock3 className="h-3.5 w-3.5" aria-hidden="true" />
      )}
      {syncing
        ? previouslySynced ? "Refreshing data" : "Syncing now"
        : relative
          ? `Snapshot · ${relative}`
          : "Snapshot · unavailable"}
    </span>
  );
}

export default ReadinessPill;
