import { useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { useCommandCenter } from "@/hooks/useCommandCenter";
import {
  BackgroundFailureNotice,
  CommandCenterPageGate,
} from "@/components/command-center/CommandCenterPageGate";
import {
  PageStatusControls,
  StoreEyebrow,
} from "@/components/command-center/PageStatusControls";
import { StorePerformanceSection } from "@/components/command-center/performance/StorePerformanceSection";
import { buildStorePerformanceModel, figuresUpdatedAt } from "@/lib/storePerformance";
import { pulse } from "@/components/command-center/tokens";
import { cn } from "@/lib/utils";

/**
 * Store Performance — its own screen.
 *
 * This was Band 3 of the Command Center. It moved out because it is a place to
 * *read*, not a place to triage: a merchant comes here to understand what the
 * store earned and why, which needs a full width and room for the comparison
 * and composition to breathe. Wedged between a briefing and a KPI strip it was
 * three bands competing for one screen's attention.
 *
 * The section itself is unchanged, and it still reads the same payload and the
 * same reporting-period state as the rest of the product — moving a screen must
 * not fork a data contract.
 */
export default function StorePerformance() {
  return (
    <div data-page="store-performance" className={pulse.page}>
      <CommandCenterPageGate skeletonLabel="Loading store performance">
        {({ data, refreshing, refetch }) => (
          <PerformanceScreen data={data} refreshing={refreshing} refetch={refetch} />
        )}
      </CommandCenterPageGate>
    </div>
  );
}

function PerformanceScreen({
  data,
  refreshing,
  refetch,
}: {
  data: NonNullable<ReturnType<typeof useCommandCenter>["data"]>;
  refreshing: boolean;
  refetch: (force?: boolean) => void | Promise<unknown>;
}) {
  const { failure, selectedPeriod, selectPeriod } = useCommandCenter();
  const navigate = useNavigate();

  const performance = useMemo(
    () => buildStorePerformanceModel(data, { periodKey: selectedPeriod }),
    [data, selectedPeriod],
  );

  const stale = data.business_state?.presentation_status === "stale";

  return (
    <>
      {/*
        The section owns its own heading and controls — it was built to stand as
        one instrument, and it already states the period, comparison and figures
        timestamp. A page header above it would say all of that twice. This row
        adds only what the section cannot know: which store, and how fresh the
        underlying snapshot is.
      */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-dc-surface-high pb-2">
        <StoreEyebrow data={data} className={pulse.eyebrow} />
        <PageStatusControls
          data={data}
          refreshing={refreshing}
          onRefresh={() => void refetch(true)}
        />
      </div>

      <BackgroundFailureNotice failure={failure} onRetry={() => void refetch(true)} />

      <div className={cn(pulse.flat, "min-w-0 p-4 sm:p-5")}>
        <StorePerformanceSection
          model={performance}
          periodKey={selectedPeriod}
          onSelectPeriod={selectPeriod}
          periodPending={false}
          // Routes come from the findings themselves; this page never builds a
          // destination. Same handler the section had inside the Command Center.
          onOpenRoute={(route) => navigate(route)}
          onRefresh={() => void refetch(true)}
          refreshing={refreshing}
          level={1}
          lastUpdated={stale ? null : figuresUpdatedAt(data, performance.timezone)}
        />
      </div>

      {/*
        The bridge back to the work surface. Performance tells you what changed;
        the Command Center is where something is done about it. Stated as a
        sentence rather than a card, because it is navigation, not evidence.
      */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-dc-surface-high pt-3 text-[12px] text-dc-on-surface-variant">
        <span>Looking for what needs action first?</span>
        <Link
          to="/dashboard/overview?section=priority"
          className="inline-flex items-center gap-1 rounded font-semibold text-brand transition-colors hover:text-brand-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2"
        >
          Open Today's Priorities
          <ArrowRight className="h-3 w-3" aria-hidden="true" />
        </Link>
      </div>
    </>
  );
}
