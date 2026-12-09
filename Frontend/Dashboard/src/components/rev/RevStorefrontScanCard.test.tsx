import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { RevStorefrontScanCard } from "./RevStorefrontScanCard";
import { RevInvestigationView } from "./RevInvestigationView";
import RevAnswerView from "./RevAnswerView";
import { legacyResponseToPayload, normaliseRevAnswer } from "@/lib/revPresentation";
import type { RevAnswerPayload } from "@/lib/revStream";

const scanV2 = {
  version: 2,
  scan_id: "glowlab-1234abcd",
  share_url: "https://getrevluma.com/scan/glowlab-1234abcd",
  scanned_at: "2026-12-03T12:00:00Z",
  is_sample: false,
  persisted: true,
  store: {
    domain: "glowlab.example.com",
    origin: "https://glowlab.example.com",
    title: "Glow Lab",
    is_shopify: true,
    currency: "USD",
    ttfb_ms: 340,
  },
  score: 74,
  score_band: "needs_attention",
  pillars: {
    checkout_cart: 100,
    speed_scripts: 66,
    links_traffic: 66,
    catalog_margin: 86,
    trust_ai: 72,
  },
  summary: { critical: 1, warning: 2, pass: 5, skipped: 0, total_checks: 8 },
  diagnostics: {
    cart_probe: { status: "verified", add_status: 200, cart_status: 200, cart_item_count: 1, checkout_handoff_status: 302 },
    ghost_scripts: { external_hosts: 4, head_blocking_count: 1, async_load_count: 2, dead_hosts: 1 },
    crawler: { checked_count: 8, broken_count: 1 },
    pdp_audit: { handle: "classic-tee", has_buy_button: true, has_express_wallet: false },
    ai_readability: { llms_txt_status: 404, llms_txt_customized: false, robots_ai_allowed: true },
  },
  checks: [
    {
      id: "broken_internal_links",
      pillar: "links_traffic",
      category: "Links & Traffic",
      status: "critical",
      title: "1 broken internal route returned 404",
      detail: "A shopper landing from a campaign link hits an error page.",
      evidence_items: ["https://glowlab.example.com/collections/dead-drop"],
      proof_receipt: "HEAD /collections/dead-drop returned HTTP 404",
      fix_hint: "Redirect or remove the broken navigation link.",
    },
    {
      id: "ghost_app_scripts",
      pillar: "speed_scripts",
      category: "Speed & Scripts",
      status: "warning",
      title: "1 unreachable legacy asyncLoad script detected",
      detail: "Legacy script host did not resolve.",
      evidence_items: ["https://dead-app.example.net/widget.js"],
      fix_hint: "Clean residual app embed snippets in theme.liquid.",
    },
    {
      id: "cart_ajax_probe",
      pillar: "checkout_cart",
      category: "Checkout & Cart",
      status: "pass",
      title: "Live Cart AJAX & checkout handoff succeeded",
    },
  ],
  compare_report: {
    version: 2,
    scan_id: "rival-9999eeee",
    store: { domain: "rival.example.com" },
    score: 88,
    score_band: "healthy",
    pillars: { checkout_cart: 100, speed_scripts: 88, links_traffic: 100, catalog_margin: 85, trust_ai: 85 },
    summary: { critical: 0, warning: 1, pass: 7, skipped: 0, total_checks: 8 },
    checks: [],
  },
};

const storefrontPayload: RevAnswerPayload = {
  response_type: "analysis",
  read_only: true,
  text: "## Glow Lab: storefront review\n\nOverall score **74/100**.",
  investigation: {
    id: "inv-storefront-1",
    question: "Scan my storefront",
    intent: "storefront_review",
    status: "complete",
    period: { start: "2026-12-03T00:00:00Z", end: "2026-12-03T12:00:00Z" },
    steps: [{ id: "read", tool: "read", label: "Scanning storefront", status: "completed" }],
    follow_ups: ["Check my checkout completion and conversion metrics over the last 30 days"],
  },
  evidence: { items: [], comparison_items: [] },
  storefront_review: {
    kind: "own",
    stores: [{ label: "yours", url: "https://glowlab.example.com", score: 74, score_band: "needs_attention" }],
    scan_v2: scanV2,
  },
};

