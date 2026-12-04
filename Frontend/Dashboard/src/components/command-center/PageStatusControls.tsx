import type { CommandCenterData } from "@/components/command-center/types";
import { ReadinessPill, SnapshotPill } from "@/components/command-center/OverviewStatusPills";
import { cn } from "@/lib/utils";

/**
 * The read controls shared by the screens that used to be bands inside the
 * Command Center.
 *
 * When Brief and Store Performance were sections of one page they inherited its
 * header — readiness, snapshot age, refresh. Standing alone they would each
 * restate those controls, and three slightly different versions is how a
 * product starts to look assembled rather than designed.
 *
 * Their own titles are *not* here: each section owns a heading written for its
 * content, and a second title above it would be the same words twice. What was
 * genuinely shared is this row.
 *
 * `data` is a prop, not a call to `useCommandCenter`. That hook owns its state
 * per call site, so calling it again here would start a second request and a
 * second copy of the payload — the page and its own header could then disagree
 * about which store they are describing.
 */
export function PageStatusControls({
  data,
  refreshing,
  onRefresh,
  className,
}: {
  data: CommandCenterData;
  refreshing: boolean;
  onRefresh: () => void;
  className?: string;
}) {
  return (
    <div className={cn("flex shrink-0 flex-wrap items-center gap-2", className)}>
      <ReadinessPill data={data} />
      <SnapshotPill data={data} refreshing={refreshing} />
      <button
        type="button"
        onClick={onRefresh}
        disabled={refreshing}
        aria-label={refreshing ? "Refreshing…" : "Refresh"}
        title="Refresh from your store"
        className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border border-dc-outline-variant bg-dc-surface-lowest text-dc-on-surface transition-colors hover:bg-dc-surface-low focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-55"
      >
        {refreshing && (
          <span role="status" className="sr-only">
            Refreshing…
          </span>
        )}
        <RefreshGlyph spinning={refreshing} />
      </button>
    </div>
  );
}

function RefreshGlyph({ spinning }: { spinning: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cn("h-3.5 w-3.5", spinning && "animate-spin motion-reduce:animate-none")}
    >
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M8 16H3v5" />
    </svg>
  );
}

/**
 * Which store a standalone screen is describing.
 *
 * Read from the same payload the screen renders, so a page can never label its
 * numbers with a different store than the one they came from.
 */
export function StoreEyebrow({ data, className }: { data: CommandCenterData; className?: string }) {
  const store = data.context?.store ?? null;
  return (
    <p className={className}>
      {store?.name ?? store?.shop_domain ?? "No store connected"}
    </p>
  );
}
