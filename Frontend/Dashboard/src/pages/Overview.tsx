import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useCommandCenter } from "@/hooks/useCommandCenter";
import { FAILURE_MESSAGES, RETRYABLE_KINDS } from "@/lib/commandCenterError";
import {
  EvidenceFreshness,
  HealthIndicators,
  OperationalBriefing,
} from "@/components/command-center/CommandCenterSections";
import { EvidenceCoverageCard } from "@/components/command-center/EvidenceCoverageCard";
import { RecentSignalsPanel } from "@/components/command-center/RecentSignalsPanel";
import { SignalsActivitySection } from "@/components/command-center/SignalsActivitySection";
import { SyncActivityPanel } from "@/components/command-center/SyncActivityPanel";
import { LeakRiskBreakdown } from "@/components/command-center/LeakRiskBreakdown";
import { OverviewTitleRow } from "@/components/command-center/OverviewTitleRow";
import { PriorityQueueCard } from "@/components/command-center/PriorityQueueCard";
import { StoreHealthPulse, resolvePulseSeries, resolvePulseWindow } from "@/components/command-center/StoreHealthPulse";
import { SyncTelemetryCard } from "@/components/command-center/SyncTelemetryCard";
import { resolveStoreHealth } from "@/lib/storeHealth";
import { cc, dc } from "@/components/command-center/tokens";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/authStore";

function BriefingFailureBanner({
  failure,
  onRetry,
}: {
  failure: NonNullable<ReturnType<typeof useCommandCenter>["failure"]>;
  onRetry: () => void;
}) {
  const message = FAILURE_MESSAGES[failure.kind];
  const [retryWaiting, setRetryWaiting] = useState<number>(() =>
    failure.kind === "rate_limited" && failure.retryAfterSeconds != null
      ? failure.retryAfterSeconds
      : 0,
  );

  useEffect(() => {
    if (failure.kind !== "rate_limited" || failure.retryAfterSeconds == null) {
      setRetryWaiting(0);
      return;
    }
    setRetryWaiting(failure.retryAfterSeconds);
    const tick = window.setInterval(() => setRetryWaiting((v) => (v > 0 ? v - 1 : 0)), 1000);
    return () => window.clearInterval(tick);
  }, [failure]);

  const canRetry = RETRYABLE_KINDS.has(failure.kind) || failure.kind === "rate_limited";
  const retryEnabled = canRetry && (failure.kind !== "rate_limited" || retryWaiting === 0);

  return (
    <div
      role="alert"
      aria-label={message.title}
      className={cn(
        cc.surface,
        "flex flex-col gap-3 border-[#FECACA] bg-[#FEF2F2] p-4 text-xs text-[#991B1B] sm:flex-row sm:items-center sm:justify-between sm:px-5",
      )}
    >
      <div className="min-w-0">
        <p className="font-semibold text-[#B42318]">{message.title}</p>
        <p className="mt-1 max-w-3xl leading-5 text-[#7F1D1D]">{message.body}</p>
        {failure.kind === "rate_limited" && retryWaiting > 0 && (
          <p className="mt-1 font-semibold tabular-nums" role="status">
            Retry available in {retryWaiting}s.
          </p>
        )}
        {failure.kind === "not_found" && (
          <p className="mt-1 font-semibold">
            Switch workspace in the top bar, or open Integrations to connect a store.
          </p>
        )}
      </div>
      {canRetry && (
        <button
          type="button"
          onClick={onRetry}
          disabled={!retryEnabled}
          className={cc.secondary}
        >
          {retryEnabled ? "Try again" : "Waiting…"}
        </button>
      )}
    </div>
  );
}

