import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, RefreshCw, Sparkles } from "lucide-react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import type { CommandCenterFailure } from "@/lib/commandCenterError";
import {
  briefDateLabel,
  buildBriefModel,
  type BriefModel,
} from "@/lib/briefPresentation";
import {
  resolveOperationalBriefing,
  type OperationalBriefingTone,
  type ResolvedOperationalBriefing,
} from "@/lib/operationalBriefing";
import { cn } from "@/lib/utils";
import { investigationRoute } from "@/lib/workspaceNavigation";
import { cc } from "./tokens";
import type { CommandCenterData } from "./types";
import { BriefDevelopmentRow } from "./brief/BriefDevelopmentRow";
import { BriefMetricStrip } from "./brief/BriefMetricStrip";
import { BriefNextFocus } from "./brief/BriefNextFocus";
import { BriefLink, Kicker, ToneBadge } from "./brief/BriefPrimitives";

export interface OperationalBriefingSectionProps {
  data: CommandCenterData;
  refreshing?: boolean;
  failure?: CommandCenterFailure | null;
  nowOverride?: Date;
  onRefresh?: () => void | Promise<void>;
  level?: 1 | 2;
}

/** Renders the brief's title at the level its context calls for. */
function Heading({
  id,
  className,
  level,
  children,
}: {
  id: string;
  className: string;
  level: 1 | 2;
  children: ReactNode;
}) {
  const Tag = (level === 1 ? "h1" : "h2") as "h1" | "h2";
  return (
    <Tag id={id} className={className}>
      {children}
    </Tag>
  );
}

const TONE_DOT: Record<OperationalBriefingTone, string> = {
  positive: "bg-success-bright",
  progress: "bg-brand",
  attention: "bg-warning-strong",
  negative: "bg-danger-strong",
  neutral: "bg-ink-faint",
};

const REFRESH_FEEDBACK_MS = 4_000;

/**
 * Routes rev-intelligence findings through the workspace so the selected
 * finding survives the trip. Kept here (not in the row) because it is the one
 * place the navigation contract is encoded.
 */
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

/**
 * Today's Brief.
 *
 * A presentation layer over `resolveOperationalBriefing` + `buildBriefModel`.
 * It performs no business calculation and asserts no finding the backend did
 * not produce: every number, every development and the recommended focus all
 * originate in the command-center contract.
 *
 * Structure, top to bottom:
 *   header      — title, date, posture, refresh
 *   summary     — the human paragraph, its own surface
 *   figures     — up to four supported metrics
 *   developments— three, then a disclosure for the rest
 *   next focus  — the single recommendation
 *
 * The card must stay readable in 10–15 seconds, so every optional line is
 * genuinely optional and the expanded brief is the only place detail grows.
 */
