import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StorefrontScannerSection, type StoreScanReport } from "@/components/scanner/StorefrontScannerSection";
import { ScanApp } from "@/scan/ScanApp";

const nodeRequire = createRequire(import.meta.url);

const MOCK_REPORT: StoreScanReport = {
  version: 2,
  scan_id: "casa-carlini-ab12cd34",
  share_url: "https://getrevluma.com/scan/casa-carlini-ab12cd34",
  is_sample: false,
  persisted: true,
  scanned_at: "2026-12-08T12:00:00.000Z",
  duration_ms: 1420,
  store: {
    domain: "casa-carlini.myshopify.com",
    title: "Casa Carlini",
    is_shopify: true,
    ttfb_ms: 410,
    scanned_products: 32,
    scanned_variants: 90,
  },
  score: 68,
  score_band: "needs_attention",
  pillars: {
    checkout_cart: 66,
    speed_scripts: 60,
    links_traffic: 66,
    catalog_margin: 100,
    trust_ai: 86,
  },
  summary: { critical: 2, warning: 1, pass: 1 },
  diagnostics: {
    cart_probe: {
      status: "rejected_422",
      add_status: 422,
      cleaned_up: false,
    },
    ghost_scripts: {
      external_hosts: 6,
      async_load_urls: 4,
      dead_script_endpoints: 1,
      vendors: ["Privy", "Gorgias"],
    },
    performance: { ttfb_ms: 410, html_kb: 94, head_blocking_scripts: 2, hero_lazy_loaded: false },
    crawler: { urls_sampled: 16, broken_count: 1 },
    pdp_audit: { url: "https://casa-carlini.myshopify.com/products/silk-scarf", has_atc_form: true, has_express_wallet: false },
    ai_readability: { llms_txt_status: 404, llms_txt_present: false, llms_txt_customized: false },
  },
  checks: [
    {
      id: "cart_ajax_probe",
      pillar: "checkout_cart",
      category: "Live Cart & Checkout Flow",
      status: "critical",
      title: "Live Add-to-Cart probe rejected active catalog SKU",
      detail: "POST /cart/add.js returned HTTP 422 on variant 445566.",
      evidence_items: ["POST /cart/add.js -> 422", "/products/silk-scarf"],
      proof_receipt: { endpoint: "/cart/add.js", status: 422, variant_id: 445566 },
      fix_hint: "Connect Shopify + Revluma Web Pixel to trace checkout drops.",
    },
    {
      id: "broken_internal_links",
      pillar: "links_traffic",
      category: "Ad-Click & Link Health",
      status: "critical",
      title: "1 featured storefront link returns HTTP 404",
      detail: "Dead storefront link found on homepage navigation.",
      evidence_items: ["/products/sold-out-jacket"],
      proof_receipt: { broken: [{ path: "/products/sold-out-jacket", status: 404 }] },
      fix_hint: "Create instant URL redirect inside Revluma.",
    },
    {
      id: "missing_policies",
      pillar: "trust_ai",
      category: "Checkout Trust",
      status: "warning",
      title: "1 core trust policy route looks missing",
      detail: "Shipping policy missing.",
      evidence_items: ["/policies/shipping-policy (404)"],
      fix_hint: "Connect Shopify to audit store policies.",
    },
    {
      id: "zero_price_variants",
      pillar: "catalog_margin",
      category: "Pricing Integrity",
      status: "pass",
      title: "Zero purchasable zero-price variants found",
      detail: "All 90 active variants checked.",
      evidence_items: [],
      fix_hint: null,
    },
  ],
  limitations: [
    "Public scan tests live storefront routes without touching Shopify OAuth or merchant orders.",
  ],
};

