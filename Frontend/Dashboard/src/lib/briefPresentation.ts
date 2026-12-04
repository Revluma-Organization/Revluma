import type { CommandCenterData, Finding } from "@/components/command-center/types";
import type { BusinessIndicator } from "./businessHealth";
import type {
  OperationalBriefingTone,
  ResolvedDevelopmentEntry,
  ResolvedFeaturedIntelligence,
  ResolvedOperationalBriefing,
} from "./operationalBriefing";

/**
 * "Today's Brief" — the presentation model.
 *
 * The resolver (`operationalBriefing.ts`) answers *what is true*. This module
 * answers *what deserves the merchant's attention, and in what order*. Those
 * are different jobs, and every evidence rule lives here rather than being
 * re-derived in JSX.
 *
 * The card must be readable in 10–15 seconds. Anything that competes with that
 * is a defect, not a feature.
 */

/** Developments shown before "View full brief". Three, not five: beyond three
 *  the card stops reading as a brief and starts reading as a work queue. */
export const VISIBLE_DEVELOPMENT_LIMIT = 3;

/** Figures in the summary strip. Four is the ceiling; the fourth only appears
 *  when it is genuinely a different kind of fact (conversion, not another
 *  count of the same orders). */
export const MAX_METRICS = 4;

// ─────────────────────────────────────────────────────────────────────────────
// Money / number formatting
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Compact, honest currency.
 *
 * `$42,510.50` in a 4-up strip wraps on a 320px phone, and rounding to
 * `$42.5K` silently discards cents the merchant may be reconciling against.
 * The rule: keep full precision up to 4 significant integer digits, then
 * abbreviate — and when abbreviating, always expose the exact figure in the
 * `title` so nothing is actually lost.
 */
