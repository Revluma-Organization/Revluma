import type { CSSProperties } from "react";
import { Bell, Check, CircleHelp, Sparkles, TrendingDown } from "lucide-react";

/**
 * Small, calm illustrations for the four "What Revluma does" cards.
 *
 * Each one shows a single idea with a handful of elements, in the product's
 * own visual language (hairline cards, worded statuses, one indigo accent),
 * rather than a full dashboard screen. One sample story runs through all
 * four: refunds rising in a "Summer Linen" collection are detected,
 * investigated, ranked first and turned into a next step that is monitored.
 * No money figures or percentages. Decorative: the card copy carries the
 * meaning, so every illustration is aria-hidden.
 */

export const vars = (v: Record<string, string | number>) => v as CSSProperties;
const step = (r: number) => vars({ "--r": r });

/* 01 Detect: one new signal, with the spike that raised it. */
export function DetectArt() {
  return (
    <div className="fx-art__stack">
      <span className="fx-ghost fx-ghost--2" />
      <span className="fx-ghost fx-ghost--1" />
      <div className="fx-mini fx-signal fx-in" style={step(0)}>
        <div className="fx-signal__head">
          <span className="fx-signal__bell">
            <Bell size={13} strokeWidth={2} />
          </span>
          <b>New signal</b>
          <span className="fx-signal__time">12m</span>
        </div>
        <p className="fx-signal__text">Refund requests above their usual level</p>
        <div className="fx-signal__foot">
          <span className="fx-signal__meta">Summer Linen · Refunds</span>
          <svg className="fx-spark" viewBox="0 0 96 28" fill="none">
            <path className="fx-spark__base" d="M2 20 H94" />
            <path className="fx-spark__line" pathLength={1} d="M2 20 L14 19 L26 21 L38 18 L50 20 L60 19 L70 15 L80 9 L90 5" />
            <circle className="fx-spark__dot" cx="90" cy="5" r="3" />
          </svg>
        </div>
      </div>
    </div>
  );
}

/* 02 Investigate: a question, and the evidence behind the answer. */
export function InvestigateArt() {
  return (
    <div className="fx-art__col">
      <p className="fx-ask fx-in" style={step(0)}>
        Why are refunds rising in Summer Linen?
      </p>
      <div className="fx-mini fx-evidence fx-in" style={step(1)}>
        <div className="fx-evidence__row">
          <Check className="fx-ok" size={14} strokeWidth={2.4} />
          <span>Concentrated in one collection</span>
          <em className="fx-tag fx-tag--fact">Verified</em>
        </div>
        <div className="fx-evidence__row">
          <Check className="fx-ok" size={14} strokeWidth={2.4} />
          <span>Fit is the top return reason</span>
          <em className="fx-tag fx-tag--fact">Verified</em>
        </div>
        <div className="fx-evidence__row">
          <CircleHelp className="fx-maybe" size={14} strokeWidth={2.2} />
          <span>Size guide may be unclear</span>
          <em className="fx-tag fx-tag--hypo">Hypothesis</em>
        </div>
      </div>
    </div>
  );
}

const PRIORITIES: { title: string; level: "High" | "Medium"; impact: 1 | 2 | 3 }[] = [
  { title: "Refunds rising in Summer Linen", level: "High", impact: 3 },
  { title: "Fewer mobile checkouts", level: "Medium", impact: 2 },
  { title: "Best seller selling out", level: "Medium", impact: 2 },
];

/* 03 Prioritize: three issues, ranked. */
export function PrioritizeArt() {
  return (
    <div className="fx-mini fx-rank">
      {PRIORITIES.map((p, i) => (
        <div key={p.title} className={`fx-rank__row fx-in${i === 0 ? " is-top" : ""}`} style={step(i)}>
          <span className="fx-rank__n">{i + 1}</span>
          <span className="fx-rank__title">{p.title}</span>
          <span className={`fx-level fx-level--${p.level.toLowerCase()}`}>{p.level}</span>
          <span className="fx-meter" data-v={p.impact}>
            <i />
            <i />
            <i />
          </span>
        </div>
      ))}
    </div>
  );
}

/* 04 Advise & Monitor: one recommended step, and whether it is working. */
export function AdviseArt() {
  return (
    <div className="fx-art__col">
      <div className="fx-mini fx-advice fx-in" style={step(0)}>
        <span className="fx-advice__kicker">
          <Sparkles size={12} strokeWidth={2} />
          Recommended next step
        </span>
        <p className="fx-advice__text">Review size guidance on Summer Linen pages</p>
      </div>
      <div className="fx-mini fx-watch fx-in" style={step(1)}>
        <span className="fx-watch__label">Refund requests</span>
        <svg className="fx-trend" viewBox="0 0 72 22" fill="none">
          <path className="fx-trend__line" pathLength={1} d="M2 5 L14 6 L26 9 L38 12 L50 15 L60 16 L70 18" />
        </svg>
        <span className="fx-watch__state">
          <TrendingDown size={13} strokeWidth={2.2} />
          Improving
        </span>
      </div>
    </div>
  );
}
