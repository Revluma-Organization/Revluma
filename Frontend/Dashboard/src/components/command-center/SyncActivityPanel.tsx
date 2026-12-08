import { cn } from "@/lib/utils";
import { dc } from "./tokens";
import type { ActivityItem } from "@/lib/businessHealth";
import type { CommandCenterData } from "./types";

/**
 * Recent sync activity — the Drive reference's compact event list.
 *
 * Data source: the canonical `operational_activity` window (integration,
 * webhook, sync and finding events, already ordered newest-first by the
 * backend). Only the recorded events are listed; nothing is sampled or
 * simulated. When the contract is absent the panel falls back to the legacy
 * `activity` feed, and when both are empty it states that explicitly.
 */

const MAX_ROWS = 4;

const clockTime = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
};

interface SyncRow {
  id: string;
  label: string;
  detail: string | null;
  time: string;
}

function rowsFromActivity(items: ActivityItem[]): SyncRow[] {
  return items.slice(0, MAX_ROWS).map((item) => {
    const source = item.source?.trim();
    const label =
      source && source !== "unknown"
        ? source
        : typeof item.type === "string" ? item.type.replaceAll("_", " ") : "Activity";
    return {
      id: item.event_id,
      label,
      detail: item.title,
      time: clockTime(item.occurred_at),
    };
  });
}

function rowsFromLegacy(data: CommandCenterData): SyncRow[] {
  return data.activity.slice(0, MAX_ROWS).map((item) => ({
    id: item.id,
    label: item.type,
    detail: item.label,
    time: clockTime(item.occurred_at),
  }));
}

export function SyncActivityPanel({ data }: { data: CommandCenterData }) {
  const contract = data.operational_activity ?? null;
  const rows = contract ? rowsFromActivity(contract.items) : rowsFromLegacy(data);
  const total = contract ? contract.total : data.activity.length;

  return (
    <section
      id="sync-activity"
      aria-labelledby="sync-activity-heading"
      className="min-w-0 rounded-xl border border-dc-outline-variant bg-dc-surface-lowest"
    >
      <div className="flex items-center justify-between gap-2 px-4 py-3 sm:px-5">
        <h2
          id="sync-activity-heading"
          className="text-[13px] font-semibold text-dc-on-surface"
        >
          Recent sync activity
        </h2>
        <span className={cn(dc.mono, "text-dc-on-surface-variant")}>
          {total} {total === 1 ? "event" : "events"}
        </span>
      </div>

      {rows.length > 0 ? (
        <ul className="flex flex-col gap-1 px-3 pb-3 sm:px-4">
          {rows.map((row) => (
            <li
              key={row.id}
              className="flex items-center justify-between gap-3 rounded-md bg-dc-surface-low px-2.5 py-1.5"
            >
              <span className="min-w-0 truncate font-mono text-[11px] font-medium text-dc-on-surface">
                {row.label}
              </span>
              <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-dc-on-surface-variant">
                {row.time}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-4 pb-3.5 text-[11px] leading-4 text-dc-on-surface-variant sm:px-5">
          No recorded synchronization events in this window.
        </p>
      )}
    </section>
  );
}

export default SyncActivityPanel;
