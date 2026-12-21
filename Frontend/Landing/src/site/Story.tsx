import { useRef } from "react";
import { ArrowDownRight, Bell, CornerDownRight, RotateCcw, TrendingDown } from "lucide-react";
import { useReveal } from "@/useReveal";
import { LOOP, WHY } from "./copy";
import { GradeChip, SectionHead } from "./primitives";

/** 01: the gap between a dashboard number and an explanation. */
export function WhySection() {
  const ref = useRef<HTMLDivElement>(null);
  useReveal(ref);
  return (
    <section aria-labelledby="why-title" className="section section--paper">
      <div className="page">
        <SectionHead id="why-title" index={WHY.index} eyebrow={WHY.eyebrow} title={WHY.title} body={WHY.body} />

        <div ref={ref} className="why reveal-group">
          <div className="why__card why__card--before reveal-item">
            <p className="why__label">{WHY.before.label}</p>
            <p className="why__metric">{WHY.before.metric}</p>
            <p className="why__value">
              {WHY.before.value}
              <span>
                <TrendingDown size={16} aria-hidden="true" />
                {WHY.before.delta}
              </span>
            </p>
            <div className="why__spark" aria-hidden="true">
              <svg viewBox="0 0 240 64" preserveAspectRatio="none">
                <path d="M0 18 L34 22 L68 16 L102 20 L136 46 L170 50 L204 47 L240 52" />
              </svg>
            </div>
            <p className="why__caption">{WHY.before.caption}</p>
          </div>

          <div className="why__arrow reveal-item" aria-hidden="true">
            <ArrowDownRight size={22} />
          </div>

          <div className="why__card why__card--after reveal-item">
            <p className="why__label why__label--accent">{WHY.after.label}</p>
            <p className="why__summary">{WHY.after.summary}</p>
            <ul className="why__lines">
              {WHY.after.lines.map((line) => (
                <li key={line.text}>
                  <GradeChip grade={line.grade} />
                  <span>{line.text}</span>
                </li>
              ))}
            </ul>
            <p className="why__next">
              <CornerDownRight size={15} aria-hidden="true" />
              {WHY.after.next}
            </p>
          </div>
        </div>
        <p className="sample-note">{WHY.sample}</p>
      </div>
    </section>
  );
}

/** 02: the product loop, one step per row, each with a small interface vignette. */
export function LoopSection() {
  return (
    <section id="how-it-works" aria-labelledby="loop-title" className="section section--paper-deep">
      <div className="page">
        <SectionHead id="loop-title" index={LOOP.index} eyebrow={LOOP.eyebrow} title={LOOP.title} />
        <ol className="loop">
          {LOOP.steps.map((step, i) => (
            <LoopStep key={step.id} step={step} n={i + 1} />
          ))}
        </ol>
        <p className="sample-note">Illustrations use sample data.</p>
      </div>
    </section>
  );
}

function LoopStep({ step, n }: { step: (typeof LOOP.steps)[number]; n: number }) {
  const ref = useRef<HTMLLIElement>(null);
  useReveal(ref);
  return (
    <li ref={ref} className="loop__step reveal-group">
      <div className="loop__text reveal-item">
        <p className="loop__label">
          <span>{String(n).padStart(2, "0")}</span>
          {step.label}
        </p>
        <h3 className="loop__title">{step.title}</h3>
        <p className="loop__body">{step.body}</p>
      </div>
      <div className="loop__art reveal-item" aria-hidden="true">
        {step.id === "detect" ? <DetectArt /> : null}
        {step.id === "investigate" ? <InvestigateArt /> : null}
        {step.id === "prioritize" ? <PrioritizeArt /> : null}
        {step.id === "fix" ? <FixArt /> : null}
      </div>
    </li>
  );
}

function DetectArt() {
  return (
    <div className="vig">
      <div className="vig__row vig__row--signal">
        <Bell size={15} />
        <span className="vig__strong">New signal</span>
        <span className="vig__muted ml-auto font-mono">09:42</span>
      </div>
      <p className="vig__headline">Refund requests above their usual level</p>
      <svg className="vig__chart" viewBox="0 0 300 80" preserveAspectRatio="none">
        <path className="vig__band" d="M0 52 L300 52 L300 70 L0 70 Z" />
        <path className="vig__line" d="M0 60 L40 58 L80 62 L120 57 L160 59 L200 44 L240 30 L270 24 L300 18" />
        <circle className="vig__dot" cx="300" cy="18" r="4" />
      </svg>
      <p className="vig__muted">Summer Linen · refunds · last 14 days</p>
    </div>
  );
}

function InvestigateArt() {
  return (
    <div className="vig">
      <p className="vig__q">Why are refunds rising in Summer Linen?</p>
      <ul className="vig__list">
        <li>
          <GradeChip grade="verified" />
          <span>Concentrated in one collection</span>
        </li>
        <li>
          <GradeChip grade="calculated" />
          <span>"Fit" is the top return reason, 58%</span>
        </li>
        <li>
          <GradeChip grade="hypothesis" />
          <span>Size guide may be unclear</span>
        </li>
        <li>
          <GradeChip grade="unknown" />
          <span>Return reasons missing on some orders</span>
        </li>
      </ul>
    </div>
  );
}

function PrioritizeArt() {
  const rows = [
    { t: "Refunds rising in Summer Linen", s: "High", w: 92 },
    { t: "Fewer mobile checkouts completed", s: "High", w: 78 },
    { t: "Best seller running low", s: "Medium", w: 54 },
  ];
  return (
    <div className="vig">
      <p className="vig__muted mb-3 font-mono uppercase tracking-[0.12em]">Today's priorities</p>
      <ol className="vig__rank">
        {rows.map((r, i) => (
          <li key={r.t}>
            <span className="font-mono text-ink-muted">{i + 1}</span>
            <span className="min-w-0 flex-1 truncate">{r.t}</span>
            <span className={`vig__sev vig__sev--${r.s.toLowerCase()}`}>{r.s}</span>
            <span className="vig__bar">
              <span style={{ width: `${r.w}%` }} />
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function FixArt() {
  return (
    <div className="vig">
      <p className="vig__muted mb-2 font-mono uppercase tracking-[0.12em]">Preview change</p>
      <div className="vig__diff">
        <p className="vig__diff-del">− Size guide: "Runs true to size"</p>
        <p className="vig__diff-add">+ Size guide: "Runs small. Consider one size up"</p>
      </div>
      <div className="vig__row mt-3">
        <span className="vig__btn">Approve</span>
        <span className="vig__btn vig__btn--ghost">
          <RotateCcw size={13} /> Roll back
        </span>
        <span className="vig__muted ml-auto">Refunds: watching</span>
      </div>
    </div>
  );
}
