import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, within } from "@testing-library/react";
import App from "@/App";
import { HOW_IT_WORKS } from "@/content";

const homepage = readFileSync(resolve(__dirname, "../../../index.html"), "utf8");

function section() {
  render(<App />);
  return screen.getByRole("region", {
    name: `${HOW_IT_WORKS.headline.lead} ${HOW_IT_WORKS.headline.accent}`,
  });
}

describe("How it works (three steps)", () => {
  it("renders the intro with the approved copy", () => {
    const el = section();
    expect(within(el).getByText(HOW_IT_WORKS.eyebrow)).toBeInTheDocument();
    expect(within(el).getByRole("heading", { level: 2 }).textContent).toBe("From raw store datato clear business intelligence.");
    expect(within(el).getByText(HOW_IT_WORKS.description)).toBeInTheDocument();
  });

  it("shows the three requested steps with their illustration and explanation", () => {
    const el = section();
    const items = within(el).getAllByRole("listitem");
    const expected = [
      ["Connect your store", "Sign in through Shopify and review exactly which store records Revluma can access."],
      ["Identify the leaks", "Revluma checks your orders, products and checkout activity for patterns behind lost sales."],
      ["Decide what to fix first", "Review the evidence, approve a suggested fix and track what changes in your store."],
    ];
    expect(items).toHaveLength(3);
    items.forEach((item, i) => {
      expect(within(item).getByRole("heading", { level: 3 }).textContent).toBe(expected[i][0]);
      expect(within(item).getByText(expected[i][1])).toBeInTheDocument();
      expect(item.querySelector(".hiw-art svg")).not.toBeNull();
    });
  });

  it("renders one decorative illustration per step", () => {
    const el = section();
    expect(el.querySelectorAll(".hiw-art")).toHaveLength(3);
    expect(el.querySelector(".hiw-steps")).toHaveAttribute("aria-label", "How Revluma works");
  });

  it("stays read-only: no automation, recovery or setup-time claims", () => {
    const text = section().textContent ?? "";
    expect(text).not.toMatch(/automat|recover|revenue returns|in minutes|fire|guarantee/i);
  });

  it("replaces the old static section on the homepage and keeps the nav anchor", () => {
    expect(homepage).toContain('<div id="how-it-works" class="revluma-section" data-pending>');
    expect(homepage).not.toMatch(/hiw-|Automations fire|From zero to revenue recovery/);
  });
});
