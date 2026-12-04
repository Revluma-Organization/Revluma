import { cn } from "@/lib/utils";
import { dc } from "./tokens";
import type { CommandCenterData } from "./types";
import type { ActivityItem } from "@/lib/businessHealth";

/**
 * Sync telemetry — the design's bottom-right card.
 *
 * The design shows `abandoned_checkouts  200 OK  11:40 PM`. That is an HTTP
 * status row, which this contract never carries; the payload has *sync domain*
 * events with a lifecycle status (`succeeded`, `failed`, `degraded`).
 *
 * So each row is a recorded sync event: the domain (or event type) on the
 * left, the real status on the middle, and the wall-clock time on the right.
 * No `200` is invented — the status text is exactly what the backend recorded,
 * colour-coded by outcome. The `N events` count is the contract's own total.
 */

const MAX_ROWS = 4;

const STATUS_TONE: Record<string, string> = {
  succeeded: "text-dc-on-success-container",
  completed: "text-dc-on-success-container",
  degraded: "text-dc-on-warning-container",
  failed: "text-dc-on-error-container",
  error: "text-dc-on-error-container",
};

const STATUS_LABEL: Record<string, string> = {
  succeeded: "OK",
  completed: "OK",
  degraded: "DEGRADED",
  failed: "FAILED",
  error: "ERROR",
};

export interface SyncTelemetryRow {
  id: string;
  label: string;
  status: string;
  statusLabel: string;
  tone: string;
  time: string;
}

function clockTime(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "—";
  return parsed.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
}

/** Domain name out of a sync event, falling back to the event type. */
function rowLabel(item: ActivityItem): string {
  if (item.category === "sync") {
    const match = /for ([a-z0-9_.]+)/i.exec(item.title);
    if (match) return match[1];
  }
  return item.type || item.category;
}

export function resolveSyncTelemetry(
  activity: CommandCenterData["operational_activity"],
): SyncTelemetryRow[] {
  if (!activity?.items?.length) return [];
  const syncEvents = activity.items.filter((item) => item.category === "sync");

  return syncEvents.slice(0, MAX_ROWS).map((item) => {
    const status = (item.status ?? "").toLowerCase();
    return {
      id: item.event_id,
      label: rowLabel(item),
      status,
      statusLabel: STATUS_LABEL[status] ?? (item.status ?? "—").toUpperCase(),
      tone: STATUS_TONE[status] ?? "text-dc-on-surface-variant",
      time: clockTime(item.occurred_at),
    };
  });
}

export interface SyncTelemetryCardProps {
  data: CommandCenterData;
  className?: string;
}

export function SyncTelemetryCard({ data, className }: SyncTelemetryCardProps) {
  const rows = resolveSyncTelemetry(data.operational_activity);
  const total = data.operational_activity?.total ?? rows.length;

  return (
    <section
      id="sync-telemetry"
      aria-labelledby="sync-telemetry-heading"
      className={cn(dc.surface, "min-w-0", className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 pb-1 pt-3.5">
        <h2
          id="sync-telemetry-heading"
          className="font-display text-[15px] font-bold leading-6 tracking-[-0.02em] text-dc-on-surface"
        >
          Sync telemetry
        </h2>
        <span className={cn(dc.mono, "text-dc-on-surface-variant")}>
          {total} event{total === 1 ? "" : "s"}
        </span>
      </div>

      {rows.length > 0 ? (
        <dl className="divide-y divide-dc-surface-high px-5 pb-3 pt-1">
          {rows.map((row) => (
            <div key={row.id} className="flex items-center justify-between gap-3 py-2">
              <dt className="min-w-0 truncate font-mono text-[12px] font-medium text-dc-on-surface">
                {row.label}
              </dt>
              <dd className="flex shrink-0 items-center gap-3">
                <span className={cn(dc.mono, "font-semibold", row.tone)}>{row.statusLabel}</span>
                <span className={cn(dc.mono, "min-w-[58px] text-right text-dc-on-surface-variant")}>
                  {row.time}
                </span>
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="px-5 pb-4 pt-2 text-[12.5px] leading-5 text-dc-on-surface-variant">
          No synchronization events are recorded in this window.
        </p>
      )}
    </section>
  );
}

export default SyncTelemetryCard;
