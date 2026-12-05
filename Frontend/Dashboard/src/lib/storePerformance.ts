import type { CommandCenterData } from "@/components/command-center/types";
import type { BusinessIndicator, DataQuality } from "./businessHealth";
import type { ReportingPeriodKey } from "./overviewReporting";
import { currencySymbol, formatCurrency, normalizeCurrency } from "./currency";

/**
 * Store Performance — the presentation model.
 *
 * A thin, honest projection over `rev-business-health-v1`. The backend already
 * decides every number and every business classification; this module decides
 * only *what is worth showing and how it should be described*. It performs no
 * business arithmetic that the backend has not already sanctioned.
 *
 * What this module refuses to do, deliberately:
 *
 *  - **No invented metrics.** Average order value, conversion rate, traffic and
 *    customer splits are shown only when the contract carries them. The
 *    command-center payload has no AOV field, so there is no AOV cell here;
 *    dividing net sales by order count in React would be a second, unreviewed
 *    revenue definition wearing the same label.
 *  - **No invented time series.** The payload contains one point per metric
 *    (current period and its comparison), not a daily series. A line chart
 *    would have to be fabricated, so the section offers a real comparison view
 *    instead. When the backend exposes a booked daily series, `chart` gains
 *    data and nothing else has to change.
 *  - **No comparison across non-equivalent periods.** `change_pct` is the
 *    backend's own, computed only when a comparable period exists and only
 *    within a single currency. It is never recomputed here.
 *  - **No trend colour on a number that is not a trend.** A change is toned by
 *    direction *and* by whether higher is better for that metric.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export type PerformanceTone = "positive" | "negative" | "attention" | "neutral";

export interface PerformanceMetric {
  id: string;
  /** Merchant-facing name. Never the backend's `title` verbatim if that reads
   *  like an internal label ("Revenue health"). */
  label: string;
  /** The definition a merchant can check: what this number *is*. */
  definition: string;
  /** Display value, e.g. "$42.5K". */
  value: string;
  /** Full value for title/screen readers. Equals `value` when not abbreviated. */
  exact: string;
  /**
   * The figure split into its number and its ISO code.
   *
   * A combined "USD 42,510.50" must never break across lines — splitting a
   * currency amount mid-number is the classic narrow-viewport formatting bug.
   * Rendering `amount` and `currency` as separate inline items lets the code
   * wrap to its own line while the number stays whole.
   */
  amount: string;
  currency: string | null;
  /** Comparison period value, when the backend supplied one. */
  previousValue: string | null;
  /** Absolute difference, signed. Null when no valid comparison exists. */
  delta: string | null;
  /** Percentage difference, signed. Null when undefined or unsafe. */
  deltaPct: string | null;
  /** Direction of change, or "flat". Null when there is no comparison at all. */
  direction: "up" | "down" | "flat" | null;
  /** Whether this change is good, bad, or simply not judgeable. */
  tone: PerformanceTone;
  /** Merchant wording for the comparison, e.g. "vs previous 7 days". */
  comparisonLabel: string | null;
  /** True when coverage is not complete. The figure is context, not a verdict. */
  limited: boolean;
  /** Why the figure is limited, in the backend's merchant-facing words. */
  limitation: string | null;
  /** Business status asserted by the backend, or null when it asserts none. */
  status: string | null;
  /** Raw data quality for the indicator. */
  dataQuality: DataQuality;
  /** Short provenance line, used in the expanded detail. */
  provenance: string | null;
}

export interface PerformanceObservation {
  id: string;
  /** A verified finding's own words. Never synthesised here. */
  title: string;
  /** What changed, from the finding description. */
  detail: string;
  /** Why it matters, only when the backend authored a rationale. */
  whyItMatters: string | null;
  /** Merchant wording for how confident the backend is. */
  confidence: string | null;
  severity: "critical" | "high" | "medium" | "low" | null;
  tone: PerformanceTone;
  route: string | null;
  when: string | null;
}

export interface PerformanceBreakdownRow {
  label: string;
  value: string;
  /** Share of the whole, as a rounded percentage. Only for parts of one whole. */
  sharePct: number | null;
  tone: PerformanceTone;
}

export interface PerformanceBreakdown {
  title: string;
  description: string;
  rows: PerformanceBreakdownRow[];
  total: string | null;
}

