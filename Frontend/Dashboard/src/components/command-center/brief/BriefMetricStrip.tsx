import type { BriefMetric } from "@/lib/briefPresentation";
import type { OperationalBriefingTone } from "@/lib/operationalBriefing";
import { cn } from "@/lib/utils";

/**
 * The figure strip inside Today's Brief.
 *
 * Deliberately NOT a KPI dashboard. Four compact cells, no cards-within-cards,
 * no sparklines, no decorative icons. Each cell is a label, a number, and one
 * optional line of *supported* context.
 *
 * Evidence rules enforced here:
 *  - a metric whose value is unavailable never reaches this component (the
 *    model drops it), so "—" is never rendered as if it were data;
 *  - a comparison appears only when the backend certified one (the model
 *    attaches `change` only for complete coverage and a non-zero baseline);
 *  - an approximated value keeps its exact figure in `title`, so abbreviating
 *    never hides the number.
 */

const CHANGE_TONE: Record<OperationalBriefingTone, string> = {
  positive: "text-success",
  negative: "text-danger",
  attention: "text-warning",
  progress: "text-brand",
  neutral: "text-dc-on-surface-variant",
};

export function BriefMetricStrip({ metrics }: { metrics: BriefMetric[] }) {
  if (metrics.length === 0) return null;

  return (
    <dl
      data-brief-metrics=""
      className={cn(
        "grid min-w-0 gap-x-5 gap-y-3",
        // 2-up on phones so labels never truncate; 4-up once there is room.
        metrics.length >= 4
          ? "grid-cols-2 sm:grid-cols-4"
          : metrics.length === 3
            ? "grid-cols-3"
            : "grid-cols-2",
      )}
    >
      {metrics.map((metric) => (
        <div key={metric.id} className="min-w-0">
          <dt className="text-[10.5px] font-medium leading-[1.35] text-dc-on-surface-variant">
            {metric.label}
          </dt>
          <dd className="mt-0.5 min-w-0">
            <span
              className="block text-[17px] font-semibold leading-[1.25] tabular-nums tracking-[-0.015em] text-dc-on-surface"
              title={metric.exact !== metric.value ? metric.exact : undefined}
            >
              {metric.value}
            </span>
            {metric.change ? (
              // On the narrowest screens the qualifier is dropped and the
              // percentage kept: "−5.2%" is the fact, "vs previous 7 days" is
              // context the expanded brief already states in full.
              <span
                className={cn(
                  "mt-0.5 block text-[10.5px] font-medium leading-[1.35] tabular-nums",
                  CHANGE_TONE[metric.change.tone],
                )}
              >
                <span className="sm:hidden">{metric.change.percent}</span>
                <span className="hidden sm:inline">{metric.change.label}</span>
              </span>
            ) : metric.limited && metric.limitedReason ? (
              // Not a comparison — an honest note that the figure is context
              // only. Never a fabricated "0%".
              <span className="mt-0.5 block text-[10.5px] leading-[1.35] text-dc-on-surface-variant/85">
                Limited coverage
              </span>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}
