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

/**
 * The greeting used to be the literal string "Good evening", which is wrong for
 * most of the working day. Derive it from the clock instead, and fall back to a
 * time-neutral sentence when the hour is unknown (SSR / tests without a clock).
 */
export function greetingFor(now: Date): string {
  const hour = now.getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

function summarySentence(
  openFindings: number,
  storedomain: string | null,
  merchantName: string,
  now: Date,
): string {
  const owner = merchantName?.trim() || "there";
  const greeting = greetingFor(now);
  if (openFindings === 0) {
    return `${greeting}, ${owner} — no verified findings currently require triage.`;
  }
  const noun = openFindings === 1 ? "finding requires" : "findings require";
  const where = storedomain ? ` across ${storedomain}` : " across your store";
  return `${greeting}, ${owner} — ${openFindings} verified ${noun} triage${where}.`;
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
          {summarySentence(openFindings, shopDomain, merchantName, now)}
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