export function formatMoney(value: number, currency: string | null): { short: string; exact: string } {
  const code = currency || "USD";
  let exact: string;
  let short: string;
  try {
    exact = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code,
      maximumFractionDigits: value % 1 === 0 ? 0 : 2,
    }).format(value);
    short =
      Math.abs(value) >= 10_000
        ? new Intl.NumberFormat("en-US", {
            style: "currency",
            currency: code,
            notation: "compact",
            maximumFractionDigits: 1,
          }).format(value)
        : exact;
  } catch {
    // Unknown/invalid ISO code: never drop the number, just label it plainly.
    exact = `${code} ${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
    short = exact;
  }
  return { short, exact };
}

export function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

// ─────────────────────────────────────────────────────────────────────────────
// Metrics
// ─────────────────────────────────────────────────────────────────────────────

export interface BriefMetric {
  id: string;
  label: string;
  /** The comparison clause alone ("previous 7 days"), so a narrow layout can
   *  keep the percentage and drop the qualifier instead of clipping both. */
  comparedWith: string | null;
  /** Display value. Compact when the raw figure is long. */
  value: string;
  /** Full value for `title`/screen readers. Equals `value` when not abbreviated. */
  exact: string;
  /** A supported comparison, or null. Never invented. */
  change: { label: string; tone: OperationalBriefingTone; percent: string } | null;
  /** True when the underlying evidence is not complete. Drives a quiet marker. */
  limited: boolean;
  /** Merchant-facing reason the figure is context-only, when `limited`. */
  limitedReason: string | null;
  /** The definition, shown in the expanded brief. */
  definition: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Percentage change, but only when both sides are real numbers and the
 * baseline is non-zero. A change from 0 has no percentage — it is undefined,
 * not "+100%" and certainly not "∞".
 */
function safeChangePct(current: number | null, previous: number | null): number | null {
  if (typeof current !== "number" || typeof previous !== "number") return null;
  if (!Number.isFinite(current) || !Number.isFinite(previous)) return null;
  if (previous === 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

function changeTone(pct: number, higherIsBetter: boolean, flatBand = 2): OperationalBriefingTone {
  if (Math.abs(pct) < flatBand) return "neutral";
  const good = higherIsBetter ? pct > 0 : pct < 0;
  return good ? "positive" : "negative";
}

function changeLabel(pct: number, comparisonLabel: string | null): string {
  const sign = pct > 0 ? "+" : pct < 0 ? "−" : "";
  const magnitude = Math.abs(pct);
  const tail = comparisonLabel ? ` vs ${comparisonLabel.toLowerCase()}` : " vs previous period";
  return `${sign}${magnitude}%${tail}`;
}

/**
 * Pick the figures that belong in a brief.
 *
 * Source order matters. `business_health` is the canonical projection: it is
 * the only place the backend states a *supported* comparison (`change_pct` is
 * computed per-indicator, only within a single currency, and only when a
 * genuinely comparable previous period exists). `metrics` is the fallback for
 * stores whose health bundle has not been built yet — in which case there is
 * no comparison to show and we show none.
 *
 * What is never done here:
 *  - a null value rendered as 0
 *  - a percentage computed across different currencies
 *  - a percentage computed against a zero baseline
 *  - a trend inferred from two points we invented
 */
export function resolveBriefMetrics(data: CommandCenterData): BriefMetric[] {
  const out: BriefMetric[] = [];
  const health = data.business_health ?? null;

  if (health) {
    const byCat = (category: string): BusinessIndicator | null =>
      health.indicators.find((ind) => ind.category === category) ?? null;

    const push = (
      indicator: BusinessIndicator | null,
      label: string,
      opts: { higherIsBetter: boolean; format?: (v: number) => { short: string; exact: string } },
    ) => {
      if (!indicator || typeof indicator.value !== "number") return;
      // A verified zero is a fact; an *unsupported* zero never reaches here
      // because the backend withholds it, but guard anyway.
      const value = indicator.value;
      if (value === 0 && indicator.data_quality === "unavailable") return;

      const rendered = opts.format
        ? opts.format(value)
        : { short: value.toLocaleString("en-US"), exact: value.toLocaleString("en-US") };

      const pct = safeChangePct(value, indicator.comparison_value);
      const complete = indicator.data_quality === "complete";

      out.push({
        id: indicator.id,
        label,
        value: rendered.short,
        exact: rendered.exact,
        // A change is only shown alongside complete coverage. A 12% swing
        // computed from half a period is a worse lie than no comparison.
        comparedWith: health.reporting_period.comparison?.label ?? null,
        change:
          pct !== null && complete
            ? {
                label: changeLabel(pct, health.reporting_period.comparison?.label ?? null),
                tone: changeTone(pct, opts.higherIsBetter),
                percent: `${pct > 0 ? "+" : pct < 0 ? "\u2212" : ""}${Math.abs(pct)}%`,
              }
            : null,
        limited: !complete,
        limitedReason: complete ? null : indicator.explanation || null,
        definition: indicator.metric_definition,
      });
    };

    push(byCat("revenue"), "Net sales", {
      higherIsBetter: true,
      format: (v) => formatMoney(v, byCat("revenue")?.currency ?? data.context.currency ?? null),
    });
    push(byCat("orders"), "Orders", { higherIsBetter: true });
    // Conversion is only a distinct fact when it actually exists. Without a
    // valid denominator the backend sends null and we skip it entirely.
    const checkout = byCat("checkouts");
    if (checkout && typeof checkout.conversion_rate === "number") {
      out.push({
        comparedWith: null,
        id: `${checkout.id}:conversion`,
        label: "Checkout conversion",
        value: `${checkout.conversion_rate}%`,
        exact: `${checkout.conversion_rate}%`,
        change: null,
        limited: checkout.data_quality !== "complete",
        limitedReason: checkout.data_quality !== "complete" ? checkout.explanation || null : null,
        definition: "Completed checkouts divided by completed plus abandoned checkouts.",
      });
    }
    if (out.length < MAX_METRICS) {
      push(byCat("checkouts"), "Abandoned checkouts", { higherIsBetter: false });
    }
    if (out.length < MAX_METRICS) {
      push(byCat("product_availability"), "Units in stock", { higherIsBetter: true });
    }
  }

  // Fallback: the Command Center's own metrics array. No comparisons — those
  // metrics carry a definition and a period, not a supported delta.
  if (out.length === 0) {
    const usable = data.metrics.filter(
      (metric) =>
        metric.availability === "available" &&
        typeof metric.value === "number" &&
        !(metric.value === 0 && metric.zero_semantics === "unverified_zero_withheld"),
    );
    const pick = (ids: string[]) => usable.find((metric) => ids.includes(metric.id));
    const build = (
      metric: CommandCenterData["metrics"][number] | undefined,
      label: string,
    ): BriefMetric | null => {
      if (!metric || typeof metric.value !== "number") return null;
      const money =
        metric.unit === "money" ? formatMoney(metric.value, metric.currency) : null;
      const short = money ? money.short : metric.unit === "percent" ? `${metric.value}%` : formatCount(metric.value);
      return {
        comparedWith: null,
        id: metric.id,
        label,
        value: short,
        exact: money ? money.exact : short,
        change: null,
        limited: false,
        limitedReason: null,
        definition: metric.definition || null,
      };
    };
    for (const [metric, label] of [
      [pick(["net_sales_today", "gross_sales_today", "revenue_today", "net_sales"]), "Revenue"],
      [pick(["orders_today", "net_orders", "order_count_today", "orders"]), "Orders"],
      [pick(["units_sold_today", "units_sold", "items_sold_today"]), "Units sold"],
    ] as const) {
      const built = build(metric, label);
      if (built) out.push(built);
    }
  }

  return out.slice(0, MAX_METRICS);
}

// ─────────────────────────────────────────────────────────────────────────────
// Developments
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Lifecycle is *recency*, not severity.
 *
 * A store can have three new developments and none of them a problem. Amber
 * "NEW" chips in a row read as three warnings on a day with nothing wrong, so
 * new is the brand violet, ongoing is neutral, resolved is green.
 */
const LIFECYCLE: Record<
  ResolvedDevelopmentEntry["lifecycle"],
  { label: string; tone: OperationalBriefingTone }
> = {
  new: { label: "New", tone: "progress" },
  ongoing: { label: "Ongoing", tone: "neutral" },
  resolved: { label: "Resolved", tone: "positive" },
};

export interface BriefDevelopment {
  id: string;
  title: string;
  /** What happened, in the backend's words. */
  explanation: string;
  badgeLabel: string;
  tone: OperationalBriefingTone;
  timeLabel: string;
  exactTimeTitle: string | null;
  route: string | null;
  actionLabel: string | null;
  /** Why it matters — only from a backend-authored rationale. */
  whyItMatters: string | null;
  /** Evidence basis — only from a backend-authored summary. */
  evidence: string | null;
  /** Backend confidence classification, merchantised. Null when unavailable. */
  confidence: string | null;
  /** Unresolved limitations attached to this specific development. */
  limitations: string[];
}

/**
 * System-event vocabulary that must never reach the merchant.
 *
 * Belt-and-braces: the resolver is expected to produce merchant-facing copy,
 * and the backend already filters routine sync activity. This catches a new
 * category slipping through. It is deliberately narrow — it matches *plumbing*
 * language, not business language that happens to mention a system ("inventory
 * is out of sync with the storefront" is a real problem and must survive).
 */
const SYSTEM_EVENT = new RegExp(
  [
    "\\bsynced?\\b",
    "\\bsynchroni[sz]",
    "\\bwebhook",
    "\\bbackfill",
    "\\bapi key\\b",
    "\\boauth\\b",
    "\\baccess token\\b",
    "\\bscopes?\\b",
    "\\btable\\b.*\\bupdated\\b",
    "\\brow\\b.*\\binserted\\b",
    "\\bjob\\b.*\\bqueued\\b",
  ].join("|"),
  "i",
);

export function isSystemEvent(entry: Pick<ResolvedDevelopmentEntry, "title">): boolean {
  return SYSTEM_EVENT.test(entry.title);
}

/** Backend confidence classifications → words a merchant can act on. */
const CONFIDENCE_COPY: Record<string, string> = {
  high: "High confidence",
  moderate: "Moderate confidence",
  low: "Limited confidence",
  insufficient_evidence: "Not enough evidence",
  unable_to_determine: "Could not be determined",
};

/** True when a timestamp falls on the brief's own day, in the store's timezone. */
export function isSameDay(iso: string | null, timezone: string, now: Date): boolean {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return false;
  const day = (value: Date) => {
    try {
      return new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(value);
    } catch {
      return new Intl.DateTimeFormat("en-CA").format(value);
    }
  };
  return day(date) === day(now);
}

export function toBriefDevelopment(
  entry: ResolvedDevelopmentEntry,
  options: { timezone: string; now: Date; finding?: Finding | null },
): BriefDevelopment {
  const finding = options.finding ?? null;
  const meta = LIFECYCLE[entry.lifecycle] ?? {
    label: entry.lifecycleLabel,
    tone: "neutral" as const,
  };
  // The card is already headed with today's date; repeating "Nov 8" under
  // every row on that same day is noise, not information.
  const showTime = !isSameDay(entry.occurredAt, options.timezone, options.now);
  return {
    id: entry.id,
    title: entry.title,
    explanation: entry.explanation,
    badgeLabel: meta.label,
    tone: meta.tone,
    timeLabel: showTime ? entry.timeLabel : "",
    exactTimeTitle: entry.exactTimeTitle,
    route: entry.route,
    actionLabel: entry.actionLabel,
    // Enrichment comes from the canonical finding record, never from the
    // presentation layer's imagination. A development with no underlying
    // finding (a resolved item, an availability change) simply has none.
    whyItMatters: finding?.recommendation?.rationale || null,
    evidence:
      finding?.recommendation?.expected_result ||
      finding?.priority?.rationale?.[0] ||
      null,
    confidence: finding?.confidence?.classification
      ? CONFIDENCE_COPY[finding.confidence.classification] ?? null
      : null,
    limitations: finding?.limitations ?? [],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Next focus
// ─────────────────────────────────────────────────────────────────────────────

export interface BriefNextFocus {
  /** What kind of next step this is, in merchant terms. */
  eyebrow: string;
  /** The thing to look at. */
  title: string;
  /** Why this is the one to look at now. Backend-authored where possible. */
  reason: string;
  actionLabel: string;
  route: string;
  tone: OperationalBriefingTone;
  /** True when the route is an in-page anchor rather than a navigation. */
  isAnchor: boolean;
}

/**
 * The brief's single recommendation.
 *
 * Ordering is deliberate and borrows the backend's own ladder rather than
 * inventing a second prioritisation:
 *   1. A verified priority the backend already selected (`priority_finding`),
 *      because that is the one finding the pipeline certified as most urgent.
 *   2. The resolver's primary action, which already encodes "investigate the
 *      finding → review data readiness → explore the evidence".
 *   3. Nothing: an honest statement that nothing currently requires attention.
 *
 * No new ranking happens here. If the backend says there is no defensible
 * priority, we do not manufacture one from whatever is lying around.
 */
export function resolveNextFocus(
  data: CommandCenterData,
  briefing: ResolvedOperationalBriefing,
): BriefNextFocus | null {
  const priority = data.priority_finding ?? null;
  if (priority && !isSystemEvent({ title: priority.title ?? "" })) {
    return {
      eyebrow: "Investigate next",
      title: priority.title,
      reason:
        priority.description ||
        "This is the highest-priority finding the evidence currently supports.",
      actionLabel: "Investigate with Rev",
      route:
        priority.investigation?.route ||
        `/dashboard/rev-intell?finding=${encodeURIComponent(priority.id)}`,
      tone: ["critical", "high"].includes(priority.severity ?? "") ? "attention" : "progress",
      isAnchor: false,
    };
  }

  const action = briefing.assessment.primaryAction;
  if (!action) return null;

  // When the resolver only offers "explore the evidence", that is not a
  // finding — say so rather than dressing it up as one.
  const exploreOnly = action.kind === "explore_evidence";
  return {
    eyebrow: exploreOnly ? "No specific issue to investigate" : "Review next",
    title: exploreOnly
      ? "Nothing currently requires investigation"
      : action.label,
    reason: exploreOnly
      ? "No verified finding needs your attention right now. You can still explore the evidence behind this brief."
      : briefing.assessment.noFindingsNote ||
        "Review the data readiness of this store before relying on affected conclusions.",
    actionLabel: action.label,
    route: action.href,
    tone: exploreOnly ? "positive" : "attention",
    isAnchor: action.isAnchor,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// The model
// ─────────────────────────────────────────────────────────────────────────────

export interface BriefModel {
  /** At most `VISIBLE_DEVELOPMENT_LIMIT`, ordered new → ongoing → resolved. */
  visible: BriefDevelopment[];
  /** The remainder, revealed by "View full brief". */
  rest: BriefDevelopment[];
  hiddenCount: number;
  metrics: BriefMetric[];
  /** True when no development survived filtering. */
  quiet: boolean;
  /** True when we genuinely cannot see enough to brief at all. */
  blind: boolean;
  /** The assessment headline — the human lead. */
  headline: string;
  /** The resolver summary — the human paragraph. */
  summary: string;
  /** Honest statement about how much of the store the brief could read. */
  coverageNote: string | null;
  nextFocus: BriefNextFocus | null;
  /** Limits worth stating plainly in the expanded brief. */
  limitations: string[];
  /** Statement of what a zero-findings result does and does not prove. */
  noFindingsNote: string | null;
}

const LIFECYCLE_ORDER: Record<ResolvedDevelopmentEntry["lifecycle"], number> = {
  new: 0,
  ongoing: 1,
  resolved: 2,
};

export function buildBriefModel(
  data: CommandCenterData,
  briefing: ResolvedOperationalBriefing,
  options: { now?: Date } = {},
): BriefModel {
  const now = options.now ?? new Date();
  const { assessment, context } = briefing;

  // States in which there is no story to tell. Saying "nothing happened" when
  // we simply cannot see is a lie, so each gets its own sentence.
  const blind = ["insufficient_evidence", "unavailable", "investigating"].includes(
    assessment.state,
  );

  const candidates = briefing.developments.items
    .filter((entry) => !isSystemEvent(entry))
    .sort((a, b) => LIFECYCLE_ORDER[a.lifecycle] - LIFECYCLE_ORDER[b.lifecycle]);

  // Findings are the canonical identity; a development row references one by
  // id. Build the lookup once rather than scanning per row.
  const findingsById = new Map<string, Finding>();
  for (const finding of data.findings ?? []) {
    if (finding?.id) findingsById.set(finding.id, finding);
  }
  if (data.priority_finding?.id) findingsById.set(data.priority_finding.id, data.priority_finding);
  // `RecentDevelopmentItem` carries its finding id, but the resolved entry
  // does not — re-associate by the originating item so enrichment is exact
  // rather than title-matched.
  const findingIdByDevId = new Map<string, string>();
  for (const item of briefing.developments.items) {
    if (item.findingId) findingIdByDevId.set(item.id, item.findingId);
  }

  const developments = candidates.map((entry) =>
    toBriefDevelopment(entry, {
      timezone: context.timezone,
      now,
      finding: findingsById.get(findingIdByDevId.get(entry.id) ?? "") ?? null,
    }),
  );

  // A connected store is not a verified one. Once the technical coverage panel
  // is gone, the brief still has to say so in plain words — otherwise "no
  // major issue established" reads as an all-clear.
  const verifiedSources = context.categories.filter((c) => c.tone === "positive").length;
  const totalSources = context.categories.length;
  let coverageNote: string | null = null;
  if (!blind) {
    if (totalSources > 0 && verifiedSources < totalSources) {
      coverageNote = `Based on ${verifiedSources} of ${totalSources} sources. Part of your store could not be read, so this picture may be incomplete.`;
    } else if (assessment.dataQuality === "partial" || assessment.dataQuality === "stale") {
      coverageNote =
        totalSources > 0
          ? `Covering all ${totalSources} sources. Some store capabilities are still unconfirmed, so this picture may be incomplete.`
          : "Part of your store could not be read, so this picture may be incomplete.";
    }
  }

  return {
    visible: developments.slice(0, VISIBLE_DEVELOPMENT_LIMIT),
    rest: developments.slice(VISIBLE_DEVELOPMENT_LIMIT),
    hiddenCount: Math.max(0, developments.length - VISIBLE_DEVELOPMENT_LIMIT),
    metrics: resolveBriefMetrics(data),
    quiet: developments.length === 0,
    blind,
    headline: assessment.headline,
    summary: assessment.summary,
    coverageNote,
    nextFocus: resolveNextFocus(data, briefing),
    limitations: context.merchantLimitations.slice(0, 4),
    noFindingsNote: assessment.noFindingsNote,
  };
}

/** "Friday, 4 December" in the store's timezone. */
export function briefDateLabel(timezone: string, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      weekday: "long",
      day: "numeric",
      month: "long",
      timeZone: timezone,
    }).format(now);
  } catch {
    return new Intl.DateTimeFormat("en-GB", {
      weekday: "long",
      day: "numeric",
      month: "long",
    }).format(now);
  }
}

// Re-exported so consumers have one import site for the card's vocabulary.
export type { OperationalBriefingTone, ResolvedFeaturedIntelligence };
export { DAY_MS };
