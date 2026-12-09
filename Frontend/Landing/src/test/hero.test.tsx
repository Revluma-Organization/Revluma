import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "@/App";
import { CTA, HERO, NAV_LINKS, SIGN_IN_URL, SIGN_UP_URL } from "@/content";

// Claims the approved blueprint rules out for the MVP landing page.
const BANNED = [
  /cart recovery/i,
  /\b(email|sms|whatsapp)\b.*campaign/i,
  /automatic(ally)? (pric|chang)/i,
  /woocommerce|bigcommerce|amazon|etsy|marketplace/i,
  /guarantee/i,
  /\bincrease (your )?(revenue|conversions?)\b/i,
  /soc ?2|gdpr|uptime|99\.\d/i,
  /\d+\s*(min|minute|second)s?\b.*(setup|set up|install)/i,
  /testimonial|trusted by|\d+\+?\s*(merchants|stores|brands)/i,
  /sidekick|only (product|platform)|better than/i,
  /real-?time|live revenue|continuous(ly)? monitor/i,
  /[$€£₦]\s?\d/,
];

describe("Landing hero", () => {
  it("renders the approved headline as a single h1", () => {
    render(<App />);
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.textContent?.replace(/\s/g, "")).toBe("Knowwhereyourstoreislosingrevenue.");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByText(HERO.subline)).toBeInTheDocument();
    expect(screen.getByText(HERO.body)).toBeInTheDocument();
  });

  it("tracks scroll progress on the copy and the scene for the scroll depth effect", () => {
    const { container } = render(<App />);
    for (const selector of [".m-scroll-copy", ".hero-visual"]) {
      const value = (container.querySelector(selector) as HTMLElement).style.getPropertyValue("--sp");
      expect(Number(value)).toBeGreaterThanOrEqual(0);
      expect(Number(value)).toBeLessThanOrEqual(1);
      expect(value).not.toBe("");
    }
  });

  it("keeps the headline readable word by word and starts the scene", () => {
    const { container } = render(<App />);
    const h1 = screen.getByRole("heading", { level: 1 });
    // Words are split for the entrance but must keep their spaces.
    expect(h1.textContent).toBe("Know whereyour store islosing revenue.");
    expect(h1.querySelectorAll(".m-word")).toHaveLength(7);
    // Without IntersectionObserver (old browsers, jsdom) the scene starts at once.
    expect(container.querySelector(".hero-visual")).toHaveClass("is-live");
    // The "Investigating" dots live inside the decorative, aria-hidden scene.
    expect(container.querySelector(".rev-screen__thinking")?.closest("[aria-hidden='true']")).not.toBeNull();
  });

  it("links the hero CTAs to the 20-second store scanner and the free trial sign-up page", () => {
    render(<App />);
    const hero = screen.getByRole("region", { name: /know where/i });
    expect(within(hero).getByRole("link", { name: new RegExp(CTA.primary.label) })).toHaveAttribute("href", "#live-scan");
    expect(within(hero).getByRole("link", { name: CTA.secondary.label })).toHaveAttribute("href", SIGN_UP_URL);
  });

  it("renders navigation with Sign In pointing at the real login route", () => {
    render(<App />);
    const nav = screen.getByRole("navigation", { name: "Primary" });
    for (const link of NAV_LINKS) {
      expect(within(nav).getByRole("link", { name: link.label })).toHaveAttribute("href", link.href);
    }
    expect(within(nav).getByRole("link", { name: "Sign In" })).toHaveAttribute("href", SIGN_IN_URL);
    expect(SIGN_IN_URL).toBe("/auth/login");
  });

  it("opens and closes the mobile menu", async () => {
    const user = userEvent.setup();
    render(<App />);
    const toggle = screen.getByRole("button", { name: "Open menu" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(screen.getByRole("button", { name: "Close menu" })).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById("mobile-menu")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(document.getElementById("mobile-menu")).not.toBeInTheDocument();
  });

  it("closes the mobile menu on a tap outside it, but not on a tap inside it", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    const menu = document.getElementById("mobile-menu")!;
    await user.pointer({ keys: "[MouseLeft]", target: menu });
    expect(document.getElementById("mobile-menu")).toBeInTheDocument();
    await user.pointer({ keys: "[MouseLeft]", target: document.body });
    expect(document.getElementById("mobile-menu")).not.toBeInTheDocument();
  });

  // Regression: off-screen sections pause their animations. The nav lives in
  // the hero's root, so once the hero scrolled away the menu's entrance
  // animation was frozen at its first frame (opacity 0) and the menu button
  // opened an invisible menu.
  it("keeps the pinned nav and its menu out of the off-screen animation pause", () => {
    render(<App />);
    expect(document.querySelector("[data-rl-pinned]")?.querySelector("nav[aria-label='Primary']")).not.toBeNull();
    const css = readFileSync(resolve(__dirname, "../motion/motion-system.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const pause = css.match(/:host\(\[data-rl-off\]\)[^{]*\{[^}]*paused[^}]*\}/);
    expect(pause?.[0]).toContain(":not([data-rl-pinned])");
    expect(pause?.[0]).toContain(":not([data-rl-pinned] *)");
  });

  it("labels the illustration and marks its demo content as a sample", () => {
    render(<App />);
    expect(screen.getByRole("img", { name: /illustration/i })).toBeInTheDocument();
    expect(document.body).toHaveTextContent("Sample investigation");
  });

  it("replaces the facts row with the Shopify data hub", () => {
    const { container } = render(<App />);
    // The hero's own facts row is gone, replaced by the data hub. Scoped to the
    // hero: other sections may use a description list for their own copy.
    const hero = container.querySelector("#revluma-hero") ?? container.firstElementChild!;
    expect(hero.querySelector("dl")).toBeNull();
    const hub = screen.getByRole("img", { name: HERO.sources.label });
    expect(hub.querySelector(".source-hub__core")).not.toBeNull();
    const tiles = [...hub.querySelectorAll(".source-hub__tile")].map((tile) => tile.getAttribute("title"));
    expect(tiles).toEqual([...HERO.sources.items]);
    // Shopify only: the hub must not suggest any other integration.
    expect(tiles.filter((name) => /shopify/i.test(name ?? ""))).toEqual(["Shopify"]);
  });

  it("shows the leaking funnel instead of the reference's plant", () => {
    const { container } = render(<App />);
    const visual = screen.getByRole("img", { name: /illustration/i });
    expect(visual.getAttribute("aria-label")).toMatch(/funnel leaking revenue/i);
    expect(container.querySelector(".hv-plant")).toBeNull();
    const funnel = container.querySelector(".hv-funnel");
    expect(funnel).not.toBeNull();
    // Balls in the funnel, a crack, and escaping balls (frozen and animated).
    expect(funnel!.querySelectorAll(".hv-funnel__ball").length).toBeGreaterThan(20);
    expect(funnel!.querySelector(".hv-funnel__crack")).not.toBeNull();
    // Balls escape in pairs: two pairs of drops.
    expect(funnel!.querySelectorAll(".hv-funnel__drop")).toHaveLength(4);
    expect(funnel!.querySelector(".hv-funnel__leak-still")).not.toBeNull();
  });

  it("catches the leak in a bucket tagged with the Revluma name only", () => {
    const { container } = render(<App />);
    const funnel = container.querySelector(".hv-funnel")!;
    // Back (behind the balls) and front (over them) halves of the bucket.
    const halves = funnel.querySelectorAll(".hv-bucket");
    expect(halves).toHaveLength(2);
    expect(funnel.querySelector(".hv-bucket__name")?.textContent).toBe("Revluma");
    // Name only: no logo image or icon on the bucket.
    halves.forEach((half) => expect(half.querySelector("image, img, use")).toBeNull());
  });

  it("contains none of the banned claims", () => {
    const { container } = render(<App />);
    // Pricing is the one place money appears: the founder-approved plan prices
    // (checked in pricing.test.tsx). Every other claim rule still applies to it.
    const page = container.cloneNode(true) as HTMLElement;
    const pricing = page.querySelector("#pricing");
    const pricingText = (pricing?.textContent ?? "").replace(/\$\d+(\/year)?/g, "");
    pricing?.remove();
    const text = [page.textContent ?? "", pricingText, HERO.sources.label, ...HERO.sources.items].join(" ");
    for (const pattern of BANNED) {
      expect(text).not.toMatch(pattern);
    }
  });
});
