import { cn } from "@/lib/utils";
import { dc } from "./tokens";
import type { Finding, SignalCategoryId } from "./types";
import { SIGNAL_CATEGORY_LABELS, relativeTime } from "./findingDisplay";

/**
 * Leak & risk breakdown — the design's right-hand summary panel.
 *
 * Everything is derived from the same open, verified findings the queue lists,
 * grouped by signal category. Three things the design shows that we do not
 * fabricate:
 *
 * - the "60%" corner badge: there is no coverage-to-risk ratio in the payload,
 *   so the badge shows the *evaluated share of signal categories* instead,
 *   labelled "evaluated";
 * - the red/amber proportional bar: we cannot rank categories against each
 *   other by absolute risk, so each segment's width is the count of findings in
 *   that category — a real proportion of the queue;
 * - the "1/19 out of stock" and "subdomain active" detail strings: those live
 *   in the finding description, which the design does not show here. We show
 *   the finding's recorded category-and-count line instead.
 */

const CATEGORY_ORDER: SignalCategoryId[] = [
  "sales_revenue",
  "product_inventory",
  "storefront_readiness",
  "conversion_purchasing",
  "customer_fulfillment",
  "traffic_acquisition",
];

export interface LeakCategory {
  id: string;
  label: string;
  count: number;
  highestSeverity: Finding["severity"];
  latestDetectedAt: string | null;
}

const SEVERITY_RANK: Record<Finding["severity"], number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

const SEGMENT_COLOR: Record<Finding["severity"], string> = {
  critical: "bg-dc-error",
  high: "bg-dc-error",
  medium: "bg-dc-warning",
  low: "bg-dc-success",
};

const DOT_COLOR: Record<Finding["severity"], string> = {
  critical: "bg-dc-error",
  high: "bg-dc-error",
  medium: "bg-dc-warning",
  low: "bg-dc-success",
};

function categoryKeyFor(finding: Finding): SignalCategoryId | null {
  if (finding.signal_category) return finding.signal_category;
  return null;
}

export function resolveLeakCategories(findings: Finding[]): LeakCategory[] {
  const groups = new Map<string, LeakCategory>();

  for (const finding of findings) {
    const id = categoryKeyFor(finding) ?? finding.category ?? "other";
    const existing = groups.get(id);
    if (!existing) {
      groups.set(id, {
        id,
        label:
          SIGNAL_CATEGORY_LABELS[id as SignalCategoryId] ??
          finding.category?.replaceAll("_", " ") ??
          "Other",
        count: 1,
        highestSeverity: finding.severity,
        latestDetectedAt: finding.detected_at ?? null,
      });
      continue;
    }
    existing.count += 1;
    if (SEVERITY_RANK[finding.severity] > SEVERITY_RANK[existing.highestSeverity]) {
      existing.highestSeverity = finding.severity;
    }
    if (
      finding.detected_at &&
      (!existing.latestDetectedAt ||
        new Date(finding.detected_at).getTime() > new Date(existing.latestDetectedAt).getTime())
    ) {
      existing.latestDetectedAt = finding.detected_at;
    }
  }

  const ordered = [...groups.values()].sort((a, b) => {
    const bySeverity = SEVERITY_RANK[b.highestSeverity] - SEVERITY_RANK[a.highestSeverity];
    if (bySeverity !== 0) return bySeverity;
    const aIndex = CATEGORY_ORDER.indexOf(a.id as SignalCategoryId);
    const bIndex = CATEGORY_ORDER.indexOf(b.id as SignalCategoryId);
    if (aIndex !== -1 && bIndex !== -1) return aIndex - bIndex;
    return b.count - a.count;
  });

  return ordered;
}

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

export interface LeakRiskBreakdownProps {
  findings: Finding[];
  totalCategories: number | null;
  evaluatedCategories: number | null;
  className?: string;
}

export function LeakRiskBreakdown({
  findings,
  totalCategories,
  evaluatedCategories,
  className,
}: LeakRiskBreakdownProps) {
  const categories = resolveLeakCategories(findings);
  const total = categories.reduce((sum, category) => sum + category.count, 0);

  const evaluatedShare =
    totalCategories && totalCategories > 0 && evaluatedCategories !== null
      ? Math.round((evaluatedCategories / totalCategories) * 100)
      : null;

  return (
    <section
      aria-labelledby="leak-risk-heading"
      className={cn(dc.surface, "flex min-w-0 flex-col", className)}
    >
      <div className="flex items-start justify-between gap-3 px-5 pt-4">
        <h2 id="leak-risk-heading" className={cn(dc.label, "text-dc-on-surface-variant")}>
          Leak &amp; risk breakdown
        </h2>
        {evaluatedShare !== null && (
          <span
            title={`${evaluatedCategories} of ${totalCategories} signal categories evaluated`}
            className="inline-flex shrink-0 items-center rounded-md border border-dc-outline-variant bg-dc-surface-low px-2 py-1 text-[11.5px] font-semibold tabular-nums text-dc-on-surface-variant"
          >
            {evaluatedShare}% evaluated
          </span>
        )}
      </div>

      <div className="px-5 pt-2">
        <p className="font-display text-[19px] font-bold leading-7 tracking-[-0.02em] text-dc-on-surface">
          {total > 0 ? (
            <>
              {total} actionable of {findings.length} signal{findings.length === 1 ? "" : "s"}
            </>
          ) : (
            "No actionable signals"
          )}
        </p>
      </div>

      {/* Proportional stacked bar: one segment per category, width by count. */}
      {total > 0 && (
        <div className="px-5 pt-4">
          <div
            className="flex h-2 w-full overflow-hidden rounded-full bg-dc-surface-high"
            role="img"
            aria-label={categories
              .map((category) => `${category.label}: ${category.count}`)
              .join(", ")}
          >
            {categories.map((category) => (
              <span
                key={category.id}
                className={cn("h-full first:rounded-l-full last:rounded-r-full", SEGMENT_COLOR[category.highestSeverity])}
                style={{ width: `${(category.count / total) * 100}%` }}
              />
            ))}
          </div>
        </div>
      )}

      <ul className="mt-4 flex-1 divide-y divide-dc-surface-high border-t border-dc-surface-high">
        {categories.map((category) => (
          <li
            key={category.id}
            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-5 py-2.5"
          >
            <span className="inline-flex min-w-0 items-center gap-2 text-[12.5px] font-medium text-dc-on-surface">
              <span
                aria-hidden="true"
                className={cn("h-2 w-2 shrink-0 rounded-full", DOT_COLOR[category.highestSeverity])}
              />
              <span className="truncate">{category.label}</span>
            </span>
            <span className={cn(dc.mono, "shrink-0 text-dc-on-surface-variant")}>
              {category.count} {capitalize(category.highestSeverity)}
              {category.latestDetectedAt ? ` · ${relativeTime(category.latestDetectedAt)}` : ""}
            </span>
          </li>
        ))}
        {categories.length === 0 && (
          <li className="px-5 py-6 text-[12.5px] leading-5 text-dc-on-surface-variant">
            No open verified findings are recorded, so there is no leak to break down. This is not
            proof that none exists.
          </li>
        )}
      </ul>
    </section>
  );
}

export default LeakRiskBreakdown;
