import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, within } from "@testing-library/react";
import App from "@/App";
import { FEATURES } from "@/content";

const homepage = readFileSync(resolve(__dirname, "../../../index.html"), "utf8");

function section() {
  render(<App />);
  return screen.getByRole("region", {
    name: `${FEATURES.headline.lead} ${FEATURES.headline.accent}`,
  });
}

describe("What Revluma does (features section)", () => {
  it("renders the intro with the approved copy", () => {
    const el = section();
    expect(within(el).getByText(FEATURES.eyebrow)).toBeInTheDocument();
    expect(within(el).getByRole("heading", { level: 2 }).textContent).toBe(`${FEATURES.headline.lead}${FEATURES.headline.accent}`);
    expect(within(el).getByText(FEATURES.description)).toBeInTheDocument();
  });

  it("shows the four capabilities as a compact grid of cards, in order, each with a step, title, description and illustration", () => {
    const el = section();
    const titles = within(el)
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(titles).toEqual([
      "Catch revenue problems before they become bigger losses.",
      "Don't just see what's wrong. Understand why.",
      "Know what deserves your attention first.",
      "Turn business insights into measurable next steps.",
    ]);
    const cards = el.querySelectorAll(".fx-grid > .fx-card");
    expect(cards).toHaveLength(4);
    cards.forEach((card, i) => {
      const item = FEATURES.items[i];
      expect(card.querySelector(".fx-card__eyebrow")?.textContent).toBe(`${String(i + 1).padStart(2, "0")}${item.step}`);
      expect(within(card as HTMLElement).getByText(item.body)).toBeInTheDocument();
      // Copy comes first for assistive tech; the illustration is decorative.
      const art = card.querySelector(".fx-art");
      expect(art).toHaveAttribute("aria-hidden", "true");
    });
  });

  // Visitor feedback: the old full-dashboard visuals were "too long and busy".
  it("keeps every illustration small: no product windows, tables or long lists", () => {
    const el = section();
    expect(el.querySelector(".fx-window, table, [role='table']")).toBeNull();
    el.querySelectorAll(".fx-art").forEach((art) => {
      expect(art.querySelectorAll(".fx-mini").length).toBeLessThanOrEqual(2);
      expect((art.textContent ?? "").length).toBeLessThan(160);
    });
    const css = readFileSync(resolve(__dirname, "../components/features/features.css"), "utf8");
    const heights = [...css.matchAll(/\.fx-art\s*\{[^}]*?height:\s*(\d+)px/g)].map((m) => Number(m[1]));
    expect(heights.length).toBeGreaterThan(0);
    heights.forEach((h) => expect(h).toBeLessThanOrEqual(240));
  });

  it("says the illustrations use sample data and shows no money figures or percentages", () => {
    const el = section();
    expect(within(el).getByText("Illustrations use sample data.")).toBeInTheDocument();
    expect(el.textContent).not.toMatch(/[$€£₦]\s?\d|\d+(\.\d+)?\s?%|\b\d+(\.\d+)?k\b/i);
  });

  it("separates verified facts from hypotheses in the investigation", () => {
    const el = section();
    expect([...el.querySelectorAll(".fx-tag--fact")].map((t) => t.textContent)).toEqual(["Verified", "Verified"]);
    expect(el.querySelector(".fx-tag--hypo")?.textContent).toBe("Hypothesis");
  });

  it("stays read-only: no automation, execution or recovery guarantees", () => {
    const text = section().textContent ?? "";
    expect(text).toContain("Review only. Revluma never changes your store.");
    for (const pattern of [
      /automatic(ally)?/i,
      /\bauto-?(fix|apply|recover)/i,
      /guarantee/i,
      /recover(ed|s)? (your )?revenue/i,
      /\b(we|revluma) (will )?(fix|change|update|apply|execute|launch)/i,
      /\b(run|launch|send)s? (a |your )?campaign/i,
    ]) {
      expect(text).not.toMatch(pattern);
    }
  });

  it("marks every status with a word, not colour alone, and uses calm, one-off motion", () => {
    const el = section();
    el.querySelectorAll(".fx-level, .fx-tag, .fx-watch__state").forEach((mark) => expect(mark.textContent?.trim()).toMatch(/^[A-Z][a-z]+/));
    const css = readFileSync(resolve(__dirname, "../components/features/features.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/\binfinite\b/);
    expect(css).toMatch(/prefers-reduced-motion: no-preference/);
  });

  it("replaces the old problem section on the homepage, before How It Works", () => {
    expect(homepage).not.toContain('id="problem"');
    const host = homepage.indexOf('<div id="platform"');
    expect(host).toBeGreaterThan(homepage.indexOf('<div id="revluma-hero"'));
    expect(host).toBeLessThan(homepage.indexOf('id="how-it-works"'));
    // No-JS fallback carries the headline and the four capabilities.
    const fallback = homepage.slice(host, homepage.indexOf("</div>", host));
    expect(fallback).toContain("Everything affecting your revenue. Finally, understood.");
    expect(fallback.match(/<li>/g)).toHaveLength(4);
  });
});
