import { motion, useReducedMotion } from "framer-motion";
import { ArrowRight, Database, TrendingDown } from "lucide-react";
import { cn } from "@/lib/utils";
import type { GapItem } from "@/lib/storeReadiness";

/**
 * Weaknesses & improvements.
 *
 * The two kinds are labelled in the UI, not just in the model: a *data* gap means
 * "we cannot see enough to tell you", a *commercial* gap means "the store is
 * measurably worse". Showing both in the same red card would let a missing
 * webhook read as a failing business.
 */
export function GapsPanel({
  gaps,
  onOpenRoute,
}: {
  gaps: GapItem[];
  onOpenRoute?: (route: string) => void;
}) {
  const reduced = Boolean(useReducedMotion());

  return (
    <section id="weaknesses-improvements" aria-labelledby="gaps-heading" className="flex min-w-0 flex-col">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id="gaps-heading" className="font-display text-[19px] font-semibold tracking-[-0.01em] text-dc-on-surface">
          Weaknesses &amp; improvements
        </h2>
        <span className="text-[12px] text-dc-on-surface-variant">
          {gaps.length === 0 ? "Nothing evidenced" : `${gaps.length} evidenced`}
        </span>
      </div>

      <div className="mt-3 flex min-w-0 flex-col gap-3">
        {gaps.length === 0 ? (
          <div className="rounded-xl border border-dc-outline-variant bg-dc-surface-lowest px-4 py-5">
            <p className="text-[13px] font-semibold text-dc-on-surface">No gaps are evidenced right now</p>
            <p className="mt-1 text-[12px] leading-[1.55] text-dc-on-surface-variant">
              Every reported source is certified, and no verified finding asserts a deterioration. This
              describes the evidence the backend holds — it is not proof that the store is healthy.
            </p>
          </div>
        ) : (
          gaps.map((gap, index) => {
            const isData = gap.kind === "data";
            const Icon = isData ? Database : TrendingDown;
            return (
              <motion.article
                key={gap.id}
                initial={reduced ? false : { opacity: 0, y: 8 }}
                animate={reduced ? {} : { opacity: 1, y: 0 }}
                transition={{ duration: 0.3, delay: index * 0.05, ease: [0.2, 0, 0, 1] }}
                className="flex min-w-0 flex-col gap-3 rounded-xl border border-dc-outline-variant bg-dc-surface-lowest p-4 sm:p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-2.5">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
                        isData ? "bg-[#EFF4FF] text-[#002682]" : "bg-[#FFDAD6] text-[#93000A]",
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" strokeWidth={2.2} />
                    </span>
                    <div className="flex min-w-0 flex-col gap-0.5">
                      {/* The kind is stated in words. Colour alone would not
                          survive greyscale, a screen reader, or a colour-blind
                          merchant — and this is the distinction that decides
                          whether they have a bug or a business problem. */}
                      <span className="text-[10px] font-semibold uppercase tracking-[0.09em] text-dc-on-surface-variant/80">
                        {isData ? "Data gap — limits what we can show" : "Commercial — measured change"}
                      </span>
                      <h3 className="text-[14px] font-semibold leading-[1.4] text-dc-on-surface">{gap.title}</h3>
                    </div>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
                      gap.tone === "negative" ? "bg-[#FFDAD6] text-[#93000A]" : "bg-[#FEF3C7] text-[#78350F]",
                    )}
                  >
                    {gap.tone === "negative" ? "Critical" : "Attention"}
                  </span>
                </div>

                <p className="text-[12.5px] leading-[1.6] text-dc-on-surface-variant">{gap.explanation}</p>

                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-lg bg-dc-surface-container px-3.5 py-2.5">
                  <span className="min-w-0 text-[12px] font-medium text-dc-on-surface">
                    {gap.recommendation ? (
                      <>
                        <span className="text-dc-on-surface-variant">Recommended: </span>
                        {gap.recommendation}
                      </>
                    ) : (
                      <span className="text-dc-on-surface-variant">
                        The backend recommends no action for this finding.
                      </span>
                    )}
                  </span>
                  <span className="flex shrink-0 items-center gap-3">
                    <span className="font-mono text-[11px] text-dc-on-surface-variant">{gap.confidence}</span>
                    {gap.route && onOpenRoute ? (
                      <button
                        type="button"
                        onClick={() => onOpenRoute(gap.route!)}
                        className="inline-flex items-center gap-1 rounded text-[12px] font-semibold text-brand transition-colors hover:text-brand-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2"
                      >
                        Investigate
                        <ArrowRight className="h-3 w-3" aria-hidden="true" />
                      </button>
                    ) : null}
                  </span>
                </div>
              </motion.article>
            );
          })
        )}
      </div>
    </section>
  );
}
