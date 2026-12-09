import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { useCommandCenter } from "@/hooks/useCommandCenter";
import { FAILURE_MESSAGES, RETRYABLE_KINDS } from "@/lib/commandCenterError";
import { PriorityQueueCard } from "@/components/command-center/PriorityQueueCard";
import { KpiStrip, type PulseMetric } from "@/components/command-center/KpiStrip";
import { PulsePanel, resolvePulseRows } from "@/components/command-center/PulsePanel";
import { VerifiedValueLedgerCard } from "@/components/command-center/VerifiedValueLedgerCard";
import { FirstLeakReceiptCard } from "@/components/command-center/FirstLeakReceiptCard";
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
 * Today's Brief and Store Performance used to be bands here. They are now their
 * own screens (`/dashboard/brief`, `/dashboard/performance`) because they answer
 * questions this page does not: *what happened today?* and *what is the money
 * doing?* The Command Center answers one question — *is anything broken, and
 * what do I do first?* — and keeping three narratives on one screen meant none
 * of them landed.
 *
 * Honesty contract (unchanged, and non-negotiable): no value is invented, no
 * trend is implied without a previous period in the payload, and "no findings"
 * is never presented as "healthy" unless every signal category was evaluated.
 */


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

  const [metric, setMetric] = useState<PulseMetric>("signals");

  const health = useMemo(() => (data ? resolveStoreHealth(data) : null), [data]);
  const kpiData = useMemo(() => (data ? resolvePulseRows(metric, data) : null), [data, metric]);
  const ordersKpi = useMemo(() => (data ? resolveOrdersKpi(data) : null), [data]);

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
  const hasStore = Boolean(data?.context?.store);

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
    // Sidebar deep links use `?section=`. Only the priority queue remains a
    // target on this page: the evidence and activity bands were removed, so
    // their old anchors (`signals`, `activity`, `briefing`, `evidence`,
    // `health`) deliberately resolve to nothing rather than scrolling to a
    // stale element id. The page keeps working when a bookmark carries one;
    // it simply has nowhere to go.
    if (selectedSection === "priority") {
      document.getElementById("priority-finding")?.scrollIntoView({ block: "start" });
    }
  }, [selectedFinding, selectedSection, data]);

  return (
    <div data-command-center className={cn(pulse.page, "pb-0")}>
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
      ) : data && kpiData ? (
        <>
          {/* ── Band 1: greeting ────────────────────────────────────────────
              The top of the page is one sentence, addressed to the merchant.

              This band used to carry the store domain, a page title, two
              status pills, a refresh button and a status banner. All of it was
              either redundant or duplicated something already on the page: the
              store is named in the sidebar, "Operational overview" is what the
              breadcrumb says, and the pills and banner restated facts that the
              KPI strip and the priority queue already state in context.

              One consequence to be honest about: the banner was the thing that
              said "data stale" in one place. That disclosure survives in the
              queue card ("Underlying store data is stale…"), in the KPI strip's
              coverage line, and in Data readiness — but it is no longer the
              first thing on the page. The page therefore opens as a greeting,
              which is what was asked for, and the state arrives with the
              numbers it qualifies.
          */}
          <header className="min-w-0">
            {/*
              The page still needs a top-level heading: a document that starts at
              `h2` gives screen-reader users no name for the page and no anchor
              for outline navigation. It is visually hidden rather than deleted,
              so the visible top of the page is only the greeting — which is what
              was asked for — without costing the page its identity. Every label
              that names this page ("Operational overview") still resolves.
            */}
            <h1 className="sr-only">Operational overview</h1>
            <p className="text-lg leading-7 text-dc-on-surface sm:text-xl sm:leading-8" data-greeting>
              <span className="font-semibold">{greeting.text}</span>
              <span className="text-dc-on-surface-variant">
                {" — "}
                {hasStore
                  ? greeting.period === "morning"
                    ? "here's your store at a glance."
                    : greeting.period === "afternoon"
                      ? "here's how the store is tracking."
                      : "here's the close of the day."
                  : // The store name used to sit above this line, so a merchant
                    // with nothing connected still knew why the page was empty.
                    // Without it, "here's your store at a glance" would describe
                    // a store that is not there. Say what is actually true.
                    "no store is connected yet, so there is nothing to show."}
              </span>
            </p>
          </header>

          {/* ── Band 2: scale ────────────────────────────────────────────── */}
          <KpiStrip data={data} health={health} selected={metric} onSelect={setMetric} />

          {/* ── Band 2b: Verified Fix & Resolution Timeline (Value Ledger) ─── */}
          <VerifiedValueLedgerCard
            ledger={data.verified_value_ledger}
            onMutated={() => void refetch(true)}
          />

          {/* ── Band 2c: First Leak Receipt (Two-Phase Fast Pass Onboarding) ── */}
          <FirstLeakReceiptCard receipt={data.first_leak_receipt} />

          {/* ── Bands 3–4: list and detail ──────────────────────────────────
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