export default function Overview() {
  const {
    data,
    loading,
    refreshing,
    failure,
    announcement,
    refetch,
  } = useCommandCenter();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const selectedFinding = searchParams.get("finding");
  const selectedSection = searchParams.get("section");

  const health = data ? resolveStoreHealth(data) : null;
  const openFindings = health?.openFindings ?? [];
  const merchantName = useAuthStore((state) => state.user?.full_name || state.user?.email || "");
  const ordersMetric = data?.metrics.find((metric) => metric.id === "orders_today" || metric.id === "net_orders");
  const ordersValue =
    ordersMetric && typeof ordersMetric.value === "number" && ordersMetric.availability === "available"
      ? ordersMetric.value
      : null;
  const pulseWindow = data ? resolvePulseWindow(data) : null;

  useEffect(() => {
    if (!data) return;
    if (selectedFinding && data.findings.some((finding) => finding.id === selectedFinding)) {
      document.getElementById("priority-finding")?.scrollIntoView({ block: "start" });
      return;
    }
    const sections: Record<string, string> = {
      priority: "priority-finding",
      signals: "signals-activity",
      briefing: "operational-briefing-heading",
      activity: "operational-activity-heading",
      evidence: "evidence-heading",
      health: "business-health-heading",
    };
    const target = selectedSection && sections[selectedSection];
    if (target) {
      // The Signals & Activity section renders whenever data exists, so the
      // signals deep link never dead-ends (no evaluated-signals fallback).
      document.getElementById(target)?.scrollIntoView({ block: "start" });
    }
  }, [selectedFinding, selectedSection, data]);

  return (
    <div data-command-center className={cc.page}>
      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>

      {failure && data && (
        <BriefingFailureBanner failure={failure} onRetry={() => void refetch(true)} />
      )}

      {loading && !data ? (
        <div aria-label="Loading operational briefing" role="status" className="space-y-4">
          <div className="h-9 w-72 animate-pulse rounded bg-dc-surface-high motion-reduce:animate-none" />
          <div className="grid gap-4 lg:grid-cols-12">
            <div className="h-[344px] animate-pulse rounded-xl border border-dc-outline-variant bg-dc-surface-lowest motion-reduce:animate-none lg:col-span-8" />
            <div className="h-[344px] animate-pulse rounded-xl border border-dc-outline-variant bg-dc-surface-lowest motion-reduce:animate-none lg:col-span-4" />
          </div>
          <div className="h-[420px] animate-pulse rounded-xl border border-dc-outline-variant bg-dc-surface-lowest motion-reduce:animate-none" />
          <span className="sr-only">
            Loading the authoritative business snapshot and integration evidence. No values are
            shown until evidence arrives.
          </span>
        </div>
      ) : data ? (
        <>
          {/* The title row carries the greeting, the snapshot pills, the last
              successful synchronization and the real refresh action — the
              design's sticky context bar replaces the old welcome section. */}
          <header className="min-w-0">
            <OverviewTitleRow
              data={data}
              openFindings={openFindings.length}
              merchantName={merchantName ?? ""}
              refreshing={refreshing}
              onRefresh={() => void refetch(true)}
            />
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span
                title="Last successful synchronization"
                className={cn(dc.mono, "text-dc-on-surface-variant")}
              >
                {data.evidence?.last_successful_sync_at
                  ? `Last synchronized: ${new Date(data.evidence.last_successful_sync_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`
                  : "Last synchronized: not recorded"}
              </span>
              <span aria-hidden="true" className="h-3 w-px bg-dc-outline-variant" />
              <span className={cn(dc.mono, "text-dc-on-surface-variant")}>
                {data.context?.store?.shop_domain ?? data.context?.store?.name ?? "No store connected"}
              </span>
            </div>
          </header>

          {/* ROW 1: health & pulse (8 cols) + leak & risk breakdown (4 cols). */}
          <div className="grid gap-4 lg:grid-cols-12">
            <StoreHealthPulse
              health={health}
              series={
                health && pulseWindow
                  ? resolvePulseSeries(health, pulseWindow)
                  : { points: [], findingsInWindow: 0, ordersValue: null, maxCount: 1, start: new Date(), days: 0, fromContract: false }
              }
              ordersValue={ordersValue}
              windowLabel={pulseWindow ? `${pulseWindow.days}d` : "14d"}
              className="lg:col-span-8"
            />
            <LeakRiskBreakdown
              findings={openFindings}
              totalCategories={data.signal_evaluation?.summary.total_signals ?? null}
              evaluatedCategories={data.signal_evaluation?.summary.evaluated_count ?? null}
              className="lg:col-span-4"
            />
          </div>

          {/* ROW 2: the priority queue, full width. */}
          <PriorityQueueCard
            data={data}
            title="Today's Priorities"
            refreshing={refreshing}
            onAskRev={(finding) => navigate(finding.investigation.route)}
            onInvestigate={(finding) => navigate(finding.investigation.route)}
          />

          {/* ROW 3: evidence coverage + sync telemetry. */}
          <div className="grid gap-4 lg:grid-cols-12">
            <EvidenceCoverageCard data={data} className="lg:col-span-6" />
            <SyncTelemetryCard data={data} className="lg:col-span-6" />
          </div>

          {/* ROW 4: the operational briefing digest. */}
          <section
            className={cn(dc.surface, "min-w-0")}
            aria-labelledby="briefing-digest-heading"
          >
            <h2 id="briefing-digest-heading" className="sr-only">
              Operational briefing and supporting intelligence
            </h2>
            <div className="grid gap-4 p-4 sm:p-5 lg:grid-cols-12">
              <div className="min-w-0 space-y-4 lg:col-span-7">
                <OperationalBriefing
                  data={data}
                  refreshing={refreshing}
                  failure={failure}
                  onRefresh={() => void refetch(true)}
                />
                {data.signal_evaluation && data.signal_evaluation.signals.length > 0 && (
                  <RecentSignalsPanel evaluation={data.signal_evaluation} layout="list" embedded />
                )}
              </div>
              <div className="min-w-0 space-y-4 lg:col-span-5">
                <section
                  id="evidence-card"
                  aria-label="Evidence and data readiness"
                  className="min-w-0 rounded-xl border border-dc-outline-variant bg-dc-surface-lowest"
                >
                  <HealthIndicators data={data} layout="stacked" embedded />
                </section>
                <EvidenceFreshness data={data} embedded />
                <SyncActivityPanel data={data} />
              </div>
            </div>
          </section>

          <SignalsActivitySection data={data} />

        </>
      ) : failure ? (
        <BriefingFailureBanner failure={failure} onRetry={() => void refetch(false)} />
      ) : !loading ? (
        <section className={cn(cc.surface, "p-6")}>
          <h2 className={cc.sectionTitle}>No operational briefing is available</h2>
          <p className={cn("mt-2", cc.metadata)}>
            No business information is asserted. Connect or synchronize an authorized store
            before relying on this workspace.
          </p>
        </section>
      ) : null}
    </div>
  );
}
