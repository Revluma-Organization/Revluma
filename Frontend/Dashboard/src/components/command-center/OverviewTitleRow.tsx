import { RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { ReadinessPill, SnapshotPill } from "./OverviewStatusPills";
import type { CommandCenterData } from "./types";
import { relativeTime } from "./findingDisplay";

/**
 * Title row for the Operational overview page.
 *
 * Layout mirrors the design: a large display headline with a one-line triage
 * summary on the left, and the two status pills on the right.
 *
 * The summary sentence is composed from recorded values only — the open
 * verified-finding count and the number of source resources. When the store is
 * not connected, or nothing has been evaluated, the sentence says that instead
 * of implying a healthy store.
 */
export interface OverviewTitleRowProps {
  data: CommandCenterData;
  openFindings: number;
  merchantName: string;
  refreshing?: boolean;
  now?: Date;
  onRefresh?: () => void;
  className?: string;
}

function summarySentence(openFindings: number, storedomain: string | null, merchantName: string): string {
  const owner = merchantName?.trim() || "there";
  if (openFindings === 0) {
    return `Good evening, ${owner} — no verified findings currently require triage.`;
  }
  const noun = openFindings === 1 ? "finding requires" : "findings require";
  const where = storedomain ? ` across ${storedomain}` : " across your store";
  return `Good evening, ${owner} — ${openFindings} verified ${noun} triage${where}.`;
}

export function OverviewTitleRow({
  data,
  openFindings,
  merchantName,
  refreshing = false,
  now = new Date(),
  onRefresh,
  className,
}: OverviewTitleRowProps) {
  const shopDomain = data.context?.store?.shop_domain ?? data.context?.store?.name ?? null;
  const lastSync = data.evidence?.last_successful_sync_at;

  return (
    <div className={cn("flex flex-wrap items-start justify-between gap-x-6 gap-y-3", className)}>
      <div className="min-w-0">
        <h1 className="font-display text-[26px] font-bold leading-9 tracking-[-0.03em] text-dc-on-surface sm:text-[28px]">
          Operational overview
        </h1>
        <p className="mt-1 text-[13.5px] leading-5 text-dc-on-surface-variant">
          {summarySentence(openFindings, shopDomain, merchantName)}
          {lastSync ? (
            <span className="text-dc-on-surface-variant/75"> Last synchronized {relativeTime(lastSync)}.</span>
          ) : null}
        </p>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <ReadinessPill data={data} />
        <SnapshotPill data={data} refreshing={refreshing} now={now} />
        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            aria-label={refreshing ? "Refreshing…" : "Refresh briefing"}
            title="Refresh the authoritative snapshot"
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border border-dc-outline-variant bg-dc-surface-lowest text-dc-on-surface transition-colors hover:bg-dc-surface-low disabled:cursor-not-allowed disabled:opacity-55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2"
          >
            {refreshing && (
              <span role="status" className="sr-only">
                Refreshing…
              </span>
            )}
            <RefreshCw
              className={cn("h-3.5 w-3.5", refreshing && "animate-spin motion-reduce:animate-none")}
              aria-hidden="true"
            />
          </button>
        )}
      </div>
    </div>
  );
}

export default OverviewTitleRow;
