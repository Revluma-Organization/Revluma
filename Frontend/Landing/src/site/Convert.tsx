import { useRef, useState } from "react";
import { ArrowRight, Check, Plus } from "lucide-react";
import revlumaIcon from "@/assets/revluma-icon.png";
import { SOCIAL } from "@/social";
import { SocialIcon } from "@/components/social/SocialIcon";
import { useReveal } from "@/useReveal";
import { FAQ, FINAL, FOOTER, HERO, PRICING, SIGN_UP_URL } from "./copy";
import { ScanForm, SectionHead } from "./primitives";

type Billing = "monthly" | "yearly";

export function PricingSection() {
  const [billing, setBilling] = useState<Billing>("monthly");
  const ref = useRef<HTMLUListElement>(null);
  useReveal(ref);

  return (
    <section id="pricing" aria-labelledby="pricing-title" className="section section--paper">
      <div className="page">
        <div className="pricing__head">
          <SectionHead
            id="pricing-title"
            eyebrow={PRICING.eyebrow}
            title={{ lead: "Simple pricing.", accent: "Start free for 7 days." }}
            body={PRICING.description}
          />
          <div className="billing" role="group" aria-label="Billing period">
            {(["monthly", "yearly"] as const).map((b) => (
              <button key={b} type="button" aria-pressed={billing === b} onClick={() => setBilling(b)} className="billing__opt">
                {PRICING.billing[b]}
                {b === "yearly" ? <span className="billing__save">{PRICING.billing.save}</span> : null}
              </button>
            ))}
          </div>
        </div>

        <ul ref={ref} className="plans reveal-group">
          {PRICING.plans.map((plan) => {
            const featured = "badge" in plan;
            const price = "price" in plan ? plan.price[billing] : null;
            return (
              <li key={plan.id} className={`plan reveal-item ${featured ? "plan--featured" : ""}`}>
                <div className="plan__top">
                  <h3 className="plan__name">{plan.name}</h3>
                  {featured ? <span className="plan__badge">{plan.badge}</span> : null}
                </div>
                <p className="plan__desc">{plan.description}</p>
                <p className="plan__price">
                  {price !== null ? (
                    <>
                      <span className="plan__amount">${price}</span>
                      <span className="plan__per">
                        /month
                        <br />
                        {billing === "yearly" ? "billed yearly" : PRICING.billing.monthlyNote.toLowerCase()}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="plan__amount plan__amount--custom">Custom</span>
                      <span className="plan__per">{"priceNote" in plan ? plan.priceNote : ""}</span>
                    </>
                  )}
                </p>
                <a
                  href={plan.cta.kind === "contact" ? PRICING.contactHref : SIGN_UP_URL}
                  aria-label={`${plan.cta.label}, ${plan.name} plan`}
                  className={`btn w-full justify-center ${featured ? "btn--primary" : "btn--outline"}`}
                >
                  {plan.cta.label}
                </a>
                {"includes" in plan ? <p className="plan__includes">{plan.includes}</p> : null}
                <ul className="plan__features">
                  {plan.features.map((f) => (
                    <li key={f}>
                      <Check size={15} aria-hidden="true" />
                      {f}
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
        </ul>
        <p className="pricing__trial">{PRICING.trial}</p>
      </div>
    </section>
  );
}

export function FaqSection() {
  return (
    <section id="faq" aria-labelledby="faq-title" className="section section--paper-deep">
      <div className="page faq">
        <SectionHead id="faq-title" eyebrow={FAQ.eyebrow} title={FAQ.headline} body="Straight answers about the free scan, what Revluma reads in Shopify, and how fixes are previewed before anything changes." />
        <div className="faq__list">
          {FAQ.items.map((item, i) => (
            <details key={item.id} className="faq__item" open={i === 0}>
              <summary>
                <span className="font-mono text-ink-muted">{String(i + 1).padStart(2, "0")}</span>
                <span className="faq__q">{item.q}</span>
                <Plus size={18} aria-hidden="true" className="faq__icon" />
              </summary>
              <div className="faq__a">
                {item.a.map((para) => (
                  <p key={para}>{para}</p>
                ))}
                {"data" in item ? (
                  <ul className="faq__tags">
                    {item.data.map((d) => (
                      <li key={d}>{d}</li>
                    ))}
                  </ul>
                ) : null}
                {"grades" in item ? (
                  <dl className="faq__grades">
                    {item.grades.map((g) => (
                      <div key={g.label}>
                        <dt>{g.label}</dt>
                        <dd>{g.body}</dd>
                      </div>
                    ))}
                  </dl>
                ) : null}
              </div>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

export function FinalCta() {
  const ref = useRef<HTMLDivElement>(null);
  useReveal(ref);
  return (
    <section aria-labelledby="final-title" className="final">
      <div className="hero__grid-bg hero__grid-bg--night" aria-hidden="true" />
      <div ref={ref} className="page final__inner reveal-group">
        <h2 id="final-title" className="final__title reveal-item">
          <span className="block">{FINAL.title.lead}</span>{" "}
          <em className="block text-accent-bright">{FINAL.title.accent}</em>
        </h2>
        <p className="final__body reveal-item">{FINAL.body}</p>
        <div className="reveal-item mx-auto w-full max-w-[34rem]">
          <ScanForm label={HERO.scan.label} placeholder={HERO.scan.placeholder} cta={HERO.scan.cta} tone="night" />
        </div>
        <a href={SIGN_UP_URL} className="link-arrow link-arrow--night reveal-item">
          Start the 7-day free trial
          <ArrowRight size={16} aria-hidden="true" />
        </a>
      </div>
    </section>
  );
}

export function SiteFooter() {
  const year = new Date().getFullYear();
  const social = (["x", "tiktok", "youtube", "instagram"] as const).map((icon) => ({ icon, ...SOCIAL[icon] }));
  return (
    <footer id="site-footer" className="footer">
      <div className="page footer__inner">
        <div className="footer__brand">
          <a href="/" className="site-nav__brand site-nav__brand--night" aria-label="Revluma home">
            <img src={revlumaIcon} alt="" width={28} height={28} />
            <span>Revluma</span>
          </a>
          <p>{FOOTER.tagline}</p>
          <ul className="footer__social">
            {social.map((s) => (
              <li key={s.icon}>
                <a href={s.href} target="_blank" rel="noopener noreferrer" aria-label={s.label}>
                  <SocialIcon name={s.icon} />
                </a>
              </li>
            ))}
          </ul>
        </div>
        <nav aria-label="Footer" className="footer__cols">
          {FOOTER.columns.map((col) => (
            <div key={col.title}>
              <p className="footer__col-title">{col.title}</p>
              <ul>
                {col.links.map((link) => (
                  <li key={link.label}>
                    <a href={link.href}>{link.label}</a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>
      <div className="page footer__base">
        <p>© {year} Revluma</p>
        <p>Built for Shopify merchants.</p>
      </div>
      <p className="footer__wordmark" aria-hidden="true">
        Revluma
      </p>
    </footer>
  );
}
