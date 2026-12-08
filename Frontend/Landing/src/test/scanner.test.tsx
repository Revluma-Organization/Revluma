import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StorefrontScannerSection } from "@/components/scanner/StorefrontScannerSection";

describe("20-second Storefront Leak Scanner", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders the domain input, free scan trigger, and illustrative sample option", () => {
    render(<StorefrontScannerSection />);
    expect(screen.getByLabelText(/shopify storefront domain/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /scan store free/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /run sample store audit/i })).toBeInTheDocument();
  });

  it("validates empty submission cleanly without making a network request", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    render(<StorefrontScannerSection />);
    fireEvent.click(screen.getByRole("button", { name: /scan store free/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/enter your storefront domain/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("renders a verified storefront audit receipt and pre-populates /auth/signup?shop=...", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        report: {
          scan_id: "scan-123",
          is_sample: false,
          scanned_at: "2026-12-08T12:00:00.000Z",
          duration_ms: 820,
          store: {
            domain: "casa-carlini.myshopify.com",
            title: "Casa Carlini",
            is_shopify: true,
            ttfb_ms: 410,
            scanned_products: 32,
            scanned_variants: 90,
          },
          score: 72,
          score_band: "needs_attention",
          summary: { critical: 1, warning: 1, pass: 1 },
          checks: [
            {
              id: "broken_internal_links",
              category: "Traffic & Ad Spend",
              status: "critical",
              title: "1 featured storefront link returns HTTP 404",
              detail: "Dead storefront link found on homepage navigation.",
              evidence_items: ["/products/sold-out-jacket"],
              fix_hint: "Create instant URL redirect inside Revluma.",
            },
            {
              id: "missing_policies",
              category: "Checkout Trust",
              status: "warning",
              title: "1 core trust policy route looks missing",
              detail: "Shipping policy missing.",
              evidence_items: ["/policies/shipping-policy (404)"],
              fix_hint: "Connect Shopify to audit store policies.",
            },
            {
              id: "zero_price_variants",
              category: "Pricing Integrity",
              status: "pass",
              title: "Zero purchasable $0.00 variants found",
              detail: "All 90 active variants checked.",
              evidence_items: [],
              fix_hint: null,
            },
          ],
        },
      }),
    } as Response);

    render(<StorefrontScannerSection />);
    fireEvent.change(screen.getByLabelText(/shopify storefront domain/i), {
      target: { value: "casa-carlini.myshopify.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: /scan store free/i }));

    await waitFor(() => {
      expect(screen.getByText("casa-carlini.myshopify.com")).toBeInTheDocument();
    });
    expect(screen.getByText("72")).toBeInTheDocument();
    expect(screen.getByText("/products/sold-out-jacket")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /connect store free/i })).toHaveAttribute(
      "href",
      "/auth/signup?shop=casa-carlini.myshopify.com",
    );

    fireEvent.click(screen.getByRole("button", { name: /Critical \(1\)/i }));
    expect(screen.getByText(/1 featured storefront link returns HTTP 404/i)).toBeInTheDocument();
    expect(screen.queryByText(/Zero purchasable \$0\.00 variants found/i)).not.toBeInTheDocument();
  });
});
