import type { CommandCenterData } from "@/components/command-center/types";
import type {
  OperationalBriefingTone,
  ResolvedDevelopmentEntry,
  ResolvedOperationalBriefing,
} from "./operationalBriefing";

/**
 * "Today's Brief" — the presentation model for the operational brief.
 *
 * The resolver (`operationalBriefing.ts`) already answers *what is true*. This
 * module decides *what is worth showing*, which is a separate and smaller
 * job. The merchant should be able to read this card for five seconds and
 * understand their store; anything that competes with that is a defect.
 *
 * Three rules, each load-bearing:
 *
 * 1. **At most three developments are visible.** More than three and the card
 *    becomes a list to be worked through rather than a brief to be read.
 * 2. **Every development is explicitly a development, not a system event.**
 *    The user was emphatic: no "Shopify store synced", no backend names, no
 *    resource identifiers. Those are filtered out here, not merely unstyled.
 * 3. **Nothing is invented.** If there are no figures, no figures are shown. If
 *    nothing changed, the card says so rather than manufacturing filler.
 */

/** How many developments are visible before "View full brief". */
export const VISIBLE_DEVELOPMENT_LIMIT = 3;

export interface BriefMetric {
  id: string;
  label: string;
  value: string;
  /** Only ever a recorded comparison, never a computed delta. */
  detail: string | null;
  tone: OperationalBriefingTone;
}

/**
 * The figures that belong in a brief.
 *
 * Deliberately a *curated* list, not "all metrics": revenue, orders and units
 * are the three a merchant reads first. Anything unavailable is omitted
 * entirely — a dash in a metric row costs the same attention as a number and
 * buys nothing.
 */
export function resolveBriefMetrics(data: CommandCenterData): BriefMetric[] {
  const usable = data.metrics.filter(
    (metric) =>
      metric.availability === "available" &&
      typeof metric.value === "number" &&
      // A zero is only a fact when the backend says it is verified. An
      // unverified zero is withheld elsewhere in the product; it must not
      // reappear here as a confident "0".
      !(metric.value === 0 && metric.zero_semantics === "unverified_zero_withheld"),
  );

  const pick = (ids: string[]) => usable.find((metric) => ids.includes(metric.id));

  const format = (metric: CommandCenterData["metrics"][number]): string => {
    const value = metric.value as number;
    if (metric.unit === "money" && metric.currency) {
      try {
        return new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: metric.currency,
          maximumFractionDigits: value % 1 === 0 ? 0 : 2,
        }).format(value);
      } catch {
        return `${metric.currency} ${value.toLocaleString()}`;
      }
    }
    if (metric.unit === "percent") return `${value}%`;
    return value.toLocaleString();
  };

  const revenue = pick(["net_sales_today", "gross_sales_today", "revenue_today", "net_sales"]);
  const orders = pick(["orders_today", "net_orders", "order_count_today", "orders"]);
  const units = pick(["units_sold_today", "units_sold", "items_sold_today"]);

  const out: BriefMetric[] = [];
  for (const [metric, label] of [
    [revenue, "Revenue"],
    [orders, "Orders"],
    [units, "Units sold"],
  ] as const) {
    if (!metric) continue;
    out.push({
      id: metric.id,
      label,
      value: format(metric),
      // The metric's own definition is documented, not a delta we computed.
      detail: metric.definition || null,
      tone: "neutral",
    });
  }
  return out;
}

/** Lifecycle → the plain-language badge a merchant reads. */
/**
 * Lifecycle is *recency*, not severity.
 *
 * "New" must not be amber: a store can have three new developments and none
 * of them a problem, and three amber chips in a row reads as three warnings.
 * Violet means "this is new information", neutral means "still going", green
 * means "settled".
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
  explanation: string;
  badgeLabel: string;
  tone: OperationalBriefingTone;
  timeLabel: string;
  exactTimeTitle: string | null;
  route: string | null;
  actionLabel: string | null;
}

/**
 * System-event vocabulary that must never reach the merchant.
 *
 * The user was explicit: "Shopify store synced", backend names, resource ids
 * — "no, no, no, we are not doing any of these things."
 *
 * This is a **belt-and-braces** filter. The resolver is already expected to
 * produce merchant-facing copy; this catches anything that slips through
 * because a backend added a new category. It is intentionally narrow: it
 * matches *sync/plumbing* language, not business language that happens to
 * mention a system ("Inventory is out of sync with the storefront" is a real
 * business problem and must survive).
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

/** True when a development reads as internal plumbing rather than business. */
export function isSystemEvent(entry: Pick<ResolvedDevelopmentEntry, "title" | "explanation">): boolean {
  // Only the title decides. An explanation may legitimately mention a source
  // ("recorded from your orders source") without the row being an event log.
  return SYSTEM_EVENT.test(entry.title);
}

export interface BriefModel {
  /** At most `VISIBLE_DEVELOPMENT_LIMIT`, ordered new → ongoing → resolved. */
  visible: BriefDevelopment[];
  /** The remainder, revealed by "View full brief". */
  rest: BriefDevelopment[];
  hiddenCount: number;
  metrics: BriefMetric[];
  /** True when no development survived filtering. */
  quiet: boolean;
  /** Headline + summary, verbatim from the resolver. */
  headline: string;
  summary: string;
}

const LIFECYCLE_ORDER: Record<ResolvedDevelopmentEntry["lifecycle"], number> = {
  new: 0,
  ongoing: 1,
  resolved: 2,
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
  options: { timezone: string; now: Date },
): BriefDevelopment {
  const meta = LIFECYCLE[entry.lifecycle] ?? { label: entry.lifecycleLabel, tone: "neutral" as const };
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
  };
}

/**
 * Build the card's model.
 *
 * Ordering is lifecycle first (what is new matters more than what continues),
 * then the resolver's own order, which is already newest-first. A stable sort
 * keeps that within each group.
 */
export function buildBriefModel(
  data: CommandCenterData,
  briefing: ResolvedOperationalBriefing,
  options: { now?: Date } = {},
): BriefModel {
  const now = options.now ?? new Date();
  const candidates = briefing.developments.items
    .filter((entry) => !isSystemEvent(entry))
    .sort((a, b) => LIFECYCLE_ORDER[a.lifecycle] - LIFECYCLE_ORDER[b.lifecycle]);

  const developments = candidates.map((entry) =>
    toBriefDevelopment(entry, { timezone: briefing.context.timezone, now }),
  );

  return {
    visible: developments.slice(0, VISIBLE_DEVELOPMENT_LIMIT),
    rest: developments.slice(VISIBLE_DEVELOPMENT_LIMIT),
    hiddenCount: Math.max(0, developments.length - VISIBLE_DEVELOPMENT_LIMIT),
    metrics: resolveBriefMetrics(data),
    quiet: developments.length === 0,
    headline: briefing.assessment.headline,
    summary: briefing.assessment.summary,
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
