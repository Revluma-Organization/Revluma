import type { BusinessHealthContract, BusinessIndicator } from "@/lib/businessHealth";
import type { CommandCenterData, EvidenceResource, Finding } from "@/components/command-center/types";
import { formatCurrency } from "./currency";

/**
 * The Store Readiness & Performance screen's model.
 *
 * The design this replaces put a lot onto one page: a readiness score out of 6,
 * a breakdown of 356 orders and 38% returning buyers, a 96px revenue sparkline,
 * a 99.98% integration uptime, and a history of changes across three weeks.
 *
 * Almost none of that exists in `CommandCenterData`. This file's job is to
 * decide, for every one of those claims, whether the payload can actually
 * support it — and to return `null` where it cannot. A missing panel is
 * recoverable; a number the backend never computed is not, because the merchant
 * has no way to tell it apart from one that was.
 *
 * Every fabricated figure from the design and where it landed:
 *
 *   "82% verified readiness / 4 of 6 ready"  → readiness, but 6 fixed checks
 *   "$42,180.00" + "-11.4%"                 → real: business_health indicator
 *   96px sparkline                          → dropped: no time series in payload
 *   "356 orders · 38% returning buyers"     → dropped: neither is in the payload
 *   "1.4 items/cart"                        → dropped: not in the payload
 *   "99.98% uptime / 0.02% error rate"      → dropped: no such field exists
 *   "78.4% inventory coverage"              → readiness check, computed from
 *                                             evidence resources
 *   "96% conf. / 91% Conf."                 → the backend's confidence, never a
 *                                             percentage (numerical_score is
 *                                             typed null)
 *   "Dec 04 / Nov 26 / Nov 18" history      → dropped: no historical snapshots
 */

// ─────────────────────────────────────────────────────────────────────────────
// Readiness
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The six foundations the design assessed.
 *
 * Kept as six named checks rather than a single score, because each maps to a
 * distinct thing the payload can or cannot evidence. A merchant who sees "82%"
 * learns nothing actionable; one who sees *which* foundation is short does.
 */
export type ReadinessCheckId =
  | "integration"
  | "catalogue"
  | "order_customer_sync"
  | "inventory_coverage"
  | "historical_depth"
  | "webhook_freshness";

export type ReadinessState = "ready" | "attention" | "incomplete" | "unknown";

export interface ReadinessCheck {
  id: ReadinessCheckId;
  label: string;
  state: ReadinessState;
  /** Why it holds that state, in words. Always present, never a bare colour. */
  detail: string;
  /** Resources this check is graded on, for the expanded view. */
  resources: string[];
}

export interface ReadinessModel {
  checks: ReadinessCheck[];
  /** Counts per state, over the checks that could be graded at all. */
  ready: number;
  attention: number;
  incomplete: number;
  unknown: number;
  /** Checks that were gradable. Denominator for the score. */
  graded: number;
  /**
   * Whole-percent readiness over *graded* checks, or null when nothing could be
   * graded. Never a denominator of six when four were assessable — that would
   * read as two failures when it is really two unknowns.
   */
  scorePct: number | null;
  /** Human sentence for the score, e.g. "4 of 5 assessable checks are ready." */
  summary: string;
}

const RESOURCE_LABEL_OVERRIDES: Record<string, string> = {
  "inventory.levels": "inventory levels",
  "shop identity": "shop identity",
};

function normaliseResourceName(resource: EvidenceResource): string {
  return RESOURCE_LABEL_OVERRIDES[resource.resource] ?? resource.label ?? resource.resource;
}

function findResources(resources: EvidenceResource[], ...needles: string[]): EvidenceResource[] {
  return resources.filter((resource) => {
    const haystack = `${resource.resource} ${resource.label}`.toLowerCase();
    return needles.some((needle) => haystack.includes(needle));
  });
}

const isAvailable = (resource: EvidenceResource) => resource.availability === "available";
const isBlocked = (resource: EvidenceResource) =>
  resource.availability === "unauthorized" ||
  resource.availability === "unsupported" ||
  resource.availability === "retrieval_failed" ||
  resource.availability === "not_synchronized";

