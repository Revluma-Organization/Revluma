import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, within } from "@testing-library/react";
import App from "@/App";

const homepage = readFileSync(resolve(__dirname, "../../../index.html"), "utf8");

describe("How it works (three steps)", () => {
  it("matches the supplied section heading and eyebrow", () => {
    render(<App />);
    const section = screen.getByRole("region", { name: "Three steps to a healthier store." });
    expect(within(section).getByText("How it works")).toBeInTheDocument();
  });

  it("shows the three reference steps and their descriptions in order", () => {
    render(<App />);
    const section = screen.getByRole("region", { name: "Three steps to a healthier store." });
    const items = within(section).getAllByRole("listitem");
    const expected = [
      ["Connect your store", "Sign in through Shopify and review exactly which store records Revluma can access."],
      ["Identify the leaks", "Revluma checks your orders, products and checkout activity for patterns behind lost sales."],
      ["Decide what to fix first", "Review the evidence, approve a suggested fix and track what changes in your store."],
    ];
    expect(items).toHaveLength(3);
    items.forEach((item, index) => {
      expect(within(item).getByText(new RegExp(expected[index][0], "i"))).toBeInTheDocument();
      expect(item).toHaveTextContent(expected[index][1]);
    });
  });

  it("uses the supplied full-section artwork and a live free-trial CTA", () => {
    render(<App />);
    const section = screen.getByRole("region", { name: "Three steps to a healthier store." });
    expect(section.querySelector(".hiw-reference-image")).toHaveAttribute("src", "/steps-reference.webp");
    expect(section.querySelector(".hiw-reference-image")).toHaveAttribute("aria-hidden", "true");
    expect(section.querySelector(".hiw-reference-image")).toHaveAttribute("loading", "eager");
    expect(homepage).toContain('href="/landing-hero/steps-reference.webp" type="image/webp" fetchpriority="high"');
    expect(within(section).getByRole("link", { name: /start free trial/i })).toHaveAttribute("href", "/auth/signup");
  });

  it("keeps the home-page How It Works mount and anchor", () => {
    expect(homepage).toContain('<div id="how-it-works" class="revluma-section" data-pending>');
  });
});
