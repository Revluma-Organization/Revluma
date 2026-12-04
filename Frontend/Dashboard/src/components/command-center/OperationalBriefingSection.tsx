import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import type { CommandCenterFailure } from "@/lib/commandCenterError";
import {
  briefDateLabel,
  buildBriefModel,
  type BriefDevelopment,
} from "@/lib/briefPresentation";
import { resolveOperationalBriefing, type OperationalBriefingTone } from "@/lib/operationalBriefing";
import { cn } from "@/lib/utils";
import { investigationRoute } from "@/lib/workspaceNavigation";
import { cc } from "./tokens";
import type { CommandCenterData } from "./types";

export interface OperationalBriefingSectionProps {
  data: CommandCenterData;
  refreshing?: boolean;
  failure?: CommandCenterFailure | null;
  nowOverride?: Date;
  onRefresh?: () => void | Promise<void>;
}

const TONE_TEXT: Record<OperationalBriefingTone, string> = {
  positive: "text-success",
  progress: "text-brand",
  attention: "text-warning",
  negative: "text-danger",
  neutral: "text-ink-muted",
};

const TONE_BADGE: Record<OperationalBriefingTone, string> = {
  positive: "border-success-line bg-success-soft text-success",
  progress: "border-brand-line bg-brand-mist text-brand",
  attention: "border-warning-line bg-warning-soft text-warning",
  negative: "border-danger-line bg-danger-soft text-danger",
  neutral: "border-line bg-workspace text-ink-steel",
};

/** A left rule is how this card marks kind without relying on colour alone. */
const TONE_RULE: Record<OperationalBriefingTone, string> = {
  positive: "bg-success-bright",
  progress: "bg-brand",
  attention: "bg-warning-strong",
  negative: "bg-danger-strong",
  neutral: "bg-ink-faint",
};

const REFRESH_FEEDBACK_MS = 4_000;

function useBriefingNavigation() {
  const inRouter = useInRouterContext();
  const navigate = useNavigate();

  return (route: string) => {
    if (!inRouter) {
      window.location.assign(route);
      return;
    }
    if (!route.startsWith("/dashboard/rev-intell")) {
      navigate(route);
      return;
    }
    const current = new URL(window.location.href);
    const finding = new URL(route, current.origin).searchParams.get("finding");
    if (finding && /^[0-9a-f-]{36}$/i.test(finding)) {
      current.searchParams.set("finding", finding);
    }
    navigate(investigationRoute(route, `${current.pathname}${current.search}${current.hash}`));
  };
}

function DevelopmentRow({
  development,
  onOpen,
}: {
  development: BriefDevelopment;
  onOpen: (route: string) => void;
}) {
  const interactive = Boolean(development.route);
  const content = (
    <>
      <span
        aria-hidden="true"
        className={cn("absolute inset-y-2.5 left-0 w-[3px] rounded-full", TONE_RULE[development.tone])}
      />
      <span className="flex min-w-0 flex-col gap-0.5 pl-3">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span
            className={cn(
              "inline-flex shrink-0 items-center rounded-full border px-1.5 py-px text-[10px] font-semibold uppercase tracking-[0.04em]",
              TONE_BADGE[development.tone],
            )}
          >
            {development.badgeLabel}
          </span>
          <span className="text-[13px] font-semibold leading-snug text-dc-on-surface">
            {development.title}
          </span>
        </span>
        <span className="text-[12px] leading-[1.5] text-dc-on-surface-variant">
          {development.explanation}
        </span>
        {development.timeLabel && (
          <span
            className="mt-0.5 text-[10.5px] text-dc-on-surface-variant/80"
            title={development.exactTimeTitle ?? undefined}
          >
            {development.timeLabel}
          </span>
        )}
      </span>
      {interactive && (
        <span className="mt-1 inline-flex items-center gap-1 pl-3 text-[11.5px] font-semibold text-brand">
          {development.actionLabel ?? "Take a closer look"}
          <ArrowRight className="h-3 w-3" aria-hidden="true" />
        </span>
      )}
    </>
  );

  if (!interactive) {
    return (
      <li className="relative min-w-0 py-2.5 first:pt-0 last:pb-0">{content}</li>
    );
  }

  return (
    <li className="relative min-w-0 py-2.5 first:pt-0 last:pb-0">
      <button
        type="button"
        onClick={() => onOpen(development.route!)}
        className={cn(
          "group relative block w-full min-w-0 cursor-pointer rounded-md text-left transition-colors hover:bg-dc-surface-low",
          cc.focus,
        )}
      >
        {content}
      </button>
    </li>
  );
}

