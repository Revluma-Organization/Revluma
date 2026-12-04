import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useCommandCenter } from "@/hooks/useCommandCenter";
import { OperationalBriefingSection } from "@/components/command-center/OperationalBriefingSection";
import {
  BackgroundFailureNotice,
  CommandCenterPageGate,
} from "@/components/command-center/CommandCenterPageGate";
import {
  PageStatusControls,
  StoreEyebrow,
} from "@/components/command-center/PageStatusControls";
import { resolveOperationalBriefing } from "@/lib/operationalBriefing";
import { pulse } from "@/components/command-center/tokens";
import { cn } from "@/lib/utils";

/**
 * Today's Brief — its own screen.
 *
 * This was Band 2 of the Command Center. It moved out because it answers a
 * question the Command Center does not: *what happened today, and what does it
 * mean?* The Command Center answers *is anything broken, and what do I do
 * first?* Keeping both on one page meant a merchant read two narratives stacked
 * on top of each other.
 *
 * Nothing about the brief itself changed in the move. The same
 * `OperationalBriefingSection` renders the same `rev-command-center-v1` payload,
 * so the brief cannot drift from the evidence it cites. The page supplies the
 * frame a standalone screen needs — heading level, store context, refresh — and
 * a way onward to the next action.
 */
export default function TodaysBrief() {
  return (
    <div data-page="todays-brief" className={pulse.page}>
      <CommandCenterPageGate skeletonLabel="Loading today's brief">
        {({ data, refreshing, refetch }) => (
          <BriefScreen data={data} refreshing={refreshing} refetch={refetch} />
        )}
      </CommandCenterPageGate>
    </div>
  );
}

function BriefScreen({
  data,
  refreshing,
  refetch,
}: {
  data: NonNullable<ReturnType<typeof useCommandCenter>["data"]>;
  refreshing: boolean;
  refetch: (force?: boolean) => void | Promise<unknown>;
}) {
  const { failure } = useCommandCenter();
  const navigate = useNavigate();

  /*
   * The next action is the brief's own recommendation, resolved by the same
   * function the brief uses — not a second guess made here. It is `null` when
   * the backend declined to name one, and that renders as nothing rather than a
   * button pointing at nowhere.
   */
  const next = useMemo(
    () => resolveOperationalBriefing(data, { failure: null }).assessment.primaryAction,
    [data],
  );

  return (
    <>
      {/*
        The store identity and the refresh control sit above the brief's own
        card. On the Command Center the page header carried these; a standalone
        screen has none, and a brief that does not say which store it describes
        is not a brief.
      */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <StoreEyebrow data={data} className={pulse.eyebrow} />
        <PageStatusControls
          data={data}
          refreshing={refreshing}
          onRefresh={() => void refetch(true)}
        />
      </div>

      <BackgroundFailureNotice failure={failure} onRetry={() => void refetch(true)} />

      <div className={cn(pulse.flat, "min-w-0 p-4 sm:p-5")}>
        <OperationalBriefingSection
          data={data}
          level={1}
          refreshing={refreshing}
          failure={failure}
          onRefresh={() => void refetch(true)}
        />
      </div>

      {next && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 border-t border-dc-surface-high pt-3">
          <p className="min-w-0 text-[12px] leading-5 text-dc-on-surface-variant">
            <span className="font-semibold text-dc-on-surface">Next: </span>
            {next.label}
          </p>
          <button
            type="button"
            onClick={() => navigate(next.href)}
            className="inline-flex min-h-8 shrink-0 cursor-pointer items-center rounded-md border border-dc-outline-variant bg-dc-surface-lowest px-3 text-[12px] font-semibold text-dc-on-surface transition-colors hover:bg-dc-surface-low focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2"
          >
            {next.kind === "review_priority" ? "Review the priority" : "Investigate with Rev"}
          </button>
        </div>
      )}
    </>
  );
}
