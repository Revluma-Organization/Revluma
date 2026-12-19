import { ArrowRight } from "lucide-react";
import stepsReference from "@/assets/how-it-works/steps-reference.png";

export function HowItWorksSection({ id }: { id?: string }) {
  return (
    <section id={id} aria-labelledby="hiw-title" className="hiw-section">
      <h2 id="hiw-title" className="sr-only">Three steps to a healthier store.</h2>
      <p className="sr-only">How it works</p>
      <img
        className="hiw-reference-image"
        src={stepsReference}
        alt=""
        aria-hidden="true"
        width="1894"
        height="721"
      />
      <ol className="sr-only">
        <li><strong>Connect your store.</strong> Sign in through Shopify and review exactly which store records Revluma can access.</li>
        <li><strong>Identify the leaks.</strong> Revluma checks your orders, products and checkout activity for patterns behind lost sales.</li>
        <li><strong>Decide what to fix first.</strong> Review the evidence, approve a suggested fix and track what changes in your store.</li>
      </ol>
      <a className="hiw-cta" href="/auth/signup">
        <span>Start free trial</span>
        <ArrowRight size={24} strokeWidth={2.1} aria-hidden="true" />
      </a>
    </section>
  );
}
