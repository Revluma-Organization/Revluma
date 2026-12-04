import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ChevronDown, RefreshCw } from "lucide-react";
import { useCommandCenter } from "@/hooks/useCommandCenter";
import { FAILURE_MESSAGES, RETRYABLE_KINDS } from "@/lib/commandCenterError";
import {
  EvidenceFreshness,
  HealthIndicators,
  OperationalBriefing,
} from "@/components/command-center/CommandCenterSections";
import { RecentSignalsPanel } from "@/components/command-center/RecentSignalsPanel";
import { SignalsTable } from "@/components/command-center/SignalsTable";
import { OperationalActivity } from "@/components/command-center/CommandCenterSections";
import { SyncActivityPanel } from "@/components/command-center/SyncActivityPanel";
import { PriorityQueueCard } from "@/components/command-center/PriorityQueueCard";
import { KpiStrip, type PulseMetric } from "@/components/command-center/KpiStrip";
import { buildStorePerformanceModel, figuresUpdatedAt } from "@/lib/storePerformance";
import { StorePerformanceSection } from "@/components/command-center/performance/StorePerformanceSection";
import { PulsePanel, resolvePulseRows } from "@/components/command-center/PulsePanel";
import { StatusBanner } from "@/components/command-center/StatusBanner";
import { resolvePulseStatus, syncedLabel } from "@/components/command-center/statusBoard";
import { ReadinessPill, SnapshotPill } from "@/components/command-center/OverviewStatusPills";
import { resolveStoreHealth } from "@/lib/storeHealth";
import { resolveOrdersKpi } from "@/components/command-center/ordersKpi";
import { pulse } from "@/components/command-center/tokens";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/authStore";
import { formatWelcomeGreeting } from "@/lib/commandCenterWelcome";

/**
 * Command Center — rebuilt to the dashboard-design skill's **Status board**
 * layout (named layout #3), with **List and detail** (#8) for the queue.
 *
 * Why those two, in the skill's own terms: the screen's question is "is
 * anything broken right now, and since when?". It is a monitoring surface, and
 * the skill records the classic KPI strip's failure mode as *"monitoring —
 * problems hide in the lists"*. So the page leads with a state banner, follows
 * with the queue the operator works in, and keeps the depth (briefing,
 * evidence, telemetry, activity) behind two disclosures instead of printing
 * nine panels at equal weight — which is the "shows everything, so nothing
 * lands" smell the skill's QA pass exists to catch.
 *
 * Reading order, and what each band answers:
 *
 *   1. Banner      — is anything broken, and since when?
 *   2. KPI strip   — how much, and is coverage trustworthy?
 *   3. Pulse       — where are the open issues concentrated?
 *   4. Queue       — what do I do first? (list) + pulse/concentration (detail)
 *   5. Disclosures — the evidence behind all of the above, on demand.
 *
 * Honesty contract (unchanged, and non-negotiable): no value is invented, no
 * trend is implied without a previous period in the payload, and "no findings"
 * is never presented as "healthy" unless every signal category was evaluated.
 */

type SectionId = "briefing" | "signals";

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
      className="flex flex-col gap-3 rounded-lg border border-dc-error/40 bg-dc-error-container/30 p-3.5 text-xs text-dc-on-error-container sm:flex-row sm:items-center sm:justify-between sm:px-4"
    >
      <div className="min-w-0">
        <p className="text-[13px] font-semibold">{message.title}</p>
        <p className="mt-1 max-w-3xl leading-5 opacity-90">{message.body}</p>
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
          className="inline-flex min-h-9 shrink-0 cursor-pointer items-center justify-center rounded-md border border-current/25 bg-dc-surface-lowest/70 px-3 text-xs font-semibold transition-colors hover:bg-dc-surface-lowest disabled:cursor-not-allowed disabled:opacity-55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2"
        >
          {retryEnabled ? "Try again" : "Waiting…"}
        </button>
      )}
    </div>
  );
}

