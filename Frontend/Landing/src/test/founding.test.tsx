import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import App from "@/App";
import { FOUNDING } from "@/content";
import { LandingConfigProvider, DEFAULT_CONFIG } from "@/config";

const homepage = readFileSync(resolve(__dirname, "../../../index.html"), "utf8");

function section() {
  render(<App />);
  return screen.getByRole("region", { name: `${FOUNDING.headline.lead} ${FOUNDING.headline.accent}` });
}

describe("Instant Access & 20-Second Store Audit", () => {
  it("renders the headline, copy and both Free 20s Scan and Connect Shopify App CTAs", () => {
    const el = section();
    expect(within(el).getByRole("heading", { level: 2 }).textContent).toBe("Audit your Shopify store in 20s,connect directly on Shopify.");
    expect(within(el).getByText(FOUNDING.description)).toBeInTheDocument();
    expect(within(el).getByRole("link", { name: FOUNDING.cta })).toHaveAttribute("href", DEFAULT_CONFIG.joinHref);
    expect(within(el).getByRole("link", { name: FOUNDING.installCta })).toHaveAttribute("href", DEFAULT_CONFIG.signUpHref);
    expect(FOUNDING.cta).toBe("Run Free 20s Scan");
  });

  it("explains how the 20s scan and direct Shopify flow works", () => {
    const el = section();
    expect(within(within(el).getByRole("list", { name: "How the program works" }).parentElement!).getAllByRole("listitem")).toHaveLength(3);
    for (const o of FOUNDING.offer.items) expect(within(el).getByText(o.title)).toBeInTheDocument();
    for (const a of FOUNDING.ask.items) expect(within(el).getByText(a)).toBeInTheDocument();
  });

  it("launches the storefront scan from the primary CTA", () => {
    const onJoin = vi.fn((e) => e.preventDefault());
    render(
      <LandingConfigProvider value={{ ...DEFAULT_CONFIG, onJoin }}>
        <App />
      </LandingConfigProvider>,
    );
    const el = screen.getByRole("region", { name: `${FOUNDING.headline.lead} ${FOUNDING.headline.accent}` });
    fireEvent.click(within(el).getByRole("link", { name: FOUNDING.cta }));
    expect(onJoin).toHaveBeenCalledTimes(1);
  });

  it("is honest and grounded: no waitlist gatekeeping or unverifiable capacity claims", () => {
    const all = JSON.stringify(FOUNDING);
    expect(all).not.toMatch(/\/waitlist|\d+\s*(places|spots|seats|merchants)|only \d|limited to|lifetime|free forever|guarantee|discount|automat|recover/i);
  });

  it("replaces the always-on globe section on the homepage", () => {
    expect(homepage).toContain('<div id="founding-merchants" class="revluma-section" data-pending>');
    expect(homepage).not.toMatch(/Always-On Revenue|The world doesn't sleep|revlumaMoneyNotifs|revlumaGlobeWrap|LIVE GLOBAL REVENUE FEED/i);
    expect(homepage.indexOf('id="meet-rev"')).toBeLessThan(homepage.indexOf('id="founding-merchants"'));
  });
});