const isComplete = (resource: EvidenceResource) => resource.coverage === "complete";

/**
 * Grade one group of resources.
 *
 * `blocked` outranks `partial`: a resource the merchant cannot read is a
 * different problem from one that is readable but not certified, and collapsing
 * the two would tell them to re-sync when they need to re-authorize.
 */
function gradeResources(resources: EvidenceResource[]): {
  state: ReadinessState;
  detail: string;
} {
  if (resources.length === 0) {
    return { state: "unknown", detail: "No evidence was reported for this area, so it cannot be assessed." };
  }
  const blocked = resources.filter(isBlocked);
  if (blocked.length > 0) {
    const names = blocked.slice(0, 2).map(normaliseResourceName).join(", ");
    return {
      state: "attention",
      detail:
        blocked.length === 1
          ? `${names} could not be read, so this check is limited until access is restored.`
          : `${names} and ${blocked.length - 2 >= 0 ? blocked.length - 1 : 0} more could not be read.`.replace(
              "1 more",
              "1 more",
            ),
    };
  }
  const partial = resources.filter((resource) => !isComplete(resource));
  if (partial.length > 0) {
    return {
      state: "incomplete",
      detail: `${partial.length} of ${count(resources.length, "resource")} ${resources.length === 1 ? "is" : "are"} readable but not certified as complete coverage.`,
    };
  }
  return {
    state: "ready",
    detail: `All ${count(resources.length, "resource")} ${resources.length === 1 ? "is" : "are"} readable and certified complete.`,
  };
}

/**
 * Historical depth.
 *
 * There is no history contract, so this is graded on the reporting period the
 * payload itself declares. A 7-day window is honest for a week-over-week view
 * and too short for a 30-day one; anything under two weeks is called out.
 */
function gradeHistoricalDepth(data: CommandCenterData, indicatorDays: number | null): {
  state: ReadinessState;
  detail: string;
} {
  const days = indicatorDays ?? readPeriodDays(data);
  if (days === null) {
    return { state: "unknown", detail: "The reporting period length was not reported, so depth cannot be assessed." };
  }
  if (days >= 14) {
    return { state: "ready", detail: `${days} days of certified history are available for comparison.` };
  }
  return {
    state: "incomplete",
    detail: `Only ${days} days of history are available. Longer windows need more certified history before they can be compared.`,
  };
}

/** "1 resource" / "2 resources" — counts appear in sentences, so they agree. */
function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function daysBetween(start: string | null | undefined, end: string | null | undefined): number | null {
  if (!start || !end) return null;
  const from = Date.parse(start);
  const to = Date.parse(end);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null;
  return Math.round((to - from) / 86_400_000);
}

/**
 * The reporting window in days, from whichever contract states it first.
 *
 * `business_health.reporting_period.current` comes first: it is the window the
 * indicator figures were actually computed over, so it is the one that decides
 * whether depth can be compared. An earlier version read only the store context
 * and the signal window, so a store with a complete health contract still
 * reported "the reporting period length was not reported" — a false unknown
 * that then suppressed the readiness percentage for every real store.
 */
function readPeriodDays(data: CommandCenterData): number | null {
  const health = data.business_health?.reporting_period?.current;
  const healthDays = daysBetween(health?.start, health?.end);
  if (healthDays !== null) return healthDays;

  if (typeof data.context?.reporting_period?.days === "number") return data.context.reporting_period.days;
  const contextDays = daysBetween(
    data.context?.reporting_period?.start,
    data.context?.reporting_period?.end,
  );
  if (contextDays !== null) return contextDays;
  const windowDays = data.signal_evaluation?.period_days;
  if (typeof windowDays === "number") return windowDays;
  return null;
}

