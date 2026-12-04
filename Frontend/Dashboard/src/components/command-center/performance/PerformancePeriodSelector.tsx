import { REPORTING_PERIOD_OPTIONS, type ReportingPeriodKey } from "@/lib/overviewReporting";
import { cn } from "@/lib/utils";

/**
 * Period control for Store Performance.
 *
 * This is **not** a new period system. It renders the same
 * `REPORTING_PERIOD_OPTIONS` that drive the Command Center payload and calls
 * the same `selectPeriod` the rest of the dashboard uses, so the section can
 * never disagree with the data it is rendering.
 *
 * Implemented as a radio group rather than tabs: the options change *what you
 * are looking at*, not which panel is visible, and a radio group announces its
 * selected state correctly without pretending to be navigation.
 */
export function PerformancePeriodSelector({
  value,
  onChange,
  disabled,
}: {
  value: ReportingPeriodKey;
  onChange: (next: ReportingPeriodKey) => void;
  disabled?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Reporting period"
      className="inline-flex min-w-0 items-center gap-0.5 rounded-md border border-dc-outline-variant bg-dc-surface-lowest p-0.5"
    >
      {REPORTING_PERIOD_OPTIONS.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            // The visible text is abbreviated differently at two breakpoints,
            // so the accessible name is set explicitly. Without this, jsdom and
            // screen readers announce "7d 7 days" — both spans contribute
            // because the responsive hiding is CSS, not markup.
            aria-label={`${option.days} days`}
            disabled={disabled}
            onClick={() => !active && onChange(option.value)}
            title={option.label}
            className={cn(
              "inline-flex min-h-6 shrink-0 cursor-pointer items-center rounded px-2 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-55",
              active
                ? "bg-white text-dc-on-surface shadow-[0_1px_2px_rgba(16,24,40,0.08)]"
                : "text-dc-on-surface-variant hover:text-dc-on-surface",
            )}
          >
            <span aria-hidden="true" className="sm:hidden">{option.days}d</span>
            <span aria-hidden="true" className="hidden sm:inline">{option.label.replace("Last ", "")}</span>
          </button>
        );
      })}
    </div>
  );
}
