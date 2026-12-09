import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, within } from "@testing-library/react";
import App from "@/App";
import { PROOF } from "@/content";

const homepage = readFileSync(resolve(__dirname, "../../../index.html"), "utf8");

function section() {
  render(<App />);
  return screen.getByRole("region", { name: `${PROOF.headline.lead} ${PROOF.headline.accent}` });
}

describe("Proof: a real store, audited before and after", () => {
  it("shows every measured figure before and after, with its explanation", () => {
    const el = section();
    const metrics = within(el).getByLabelText("Measured before and after");
    const cards = metrics.querySelectorAll("[data-pf-metric]");
    expect(cards).toHaveLength(PROOF.metrics.length);
    PROOF.metrics.forEach((metric, i) => {
      const card = within(cards[i] as HTMLElement);
      expect(card.getByText(metric.label)).toBeInTheDocument();
      // Before and after are both present and distinguishable.
      expect(card.getByText("Before")).toBeInTheDocument();
      expect(card.getByText("After")).toBeInTheDocument();
      // A metric can read the same before and after (money error was 0 both
      // times), so count occurrences rather than assuming two distinct strings.
      expect(card.getAllByText(metric.before).length).toBeGreaterThanOrEqual(1);
      expect(card.getAllByText(metric.after).length).toBeGreaterThanOrEqual(1);
      expect(card.getByText(metric.note)).toBeInTheDocument();
    });
  });

  it("states the before/after figures the leak-program reports actually measured", () => {
    // Pinned, not derived: if these change, someone must change the docs too.
    // Sources: LEAK-PHASE-0-REPORT.md (3 of 16, 3/3, 0) and
    // LEAK-PHASE-4-REPORT.md (16 of 16, 9/9, 0).
    const figures = Object.fromEntries(PROOF.metrics.map((m) => [m.id, [m.before, m.after]]));
    expect(figures).toEqual({
      detected: ["3 of 16", "16 of 16"],
      precision: ["3 of 3", "9 of 9"],
      money: ["0", "0"],
    });
  });

  it("lists the specific leaks in the store's own numbers, with no claimed loss", () => {
    const el = section();
    const list = within(el).getByRole("list", { name: "Example leaks found on the pilot store" });
    const leaks = within(list).getAllByRole("listitem");
    expect(leaks).toHaveLength(PROOF.examples.length);
    PROOF.examples.forEach((example, i) => {
      expect(leaks[i]).toHaveTextContent(example.leak);
      expect(leaks[i]).toHaveTextContent(example.measured);
      expect(leaks[i]).toHaveTextContent(example.worth);
    });
    // The one money figure is labelled an upper bound, never a loss.
    expect(PROOF.examples.find((e) => e.id === "abandoned")?.worth).toMatch(/upper bound/i);
    // Examples that cannot be priced say so instead of inventing a figure.
    // "0.12% cart rate" is a rate, not a money figure; only "abandoned" prices
    // anything, and it prices an upper bound.
    const unpriced = PROOF.examples.filter((e) => e.id !== "abandoned");
    for (const example of unpriced) {
      expect(example.worth).toMatch(/^No money figure claimed/);
    }
    // No example claims a loss or a recovery, in any currency.
    for (const example of PROOF.examples) {
      expect(example.worth).not.toMatch(/lost|recovered\s*[$€£₦]|revenue lost/i);
    }
  });

  it("never names the store or its merchant", () => {
    // Aggregates only. No domain, no store id, no merchant name anywhere in
    // the section, the content module or the homepage fallback.
    const el = section();
    const text = el.textContent ?? "";
    expect(text).not.toMatch(/[a-z0-9-]+\.(myshopify\.com|com|store|shop)\b/i);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i);
    expect(text).toContain("Pilot store");
    expect(PROOF.store.detail).toContain("Shopify bookstore");
    // The old attributed quotes are gone from both the app and the fallback.
    expect(homepage).not.toMatch(/Sarah Collins|James Mitchell|Daniel Williams|E-commerce Operations Manager/);
  });

  it("makes no money-recovered, setup-time or automation claim", () => {
    const claims = [
      ...PROOF.metrics.map((m) => m.note),
      PROOF.description,
      ...PROOF.examples.flatMap((e) => [e.measured, e.worth]),
      ...PROOF.provenance.lines,
    ];
    for (const claim of claims) {
      // No "recovered $X" and no automation/campaign promises. Checked per
      // string: joining them invents phrases that are not on the page.
      expect(claim).not.toMatch(/recovered\s*[$€£₦]|\b(whatsapp|automation|campaigns)\b/i);
      // No setup/onboarding time claim. Measured windows ("45 in 90 days",
      // "28 reported days") are facts about the data, not promises about setup.
      expect(claim).not.toMatch(/(set ?up|onboard\w*|connect\w*|install\w*)[^.?!]{0,40}in\s+\d+\s*(min|minutes?|hours?|days?|weeks?)/i);
      expect(claim).not.toMatch(/ready in|live in \d|set up in \d/i);
    }
    // "16 of 16" is a count, never re-worded as a percentage improvement.
    for (const claim of claims) {
      expect(claim).not.toMatch(/\b\d{2,3}\s?%\s*(better|more|improvement|increase)/i);
    }
  });

  it("keeps its provenance: how the numbers were measured, and when", () => {
    const el = section();
    expect(within(el).getByText(PROOF.provenance.label)).toBeInTheDocument();
    for (const line of PROOF.provenance.lines) {
      expect(within(el).getByText(line)).toBeInTheDocument();
    }
    expect(PROOF.provenance.lines.join(" ")).toMatch(/plain SQL that only reads/);
    // The landing page never uses the phrase "read-only" (house rule in
    // no-em-dash.test.tsx); the provenance says the same thing without it.
    expect(PROOF.provenance.lines.join(" ")).not.toMatch(/read[\s\u2010\u2011-]?only/i);
    expect(PROOF.provenance.lines.join(" ")).toMatch(/2026-12-05/);
    expect(PROOF.provenance.lines.join(" ")).toMatch(/never published/);
  });

  it("replaces the quotes on the homepage, between the founding section and the FAQ", () => {
    const host = homepage.indexOf('<div id="proof"');
    expect(host).toBeGreaterThan(homepage.indexOf('<div id="founding-merchants"'));
    expect(host).toBeLessThan(homepage.indexOf('<div id="faq"'));
    // The crawler/no-JS fallback carries the same before/after counts.
    for (const metric of PROOF.metrics) {
      expect(homepage.slice(host)).toContain(`Before: ${metric.before}. After: ${metric.after}.`);
    }
    expect(homepage).not.toContain('id="reviews"');
    expect(homepage).not.toMatch(/What merchants say about Revluma/);
  });

  it("sends its call to action to a page that exists", () => {
    const el = section();
    expect(within(el).getByRole("link", { name: PROOF.cta.label })).toHaveAttribute("href", "/scan");
  });
});
