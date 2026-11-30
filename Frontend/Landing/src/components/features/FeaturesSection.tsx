import { useRef, type ComponentType } from "react";
import { ListOrdered, MessageSquareText, Radar, ShieldCheck, Telescope, type LucideIcon } from "lucide-react";
import { FEATURES } from "@/content";
import { useReveal } from "@/useReveal";
import { AdviseArt, DetectArt, InvestigateArt, PrioritizeArt, vars } from "./art";

/**
 * "What Revluma does": the four capabilities (Detect, Investigate,
 * Prioritize, Advise & Monitor) as a 2 x 2 grid of cards on tablets and up,
 * stacked on phones. Each card leads with a small illustration of one idea
 * and then its copy.
 *
 * This replaced four alternating rows with full dashboard screenshots, which
 * made the section four screens tall on desktop and six on phones (visitor
 * feedback: "too long and busy, tiring to scroll"). The whole grid now fits
 * in roughly one and a half screens on desktop.
 *
 * Motion lives in features.css and is off with reduced motion.
 */

type FeatureId = (typeof FEATURES.items)[number]["id"];

const ART: Record<FeatureId, ComponentType> = {
  detect: DetectArt,
  investigate: InvestigateArt,
  prioritize: PrioritizeArt,
  advise: AdviseArt,
};

const ICONS: Record<FeatureId, LucideIcon> = {
  detect: Radar,
  investigate: Telescope,
  prioritize: ListOrdered,
  advise: MessageSquareText,
};

export function FeaturesSection({ id }: { id?: string }) {
  const intro = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLOListElement>(null);
  useReveal(intro);
  useReveal(grid);

  return (
    <section id={id} aria-labelledby="features-title" className="fx-section relative overflow-x-clip bg-canvas py-20 sm:py-24 lg:py-28">
      <div className="mx-auto max-w-page px-5 sm:px-8">
        <div ref={intro} className="fx-intro mx-auto max-w-[48rem] text-center">
          <p className="fx-intro__eyebrow fx-up" style={vars({ "--i": 0 })}>
            {FEATURES.eyebrow}
          </p>
          <h2
            id="features-title"
            className="fx-up mt-5 font-headline text-[clamp(1.85rem,7vw,2.6rem)] font-bold leading-[1.06] tracking-[-0.035em] text-ink [font-synthesis:none] [text-wrap:balance] sm:text-[clamp(2.3rem,4.6vw,3.4rem)]"
            style={vars({ "--i": 1 })}
          >
            <span className="block">{FEATURES.headline.lead}</span>
            <span className="block text-indigo-deep">{FEATURES.headline.accent}</span>
          </h2>
          <p
            className="fx-up mx-auto mt-5 max-w-[38rem] text-[1rem] leading-relaxed text-ink-muted [text-wrap:pretty] sm:text-[1.06rem]"
            style={vars({ "--i": 2 })}
          >
            {FEATURES.description}
          </p>
        </div>

        <ol ref={grid} className="fx-grid mt-12 sm:mt-14 lg:mt-16">
          {FEATURES.items.map((item, i) => {
            const Art = ART[item.id];
            const Icon = ICONS[item.id];
            return (
              <li key={item.id} className={`fx-card fx-card--${item.id}`} style={vars({ "--i": i })} aria-labelledby={`feature-${item.id}`}>
                <div className="fx-art" aria-hidden="true">
                  <Art />
                </div>
                <div className="fx-card__copy">
                  <p className="fx-card__eyebrow">
                    <span className="fx-card__icon">
                      <Icon size={14} aria-hidden="true" />
                    </span>
                    <span className="fx-card__num">{String(i + 1).padStart(2, "0")}</span>
                    <span className="fx-card__rule" aria-hidden="true" />
                    {item.step}
                  </p>
                  <h3 id={`feature-${item.id}`} className="fx-card__title">
                    {item.title}
                  </h3>
                  <p className="fx-card__body">{item.body}</p>
                  {"note" in item && (
                    <p className="fx-card__note">
                      <ShieldCheck size={14} aria-hidden="true" />
                      {item.note}
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
        <p className="fx-caption">Illustrations use sample data.</p>
      </div>
    </section>
  );
}