export function resolveReadiness(data: CommandCenterData): ReadinessModel {
  const resources = data.evidence?.resources ?? [];
  const indicators = data.business_health?.indicators ?? [];
  const integration = indicators.find((indicator) => indicator.category === "integration") ?? null;
  const shopResources = findResources(resources, "shop");
  const productResources = findResources(resources, "product", "variant", "collection", "inventory item");
  const inventoryResources = findResources(resources, "inventory");
  const orderResources = findResources(resources, "order", "customer", "transaction", "fulfillment", "return");
  const webhookResources = findResources(resources, "webhook");

  const checks: ReadinessCheck[] = [];

  // Integration — graded from the business-health indicator, because that is
  // where the backend states its own assessment. With no indicator there is no
  // assessment, so the check is unknown rather than assumed healthy.
  //
  // The indicator's `explanation` is not used as this check's reason. Backends
  // commonly send one explanation for the whole contract (in the fixtures it is
  // "Revenue is steady versus the previous 7 days."), which under "Shopify
  // integration" reads as a claim about the connection that nobody made. The
  // reason is written from the status the indicator actually carries.
  const integrationState =
    integration?.status === "healthy"
      ? "ready"
      : integration?.status === "attention" ||
          integration?.status === "deteriorating" ||
          integration?.status === "critical"
        ? "attention"
        : "incomplete";
  checks.push(
    integration
      ? {
          id: "integration",
          label: "Shopify integration",
          state: integrationState,
          detail:
            integrationState === "ready"
              ? "The backend reports the Shopify connection as healthy."
              : integrationState === "attention"
                ? `The backend reports the Shopify connection as ${integration.status}.`
                : `The backend reports the Shopify connection as ${integration.status || "not healthy"}, so it is not certified.`,
          resources: [],
        }
      : {
          id: "integration",
          label: "Shopify integration",
          state: "unknown",
          detail: "No integration assessment was reported, so its state is unknown.",
          resources: [],
        },
  );

  const catalogue = gradeResources(productResources);
  checks.push({ id: "catalogue", label: "Product catalogue", ...catalogue, resources: productResources.map(normaliseResourceName) });

  const sync = gradeResources(orderResources);
  checks.push({
    id: "order_customer_sync",
    label: "Order & customer sync",
    ...sync,
    resources: orderResources.map(normaliseResourceName),
  });

  const inventory = gradeResources(inventoryResources);
  checks.push({
    id: "inventory_coverage",
    label: "Inventory coverage",
    ...inventory,
    resources: inventoryResources.map(normaliseResourceName),
  });

  const depth = gradeHistoricalDepth(data, null);
  checks.push({ id: "historical_depth", label: "Historical depth", ...depth, resources: [] });

  const webhooks = gradeResources(webhookResources);
  checks.push({ id: "webhook_freshness", label: "Webhook freshness", ...webhooks, resources: webhookResources.map(normaliseResourceName) });

  // Shop identity is not its own card in the design, but it is the foundation
  // every other check depends on. It is graded as part of integration.
  if (shopResources.length > 0 && isBlocked(shopResources[0])) {
    const integrationCheck = checks.find((check) => check.id === "integration");
    if (integrationCheck && integrationCheck.state === "ready") {
      integrationCheck.state = "attention";
      integrationCheck.detail = "Shop identity could not be read, which limits every other check.";
    }
  }

  const ready = checks.filter((check) => check.state === "ready").length;
  const attention = checks.filter((check) => check.state === "attention").length;
  const incomplete = checks.filter((check) => check.state === "incomplete").length;
  const unknown = checks.filter((check) => check.state === "unknown").length;
  const graded = checks.length - unknown;

  const rawScore = graded === 0 ? null : Math.round((ready / graded) * 100);

  // A single percentage is only claimed when the whole assessment ran.
  //
  // Two earlier versions were wrong in the same direction. The first divided
  // ready checks by *assessable* checks and ignored the rest, so a store with no
  // business health at all displayed "100%" beside a green "2 of 2 ready" badge.
  // The second required only a majority, which still let 3-of-6 coverage claim a
  // clean "100%". Dividing by a denominator you chose after seeing the data can
  // always be made to look good, so while any check is unassessed the hero shows
  // the counts ("3 of 5") and never a percent.
  const scorePct = rawScore !== null && unknown === 0 ? rawScore : null;

  const summary =
    graded === 0
      ? "No foundation checks could be assessed from the evidence reported."
      : scorePct === null
        ? `${ready} of ${graded} assessable checks are ready. ${unknown} could not be assessed, so readiness is reported as counts rather than a percentage.`
        : `${ready} of ${graded} checks are ready.`;

  return { checks, ready, attention, incomplete, unknown, graded, scorePct, summary };
}

