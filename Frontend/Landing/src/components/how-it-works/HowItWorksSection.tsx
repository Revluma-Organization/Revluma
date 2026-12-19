import { useRef } from "react";
import { Rocket, Search, ShoppingBag } from "lucide-react";
import { HOW_IT_WORKS } from "@/content";
import { useReveal } from "@/useReveal";

const steps = [
  {
    icon: ShoppingBag,
    title: "Connect your store",
    body: "Sign in through Shopify and review exactly which store records Revluma can access.",
  },
  {
    icon: Search,
    title: "Identify the leaks",
    body: "Revluma checks your orders, products and checkout activity for patterns behind lost sales.",
  },
  {
    icon: Rocket,
    title: "Decide what to fix first",
    body: "Review the evidence, approve a suggested fix and track what changes in your store.",
  },
] as const;

export function HowItWorksSection({ id }: { id?: string }) {
  const intro = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLOListElement>(null);
  useReveal(intro);
  useReveal(body);

  return (
    <section id={id} aria-labelledby="hiw-title" className="hiw-section relative overflow-hidden overflow-clip py-14 sm:py-16">
      <div className="relative mx-auto max-w-page px-5 sm:px-8">
        <div ref={intro} className="hiw-intro mx-auto max-w-[46rem] text-center">
          <p className="fx-intro__eyebrow hiw-eyebrow fx-up" style={{ "--i": 0 } as React.CSSProperties}>
            {HOW_IT_WORKS.eyebrow}
          </p>
          <h2
            id="hiw-title"
            className="fx-up mt-4 font-headline text-[clamp(1.5rem,6vw,2rem)] font-bold leading-[1.08] tracking-[-0.03em] text-ink [font-synthesis:none] [text-wrap:balance] sm:text-[clamp(1.8rem,3vw,2.35rem)]"
            style={{ "--i": 1 } as React.CSSProperties}
          >
            <span className="block">{HOW_IT_WORKS.headline.lead}</span>
            <span className="block text-indigo-deep">{HOW_IT_WORKS.headline.accent}</span>
          </h2>
          <p
            className="fx-up mx-auto mt-3 max-w-[42rem] text-[0.92rem] leading-relaxed text-ink-muted [text-wrap:pretty] sm:text-[0.97rem]"
            style={{ "--i": 2 } as React.CSSProperties}
          >
            {HOW_IT_WORKS.description}
          </p>
        </div>

        <ol ref={body} className="hiw-steps" aria-label="How Revluma works">
          {steps.map(({ icon: Icon, title, body: description }, index) => (
            <li key={title} className="hiw-step" style={{ "--s": index } as React.CSSProperties}>
              <div className={`hiw-art hiw-art--${index + 1}`} aria-hidden="true">
                <Icon className="hiw-art__icon" strokeWidth={1.7} />
                {index === 0 && <span className="hiw-art__letter">S</span>}
                {index === 1 && <span className="hiw-art__bars"><i /><i /><i /></span>}
                {index === 2 && <span className="hiw-art__flame" />}
              </div>
              <h3 className="hiw-step__title">{title}</h3>
              <p className="hiw-step__body">{description}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
