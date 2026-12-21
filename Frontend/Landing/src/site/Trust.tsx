import { useRef } from "react";
import { ArrowRight, Check, RotateCcw, ShieldCheck } from "lucide-react";
import { useReveal } from "@/useReveal";
import { Conversation } from "@/components/meet-rev/MeetRevSection";
import { GRADES, PROOF, REV, SAFETY } from "./copy";
import { GradeChip, SectionHead } from "./primitives";

/** 03: the real Rev conversation demo (shared with the app's patterns). */
export function RevSection() {
  const ref = useRef<HTMLDivElement>(null);
  useReveal(ref);
  return (
    <section id="meet-rev" aria-labelledby="rev-title" className="section section--paper">
      <div className="page">
        <SectionHead id="rev-title" index={REV.index} eyebrow={REV.eyebrow} title={REV.title} body={REV.body} />
        <div ref={ref} className="mr-stage rev-stage">
          <Conversation />
        </div>
      </div>
    </section>
  );
}

/** 04: the evidence grades, Revluma's signature. Dark, quiet, typographic. */
export function GradesSection() {
  const ref = useRef<HTMLUListElement>(null);
  useReveal(ref);
  return (
    <section aria-labelledby="grades-title" className="section section--night">
      <div className="page">
        <SectionHead id="grades-title" tone="night" index={GRADES.index} eyebrow={GRADES.eyebrow} title={GRADES.title} body={GRADES.body} />
        <ul ref={ref} className="grades reveal-group">
          {GRADES.items.map((item) => (
            <li key={item.id} className="grades__item reveal-item">
              <GradeChip grade={item.id} className="grade--night" />
              <p className="grades__body">{item.body}</p>
              <p className="grades__example">
                <span aria-hidden="true">“</span>
                {item.example}
                <span aria-hidden="true">”</span>
              </p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/** 05: the pilot-store proof. Every figure comes from PROOF (see content.ts for sources). */
export function ProofSection() {
  const ref = useRef<HTMLDivElement>(null);
  useReveal(ref);
  return (
    <section id="proof" aria-labelledby="proof-title" className="section section--paper">
      <div className="page">
        <SectionHead
          id="proof-title"
          index="05"
          eyebrow={PROOF.eyebrow}
          title={{ lead: PROOF.headline.lead, accent: PROOF.headline.accent }}
          body={PROOF.description}
        />

        <div ref={ref} className="proof reveal-group">
          <p className="proof__store reveal-item">
            <span>{PROOF.store.label}</span>
            {PROOF.store.detail}
          </p>
          <dl className="proof__metrics">
            {PROOF.metrics.map((m) => (
              <div key={m.id} className="proof__metric reveal-item">
                <dt>{m.label}</dt>
                <dd>
                  <span className="proof__before">
                    <small>Before</small>
                    {m.before}
                  </span>
                  <ArrowRight size={18} aria-hidden="true" className="proof__arrow" />
                  <span className="proof__after">
                    <small>After</small>
                    {m.after}
                  </span>
                </dd>
                <p className="proof__note">{m.note}</p>
              </div>
            ))}
          </dl>

          <div className="proof__table-wrap reveal-item">
            <table className="proof__table">
              <caption className="sr-only">Leaks found on the pilot store, in the store's own numbers</caption>
              <thead>
                <tr>
                  <th scope="col">Leak</th>
                  <th scope="col">Measured</th>
                  <th scope="col">What it's worth</th>
                </tr>
              </thead>
              <tbody>
                {PROOF.examples.map((ex) => (
                  <tr key={ex.id}>
                    <th scope="row">{ex.leak}</th>
                    <td className="font-mono">{ex.measured}</td>
                    <td>{ex.worth}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="proof__provenance reveal-item">
            <p>{PROOF.provenance.label}</p>
            <ul>
              {PROOF.provenance.lines.map((line) => (
                <li key={line}>
                  <Check size={14} aria-hidden="true" />
                  {line}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

/** 06: approval, preview and rollback. */
export function SafetySection() {
  const ref = useRef<HTMLDivElement>(null);
  useReveal(ref);
  return (
    <section aria-labelledby="safety-title" className="section section--paper-deep">
      <div className="page safety">
        <SectionHead id="safety-title" index={SAFETY.index} eyebrow={SAFETY.eyebrow} title={SAFETY.title} body={SAFETY.body} />

        <div ref={ref} className="safety__panel reveal-group">
          <div className="safety__diff reveal-item" aria-label="Sample fix preview">
            <p className="safety__file">
              <ShieldCheck size={15} aria-hidden="true" />
              {SAFETY.diff.file}
            </p>
            <p className="safety__line safety__line--del">
              <span aria-hidden="true">−</span>
              <span className="sr-only">Before: </span>
              {SAFETY.diff.before}
            </p>
            <p className="safety__line safety__line--add">
              <span aria-hidden="true">+</span>
              <span className="sr-only">After: </span>
              {SAFETY.diff.after}
            </p>
            <div className="safety__actions" aria-hidden="true">
              <span className="vig__btn">Approve and publish</span>
              <span className="vig__btn vig__btn--ghost">
                <RotateCcw size={13} /> Roll back
              </span>
            </div>
            <p className="sample-note !mt-4 !text-left">{SAFETY.diff.note}</p>
          </div>

          <ol className="safety__points">
            {SAFETY.points.map((p, i) => (
              <li key={p.title} className="reveal-item">
                <span className="font-mono text-accent">{String(i + 1).padStart(2, "0")}</span>
                <div>
                  <p className="safety__point-title">{p.title}</p>
                  <p className="safety__point-body">{p.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
