import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import App from "@/App";
import { FAQ, FOOTER, HERO, LEDGER, NAV, PRICING, PROOF } from "@/site/copy";
import { SCAN_EVENT, normaliseDomain } from "@/site/primitives";

const FRONTEND = resolve(__dirname, "../../..");
const homepage = readFileSync(resolve(FRONTEND, "index.html"), "utf8");

describe("Homepage shell (Frontend/index.html)", () => {
  it("loads the built site bundle and stylesheet, and nothing from the old CDN stack", () => {
    expect(homepage).toContain('<script type="module" src="/landing-hero/site.js"></script>');
    expect(homepage).toContain('<link rel="stylesheet" href="/landing-hero/site.css">');
    expect(homepage).toContain('<div id="root">');
    expect(homepage).not.toMatch(/cdn\.tailwindcss\.com|alpinejs|fontshare/);
  });

  it("keeps the no-JS fallback headline and the real entry points", () => {
    expect(homepage).toMatch(/<h1>[^<]+<\/h1>/);
    for (const href of ["/scan", "/auth/signup", "/auth/login"]) expect(homepage).toContain(`href="${href}"`);
  });

  it("still sends signed-in visitors to the dashboard", () => {
    expect(homepage).toContain("window.location.replace('/dashboard/overview')");
  });
});

describe("Homepage (React)", () => {
  it("has one h1 with the promise", () => {
    render(<App />);
    const h1 = screen.getAllByRole("heading", { level: 1 });
    expect(h1).toHaveLength(1);
    expect(h1[0].textContent).toBe(`${HERO.title.lead} ${HERO.title.accent}`);
  });

  it("links every nav item to a section that exists", () => {
    const { container } = render(<App />);
    for (const link of NAV) {
      expect(container.querySelector(link.href)).not.toBeNull();
    }
    expect(container.querySelector("#live-scan")).not.toBeNull();
  });

  it("points sign-up and sign-in at the real pages", () => {
    render(<App />);
    expect(screen.getAllByRole("link", { name: /sign in/i })[0]).toHaveAttribute("href", "/auth/login");
    expect(existsSync(resolve(FRONTEND, "auth/signup.html"))).toBe(true);
    expect(existsSync(resolve(FRONTEND, "auth/login.html"))).toBe(true);
    const vercel = JSON.parse(readFileSync(resolve(FRONTEND, "../vercel.json"), "utf8")) as { cleanUrls: boolean };
    expect(vercel.cleanUrls).toBe(true);
  });

  it("hands a valid domain from the hero to the scanner, and rejects an invalid one", () => {
    render(<App />);
    const heroForm = screen.getAllByLabelText(HERO.scan.label)[0];
    const form = heroForm.closest("form")!;
    const received: string[] = [];
    const onScan = (e: Event) => received.push((e as CustomEvent<{ domain: string }>).detail.domain);
    window.addEventListener(SCAN_EVENT, onScan);

    fireEvent.change(heroForm, { target: { value: "not a domain" } });
    fireEvent.submit(form);
    expect(within(form).getByRole("alert").textContent).toMatch(/Enter your store's domain/);
    expect(received).toEqual([]);

    fireEvent.change(heroForm, { target: { value: "https://www.Example-Store.com/products/x" } });
    fireEvent.submit(form);
    expect(received).toEqual(["example-store.com"]);
    expect(heroForm).toHaveValue("example-store.com");
    window.removeEventListener(SCAN_EVENT, onScan);
  });

  it("normalises what merchants paste", () => {
    expect(normaliseDomain("  HTTPS://www.shop.com/?a=1 ")).toBe("shop.com");
    expect(normaliseDomain("brand.myshopify.com/collections")).toBe("brand.myshopify.com");
  });
});

describe("Proof stays honest", () => {
  it("shows the pilot figures exactly as documented", () => {
    render(<App />);
    const proof = screen.getByRole("region", { name: `${PROOF.headline.lead} ${PROOF.headline.accent}` });
    for (const m of PROOF.metrics) {
      expect(within(proof).getByText(m.label)).toBeInTheDocument();
      expect(proof.textContent).toContain(m.after);
    }
    for (const ex of PROOF.examples) expect(proof.textContent).toContain(ex.measured);
  });

  it("builds the hero ledger only from figures in the proof", () => {
    const measured = PROOF.examples.map((e) => e.measured).join(" ");
    expect(measured).toContain("45 in 90 days");
    expect(measured).toContain("1,657 sessions");
    expect(measured).toContain("0.099%");
    expect(measured).toContain("61%");
    expect(PROOF.metrics[0].after).toBe(LEDGER.summary.found);
    expect(PROOF.metrics[1].after).toBe(LEDGER.summary.correct);
  });

  it("labels every illustration that uses sample data", () => {
    const { container } = render(<App />);
    expect(container.textContent).toMatch(/Sample store · demonstration data/);
    expect(container.textContent).toMatch(/Illustrations use sample data/);
    expect(container.textContent).toMatch(/Sample fix · demonstration data/);
  });
});

describe("Pricing", () => {
  it("switches between monthly and yearly prices", () => {
    render(<App />);
    const section = screen.getByRole("region", { name: /Simple pricing/ });
    const starter = PRICING.plans[0];
    expect(section.textContent).toContain(`$${starter.price.monthly}`);
    fireEvent.click(within(section).getByRole("button", { name: /Yearly/ }));
    expect(within(section).getByRole("button", { name: /Yearly/ })).toHaveAttribute("aria-pressed", "true");
    expect(section.textContent).toContain(`$${starter.price.yearly}`);
    expect(section.textContent).toContain(PRICING.trial);
  });
});

describe("FAQ and footer", () => {
  it("renders every question as a native disclosure", () => {
    const { container } = render(<App />);
    const items = container.querySelectorAll("#faq details");
    expect(items).toHaveLength(FAQ.items.length);
    expect(items[0]).toHaveAttribute("open");
  });

  it("only links the footer to pages and sections that exist", () => {
    const { container } = render(<App />);
    for (const col of FOOTER.columns) {
      for (const link of col.links) {
        if (link.href.startsWith("#")) expect(container.querySelector(link.href)).not.toBeNull();
        else if (link.href.startsWith("/pages/")) expect(existsSync(resolve(FRONTEND, `${link.href.slice(1)}.html`))).toBe(true);
      }
    }
  });
});
