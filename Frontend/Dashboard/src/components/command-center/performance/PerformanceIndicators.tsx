import { motion, useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";
import { sharedIndicatorNote, type HeadlineFigure, type IndicatorRow } from "@/lib/storeReadiness";

/**
 * Store performance: the headline figures and the indicator table.
 *
 * The design put a 96px revenue sparkline in each headline card. There is no
 * time series anywhere in `CommandCenterData` — every metric is a single current
 * value plus one comparison value — so a line drawn from that would be a line
 * invented from nothing. The change chip and the comparison are the honest
 * equivalent, and they are what these cards show instead.
 */

const TONE_CHIP: Record<string, string> = {
  positive: "bg-[#ECFDF5] text-[#047857]",
  negative: "bg-[#FFDAD6] text-[#93000A]",
  attention: "bg-[#FEF3C7] text-[#78350F]",
  neutral: "bg-dc-surface-container text-dc-on-surface-variant",
};

export function HeadlineFigures({ figures }: { figures: HeadlineFigure[] }) {
  const reduced = Boolean(useReducedMotion());
  if (figures.length === 0) return null;

  return (
    <section id="store-performance" aria-labelledby="perf-heading" className="min-w-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id="perf-heading" className="font-display text-[19px] font-semibold tracking-[-0.01em] text-dc-on-surface">
          Store performance
        </h2>
        <span className="font-mono text-[12px] text-dc-on-surface-variant">
          Authoritative backend metrics
        </span>
      </div>

      <div className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2">
        {figures.map((figure, index) => (
          <motion.article
            key={figure.id}
            initial={reduced ? false : { opacity: 0, y: 8 }}
            animate={reduced ? {} : { opacity: 1, y: 0 }}
            transition={{ duration: 0.3, delay: index * 0.06, ease: [0.2, 0, 0, 1] }}
            className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-dc-outline-variant bg-dc-surface-lowest p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12px] font-semibold text-dc-on-surface-variant">{figure.label}</span>
              {figure.change ? (
                <span
                  className={cn(
                    "rounded-full px-2.5 py-0.5 text-[11px] font-semibold tabular-nums",
                    TONE_CHIP[figure.changeTone],
                  )}
                >
                  {figure.change}
                </span>
              ) : null}
            </div>
            <p className="font-display text-[30px] font-semibold leading-none tracking-[-0.03em] tabular-nums text-dc-on-surface sm:text-[34px]">
              {figure.value}
            </p>
            {figure.note ? (
              <p className="text-[12px] leading-[1.55] text-dc-on-surface-variant">{figure.note}</p>
            ) : null}
          </motion.article>
        ))}
      </div>
    </section>
  );
}

export function IndicatorTable({ rows }: { rows: IndicatorRow[] }) {
  // Nothing to say and no health contract: the parent renders the reason.
  if (rows.length === 0) return null;

  // When every indicator carries the same note, it is a statement about the
  // contract rather than about each row. Showing it once is honest; repeating it
  // five times looks like five separate findings.
  const shared = sharedIndicatorNote(rows);
  const showNoteColumn = shared === null;

  return (
    <section
      id="performance-indicators"
      aria-labelledby="indicators-heading"
      className="min-w-0 rounded-xl border border-dc-outline-variant bg-dc-surface-lowest p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id="indicators-heading" className="font-display text-[17px] font-semibold tracking-[-0.01em] text-dc-on-surface">
          Performance indicators
        </h2>
        <span className="text-[12px] text-dc-on-surface-variant">Individual business-health dimensions</span>
      </div>

      {/* Containment is the rule for every table in this product: the scroll
          belongs to the card, never to the page. */}
      <div className="mt-3 w-full overflow-x-auto">
        <table className="w-full min-w-[42rem] border-collapse text-left">
          <caption className="sr-only">
            Business-health indicators with the backend's own status, measurement and verified note.
          </caption>
          <thead>
            <tr className="border-b border-dc-surface-high">
              {["Indicator", "Status", "Measurement", ...(showNoteColumn ? ["Verified note"] : [])].map((heading) => (
                <th
                  key={heading}
                  scope="col"
                  className="py-2.5 pr-4 text-[10px] font-semibold uppercase leading-4 tracking-[0.09em] text-dc-on-surface-variant/80"
                >
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-dc-surface-high">
            {rows.map((row) => (
              <tr key={row.id}>
                <th scope="row" className="py-3 pr-4 align-top text-[13px] font-semibold text-dc-on-surface">
                  {row.label}
                  {row.limited ? (
                    <span className="ml-2 rounded-full bg-dc-surface-container px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-dc-on-surface-variant">
                      limited
                    </span>
                  ) : null}
                </th>
                <td className="py-3 pr-4 align-top">
                  {row.status ? (
                    <span
                      className={cn(
                        "inline-block rounded-full px-2.5 py-0.5 text-[11px] font-semibold capitalize",
                        TONE_CHIP[row.statusTone],
                      )}
                    >
                      {row.status}
                    </span>
                  ) : (
                    <span className="text-[12px] text-dc-on-surface-variant">No status asserted</span>
                  )}
                </td>
                <td className="py-3 pr-4 align-top font-mono text-[12.5px] tabular-nums text-dc-on-surface">
                  {/* A figure that could not be formatted is absent, not "—":
                      an em dash next to a label still reads as "measured". */}
                  {row.measurement ?? (
                    <span className="font-sans text-[12px] text-dc-on-surface-variant">
                      {row.limited ? "Withheld — coverage not certified" : "Not reported"}
                    </span>
                  )}
                </td>
                {showNoteColumn ? (
                  <td className="py-3 pr-4 align-top text-[12px] leading-5 text-dc-on-surface-variant">
                    {row.note}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {shared ? (
        <p className="mt-3 border-t border-dc-surface-high pt-2.5 text-[11.5px] leading-[1.55] text-dc-on-surface-variant">
          <span className="font-semibold text-dc-on-surface">Reported for every indicator: </span>
          {shared}
        </p>
      ) : null}
    </section>
  );
}