// ─────────────────────────────────────────────────────────────────────────────
// Performance indicators
// ─────────────────────────────────────────────────────────────────────────────

export interface IndicatorRow {
  id: string;
  label: string;
  /** The backend's own status word, or null when it asserted none. */
  status: string | null;
  statusTone: "positive" | "attention" | "negative" | "neutral";
  /** Formatted measurement, or null when the value cannot be shown. */
  measurement: string | null;
  /** Verified note — the backend's explanation, never a synthesised cause. */
  note: string;
  /** True when the number is readable but its coverage is not certified. */
  limited: boolean;
}

const INDICATOR_LABELS: Record<string, string> = {
  revenue: "Revenue",
  orders: "Orders",
  checkouts: "Checkouts",
  product_availability: "Product availability",
  integration: "Integration",
};

const TONE_BY_STATUS: Record<string, IndicatorRow["statusTone"]> = {
  healthy: "positive",
  improving: "positive",
  stable: "positive",
  attention: "attention",
  partial: "attention",
  deteriorating: "negative",
  critical: "negative",
  insufficient_history: "neutral",
  unknown: "neutral",
};

/**
 * Format an indicator's measurement.
 *
 * `checkouts` is the trap. Its `value` is the number of *abandoned checkouts*
 * (a count), while `conversion_rate` is the completed-checkout rate (a
 * percentage). Formatting `value` as a percentage — which an earlier version of
 * this function did — turned "9 abandoned checkouts" into "9.0%", inventing a
 * rate the payload never carried. The count is reported as a count, and the rate
 * is labelled separately.
 */
function formatIndicatorValue(indicator: BusinessIndicator): string | null {
  const { value, currency, category } = indicator;
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (!Number.isFinite(value)) return null;

  const pct = indicator.change_pct;
  const delta = typeof pct === "number" && Number.isFinite(pct)
    ? ` (${pct > 0 ? "+" : ""}${pct.toFixed(1)}%)`
    : "";
  // The store's own currency sign (₦, €, $ ...), never an assumed dollar.
  const money = (amount: number) => {
    const formatted = amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return formatCurrency(amount, currency, { fractionDigits: 2 }) ?? `${currency ? `${currency} ` : ""}${formatted}`.trim();
  };

  switch (category) {
    case "revenue":
      return `${money(value)}${delta}`;
    case "checkouts": {
      // Count of abandoned checkouts. Say "abandoned" so the figure is never
      // mistaken for a completion rate.
      const count = `${value.toLocaleString()} abandoned`;
      const rate = typeof indicator.conversion_rate === "number" && Number.isFinite(indicator.conversion_rate)
        ? ` · ${indicator.conversion_rate.toFixed(1)}% completed`
        : "";
      return `${count}${rate}${delta}`;
    }
    case "product_availability":
      // A count of units/products, never a percentage: coverage is graded
      // separately in the readiness matrix.
      return `${value.toLocaleString()}${delta}`;
    case "integration":
      return `${value}${delta}`;
    default:
      return `${value.toLocaleString()}${delta}`;
  }
}

export function resolveIndicators(data: CommandCenterData): IndicatorRow[] {
  const indicators = data.business_health?.indicators ?? [];
  const rows = indicators.map((indicator) => {
    const limited = indicator.coverage ? !indicator.coverage.complete : true;
    const note = indicator.explanation || indicator.metric_definition || "";
    return {
      id: indicator.category,
      label: INDICATOR_LABELS[indicator.category] ?? indicator.title,
      status: indicator.status ? indicator.status.replaceAll("_", " ") : null,
      statusTone: TONE_BY_STATUS[indicator.status] ?? "neutral",
      measurement: formatIndicatorValue(indicator),
      note: note || "No verified note was reported for this indicator.",
      limited,
    };
  });

  return rows;
}

/**
 * A single note the backend attached to every indicator, if there is one.
 *
 * It is common for `explanation` to be identical across all five indicators
 * ("Revenue is steady versus the previous 7 days."). Repeating that down a
 * column reads as a per-row claim when it is really one sentence about the
 * contract, so the table shows it once beneath itself and drops the column
 * entirely. Blanking the cells instead — an earlier attempt — left a column of
 * dashes, which is worse than either.
 */