export function OperationalBriefingSection({
  data,
  refreshing = false,
  failure = null,
  nowOverride,
  onRefresh,
  /**
   * The heading level for the brief's title.
   *
   * This component was written as a band inside the Command Center, where `h2`
   * was correct under the page's `h1`. Now that it is also a page of its own,
   * the same title is the page heading and must be `h1` — otherwise the document
   * has no `h1` at all and screen-reader navigation starts one level down.
   * The visual treatment is identical either way; only the outline changes.
   */
  level = 2,
}: OperationalBriefingSectionProps) {
  const openRoute = useBriefingNavigation();

  // Track manual refresh completion honestly (only after the backend settles).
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

  // A collapsed disclosure after a refresh must not hide what just arrived.
  useEffect(() => {
    if (!refreshing) setExpanded(false);
  }, [refreshing]);

  const handleRefresh = () => {
    if (!onRefresh || refreshing) return;
    refreshRequestedRef.current = true;
    setRefreshFeedback(null);
    void onRefresh();
  };

  const briefing: ResolvedOperationalBriefing = resolveOperationalBriefing(data, {
    failure,
    now: nowOverride,
  });
  const model: BriefModel = buildBriefModel(data, briefing, { now: nowOverride });
  const { assessment, context } = briefing;
  const dateLabel = briefDateLabel(context.timezone, nowOverride);

  const summaryParagraph = model.blind
    ? (assessment.noFindingsNote ?? assessment.summary)
    : assessment.summary;

  // Loading without data: the page owns skeletons; the card still must not
  // claim a quiet day it has not verified.
  const hasAnyEvidence = !model.blind;

  return (
    <section aria-labelledby="today-brief-heading" data-brief-state={model.blind ? "limited" : "ready"} className="min-w-0">
      <div className={cn(cc.surface, "min-w-0 overflow-hidden")}>
        {/* ── A. Header ─────────────────────────────────────────────── */}
        <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-2 px-4 pb-3 pt-4 sm:px-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 shrink-0 text-dc-primary" aria-hidden="true" />
              <Heading
                id="today-brief-heading"
                level={level}
                className={
                  level === 1
                    ? "font-display text-[24px] font-semibold leading-7 tracking-[-0.025em] text-dc-on-surface sm:text-[26px]"
                    : "text-[15px] font-semibold tracking-[-0.01em] text-dc-on-surface"
                }
              >
                Today&rsquo;s Brief
              </Heading>
            </div>
            <p className="mt-1 text-[11.5px] leading-4 text-dc-on-surface-variant">
              Your store&rsquo;s most important developments.
            </p>
            {/* One line, not two: the date, the period it covers and the store's
                timezone are all context for the same fact. The timezone is
                named because "Friday" is otherwise ambiguous to a merchant
                trading across a day boundary. */}
            <p className="mt-1 text-[10.5px] leading-4 text-dc-on-surface-variant/85">
              <span className="font-medium text-dc-on-surface-variant">{dateLabel}</span>
              {context.reportingPeriodLabel ? (
                <>
                  <span aria-hidden="true"> · </span>
                  {context.reportingPeriodLabel}
                </>
              ) : null}
              {context.timezone ? (
                <>
                  <span aria-hidden="true"> · </span>
                  {typeof context.timezone === "string" ? context.timezone.replaceAll("_", " ") : "UTC"}
                </>
              ) : null}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-dc-on-surface-variant">
              <span
                aria-hidden="true"
                className={cn("h-1.5 w-1.5 shrink-0 rounded-full", TONE_DOT[assessment.tone])}
              />
              {assessment.label}
            </span>
            {assessment.dataQuality !== "verified" &&
              assessment.dataQualityLabel !== assessment.label && (
                <ToneBadge tone="neutral">{assessment.dataQualityLabel}</ToneBadge>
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
                    className={cn("h-3 w-3", refreshing && "animate-spin motion-reduce:animate-none")}
                    aria-hidden="true"
                  />
                  <span>{refreshing ? "Updating…" : "Update"}</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* ── B + C. Executive summary, with its figures ────────────── */}
        <div className="px-4 pb-4 sm:px-5">
          <div
            aria-labelledby="quick-summary-heading"
            className="min-w-0 rounded-lg border border-dc-surface-high bg-dc-surface-low px-3.5 py-3"
          >
            <h3 id="quick-summary-heading" className="text-[10px] font-semibold uppercase tracking-[0.08em] text-dc-on-surface-variant">
              Executive summary
            </h3>
            <p className="mt-1.5 text-[13px] font-semibold leading-[1.5] text-dc-on-surface">
              {model.headline}
            </p>
            <p className="mt-1 text-[12.5px] leading-[1.6] text-dc-on-surface-variant">
              {summaryParagraph}
            </p>

            {model.coverageNote && (
              <p className="mt-2 text-[11px] leading-[1.5] text-dc-on-surface-variant">
                {model.coverageNote}
              </p>
            )}

            {hasAnyEvidence && model.metrics.length > 0 && (
              <div className="mt-3 border-t border-dc-surface-high pt-2.5">
                <BriefMetricStrip metrics={model.metrics} />
              </div>
            )}
          </div>
        </div>

        {/* ── D. Important developments ─────────────────────────────── */}
        <div
          role="group"
          aria-labelledby="what-changed-heading"
          className="border-t border-dc-surface-high px-4 py-3.5 sm:px-5"
        >
          <Kicker>
            <span id="what-changed-heading">What changed</span>
          </Kicker>

          {model.quiet ? (
            <p className="mt-2 text-[12.5px] leading-[1.55] text-dc-on-surface-variant">
              {model.blind
                ? "Nothing to report until the store's data can be read again."
                : "No significant new issue has been verified in the available data. We'll say so here when that changes."}
            </p>
          ) : (
            <>
              <ul className="mt-1 divide-y divide-dc-surface-high">
                {model.visible.map((development) => (
                  <BriefDevelopmentRow
                    key={development.id}
                    development={development}
                    onOpen={openRoute}
                  />
                ))}
              </ul>

              {(model.rest.length > 0 || model.visible.some((d) => d.whyItMatters || d.evidence || d.limitations.length > 0)) && (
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
                      {expanded
                        ? "Show fewer"
                        : model.hiddenCount > 0
                          ? "View full brief"
                          : "Why this matters"}
                    </span>
                    {!expanded && model.hiddenCount > 0 && (
                      <span className="font-normal text-dc-on-surface-variant">
                        ({model.hiddenCount} more)
                      </span>
                    )}
                  </button>

                  {expanded && (
                    <div id="brief-full-list" className="mt-2 space-y-3">
                      {model.rest.length > 0 && (
                        <ul className="divide-y divide-dc-surface-high">
                          {model.rest.map((development) => (
                            <BriefDevelopmentRow
                              key={development.id}
                              development={development}
                              onOpen={openRoute}
                              showDetail
                            />
                          ))}
                        </ul>
                      )}

                      {model.visible.some(
                        (d) => d.whyItMatters || d.evidence || d.confidence || d.limitations.length > 0,
                      ) && (
                        <div className="rounded-md bg-dc-surface-low px-3 py-2.5">
                          <Kicker>Why these matter</Kicker>
                          <ul className="mt-1.5 space-y-2">
                            {model.visible
                              .filter((d) => d.whyItMatters || d.evidence || d.confidence || d.limitations.length > 0)
                              .map((d) => (
                                <li
                                  key={`why-${d.id}`}
                                  className="text-[11.5px] leading-[1.5] text-dc-on-surface-variant"
                                >
                                  <span className="font-semibold text-dc-on-surface">{d.title}</span>
                                  {d.whyItMatters && <>: {d.whyItMatters}</>}
                                  {d.evidence && (
                                    <span className="block">
                                      <span className="font-medium text-dc-on-surface">What we looked at: </span>
                                      {d.evidence}
                                    </span>
                                  )}
                                  {d.limitations.length > 0 && (
                                    <span className="block">
                                      <span className="font-medium text-dc-on-surface">Limit: </span>
                                      {d.limitations[0]}
                                    </span>
                                  )}
                                  {d.confidence && (
                                    <span className="block text-dc-on-surface-variant/80">{d.confidence}</span>
                                  )}
                                </li>
                              ))}
                          </ul>
                        </div>
                      )}

                      {model.noFindingsNote && (
                        <p className="text-[11px] leading-[1.5] text-dc-on-surface-variant">
                          {model.noFindingsNote}
                        </p>
                      )}

                      {model.limitations.length > 0 && (
                        <div>
                          <Kicker>What this brief cannot tell you</Kicker>
                          <ul className="mt-1.5 space-y-1">
                            {model.limitations.map((limitation) => (
                              <li
                                key={limitation}
                                className="text-[11px] leading-[1.5] text-dc-on-surface-variant"
                              >
                                · {limitation}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* ── E. Recommended next focus ─────────────────────────────── */}
        {model.nextFocus && (
          <div className="border-t border-dc-surface-high px-4 py-3.5 sm:px-5">
            <BriefNextFocus
              focus={model.nextFocus}
              action={
                model.nextFocus.isAnchor ? (
                  <BriefLink href={model.nextFocus.route}>
                    {model.nextFocus.actionLabel}
                  </BriefLink>
                ) : (
                  <BriefLink onClick={() => openRoute(model.nextFocus!.route)}>
                    {model.nextFocus.actionLabel}
                  </BriefLink>
                )
              }
            />
          </div>
        )}
      </div>
    </section>
  );
}
