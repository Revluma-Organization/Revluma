import { ArrowUpRight, Check } from "lucide-react";
import { HERO, LEDGER, SOURCES } from "./copy";
import { GradeChip, ScanForm } from "./primitives";

/**
 * Opening: the promise, the free scan right where the visitor is, and a
 * leak report built from the pilot store's real (aggregate) findings.
 */
export function Hero() {
  return (
    <section aria-labelledby="hero-title" className="hero">
      <div className="hero__grid-bg" aria-hidden="true" />
      <div className="page hero__inner">
        <div className="hero__copy">
          <p className="hero__eyebrow fx-in" style={{ ["--d" as string]: "0ms" }}>
            <span className="hero__pulse" aria-hidden="true" />
            {HERO.eyebrow}
          </p>
          <h1 id="hero-title" className="hero__title fx-in" style={{ ["--d" as string]: "80ms" }}>
            <span className="block">{HERO.title.lead}</span>{" "}
            <em className="block text-accent">{HERO.title.accent}</em>
          </h1>
          <p className="hero__body fx-in" style={{ ["--d" as string]: "160ms" }}>
            {HERO.body}
          </p>

          <div className="fx-in" style={{ ["--d" as string]: "240ms" }}>
            <ScanForm label={HERO.scan.label} placeholder={HERO.scan.placeholder} cta={HERO.scan.cta} className="mt-8" />
            <ul className="hero__notes" aria-label="About the free scan">
              {HERO.scan.note.map((note) => (
                <li key={note}>
                  <Check size={14} aria-hidden="true" />
                  {note}
                </li>
              ))}
            </ul>
            <a href={HERO.secondary.href} className="link-arrow mt-5">
              {HERO.secondary.label}
              <ArrowUpRight size={16} aria-hidden="true" />
            </a>
          </div>
        </div>

        <LeakLedger />
      </div>

      <div className="page">
        <div className="sources fx-in" style={{ ["--d" as string]: "420ms" }}>
          <p className="sources__label">{SOURCES.label}</p>
          <ul className="sources__list">
            {SOURCES.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

function LeakLedger() {
  return (
    <figure className="ledger fx-rise" aria-labelledby="ledger-title">
      <div className="ledger__head">
        <div>
          <p id="ledger-title" className="ledger__title">
            {LEDGER.title}
          </p>
          <p className="ledger__store">{LEDGER.store}</p>
        </div>
        <span className="ledger__live">
          <span aria-hidden="true" />
          Audited
        </span>
      </div>

      <div className="ledger__scan" aria-hidden="true" />

      <ol className="ledger__rows">
        {LEDGER.rows.map((row, i) => (
          <li key={row.id} className="ledger__row" style={{ ["--i" as string]: i }}>
            <span className="ledger__n">{String(i + 1).padStart(2, "0")}</span>
            <div className="min-w-0">
              <p className="ledger__area">{row.area}</p>
              <p className="ledger__finding">{row.finding}</p>
              <GradeChip grade={row.grade} className="ledger__grade" />
            </div>
            <div className="ledger__figure">
              <span>{row.figure}</span>
              <small>{row.unit}</small>
            </div>
          </li>
        ))}
      </ol>

      <div className="ledger__foot">
        <div>
          <strong>{LEDGER.summary.found}</strong>
          <span>{LEDGER.summary.foundLabel}</span>
        </div>
        <div>
          <strong>{LEDGER.summary.correct}</strong>
          <span>{LEDGER.summary.correctLabel}</span>
        </div>
      </div>
      <figcaption className="ledger__caption">
        {LEDGER.provenance} · <a href="#proof">See how it was measured</a>
      </figcaption>
    </figure>
  );
}