describe("20-second Storefront Leak Scanner", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete window.__REVLUMA_PRELOADED_SCAN__;
  });

  it("renders the domain input, free scan trigger, sample option, and /scan link", () => {
    render(<StorefrontScannerSection />);
    expect(screen.getByLabelText(/shopify storefront domain/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /scan store free/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /run sample store audit/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /open dedicated scanner/i })).toHaveAttribute("href", "/scan");
  });

  it("validates empty submission cleanly without making a network request", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    render(<StorefrontScannerSection />);
    fireEvent.click(screen.getByRole("button", { name: /scan store free/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/enter your storefront domain/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("renders a verified storefront audit receipt with 5 pillars, share link, and /auth/signup?shop=...", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true, report: MOCK_REPORT }),
    } as Response);

    render(<StorefrontScannerSection />);
    fireEvent.change(screen.getByLabelText(/shopify storefront domain/i), {
      target: { value: "casa-carlini.myshopify.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: /scan store free/i }));

    await waitFor(() => {
      expect(screen.getByText("casa-carlini.myshopify.com")).toBeInTheDocument();
    });
    expect(screen.getByText("68")).toBeInTheDocument();
    expect(screen.getByText("/products/sold-out-jacket")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /full store leak card/i })).toHaveAttribute(
      "href",
      "/scan/casa-carlini-ab12cd34",
    );
    expect(screen.getByRole("button", { name: /copy share url/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /connect shopify app/i })).toHaveAttribute(
      "href",
      "/auth/signup?shop=casa-carlini.myshopify.com&scan_id=casa-carlini-ab12cd34",
    );
    expect(window.sessionStorage.getItem("revluma_scanned_shop")).toBe("casa-carlini.myshopify.com");
    expect(window.sessionStorage.getItem("revluma_scan_id")).toBe("casa-carlini-ab12cd34");
  });

  it("prefers extracted myshopify_domain for custom domains and ignores sample audits in sessionStorage", async () => {
    window.sessionStorage.clear();
    const customDomainReport: StoreScanReport = {
      ...MOCK_REPORT,
      scan_id: "brand-custom-1122",
      store: {
        ...MOCK_REPORT.store,
        domain: "allbirds.com",
        myshopify_domain: "allbirds-live.myshopify.com",
      },
    };
    render(<ScanApp initialReport={customDomainReport} />);
    expect(screen.getByRole("link", { name: /sign in/i })).toHaveAttribute(
      "href",
      "/auth/login?shop=allbirds-live.myshopify.com&scan_id=brand-custom-1122",
    );
    expect(window.sessionStorage.getItem("revluma_scanned_shop")).toBe("allbirds-live.myshopify.com");

    cleanup();
    window.sessionStorage.clear();
    const sampleReport: StoreScanReport = {
      ...MOCK_REPORT,
      is_sample: true,
      scan_id: "sample-storefront-audit",
      store: { ...MOCK_REPORT.store, domain: "northbound-goods.myshopify.com" },
    };
    render(<ScanApp initialReport={sampleReport} />);
    expect(screen.getByRole("link", { name: /sign in/i })).toHaveAttribute("href", "/auth/login");
    expect(window.sessionStorage.getItem("revluma_scanned_shop")).toBeNull();
  });

  it("dedicated ScanApp renders preloaded /scan/<id> Store Leak Card, competitor matrix, machine receipt toggle, and primary conversion CTA", async () => {
    const withCompare: StoreScanReport = {
      ...MOCK_REPORT,
      compare_report: {
        ...MOCK_REPORT,
        scan_id: "rival-ff001122",
        store: { ...MOCK_REPORT.store, domain: "rival-brand.com", ttfb_ms: 210 },
        score: 91,
        score_band: "healthy",
        summary: { critical: 0, warning: 1, pass: 3 },
      },
    };

    render(<ScanApp initialReport={withCompare} />);
    expect(screen.getByRole("heading", { name: /what we found on casa-carlini\.myshopify\.com/i })).toBeInTheDocument();
    expect(screen.getByText(/Head-to-Head Benchmark/i)).toBeInTheDocument();
    expect(screen.getByText(/Connect casa-carlini\.myshopify\.com to see which of these leaks cost you orders/i)).toBeInTheDocument();

    const inspectBtn = screen.getAllByRole("button", { name: /inspect machine receipt/i })[0];
    fireEvent.click(inspectBtn);
    expect(screen.getByText(/"variant_id": 445566/)).toBeInTheDocument();

    // Verify dedicated standalone /scan.html and Vercel OG card handler exist and escape HTML cleanly
    const scanHtml = readFileSync(resolve(__dirname, "../../../scan.html"), "utf8");
    expect(scanHtml).toContain("/landing-hero/scan.js");

    const ogHandlerPath = resolve(__dirname, "../../../../api/scan/page.js");
    expect(existsSync(ogHandlerPath)).toBe(true);
    const { renderScanHtml } = nodeRequire(ogHandlerPath) as {
      renderScanHtml: (args: { scanId: string; report: StoreScanReport }) => string;
    };
    const rendered = renderScanHtml({
      scanId: "xss-test-1234",
      report: {
        ...MOCK_REPORT,
        store: { ...MOCK_REPORT.store, domain: 'evil"><script>alert(1)</script>.com' },
      },
    });
    expect(rendered).not.toContain('"><script>alert(1)</script>');
    expect(rendered).toContain("evil&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;.com scored 68/100");
    const vercelCfg = JSON.parse(readFileSync(resolve(__dirname, "../../../../vercel.json"), "utf8")) as {
      rewrites: Array<{ source: string; destination: string }>;
    };
    expect(vercelCfg.rewrites.find((r) => r.source === "/scan/:id")?.destination).toBe("/api/scan/page?id=:id");
  });
});