export interface StorePerformanceModel {
  periodKey: ReportingPeriodKey;
  periodLabel: string;
  comparisonLabel: string | null;
  /** The window the numbers describe, e.g. "1–7 Nov". Null when unverified. */
  dateRange: string | null;
  timezone: string;
  /** Whole-store status word, plus the backend's own explanation. */
  statusLabel: string;
  statusExplanation: string;
  status: "healthy" | "attention" | "deteriorating" | "critical" | "insufficient_history";
  metrics: PerformanceMetric[];
  /** True when not one metric could be shown. */
  empty: boolean;
  /** Honest reason the section has nothing to show. */
  emptyReason: string | null;
  observations: PerformanceObservation[];
  breakdown: PerformanceBreakdown | null;
  /** Public, merchant-readable caveats. Max 3, deduplicated. */
  caveats: string[];
  /** Whether any comparison could be shown at all. */
  hasComparisons: boolean;
  /** Why comparisons are absent, when they are. */
  comparisonUnavailableReason: string | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Formatting
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Compact currency that never loses the exact figure.
 *
 * The store's own ISO code is used, never a hardcoded `$`. At or above five
 * integer digits the displayed value abbreviates and the exact value rides
 * along in `title`, so abbreviation is a layout convenience rather than a
 * silent rounding.
 */
export function formatPerformanceMoney(
  value: number,
  currency: string | null,
): { short: string; exact: string; amount: string; currency: string | null } {
  // No currency means no currency. Defaulting to USD would stamp a dollar sign
  // on a store that trades in something else, which is the single most
  // damaging formatting error an analytics surface can make.
  if (!currency) {
    const plain = value.toLocaleString("en-US", {
      minimumFractionDigits: value % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    });
    return { short: plain, exact: plain, amount: plain, currency: null };
  }

  // The store's own sign (₦, €, $ ...) with the ISO code alongside: a bare
  // "$" cannot distinguish USD from CAD or AUD. A code with no sign
  // ("KES 1,250") is not repeated.
  const fixed = value % 1 === 0 ? 0 : 2;
  const amount = formatCurrency(value, currency, { fractionDigits: fixed });
  if (!amount) {
    // An unparseable ISO code must not swallow the number.
    const plain = value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const exact = `${currency} ${plain}`;
    return { short: exact, exact, amount: plain, currency };
  }
  const label = currencySymbol(currency) === normalizeCurrency(currency) ? null : normalizeCurrency(currency);
  const exact = label ? `${amount} ${label}` : amount;
  // Compact only in the millions. A store turning over 42k a week needs the
  // full figure, not "42.5K": the precision is the point at this scale, and
  // the compacted form hides the cents a merchant reconciles against.
  const short =
    Math.abs(value) >= 1_000_000
      ? (() => {
          const compact = formatCurrency(value, currency, { compact: true }) ?? amount;
          return label ? `${compact} ${label}` : compact;
        })()
      : exact;
  return { short, exact, amount, currency: label };
}

/** Signed percentage in merchant notation, or null when it is not a number. */
export function signedPct(value: number | null | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const sign = value > 0 ? "+" : value < 0 ? "\u2212" : "";
  return `${sign}${Math.abs(value)}%`;
}

/** Signed absolute difference, formatted in the metric's own units. */
export function signedDelta(
  current: number | null,
  previous: number | null,
  format: (value: number) => string,
): string | null {
  if (typeof current !== "number" || typeof previous !== "number") return null;
  const delta = current - previous;
  if (!Number.isFinite(delta)) return null;
  const sign = delta > 0 ? "+" : delta < 0 ? "\u2212" : "";
  return `${sign}${format(Math.abs(delta))}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Metric selection
// ─────────────────────────────────────────────────────────────────────────────

const CONFIDENCE_COPY: Record<string, string> = {
  high: "High confidence",
  moderate: "Moderate confidence",
  low: "Limited confidence",
  insufficient_evidence: "Not enough evidence",
  unable_to_determine: "Could not be determined",
};

const STATUS_TONE: Record<string, PerformanceTone> = {
  healthy: "positive",
  attention: "attention",
  deteriorating: "negative",
  critical: "negative",
  insufficient_history: "neutral",
};

export const BUSINESS_STATUS_COPY: Record<string, string> = {
  healthy: "Performing normally",
  attention: "Needs attention",
  deteriorating: "Declining",
  critical: "Critical",
  insufficient_history: "Not enough history",
};

/**
 * Direction of change, plus whether that direction is good.
 *
 * `higherIsBetter` is a property of the *metric*, not of the number. Revenue
 * going up is good; abandoned checkouts going up is not. Painting every
 * increase green is the single most common analytics-dashboard lie.
 */
export function directionOf(
  changePct: number | null,
  higherIsBetter: boolean,
): { direction: "up" | "down" | "flat" | null; tone: PerformanceTone } {
  if (changePct === null || !Number.isFinite(changePct)) {
    return { direction: null, tone: "neutral" };
  }
  // A sub-2% move is reported as flat. Calling ±0.4% a "change" manufactures
  // signal from noise the merchant cannot act on.
  if (Math.abs(changePct) < 2) return { direction: "flat", tone: "neutral" };
  const up = changePct > 0;
  return {
    direction: up ? "up" : "down",
    tone: (higherIsBetter ? up : !up) ? "positive" : "negative",
  };
}

interface MetricSpec {
  category: "revenue" | "orders" | "checkouts" | "product_availability";
  label: string;
  definition: string;
  higherIsBetter: boolean;
  /** Convert the indicator into display strings. */
  render: (indicator: BusinessIndicator) => {
    value: { short: string; exact: string; amount: string; currency: string | null };
    previous: string | null;
  } | null;
}

function buildMetric(spec: MetricSpec, indicator: BusinessIndicator | undefined): PerformanceMetric | null {
  if (!indicator) return null;
  // `value === null` means unknown. It is never rendered as zero.
  if (indicator.value === null || indicator.value === undefined) return null;
  const rendered = spec.render(indicator);
  if (!rendered) return null;

  const complete = indicator.data_quality === "complete";
  // A change is only surfaced with complete coverage: a swing computed from
  // half a period is a worse lie than no comparison at all.
  const changePct = complete && typeof indicator.change_pct === "number" ? indicator.change_pct : null;
  const { direction, tone } = directionOf(changePct, spec.higherIsBetter);

  return {
    id: indicator.id,
    label: spec.label,
    definition: spec.definition,
    value: rendered.value.short,
    exact: rendered.value.exact,
    amount: rendered.value.amount,
    currency: rendered.value.currency,
    previousValue: complete ? rendered.previous : null,
    delta:
      complete && typeof indicator.value === "number"
        ? signedDelta(indicator.value, indicator.comparison_value, (n) =>
            spec.category === "revenue"
              ? formatPerformanceMoney(n, indicator.currency).short
              : n.toLocaleString("en-US"),
          )
        : null,
    deltaPct: signedPct(changePct),
    direction,
    tone,
    comparisonLabel: null, // filled in by the caller, which knows the period
    limited: !complete,
    limitation: complete ? null : indicator.explanation || null,
    status: complete ? indicator.status : null,
    dataQuality: indicator.data_quality,
    provenance: indicator.metric_definition || null,
  };
}

/** A whole-number figure, formatted once so counts cannot drift apart. */
function countValue(value: number): { short: string; exact: string; amount: string; currency: null } {
  const text = value.toLocaleString("en-US");
  return { short: text, exact: text, amount: text, currency: null };
}

const METRIC_SPECS: MetricSpec[] = [
  {
    category: "revenue",
    label: "Net sales",
    // The contract's `value` is `net` — gross minus refunds. Saying "Revenue"
    // and showing net is the classic mislabel this section exists to avoid.
    definition: "Order value after refunds and discounts. Excludes tax and shipping.",
    higherIsBetter: true,
    render: (indicator) => {
      const v = indicator.value as number;
      return {
        value: formatPerformanceMoney(v, indicator.currency),
        previous:
          typeof indicator.comparison_value === "number"
            ? formatPerformanceMoney(indicator.comparison_value, indicator.currency).short
            : null,
      };
    },
  },
  {
    category: "orders",
    label: "Orders",
    definition: "Completed orders placed in the selected period.",
    higherIsBetter: true,
    render: (indicator) => {
      const v = indicator.value as number;
      return {
        value: countValue(v),
        previous:
          typeof indicator.comparison_value === "number"
            ? indicator.comparison_value.toLocaleString("en-US")
            : null,
      };
    },
  },
  {
    category: "checkouts",
    label: "Abandoned checkouts",
    definition: "Checkouts started but not completed in the selected period.",
    higherIsBetter: false,
    render: (indicator) => {
      const v = indicator.value as number;
      return {
        value: countValue(v),
        previous:
          typeof indicator.comparison_value === "number"
            ? indicator.comparison_value.toLocaleString("en-US")
            : null,
      };
    },
  },
  {
    category: "product_availability",
    label: "Units in stock",
    definition: "Units currently recorded as available.",
    higherIsBetter: true,
    render: (indicator) => {
      const v = indicator.value as number;
      if (typeof v !== "number") return null;
      return {
        value: countValue(v),
        previous:
          typeof indicator.comparison_value === "number"
            ? indicator.comparison_value.toLocaleString("en-US")
            : null,
      };
    },
  },
];

/**
 * Conversion is a separate metric because it is a *rate*, not a count, and it
 * is only real when the backend supplied a valid denominator. The backend
 * emits `conversion_rate: null` when completed + abandoned is zero, and we
 * treat null as "cannot be established" rather than 0%.
 */
function buildConversionMetric(
  indicator: BusinessIndicator | undefined,
  comparisonLabel: string | null,
): PerformanceMetric | null {
  if (!indicator) return null;
  const rate = indicator.conversion_rate;
  if (typeof rate !== "number" || !Number.isFinite(rate)) return null;

  const complete = indicator.data_quality === "complete";
  return {
    id: "checkout_conversion",
    label: "Checkout conversion",
    definition: "Completed checkouts divided by completed plus abandoned checkouts.",
    value: `${rate}%`,
    exact: `${rate}%`,
    amount: `${rate}%`,
    currency: null,
    previousValue: null,
    delta: null,
    deltaPct: null,
    direction: null,
    tone: "neutral",
    comparisonLabel,
    limited: !complete,
    limitation: complete ? null : indicator.explanation || null,
    status: null,
    dataQuality: indicator.data_quality,
    provenance: null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Observations
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Observations come from verified findings, not from a second detector.
 *
 * Every backend finding is already deduplicated by canonical identity,
 * confidence-filtered, and coverage-gated upstream. Re-deriving "insights"
 * from the metrics in React would create a parallel, unreviewed judgment
 * engine that disagrees with the rest of the product.
 *
 * Only findings in the performance categories are surfaced here — a funnel or
 * inventory finding belongs to its own part of the product, and duplicating it
 * would be exactly the repetition this section is meant to avoid.
 */
const PERFORMANCE_CATEGORIES = new Set([
  "sales_revenue",
  "business_performance",
  "conversion_purchasing",
  "product_inventory",
]);

export function resolveObservations(
  data: CommandCenterData,
  now: Date,
): PerformanceObservation[] {
  const seen = new Set<string>();
  const out: PerformanceObservation[] = [];

  for (const finding of data.findings ?? []) {
    if (!finding?.id || seen.has(finding.id)) continue;
    if (!PERFORMANCE_CATEGORIES.has(String(finding.category))) continue;
    /*
     * "Verified" is not a field on a finding — it is a derivation, and the
     * backend already performs it in `commandCenterService`'s featured-
     * intelligence selection:
     *
     *     evidence.classification === 'verified_observation'
     *       && confidence.classification in ['high', 'moderate']
     *
     * This mirrors that rule exactly rather than inventing a second definition
     * of verified, so a finding cannot be "verified" in the brief and a
     * "hypothesis" here. Evidence that is insufficient or undeterminable is
     * excluded by the second clause already; it is named explicitly so the
     * intent survives a refactor.
     */
    const classification = finding.confidence?.classification;
    if (classification === "insufficient_evidence" || classification === "unable_to_determine") {
      continue;
    }
    const verified =
      finding.evidence?.classification === "verified_observation" &&
      (classification === "high" || classification === "moderate");
    if (!verified) continue;
    if (finding.lifecycle?.invalidated) continue;
    seen.add(finding.id);

    out.push({
      id: finding.id,
      title: finding.title,
      detail: finding.description,
      whyItMatters: finding.recommendation?.rationale || null,
      confidence: classification ? CONFIDENCE_COPY[classification] ?? null : null,
      severity: finding.severity ?? null,
      tone:
        finding.severity === "critical" || finding.severity === "high"
          ? "negative"
          : finding.severity === "medium"
            ? "attention"
            : "neutral",
      route:
        finding.investigation?.route ||
        `/dashboard/rev-intell?finding=${encodeURIComponent(finding.id)}`,
      when: relativeDay(finding.detected_at, now),
    });
  }

  // Highest severity first, stable within equal severity.
  const rank = { critical: 0, high: 1, medium: 2, low: 3 } as const;
  return out
    .sort((a, b) => (rank[a.severity ?? "low"] ?? 3) - (rank[b.severity ?? "low"] ?? 3))
    .slice(0, 3);
}

function relativeDay(iso: string | null | undefined, now: Date): string | null {
  if (!iso) return null;
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return null;
  const days = Math.floor((now.getTime() - then.getTime()) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  if (days < 14) return "Last week";
  return `${Math.floor(days / 7)} weeks ago`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Breakdown
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The one performance breakdown the contract can honestly support.
 *
 * Net sales splits into refunds and what was kept, and those two parts sum to
 * gross. That is a real composition of one whole — not a fabricated segment
 * chart. Product/category/channel splits need data the payload does not carry,
 * so they are not offered as empty shells.
 */
export function resolveBreakdown(
  data: CommandCenterData,
): PerformanceBreakdown | null {
  const revenue = data.business_health?.indicators.find((i) => i.category === "revenue");
  const components = revenue?.value_components as
    | { gross?: number | null; net?: number | null; refunds?: number | null; discounts?: number | null }
    | null
    | undefined;
  if (!revenue || !components) return null;

  const { net, refunds, discounts } = components;
  const currency = revenue.currency;
  if (typeof net !== "number" || !Number.isFinite(net)) return null;

  const refunded = typeof refunds === "number" && Number.isFinite(refunds) ? Math.abs(refunds) : null;
  const discounted =
    typeof discounts === "number" && Number.isFinite(discounts) ? Math.abs(discounts) : null;

  /*
   * The whole is gross order value, and it has exactly two parts.
   *
   * `businessHealthRepository` documents the rule explicitly:
   *
   *     gross = net + refunds   ("the exact algebraic inverse of
   *                              net = gross - refunds")
   *
   * Discounts are **already deducted inside the order total** — they are not a
   * third slice of it. Adding them to the denominator (an earlier version of
   * this function did) double-counts them and makes the shares sum past 100%.
   * They are reported as a separate annotation instead, which is the only
   * placement that is arithmetically true.
   */
  const gross = net + (refunded ?? 0);
  if (gross <= 0) return null;
  const share = (part: number) => Math.round((part / gross) * 1000) / 10;

  const rows: PerformanceBreakdownRow[] = [
    {
      label: "Net sales",
      value: formatPerformanceMoney(net, currency).short,
      sharePct: share(net),
      tone: "positive",
    },
  ];
  if (refunded !== null) {
    rows.push({
      label: "Refunded",
      value: formatPerformanceMoney(refunded, currency).short,
      sharePct: share(refunded),
      tone: refunded > 0 ? "attention" : "neutral",
    });
  }

  if (rows.length < 2) return null;

  const description = discounted
    ? "Gross sales split by what the store kept and what was refunded. Discounts are already reflected in these totals."
    : "Gross sales split by what the store kept and what was refunded.";

  return {
    title: "Where the sales went",
    description,
    rows,
    total: formatPerformanceMoney(gross, currency).short,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// The model
// ─────────────────────────────────────────────────────────────────────────────

const PERIOD_LABEL: Record<ReportingPeriodKey, string> = {
  "7d": "Last 7 days",
  "14d": "Last 14 days",
  "30d": "Last 30 days",
};

/** Merchant-readable date range from the contract's period bounds. */
export function periodRangeLabel(
  data: CommandCenterData,
  timezone: string,
): string | null {
  const period = data.business_health?.reporting_period?.current;
  if (!period?.start || !period.end) return null;
  const fmt = (iso: string) => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return null;
    try {
      return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: timezone }).format(date);
    } catch {
      return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(date);
    }
  };
  const start = fmt(period.start);
  const end = fmt(period.end);
  if (!start || !end) return null;
  return `${start} – ${end}`;
}

/**
 * When the figures were last brought up to date, in merchant language.
 *
 * The payload's own `syncedLabel` says "Synced 14:32" — accurate, but sync is
 * Revluma's internal word, not the merchant's. This says "as of" instead.
 * Returns `null` rather than a fallback string when no timestamp exists: an
 * unknown freshness is not "just now".
 */
export function figuresUpdatedAt(
  data: CommandCenterData,
  timezone: string,
): string | null {
  const raw = data.evidence?.last_successful_sync_at ?? null;
  if (!raw) return null;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return null;
  const time = (zone?: string) =>
    new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      ...(zone ? { timeZone: zone } : {}),
    }).format(date);
  try {
    return time(timezone);
  } catch {
    return time();
  }
}

export function buildStorePerformanceModel(
  data: CommandCenterData,
  options: { periodKey?: ReportingPeriodKey; now?: Date } = {},
): StorePerformanceModel {
  const now = options.now ?? new Date();
  const health = data.business_health ?? null;
  const periodKey = options.periodKey ?? "7d";
  const timezone = health?.reporting_period?.timezone || data.context.store?.iana_timezone || "UTC";

  const comparisonLabel =
    health?.reporting_period?.comparison?.label?.toLowerCase() ?? null;

  const byCategory = (category: string): BusinessIndicator | undefined =>
    health?.indicators.find((indicator) => indicator.category === category);

  const metrics: PerformanceMetric[] = [];
  for (const spec of METRIC_SPECS) {
    const built = buildMetric(spec, byCategory(spec.category));
    if (built) {
      built.comparisonLabel = comparisonLabel ? `vs ${comparisonLabel}` : null;
      metrics.push(built);
    }
  }
  // Conversion belongs directly after orders when it exists: it is the rate
  // that explains the order count.
  const conversion = buildConversionMetric(byCategory("checkouts"), null);
  if (conversion) metrics.splice(Math.min(2, metrics.length), 0, conversion);

  // Four is the readable maximum in a single row.
  const trimmed = metrics.slice(0, 4);
  const hasComparisons = trimmed.some((metric) => metric.deltaPct !== null);

  // Honest reason comparisons are missing, rather than a silent absence.
  let comparisonUnavailableReason: string | null = null;
  if (!hasComparisons && trimmed.length > 0) {
    comparisonUnavailableReason =
      "No comparable previous period is available for this store yet, so this section shows current figures only.";
  }

  const caveats: string[] = [];
  if (health) {
    for (const note of health.affected_indicators_note ?? []) {
      if (note) caveats.push(note);
    }
    const limited = health.indicators.filter(
      (indicator) => indicator.data_quality !== "complete" && indicator.category !== "integration",
    );
    if (limited.length > 0) {
      // The integration indicator is excluded from the denominator: it reports
      // the connection, not a business area.
      const total = health.indicators.filter((i) => i.category !== "integration").length;
      const one = limited.length === 1;
      caveats.push(
        one
          ? `1 of ${total} business areas has incomplete coverage; figures from it describe recorded data, not the full picture.`
          : `${limited.length} of ${total} business areas have incomplete coverage; figures from them describe recorded data, not the full picture.`,
      );
    }
  }
  if (data.business_state?.stale) {
    caveats.unshift("This snapshot is not current. Figures describe the last successful generation.");
  }

  const empty = trimmed.length === 0;
  let emptyReason: string | null = null;
  if (empty) {
    if (!health) {
      emptyReason =
        "Performance figures are not available for this store yet. Connect and synchronize a store to see verified numbers here.";
    } else if (data.integration && ["disconnected", "authorization_required", "authorization_expired", "authorization_revoked"].includes(data.integration.overall_status)) {
      emptyReason = "The store is not connected, so no performance figures can be verified.";
    } else {
      emptyReason =
        "No performance figure could be verified for this period. Revluma withholds a number rather than showing zero in its place.";
    }
  }

  return {
    periodKey,
    periodLabel: PERIOD_LABEL[periodKey],
    comparisonLabel,
    dateRange: periodRangeLabel(data, timezone),
    timezone,
    status: health?.business_status ?? "insufficient_history",
    statusLabel: BUSINESS_STATUS_COPY[health?.business_status ?? "insufficient_history"] ?? "Not enough history",
    statusExplanation:
      health?.business_status_explanation ??
      "A store-level performance state is not asserted until enough verified evidence is available.",
    metrics: trimmed,
    empty,
    emptyReason,
    observations: resolveObservations(data, now),
    breakdown: resolveBreakdown(data),
    caveats: [...new Set(caveats)].slice(0, 3),
    hasComparisons,
    comparisonUnavailableReason,
  };
}

/** Tone for the section's overall status word. */
export function statusTone(status: string): PerformanceTone {
  return STATUS_TONE[status] ?? "neutral";
}