describe("RevStorefrontScanCard", () => {
  it("renders score, 5 pillars, comparison delta, telemetry, and passed-check accordion", () => {
    const onFollowUp = vi.fn();
    render(<RevStorefrontScanCard storefrontReview={storefrontPayload.storefront_review} onFollowUp={onFollowUp} />);

    expect(screen.getByText("74")).toBeTruthy();
    expect(screen.getByText("Needs attention")).toBeTruthy();
    expect(screen.getByText(/vs rival\.example\.com: 88\/100 \(-14\)/i)).toBeTruthy();
    expect(screen.getAllByText("Checkout & Cart").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Speed & Scripts").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Links & Traffic").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Catalog & Margin").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Trust & AI").length).toBeGreaterThanOrEqual(1);

    // Critical check starts expanded; passed check lives behind accordion toggle
    expect(screen.getByText(/HEAD \/collections\/dead-drop returned HTTP 404/i)).toBeTruthy();
    expect(screen.queryByText(/Live Cart AJAX & checkout handoff succeeded/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Show 1 passed/i }));
    expect(screen.getByText(/Live Cart AJAX & checkout handoff succeeded/i)).toBeTruthy();

    // Valid persisted HTTPS share link opens public Store Leak Card
    const openLink = screen.getByRole("link", { name: /Open card/i });
    expect(openLink.getAttribute("href")).toBe("https://getrevluma.com/scan/glowlab-1234abcd");

    // Cross-check button runs read-only store data follow-up
    fireEvent.click(screen.getByRole("button", { name: /Check checkout data/i }));
    expect(onFollowUp).toHaveBeenCalledWith(expect.stringMatching(/checkout completion/i));
  });

  it("renders score delta, connected store telemetry, and expandable remediation artifacts", () => {
    render(
      <RevStorefrontScanCard
        storefrontReview={{
          ...storefrontPayload.storefront_review,
          correlated_telemetry: {
            period_label: "Last 30 days",
            sessions: 4200,
            add_to_cart_rate: 0.095,
            checkout_completion_rate: 0.48,
            session_conversion_rate: 0.025,
            devices: [{ device: "mobile", sessions: 3000, conversion_rate: 0.019 }],
          },
          scan_v2: {
            ...scanV2,
            score_delta: { previous_score: 68, score_delta: 6 },
            remediation_plan: {
              summary: "2 items prioritized",
              items: [{ rank: 1, check_id: "broken_internal_links", priority: "high", title: "Fix broken 404 route", surface: "URL Redirects", fix: "Add 301 redirect." }],
              artifacts: { redirects_csv: "Redirect from,Redirect to\n/collections/dead-drop,/collections/all" },
            },
          },
        }}
      />,
    );
    expect(screen.getByText("+6 vs last scan")).toBeTruthy();
    expect(screen.getByText(/4,200 sessions/i)).toBeTruthy();
    expect(screen.getByText(/Devices: mobile 1\.90%/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Priority remediation blueprint/i }));
    expect(screen.getByText("Fix broken 404 route")).toBeTruthy();
    expect(screen.getByText(/Redirect from,Redirect to/)).toBeTruthy();
  });

  it("drops unsafe non-https share links", () => {
    render(
      <RevStorefrontScanCard
        storefrontReview={{
          ...storefrontPayload.storefront_review,
          scan_v2: { ...scanV2, share_url: "javascript:alert(1)" },
        }}
      />,
    );
    expect(screen.queryByRole("link", { name: /Open card/i })).toBeNull();
  });
});

describe("Rev workspace & Copilot rendering for storefront scans", () => {
  it("renders scorecard in RevInvestigationView without 'Evidence unavailable' pill", () => {
    render(<RevInvestigationView payload={storefrontPayload} />);
    expect(screen.getByRole("region", { name: "Storefront diagnostic scorecard" })).toBeTruthy();
    expect(screen.queryByText(/Evidence unavailable/i)).toBeNull();
  });

  it("renders scorecard in RevAnswerView and survives legacyResponseToPayload normalization", () => {
    const legacy = legacyResponseToPayload(storefrontPayload);
    const normalised = normaliseRevAnswer(legacy) ?? legacy;
    expect(normalised.storefront_review?.scan_v2?.score).toBe(74);

    render(<RevAnswerView payload={normalised} />);
    expect(screen.getByRole("region", { name: "Storefront diagnostic scorecard" })).toBeTruthy();
    expect(screen.queryByText(/No evidence records/i)).toBeNull();
  });
});