/** A page-level disclosure: a quiet summary line that opens a deep panel. */
function Section({
  id,
  title,
  summary,
  defaultOpen = false,
  forceOpen = false,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  summary: string;
  defaultOpen?: boolean;
  forceOpen?: boolean;
  /** Lets the page remember which band is open (deep links, tests). */
  onToggle?: (open: boolean) => void;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const expanded = open || forceOpen;
  return (
    <section id={id} className="min-w-0 border-t border-dc-surface-high pt-1">
      <h2 className="min-w-0">
        <button
          type="button"
          onClick={() => {
            setOpen((value) => {
              onToggle?.(!value);
              return !value;
            });
          }}
          aria-expanded={expanded}
          aria-controls={`${id}-body`}
          className="group flex w-full cursor-pointer flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-md px-0.5 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2"
        >
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <span className="text-[13.5px] font-semibold text-dc-on-surface">{title}</span>
            <span className="text-[12px] text-dc-on-surface-variant">{summary}</span>
          </span>
          <ChevronDown
            className={cn(
              "h-4 w-4 shrink-0 text-dc-on-surface-variant transition-transform group-hover:text-dc-on-surface",
              expanded && "rotate-180",
            )}
            strokeWidth={1.5}
            aria-hidden="true"
          />
        </button>
      </h2>
      {expanded && (
        <div id={`${id}-body`} className="space-y-4 pb-6 pt-1">
          {children}
        </div>
      )}
    </section>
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
    selectedPeriod,
    selectPeriod,
  } = useCommandCenter();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const selectedFinding = searchParams.get("finding");
  const selectedSection = searchParams.get("section");

  const [metric, setMetric] = useState<PulseMetric>("signals");
  const [openSection, setOpenSection] = useState<SectionId | null>(null);

  // After a deep link expands its band, scroll on the next frame so the target
  // element exists in the DOM before `scrollIntoView` runs.
  useEffect(() => {
    if (!openSection) return;
    const timer = window.setTimeout(() => {
      const target = openSection === "signals" ? "signals-activity" : openSection === "briefing" ? "operational-digest" : null;
      if (target) document.getElementById(target)?.scrollIntoView({ block: "start" });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [openSection]);

  const health = useMemo(() => (data ? resolveStoreHealth(data) : null), [data]);
  const status = useMemo(() => (data ? resolvePulseStatus(data, health) : null), [data, health]);
  const kpiData = useMemo(() => (data ? resolvePulseRows(metric, data) : null), [data, metric]);
  const ordersKpi = useMemo(() => (data ? resolveOrdersKpi(data) : null), [data]);

  // Store Performance reads the same payload and the same period state as the
  // rest of the page. The model is pure and memoised on those two inputs only.
  const performance = useMemo(
    () => (data ? buildStorePerformanceModel(data, { periodKey: selectedPeriod }) : null),
    [data, selectedPeriod],
  );
  const authUser = useAuthStore((state) => state.user);

  // A greeting computed once at mount goes stale: leave the tab open past noon
  // and it still says "Good morning". The clock is re-read on an interval so
  // the salutation follows the merchant's actual time of day.
  const [clock, setClock] = useState<Date>(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const greeting = useMemo(
    () => formatWelcomeGreeting(authUser, data ?? null, clock),
    [authUser, data, clock],
  );

  const openFindings = health?.openFindings ?? [];
  const evaluation = data?.signal_evaluation ?? null;

  // Deep links: finding ids and nav sections scroll to the band that owns them.
  // The new layout moves the queue above the fold, so `section=priority` and
  // `?finding=` now land on the same element; the rest map onto disclosures,
  // which are opened before scrolling so the target actually exists.
  useEffect(() => {
    if (!data) return;
    if (selectedFinding && data.findings.some((finding) => finding.id === selectedFinding)) {
      document.getElementById("priority-finding")?.scrollIntoView({ block: "start" });
      return;
    }
    // Sidebar deep links use `?section=`; map each onto the band that owns it.
    // `openSection` expands a disclosure first — a scroll to an element inside a
    // collapsed <Section> would land on nothing.
    const sections: Record<string, { target: string; open?: SectionId }> = {
      priority: { target: "priority-finding" },
      signals: { target: "signals-activity", open: "signals" },
      activity: { target: "signals-activity", open: "signals" },
      briefing: { target: "operational-digest", open: "briefing" },
      evidence: { target: "evidence-card", open: "briefing" },
      health: { target: "evidence-card", open: "briefing" },
    };
    const entry = selectedSection ? sections[selectedSection] : undefined;
    if (!entry) return;
    if (entry.open) {
      setOpenSection(entry.open);
      return; // the expansion effect scrolls once the band exists
    }
    document.getElementById(entry.target)?.scrollIntoView({ block: "start" });
  }, [selectedFinding, selectedSection, data]);

  const reviewWorst = () => {
    document.getElementById("priority-finding")?.scrollIntoView({ block: "start" });
  };

  return (
    <div data-command-center className={pulse.page}>
      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>

      {failure && data && (
        <BriefingFailureBanner failure={failure} onRetry={() => void refetch(true)} />
      )}

      {loading && !data ? (
        <div aria-label="Loading operational briefing" role="status" className="space-y-4">
          <div className="h-[46px] w-full animate-pulse rounded-lg bg-dc-surface-low motion-reduce:animate-none" />
          <div className="h-9 w-64 animate-pulse rounded bg-dc-surface-low motion-reduce:animate-none" />
          <div className="h-[92px] animate-pulse rounded-lg border border-dc-outline-variant bg-dc-surface-lowest motion-reduce:animate-none" />
          <div className="grid gap-4 lg:grid-cols-12">
            <div className="h-[420px] animate-pulse rounded-lg border border-dc-outline-variant bg-dc-surface-lowest motion-reduce:animate-none lg:col-span-8" />
            <div className="h-[420px] animate-pulse rounded-lg border border-dc-outline-variant bg-dc-surface-lowest motion-reduce:animate-none lg:col-span-4" />
          </div>
          <span className="sr-only">
            Loading the authoritative business snapshot and integration evidence. No values are
            shown until evidence arrives.
          </span>
        </div>
      ) : data && status && kpiData ? (
        <>
          {/* ── Band 1: state ────────────────────────────────────────────────
              The whole page hangs off this line. Title and actions sit on the
              same baseline as the banner so the top of the page is one object,
              not a heading stacked on a card stacked on a strip. */}
          <header className="flex min-w-0 flex-wrap items-end justify-between gap-x-6 gap-y-3">
            <div className="min-w-0">
              <p className={pulse.eyebrow}>
                {data.context?.store?.name ??
                  data.context?.store?.shop_domain ??
                  "No store connected"}
              </p>
              {/*
                Order is store → title → greeting. An earlier attempt put the
                greeting between the eyebrow and the heading, which made a
                26px page title read like a caption under a sentence. The
                greeting now descends from the title as its supporting line.

                It is a separate <p>, never part of the <h1>: the heading's
                accessible name must stay the title, because a time-of-day
                salutation in a document outline is noise to a screen reader
                and breaks every label that names the page.

                No name is invented. `formatWelcomeGreeting` reads the
                authenticated profile and appends the merchant's name only when
                one is actually recorded, so it degrades to a bare "Good
                morning." rather than "Good morning, undefined".
              */}
              <h1 className="mt-0.5 font-display text-[24px] font-semibold leading-7 tracking-[-0.025em] text-dc-on-surface sm:text-[26px]">
                Operational overview
              </h1>
              <p
                className="mt-1 text-[12.5px] leading-5 text-dc-on-surface-variant"
                data-greeting
              >
                <span className="font-medium text-dc-on-surface">{greeting.text}</span>
                <span className="text-dc-on-surface-variant/85">
                  {" — "}
                  {greeting.period === "morning"
                    ? "here's your store at a glance."
                    : greeting.period === "afternoon"
                      ? "here's how the store is tracking."
                      : "here's the close of the day."}
                </span>
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2 pb-0.5">
              <ReadinessPill data={data} />
              <SnapshotPill data={data} refreshing={refreshing} />
              <button
                type="button"
                onClick={() => void refetch(true)}
                disabled={refreshing}
                aria-label={refreshing ? "Refreshing…" : "Refresh briefing"}
                title="Refresh the authoritative snapshot"
                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border border-dc-outline-variant bg-dc-surface-lowest text-dc-on-surface transition-colors hover:bg-dc-surface-low focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-55"
              >
                {refreshing && (
                  <span role="status" className="sr-only">
                    Refreshing…
                  </span>
                )}
                <RefreshCw
                  className={cn("h-3.5 w-3.5", refreshing && "animate-spin motion-reduce:animate-none")}
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              </button>
            </div>
          </header>

          <StatusBanner
            status={status}
            syncedLabel={syncedLabel(data)}
            onReview={status.attentionFindingId ? reviewWorst : undefined}
          />

          {/* ── Band 2: today's brief ──────────────────────────────────────
              The brief leads. It is the one thing a merchant should read
              first, so it sits above the KPI strip and the work queue rather
              than behind a disclosure at the bottom of the page. It keeps the
              wide column to itself: the summary, the figures and the
              developments all need a readable measure, and squeezing them into
              a rail next to the evidence panels was what made the old card
              feel like a widget instead of a briefing. */}
          <div className={cn(pulse.flat, "min-w-0 p-4 sm:p-5")}>
            <OperationalBriefing
              data={data}
              refreshing={refreshing}
              failure={failure}
              onRefresh={() => void refetch(true)}
            />
          </div>

          {/* ── Band 3: performance ────────────────────────────────────────
              The financial read: what the store earned, whether that moved,
              and what Revluma has verified about why. It sits directly under
              the brief because it is the question the brief raises ("trading
              above / below the previous period") and the KPI strip below it
              answers a different one — the *operational* state of the store
              (open issues, live orders, evidence coverage, signal evaluation,
              health). Those two grids never show the same figure. */}
          {performance && (
            <div className={cn(pulse.flat, "min-w-0 p-4 sm:p-5")}>
              <StorePerformanceSection
                model={performance}
                periodKey={selectedPeriod}
                onSelectPeriod={selectPeriod}
                periodPending={false}
                onOpenRoute={(route) => navigate(route)}
                onRefresh={() => void refetch(true)}
                refreshing={refreshing}
                lastUpdated={
                  data.business_state?.presentation_status === "stale"
                    ? null
                    : figuresUpdatedAt(data, performance.timezone)
                }
              />
            </div>
          )}

          {/* ── Band 3: scale ────────────────────────────────────────────── */}
          <KpiStrip data={data} health={health} selected={metric} onSelect={setMetric} />

          {/* ── Band 3 + 4: list and detail ────────────────────────────────
              The queue is the work surface, so it takes the wide column and is
              the only panel with any elevation. The rail answers "where are
              these concentrated?" without repeating the queue's rows. */}
          <div className="grid min-w-0 gap-4 lg:grid-cols-12 lg:items-start">
            <PriorityQueueCard
              data={data}
              title="Today's Priorities"
              refreshing={refreshing}
              onAskRev={(finding) => navigate(finding.investigation.route)}
              onInvestigate={(finding) => navigate(finding.investigation.route)}
              className={cn(pulse.raised, "border-dc-outline-variant lg:col-span-8")}
            />

            <div className="flex min-w-0 flex-col gap-3 lg:col-span-4">
              <PulsePanel
                metric={metric}
                metricLabel={
                  metric === "signals"
                    ? "Open issues by severity"
                    : metric === "coverage"
                      ? "Open issues by category"
                      : metric === "orders"
                        ? "Live orders"
                        : "Signal evaluation"
                }
                headline={
                  metric === "signals"
                    ? String(openFindings.length)
                    : metric === "coverage"
                      ? String(kpiData.total)
                      : metric === "orders"
                        ? ordersKpi && ordersKpi.value !== null
                          ? ordersKpi.value.toLocaleString()
                          : "—"
                        : evaluation
                          ? `${evaluation.summary.evaluated_count}/${evaluation.summary.total_signals}`
                          : "—"
                }
                caption={metric === "orders" && ordersKpi ? ordersKpi.title : kpiData.caption}
                rows={kpiData.rows}
                total={kpiData.total}
              />
            </div>
          </div>

          {/* ── Band 5: depth behind disclosure ────────────────────────────
              Everything below is supporting evidence. Collapsing it is the
              point: the skill's smell list calls out "a sentence under every
              KPI" and "cards stretched half-empty"; printing nine panels was
              exactly that. Each summary line carries the one fact worth
              reading without expanding. */}
          <div className="min-w-0 space-y-1 pt-2">
            {/* Open by default: the briefing carries the honest state labels
                (stale / partial / unknown) and the editorial headline, and a
                merchant should not have to click to learn their data is
                incomplete. The two sections below it are depth, so they start
                closed. */}
            <Section
              id="operational-digest"
              title="Evidence & readiness"
              defaultOpen
              forceOpen={openSection === "briefing"}
              onToggle={(next) => setOpenSection(next ? "briefing" : null)}
              summary={
                evaluation
                  ? `${evaluation.summary.evaluated_count}/${evaluation.summary.total_signals} signals · ${evaluation.period_days}d window`
                  : "No signal run recorded"
              }
            >
              <div className="grid min-w-0 gap-4 lg:grid-cols-12 lg:items-start">
                <div className="min-w-0 space-y-4 lg:col-span-7">
                  <section
                    id="evidence-card"
                    aria-label="Evidence and data readiness"
                    className={cn(pulse.flat, "min-w-0 p-4 sm:p-5")}
                  >
                    <HealthIndicators data={data} layout="stacked" embedded />
                  </section>
                  <EvidenceFreshness data={data} embedded />
                </div>
              </div>
              {evaluation && evaluation.signals.length > 0 && (
                <div className={cn(pulse.flat, "min-w-0 p-4 sm:p-5")}>
                  <RecentSignalsPanel evaluation={evaluation} layout="list" embedded />
                </div>
              )}
            </Section>

          </div>

          {/* ── Band 6: recorded activity ─────────────────────────────────
              Always visible, because it is where "system" activity is
              distinguished from merchant actions. That distinction is an
              honesty guarantee, not supporting depth, so it must not sit
              behind a disclosure the merchant has to find. */}
          <section
            id="signals-activity"
            aria-labelledby="signals-activity-heading"
            className="min-w-0 border-t border-dc-surface-high pt-4"
          >
            <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1 pb-3">
              <h2
                id="signals-activity-heading"
                className="text-[13.5px] font-semibold text-dc-on-surface"
              >
                Signals &amp; recorded activity
              </h2>
              <span className="text-[12px] tabular-nums text-dc-on-surface-variant">
                {evaluation
                  ? `${evaluation.summary.verified_findings_count} verified · ${evaluation.summary.not_detected_count} clear`
                  : "Evaluation unavailable"}
              </span>
            </div>
            <div className="grid min-w-0 gap-4 lg:grid-cols-12 lg:items-start">
              <div className="min-w-0 lg:col-span-7">
                <SignalsTable data={data} />
              </div>
              <div className="min-w-0 space-y-4 lg:col-span-5">
                <div className={cn(pulse.flat, "min-w-0 p-4 sm:p-5")}>
                  <OperationalActivity data={data} />
                </div>
                <div className={cn(pulse.flat, "min-w-0 p-4 sm:p-5")}>
                  <SyncActivityPanel data={data} />
                </div>
              </div>
            </div>
          </section>

          {/* No page-level "Ask Rev" action: the queue already owns the
              hand-off per finding, and a second entry point competing with it
              would (a) add an action to the empty state, which must offer
              none, and (b) imply the page has one canonical thing to ask
              about when it has several. */}
        </>
      ) : failure ? (
        <BriefingFailureBanner failure={failure} onRetry={() => void refetch(false)} />
      ) : !loading ? (
        <section className={cn(pulse.flat, "p-6")}>
          <h2 className="text-[15px] font-semibold text-dc-on-surface">
            No operational briefing is available
          </h2>
          <p className="mt-2 max-w-prose text-[12.5px] leading-5 text-dc-on-surface-variant">
            No business information is asserted. Connect or synchronize an authorized store before
            relying on this workspace.
          </p>
        </section>
      ) : null}
    </div>
  );
}