export function OperationalBriefingSection({
  data,
  refreshing = false,
  failure = null,
  nowOverride,
  onRefresh,
}: OperationalBriefingSectionProps) {
  const openRoute = useBriefingNavigation();

  // Track manual briefing refresh completion honestly (only after backend settles).
  const [refreshFeedback, setRefreshFeedback] = useState<"succeeded" | "failed" | null>(null);
  const [expanded, setExpanded] = useState(false);
  const refreshRequestedRef = useRef(false);
  const prevRefreshingRef = useRef(refreshing);

  useEffect(() => {
    const wasRefreshing = prevRefreshingRef.current;
    prevRefreshingRef.current = refreshing;
    if (wasRefreshing && !refreshing && refreshRequestedRef.current) {
      refreshRequestedRef.current = false;
      setRefreshFeedback(failure ? "failed" : "succeeded");
    }
  }, [refreshing, failure]);

  useEffect(() => {
    if (!refreshFeedback) return;
    const timer = window.setTimeout(() => setRefreshFeedback(null), REFRESH_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [refreshFeedback]);

  const handleRefresh = () => {
    if (!onRefresh || refreshing) return;
    refreshRequestedRef.current = true;
    setRefreshFeedback(null);
    void onRefresh();
  };

  const briefing = resolveOperationalBriefing(data, { failure, now: nowOverride });
  const model = buildBriefModel(data, briefing, { now: nowOverride });
  const { assessment, context } = briefing;
  const dateLabel = briefDateLabel(context.timezone, nowOverride);

  // States in which there is no story to tell. Saying "nothing happened" when
  // we simply cannot see is a lie, so each gets its own sentence.
  const unreadable = ["insufficient_evidence", "unavailable", "investigating"].includes(
    assessment.state,
  );

  // A connected store is not the same as fully verified evidence. The brief
  // still has to say so in plain words once the technical coverage panel is
  // gone, otherwise "no major issue established" reads as an all-clear.
  const verifiedSources = context.categories.filter((c) => c.tone === "positive").length;
  const totalSources = context.categories.length;
  const gapsInEvidence =
    assessment.dataQuality === "partial" ||
    (totalSources > 0 && verifiedSources < totalSources);
  // Say what is actually true. Every source verified but the store still
  // reporting partial coverage means a non-source restriction (unproven
  // webhook delivery, say) — that must never be described as "couldn't be
  // read", because the merchant would go looking for a problem that isn't one.
  let partialNote: string | null = null;
  if (!unreadable && gapsInEvidence) {
    if (totalSources > 0 && verifiedSources < totalSources) {
      partialNote = `Based on ${verifiedSources} of ${totalSources} sources. Part of your store couldn't be read, so this picture may be incomplete.`;
    } else if (totalSources > 0) {
      partialNote = `Covering all ${totalSources} sources. Some store capabilities are still unconfirmed, so this picture may be incomplete.`;
    } else {
      partialNote = "Part of your store couldn't be read, so this picture may be incomplete.";
    }
  }


  const summaryParagraph = unreadable
    ? assessment.noFindingsNote ?? assessment.summary
    : assessment.summary;

  return (
    <section aria-labelledby="today-brief-heading" className="min-w-0">
      <div className={cn(cc.surface, "min-w-0 overflow-hidden")}>
        {/* ── Heading ─────────────────────────────────────────────── */}
        <div className="flex flex-wrap items-end justify-between gap-2 px-4 pb-3 pt-4 sm:px-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 shrink-0 text-dc-primary" aria-hidden="true" />
              <h2
                id="today-brief-heading"
                className="text-[15px] font-semibold tracking-[-0.01em] text-dc-on-surface"
              >
                Today's brief
              </h2>
            </div>
            <p className="mt-1 text-[11.5px] text-dc-on-surface-variant">{dateLabel}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-dc-on-surface-variant">
              <span
                aria-hidden="true"
                className={cn("h-1.5 w-1.5 shrink-0 rounded-full", TONE_RULE[assessment.tone])}
              />
              {assessment.label}
            </span>
            {assessment.dataQuality !== "verified" &&
              assessment.dataQualityLabel !== assessment.label && (
              <span
                className="inline-flex items-center rounded-full border border-line bg-workspace px-1.5 py-px text-[10px] font-medium text-ink-steel"
                title={partialNote ?? undefined}
              >
                {assessment.dataQualityLabel}
              </span>
            )}
            {onRefresh && (
              <div className="inline-flex items-center gap-2">
                {refreshFeedback === "succeeded" && (
                  <span
                    role="status"
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-success"
                  >
                    <Check className="h-3 w-3" aria-hidden="true" />
                    <span>Updated</span>
                  </span>
                )}
                {refreshFeedback === "failed" && (
                  <span role="status" className="text-[11px] font-medium text-danger">
                    Couldn&rsquo;t update
                  </span>
                )}
                <button
                  type="button"
                  onClick={handleRefresh}
                  disabled={refreshing}
                  aria-busy={refreshing}
                  aria-label={refreshing ? "Updating today's brief…" : "Update today's brief"}
                  className={cn(
                    "inline-flex min-h-7 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-dc-on-surface-variant transition-colors hover:bg-dc-surface-low hover:text-dc-on-surface disabled:cursor-not-allowed disabled:opacity-55",
                    cc.focus,
                  )}
                >
                  <RefreshCw
                    className={cn(
                      "h-3 w-3",
                      refreshing && "animate-spin motion-reduce:animate-none",
                    )}
                    aria-hidden="true"
                  />
                  <span>{refreshing ? "Updating…" : "Update"}</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* ── Quick Summary — its own card, inside the brief card ──── */}
        <div className="px-4 pb-4 sm:px-5">
          <div
            aria-labelledby="quick-summary-heading"
            className="min-w-0 rounded-lg border border-dc-surface-high bg-dc-surface-low px-3.5 py-3"
          >
            <h3
              id="quick-summary-heading"
              className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-dc-on-surface-variant"
            >
              Quick summary
            </h3>
            <p className="mt-1.5 text-[13px] font-semibold leading-[1.5] text-dc-on-surface">
              {assessment.headline}
            </p>
            <p className="mt-1 text-[12.5px] leading-[1.6] text-dc-on-surface-variant">
              {summaryParagraph}
            </p>

            {partialNote && (
              <p className="mt-2 text-[11px] leading-[1.5] text-dc-on-surface-variant">
                {partialNote}
              </p>
            )}

            {model.metrics.length > 0 && (
              <dl className="mt-3 flex flex-wrap items-stretch gap-x-5 gap-y-2 border-t border-dc-surface-high pt-2.5">
                {model.metrics.map((metric) => (
                  <div key={metric.id} className="min-w-0">
                    <dt className="text-[10.5px] text-dc-on-surface-variant">{metric.label}</dt>
                    <dd className="text-[14px] font-semibold tabular-nums leading-tight text-dc-on-surface">
                      {metric.value}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        </div>

        {/* ── What happened — below the summary, never inside it ───── */}
        <div className="border-t border-dc-surface-high px-4 py-3.5 sm:px-5">
          <h3 className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-dc-on-surface-variant">
            What happened
          </h3>

          {model.quiet ? (
            <p className="mt-2 text-[12.5px] leading-[1.55] text-dc-on-surface-variant">
              {unreadable
                ? "Nothing to report until the store's data can be read again."
                : "Nothing meaningful has changed yet today. We'll say so here when it does."}
            </p>
          ) : (
            <>
              <ul className="mt-1 divide-y divide-dc-surface-high">
                {model.visible.map((development) => (
                  <DevelopmentRow
                    key={development.id}
                    development={development}
                    onOpen={openRoute}
                  />
                ))}
              </ul>

              {model.rest.length > 0 && (
                <div className="mt-2">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls="brief-full-list"
                    onClick={() => setExpanded((open) => !open)}
                    className={cn(
                      "inline-flex min-h-8 cursor-pointer items-center gap-1.5 text-[11.5px] font-semibold text-brand transition-colors hover:text-brand-strong",
                      cc.focus,
                    )}
                  >
                    <ChevronDown
                      className={cn(
                        "h-3.5 w-3.5 transition-transform duration-150 motion-reduce:transition-none",
                        expanded && "rotate-180",
                      )}
                      aria-hidden="true"
                    />
                    <span>
                      {expanded ? "Show fewer" : `View full brief (${model.hiddenCount} more)`}
                    </span>
                  </button>
                  {expanded && (
                    <ul
                      id="brief-full-list"
                      className="mt-1 divide-y divide-dc-surface-high"
                    >
                      {model.rest.map((development) => (
                        <DevelopmentRow
                          key={development.id}
                          development={development}
                          onOpen={openRoute}
                        />
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </>
          )}

          {assessment.primaryAction && (
            <div className="mt-3 border-t border-dc-surface-high pt-2.5">
              {assessment.primaryAction.isAnchor ? (
                <a
                  href={assessment.primaryAction.href}
                  className={cn(
                    "inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md text-[11.5px] font-semibold text-brand transition-colors hover:text-brand-strong",
                    cc.focus,
                  )}
                >
                  <span>{assessment.primaryAction.label}</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => openRoute(assessment.primaryAction!.href)}
                  className={cn(
                    "inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md text-[11.5px] font-semibold text-brand transition-colors hover:text-brand-strong",
                    cc.focus,
                  )}
                >
                  <span>{assessment.primaryAction.label}</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
