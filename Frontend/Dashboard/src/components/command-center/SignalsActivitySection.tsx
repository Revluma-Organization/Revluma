import { useMemo } from "react";
import { OperationalActivity } from "./CommandCenterSections";
import { SignalsTable } from "./SignalsTable";
import { selectQueueFindings } from "./findingDisplay";
import type { CommandCenterData } from "./types";

export interface SignalsActivitySectionProps {
  data: CommandCenterData;
}

/**
 * Stage 4 "Signals & Activity" section: the explorable detected-signals
 * table followed by the existing recorded-activity feed (reused untouched,
 * so its cursor pagination, anchors, and honesty states are preserved).
 */
export function SignalsActivitySection({ data }: SignalsActivitySectionProps) {
  const queue = useMemo(() => selectQueueFindings(data), [data]);
  const activityTotal = data.operational_activity?.total ?? data.activity.length;

  return (
    <section
      id="signals-activity"
      aria-labelledby="signals-activity-heading"
      className="min-w-0 space-y-4 border-t border-dc-outline-variant pt-5"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2
            id="signals-activity-heading"
            className="font-display text-[15px] font-bold leading-6 tracking-[-0.02em] text-dc-on-surface"
          >
            Signals &amp; Activity
          </h2>
          <p className="mt-0.5 text-[11.5px] leading-4 text-dc-on-surface-variant">
            Every detected signal with severity, verification, and evidence freshness — followed
            by the recorded operational activity feed.
          </p>
        </div>
        <span className="inline-flex items-center rounded-md border border-dc-outline-variant bg-dc-surface-low px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-dc-on-surface-variant">
          {queue.length} {queue.length === 1 ? "finding" : "findings"} · {activityTotal} recorded
        </span>
      </div>

      <SignalsTable data={data} />
      <OperationalActivity data={data} />
    </section>
  );
}

export default SignalsActivitySection;