export function sharedIndicatorNote(rows: IndicatorRow[]): string | null {
  if (rows.length < 2) return null;
  const notes = new Set(rows.map((row) => row.note));
  if (notes.size !== 1) return null;
  const [only] = [...notes];
  return only && only !== "No verified note was reported for this indicator." ? only : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Gaps & improvements
// ─────────────────────────────────────────────────────────────────────────────

export interface GapItem {
  id: string;
  kind: "data" | "commercial";
  title: string;
  explanation: string;
  /** The backend's recommended next step, when it authored one. */
  recommendation: string | null;
  confidence: string;
  tone: "attention" | "negative";
  route: string | null;
}

const CONFIDENCE_WORD: Record<string, string> = {
  high: "High confidence",
  moderate: "Moderate confidence",
  low: "Low confidence",
  insufficient_evidence: "Insufficient evidence",
  unable_to_determine: "Confidence not determined",
};

/**
 * Two kinds of gap, kept apart on purpose.
 *
 * A *data* gap means the merchant is not being told something because the
 * telemetry is thin; a *commercial* gap means the store is measurably doing
 * worse. Filing the first as the second is how a dashboard convinces someone
 * their shop is failing when the truth is that a webhook is missing — so the
 * distinction is carried in the type, not in the styling.
 */
export function resolveGaps(data: CommandCenterData): GapItem[] {
  const gaps: GapItem[] = [];

  // Data gaps: resources that are readable but not certified complete.
  const partial = (data.evidence?.resources ?? []).filter(
    (resource) => isAvailable(resource) && !isComplete(resource),
  );
  if (partial.length > 0) {
    const names = partial.slice(0, 3).map(normaliseResourceName).join(", ");
    gaps.push({
      id: "data-coverage",
      kind: "data",
      title: "Incomplete evidence coverage",
      explanation: `${partial.length} of ${data.evidence.resources.length} sources are readable but not certified complete (${names}). This limits how far a figure can be trusted — it is not evidence that anything is broken.`,
      recommendation: "Re-synchronize the affected sources to certify their coverage.",
      confidence: "Not applicable — this is a coverage fact, not an inference.",
      tone: "attention",
      route: "/dashboard/integrations",
    });
  }

  const blocked = (data.evidence?.resources ?? []).filter(isBlocked);
  if (blocked.length > 0) {
    gaps.push({
      id: "data-access",
      kind: "data",
      title: "Sources that could not be read",
      explanation: `${blocked.map(normaliseResourceName).slice(0, 3).join(", ")} could not be read. Figures that depend on them are withheld rather than shown as zero.`,
      recommendation: "Re-authorize the integration to restore access.",
      confidence: "Not applicable — access state, not an inference.",
      tone: "attention",
      route: "/dashboard/integrations",
    });
  }

  // Commercial gaps: verified findings that assert a value is deteriorating.
  const findings = (data.findings ?? []).filter(
    (finding: Finding) =>
      finding.evidence?.classification === "verified_observation" &&
      !finding.lifecycle?.invalidated &&
      (finding.severity === "critical" || finding.severity === "high"),
  );

  for (const finding of findings.slice(0, 3)) {
    gaps.push({
      id: finding.id,
      kind: "commercial",
      title: finding.title,
      explanation: finding.description,
      recommendation: finding.recommendation?.available ? finding.recommendation.step : null,
      // Never a percentage: confidence.numerical_score is typed null, and
      // printing "91%" for a finding the backend called "high" would invent the
      // precision. The band is the whole truth.
      confidence: CONFIDENCE_WORD[String(finding.confidence?.classification)] ?? "Confidence not reported",
      tone: finding.severity === "critical" ? "negative" : "attention",
      route: finding.next_step?.route || finding.investigation?.route || null,
    });
  }

  return gaps;
}

// ─────────────────────────────────────────────────────────────────────────────
// Headline figures
// ─────────────────────────────────────────────────────────────────────────────

export interface HeadlineFigure {
  id: string;
  label: string;
  value: string;
  /** Signed percentage change, only when the backend computed one. */
  change: string | null;
  changeTone: "positive" | "negative" | "neutral";
  note: string;
}

/**
 * The two figures the design headlined: net revenue and average order value.
 *
 * Both come from business_health indicators and nothing else. The design's
 * supporting lines ("356 orders · 38% returning buyers", "1.4 items/cart")
 * have no source in the payload and are not reconstructed here.
 */
export function resolveHeadlines(data: CommandCenterData): HeadlineFigure[] {
  const indicators = data.business_health?.indicators ?? [];
  const revenue = indicators.find((indicator) => indicator.category === "revenue");
  const orders = indicators.find((indicator) => indicator.category === "orders");

  const figures: HeadlineFigure[] = [];

  if (revenue) {
    const pct = revenue.change_pct;
    figures.push({
      id: "net-revenue",
      label: "Net revenue",
      value: formatIndicatorValue(revenue)?.split(" (")[0] ?? "—",
      change: typeof pct === "number" && Number.isFinite(pct) ? `${pct > 0 ? "+" : ""}${pct.toFixed(1)}%` : null,
      changeTone: typeof pct !== "number" ? "neutral" : pct < 0 ? "negative" : pct > 0 ? "positive" : "neutral",
      note: revenue.reporting_period?.label ?? revenue.metric_definition ?? "",
    });
  }

  // Average order value is derivable only when both halves are real numbers.
  // It is deliberately not computed from a revenue figure the backend could not
  // evidence, and never from a zero order count.
  if (revenue && orders && typeof revenue.value === "number" && typeof orders.value === "number" && orders.value > 0) {
    const aov = revenue.value / orders.value;
    const code = revenue.currency ?? null;
    const amount = aov.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    figures.push({
      id: "average-order-value",
      label: "Average order value",
      // A bare number beside a money label is ambiguous about its unit, so the
      // ISO code travels with it exactly as it does on net revenue.
      value: (code && formatCurrency(aov, code, { fractionDigits: 2 })) || (code ? `${code} ${amount}` : amount),
      change: null,
      changeTone: "neutral",
      note: `Derived from ${orders.value.toLocaleString()} orders — the backend does not report AOV directly.`,
    });
  }

  return figures;
}

// ─────────────────────────────────────────────────────────────────────────────
// History
// ─────────────────────────────────────────────────────────────────────────────

export interface HistoryEntry {
  id: string;
  when: string;
  title: string;
  detail: string;
  state: "current" | "improved" | "resolved" | "regressed";
}

/**
 * There is no history contract, so there is no history panel.
 *
 * The design showed three dated entries ("Dec 04 · readiness held at 82%",
 * "Nov 26 · sync coverage reached 100%", "Nov 18 · tax mismatch resolved").
 * None of that is derivable: the payload carries one snapshot and no previous
 * ones. Recorded activity is the closest thing, but it is sync plumbing, not
 * readiness over time, so it is not substituted here.
 *
 * Left as a function so the decision is visible and testable rather than a
 * silent omission.
 */
export function resolveHistory(): HistoryEntry[] {
  return [];
}

// ─────────────────────────────────────────────────────────────────────────────
// Screen
// ─────────────────────────────────────────────────────────────────────────────

export interface ReadinessPerformanceModel {
  readiness: ReadinessModel;
  indicators: IndicatorRow[];
  gaps: GapItem[];
  headlines: HeadlineFigure[];
  history: HistoryEntry[];
  /** True when business health is absent entirely. */
  noHealth: boolean;
  periodLabel: string | null;
}

export function buildReadinessPerformanceModel(data: CommandCenterData): ReadinessPerformanceModel {
  const health: BusinessHealthContract | undefined = data.business_health ?? undefined;
  return {
    readiness: resolveReadiness(data),
    indicators: resolveIndicators(data),
    gaps: resolveGaps(data),
    headlines: resolveHeadlines(data),
    history: resolveHistory(),
    noHealth: !health,
    periodLabel: health?.reporting_period?.current?.label ?? data.context?.reporting_period?.label ?? null,
  };
}
