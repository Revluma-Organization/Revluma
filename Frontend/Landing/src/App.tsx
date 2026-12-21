import { SiteNav } from "./site/SiteNav";
import { Hero } from "./site/Hero";
import { LoopSection, WhySection } from "./site/Story";
import { GradesSection, ProofSection, RevSection, SafetySection } from "./site/Trust";
import { FaqSection, FinalCta, PricingSection, SiteFooter } from "./site/Convert";
import { StorefrontScannerSection } from "./components/scanner/StorefrontScannerSection";

/**
 * The Revluma homepage (rebuild 2026-12, "evidence ledger").
 *
 * Story order: promise + free scan, the gap (why), the loop (how), Rev,
 * evidence grades, real proof, the live scanner, control and safety,
 * pricing, FAQ, and a closing scan.
 */
export default function App() {
  return (
    <>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <SiteNav />
      <main id="main">
        <Hero />
        <WhySection />
        <LoopSection />
        <RevSection />
        <GradesSection />
        <ProofSection />
        <div className="scanner-wrap">
          <StorefrontScannerSection id="live-scan" />
        </div>
        <SafetySection />
        <PricingSection />
        <FaqSection />
        <FinalCta />
      </main>
      <SiteFooter />
    </>
  );
}
