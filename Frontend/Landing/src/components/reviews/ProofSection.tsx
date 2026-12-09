import { useRef } from "react";
import { ArrowRight, CheckCircle2, FileSearch, LineChart } from "lucide-react";
import { PROOF } from "@/content";
import { useReveal } from "@/useReveal";

/**
 * Proof: a real pilot store, audited before and after the detector release.
 *
 * This replaced the three generic merchant quotes that used to sit here. A
 * personal quote is a claim about a feeling; these are counts from the store's
 * own rows, each reproducible with a read-only SQL probe (see PROOF in
 * content.ts for the reports they come from and the rules this block keeps).
 *
 * Shape: a before/after row of three measured figures, the specific leaks in
 * the store's own numbers, then provenance. The before/after pairing is the
 * whole point, so it is the thing that gets the most space and the only thing
 * that animates on scroll.
 *
 * Accessibility: the metrics are a definition list, not a table of divs, so a
 * screen reader reads "Leaks found by Revluma: before, 3 of 16; after, 16 of
 * 16" in the intended order. The arrow between before and after is decorative.
 */
export function ProofSection({ id }: { id?: string }) {
  const head = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useReveal(head);
  useReveal(body);

  return (
    <section id={id} aria-labelledby="pf-title" className="pf-section py-16 sm:py-20 lg:py-24">
      <div className="mx-auto max-w-page px-5 sm:px-8">
        <div ref={head} className="mx-auto flex max-w-[54rem] flex-col items-center text-center">
          <p className="fm-eyebrow fx-up" style={{ ["--i" as string]: 0 }}>
            <span className="fm-eyebrow__icon" aria-hidden="true">
              <FileSearch size={13} strokeWidth={2.2} />
            </span>
            {PROOF.eyebrow}
          </p>
          <h2
            id="pf-title"
            className="fx-up mt-5 font-headline text-[clamp(1.75rem,6.4vw,2.3rem)] font-bold leading-[1.08] tracking-[-0.03em] text-ink [font-synthesis:none] [text-wrap:balance] sm:text-[clamp(2.1rem,3.8vw,2.85rem)]"
            style={{ ["--i" as string]: 1 }}
          >
            {PROOF.headline.lead} <span className="text-indigo-deep">{PROOF.headline.accent}</span>
          </h2>
          <p
            className="fx-up mt-4 text-[0.98rem] leading-relaxed text-ink-muted [text-wrap:pretty] sm:text-[1.04rem]"
            style={{ ["--i" as string]: 2 }}
          >
            {PROOF.description}
          </p>
          <p
            className="fx-up mt-4 inline-flex items-center gap-2 rounded-full border border-[#e6e3dc] bg-white/70 px-3.5 py-1.5 text-[0.78rem] font-medium text-ink-muted"
            style={{ ["--i" as string]: 3 }}
          >
            <span className="pf-dot" aria-hidden="true" />
            <span className="font-semibold text-ink">{PROOF.store.label}</span>
            <span aria-hidden="true" className="text-[#c9c5bb]">·</span>
            {PROOF.store.detail}
          </p>
        </div>

        <div ref={body} className="pf-body">
          {/* Before / after: the measured figures. */}
          <dl className="pf-metrics" aria-label="Measured before and after">
            {PROOF.metrics.map((metric, i) => (
              <div
                key={metric.id}
                className="pf-card fx-up"
                data-pf-metric={metric.id}
                style={{ ["--i" as string]: i + 1 }}
              >
                <dt className="pf-label">{metric.label}</dt>
                <dd className="pf-values">
                  <span className="pf-value-pair">
                    <span className="pf-when">Before</span>
                    <span className="pf-before">{metric.before}</span>
                  </span>
                  <ArrowRight size={16} className="pf-arrow" aria-hidden="true" />
                  <span className="pf-value-pair">
                    <span className="pf-when">After</span>
                    <span className="pf-after">{metric.after}</span>
                  </span>
                </dd>
                <p className="pf-note">{metric.note}</p>
              </div>
            ))}
          </dl>

          {/* The leaks themselves, in the store's own numbers. */}
          <div className="pf-examples">
            <h3 className="pf-subhead">
              <LineChart size={15} strokeWidth={2.2} aria-hidden="true" />
              Four of the sixteen, in the store&rsquo;s own numbers
            </h3>
            <ul className="pf-leaks" aria-label="Example leaks found on the pilot store">
              {PROOF.examples.map((example, i) => (
                <li
                  key={example.id}
                  className="pf-leak fx-up"
                  data-pf-leak={example.id}
                  style={{ ["--i" as string]: i + 1 }}
                >
                  <p className="pf-leak-name">{example.leak}</p>
                  <p className="pf-leak-measured">{example.measured}</p>
                  <p className="pf-leak-worth">{example.worth}</p>
                </li>
              ))}
            </ul>
          </div>

          <div className="pf-provenance">
            <h3 className="pf-subhead">
              <CheckCircle2 size={15} strokeWidth={2.2} aria-hidden="true" />
              {PROOF.provenance.label}
            </h3>
            <ul className="pf-lines">
              {PROOF.provenance.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <a href={PROOF.cta.href} className="pf-cta">
              {PROOF.cta.label}
              <ArrowRight size={15} aria-hidden="true" />
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
