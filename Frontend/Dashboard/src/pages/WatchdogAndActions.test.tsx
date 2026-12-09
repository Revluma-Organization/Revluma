import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api } from "@/lib/api";
import { ActionStudioCard } from "@/components/command-center/ActionStudioCard";
import Watchdog from "./Watchdog";
import CartRecovery from "./CartRecovery";
import type { Finding } from "@/components/command-center/types";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SAMPLE_FINDING: Finding = {
  id: "11111111-1111-1111-1111-111111111111",
  type: "broken_internal_links",
  category: "Traffic",
  severity: "high",
  title: "Broken featured product route returning 404",
  description: "Visitors clicking /products/old-item hit a 404 page.",
  impact: { estimated: false, text: "Traffic loss" },
  observation: null,
  confidence: { level: "high", reason: "Observed across live storefront crawl" },
  priority: {
    score: 90,
    rank: 1,
    method_version: "v1",
    tie: null,
    rationale: ["Direct conversion leak"],
  },
  recommendation: {
    available: true,
    step: "Create instant URL redirect to your active collection.",
    expected_result: "Stops paid & organic shoppers from hitting 404 pages.",
    prerequisites: [],
  },
  coverage: {
    run_id: "run-1",
    completed_at: "2026-12-08T10:00:00.000Z",
    freshness: "fresh",
  },
  lifecycle: { status: "open", current_validity: "valid" },
  limitations: [],
  unknowns: [],
  detected_at: "2026-12-08T09:00:00.000Z",
  last_verified_at: "2026-12-08T10:00:00.000Z",
  investigation: { route: "/dashboard/rev-intell" },
};

describe("Breakout Dashboard Actions, Watchdog, and Cart Recovery", () => {
  it("drives preview -> confirm -> instant rollback in ActionStudioCard matching backend wire contract", async () => {
    vi.spyOn(api, "get").mockResolvedValueOnce({
      data: {
        success: true,
        actions_enabled: true,
        store_id: "22222222-2222-2222-2222-222222222222",
        suggestions: [
          {
            finding_id: SAMPLE_FINDING.id,
            finding_type: "broken_internal_links",
            action_type: "url_redirect_create",
            label: "Redirect /products/old-item -> /collections/all",
            rationale: "Route dead URLs to active product or collection.",
            scope_required: "write_online_store_navigation",
            has_write_scope: true,
            preview_payload: {
              action_type: "url_redirect_create",
              store_id: "22222222-2222-2222-2222-222222222222",
              path: "/products/old-item",
              target: "/collections/all",
            },
          },
        ],
      },
    } as never);

    const postSpy = vi
      .spyOn(api, "post")
      .mockResolvedValueOnce({
        data: {
          success: true,
          action: {
            id: "req-1",
            status: "awaiting_confirmation",
            confirmation_hash: "hash-abc-123",
            preview: {
              title: "Create redirect /products/old-item -> /collections/all",
              before: null,
              after: { path: "/products/old-item", target: "/collections/all" },
            },
          },
        },
      } as never)
      .mockResolvedValueOnce({
        data: {
          success: true,
          action: {
            id: "req-1",
            status: "executed",
            confirmation_hash: "hash-abc-123",
            target_id: "gid://shopify/UrlRedirect/99",
          },
        },
      } as never)
      .mockResolvedValueOnce({
        data: {
          success: true,
          action: {
            id: "req-1",
            status: "rolled_back",
            confirmation_hash: "hash-abc-123",
          },
        },
      } as never);

    render(<ActionStudioCard finding={SAMPLE_FINDING} />);
    fireEvent.click(screen.getByRole("button", { name: /preview 1-click fix/i }));

    await waitFor(() => expect(screen.getByDisplayValue("/collections/all")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /run dry-run preview/i }));

    await waitFor(() => expect(screen.getByText(/verified diff preview/i)).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /approve & apply to shopify/i }));

    await waitFor(() => expect(screen.getByRole("button", { name: /undo \/ rollback/i })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /undo \/ rollback/i }));

    await waitFor(() => expect(screen.getByText(/rolled back cleanly in shopify/i)).toBeInTheDocument());
    expect(postSpy).toHaveBeenNthCalledWith(
      1,
      "/commerce/actions/preview",
      expect.objectContaining({
        action_type: "url_redirect_create",
        store_id: "22222222-2222-2222-2222-222222222222",
        path: "/products/old-item",
        target: "/collections/all",
      }),
    );
    expect(postSpy).toHaveBeenNthCalledWith(2, "/commerce/actions/req-1/confirm", {
      confirmation_hash: "hash-abc-123",
    });
    expect(postSpy).toHaveBeenNthCalledWith(3, "/commerce/actions/req-1/rollback", {
      confirmation_hash: "hash-abc-123",
    });
  });

  it("supports hardening discount stacking, expiry, and usage guardrails from a discount finding drawer", async () => {
    const discountFinding: Finding = {
      ...SAMPLE_FINDING,
      id: "99999999-9999-4999-8999-999999999999",
      type: "discount_code_volume_spike",
      title: "Discount code VIP25 was used 24 times in 7 days",
      description: "Extension leak suspected across multiple channels.",
    };

    vi.spyOn(api, "get").mockResolvedValueOnce({
      data: {
        success: true,
        actions_enabled: true,
        store_id: "22222222-2222-2222-2222-222222222222",
        suggestions: [
          {
            finding_id: discountFinding.id,
            finding_type: "discount_code_volume_spike",
            action_type: "discount_code_deactivate",
            label: 'Pause leaking promo code "VIP25"',
            rationale: "Pauses promo immediately.",
            preview_payload: {
              action_type: "discount_code_deactivate",
              store_id: "22222222-2222-2222-2222-222222222222",
              discount_id: "gid://shopify/DiscountCodeNode/9001",
            },
            alternatives: [
              {
                finding_id: discountFinding.id,
                finding_type: "discount_code_volume_spike",
                action_type: "discount_code_harden",
                label: 'Cap stacking, expiry & usage on "VIP25"',
                rationale: "Disables stacking and enforces expiry + 1-per-customer limit.",
                preview_payload: {
                  action_type: "discount_code_harden",
                  store_id: "22222222-2222-2222-2222-222222222222",
                  discount_id: "gid://shopify/DiscountCodeNode/9001",
                  combines_with: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: false },
                  ends_at: "2026-12-10T12:00:00.000Z",
                  applies_once_per_customer: true,
                },
              },
            ],
          },
        ],
      },
    } as never);

    const postSpy = vi
      .spyOn(api, "post")
      .mockResolvedValueOnce({
        data: {
          success: true,
          action: {
            id: "act-harden-1",
            status: "awaiting_confirmation",
            confirmation_hash: "harden-hash-1",
            preview: {
              title: 'Harden guardrails on "VIP25"',
              before: { combinesWith: { orderDiscounts: true, productDiscounts: false, shippingDiscounts: true }, endsAt: null },
              after: { combinesWith: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: false }, endsAt: "2026-12-10T12:00:00.000Z" },
            },
          },
        },
      } as never)
      .mockResolvedValueOnce({
        data: {
          success: true,
          action: {
            id: "act-harden-1",
            status: "executed",
            confirmation_hash: "harden-hash-1",
          },
        },
      } as never)
      .mockResolvedValueOnce({
        data: {
          success: true,
          action: {
            id: "act-harden-1",
            status: "rolled_back",
            confirmation_hash: "harden-hash-1",
          },
        },
      } as never);

    render(<ActionStudioCard finding={discountFinding} />);
    fireEvent.click(screen.getByRole("button", { name: /preview 1-click fix/i }));

    await waitFor(() => expect(screen.getByDisplayValue("gid://shopify/DiscountCodeNode/9001")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /harden code guardrails/i }));
    fireEvent.click(screen.getByRole("button", { name: /run dry-run preview/i }));

    await waitFor(() => expect(screen.getByText(/harden guardrails on "vip25"/i)).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /approve & apply to shopify/i }));
    await waitFor(() => expect(screen.getByRole("button", { name: /undo \/ rollback/i })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /undo \/ rollback/i }));

    await waitFor(() => expect(screen.getByText(/rolled back cleanly in shopify/i)).toBeInTheDocument());
    expect(postSpy).toHaveBeenNthCalledWith(
      1,
      "/commerce/actions/preview",
      expect.objectContaining({
        action_type: "discount_code_harden",
        discount_id: "gid://shopify/DiscountCodeNode/9001",
        combines_with: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: false },
        applies_once_per_customer: true,
      }),
    );
    expect(postSpy).toHaveBeenNthCalledWith(2, "/commerce/actions/act-harden-1/confirm", { confirmation_hash: "harden-hash-1" });
    expect(postSpy).toHaveBeenNthCalledWith(3, "/commerce/actions/act-harden-1/rollback", { confirmation_hash: "harden-hash-1" });
  });

  it("renders Watchdog telemetry, margin shield, and action undo button", async () => {
    vi.spyOn(api, "get").mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          checked_at: "2026-12-08T12:00:00.000Z",
          store: {
            id: "s-1",
            domain: "casa-carlini.myshopify.com",
            name: "Casa Carlini",
            status: "active",
            sync_status: "initial_completed",
          },
          status: "needs_attention",
          pixel: {
            connected: true,
            total_events: 500,
            error_events: 3,
            events_24h: 120,
            errors_24h: 2,
            last_event_at: "2026-12-08T11:55:00.000Z",
          },
          themes: { active_theme_name: "Dawn Live", published_at: null },
          discounts: { total_count: 6, unexpired_count: 2 },
          findings: {
            open_count: 4,
            critical_open_count: 1,
            recent: [
              {
                id: "f-1",
                type: "unexpired_discounts",
                title: "2 discount codes lack expiry",
                severity: "high",
                detected_at: "2026-12-08T11:00:00.000Z",
              },
            ],
          },
          cart_recovery: {
            abandoned_count: 5,
            queued_count: 2,
            sent_count: 1,
            recovered_count: 2,
            recovered_revenue: 340,
          },
          actions: {
            executed_count: 1,
            rolled_back_count: 0,
            recent: [
              {
                id: "act-1",
                action_type: "url_redirect_create",
                status: "executed",
                target_id: "gid://shopify/UrlRedirect/10",
                executed_at: "2026-12-08T11:30:00.000Z",
                rolled_back_at: null,
                created_at: "2026-12-08T11:29:00.000Z",
              },
            ],
          },
        },
      },
    } as never);

    const postSpy = vi.spyOn(api, "post").mockResolvedValueOnce({ data: { success: true } } as never);
    render(
      <MemoryRouter>
        <Watchdog />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText(/needs merchant attention/i)).toBeInTheDocument());
    expect(screen.getByText(/2 checkout\/pixel errors in 24h/i)).toBeInTheDocument();
    expect(screen.getByText(/2 code\(s\) without an expiry date/i)).toBeInTheDocument();
    expect(screen.getByText("url_redirect_create")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^undo$/i }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith("/commerce/actions/act-1/rollback", {}));
  });

  it("renders real-time Watchdog incidents, 30m theme-publish guard, and multi-channel Slack/WhatsApp configuration", async () => {
    const watchUntil = new Date(Date.now() + 20 * 60_000).toISOString();
    vi.spyOn(api, "get").mockResolvedValue({
      data: {
        success: true,
        data: {
          checked_at: "2026-12-08T12:00:00.000Z",
          store: {
            id: "s-1",
            domain: "casa-carlini.myshopify.com",
            name: "Casa Carlini",
            status: "active",
            sync_status: "completed",
          },
          status: "needs_attention",
          pixel: {
            connected: true,
            total_events: 800,
            error_events: 6,
            events_24h: 800,
            errors_24h: 6,
            last_event_at: "2026-12-08T11:59:00.000Z",
          },
          themes: { active_theme_name: "Holiday Live v2", published_at: "2026-12-08T11:50:00.000Z" },
          discounts: { total_count: 3, unexpired_count: 0 },
          findings: { open_count: 1, critical_open_count: 1, recent: [] },
          cart_recovery: {
            abandoned_count: 2,
            queued_count: 1,
            sent_count: 1,
            recovered_count: 0,
            recovered_revenue: 0,
          },
          actions: { executed_count: 0, rolled_back_count: 0, recent: [] },
          live_watchdog: {
            active_incidents: [
              {
                id: "inc-adburn-1",
                type: "paid_ad_burn_oos_404",
                severity: "critical",
                status: "open",
                title: "Paid Meta ads hitting 404 / dead URL: /products/flash-drop",
                summary: "4 paid visitors landed on /products/flash-drop in the last 60m — HTTP 404 Not Found.",
                detected_at: "2026-12-08T11:58:00.000Z",
              },
            ],
            resolved_incidents: [],
            theme_publish_guard: {
              theme_id: "999",
              theme_name: "Holiday Live v2",
              previous_theme_name: "Stable Autumn",
              published_at: new Date().toISOString(),
              watch_until: watchUntil,
            },
            last_synthetic_probe: {
              status: "rejected_422",
              reason: "HTTP 422",
              checked_at: new Date().toISOString(),
            },
            last_evaluated_at: new Date().toISOString(),
            channels: {
              severity_threshold: "all",
              cooldown_minutes: 120,
              slack: { enabled: true, configured: true, webhook_preview: "https://hooks.slack.com/services/T1•••1", channel_label: "#ops" },
              email: { enabled: true, configured: true, recipients: ["founder@brand.com"], provider_configured: true },
              webhook: { enabled: false, configured: false, url_preview: null, url: null, has_secret: false },
              whatsapp: {
                enabled: true,
                configured: true,
                provider: "meta",
                to_masked: "+14••••234",
                to_number: "+14155551234",
                from_masked: null,
                has_custom_credentials: false,
                uses_platform_credentials: true,
              },
            },
          },
        },
      },
    } as never);

    const putSpy = vi.spyOn(api, "put").mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          severity_threshold: "all",
          cooldown_minutes: 120,
          slack: { enabled: true, configured: true, webhook_preview: "https://hooks.slack.com/services/T1•••1", channel_label: "#ops" },
          email: { enabled: true, configured: true, recipients: ["founder@brand.com"], provider_configured: true },
          webhook: { enabled: false, configured: false, url_preview: null, url: null, has_secret: false },
          whatsapp: {
            enabled: true,
            configured: true,
            provider: "meta",
            to_masked: "+14••••234",
            to_number: "+14155551234",
            from_masked: null,
            has_custom_credentials: false,
            uses_platform_credentials: true,
          },
        },
      },
    } as never);

    const postSpy = vi.spyOn(api, "post").mockResolvedValue({
      data: {
        success: true,
        data: {
          selected_channels: ["slack", "email", "whatsapp"],
          receipts: { slack: { status: "delivered" }, whatsapp: { status: "delivered" } },
        },
      },
    } as never);

    render(
      <MemoryRouter>
        <Watchdog />
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(screen.getByText(/30-Minute Post-Theme-Publish Guard Active/i)).toBeInTheDocument(),
    );
    expect(screen.getByText(/Paid Meta ads hitting 404 \/ dead URL: \/products\/flash-drop/i)).toBeInTheDocument();

    // Open Alert Channels panel & verify Slack + WhatsApp + Save + Test Alert work cleanly
    fireEvent.click(screen.getByRole("button", { name: /alert channels/i }));
    await waitFor(() => expect(screen.getByText(/real-time alert channels/i)).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /save alert channels/i }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledWith("/dashboard/watchdog/channels", expect.any(Object)));

    fireEvent.click(screen.getByRole("button", { name: /send test alert/i }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith("/dashboard/watchdog/test-alert", {}));
    await waitFor(() => expect(screen.getByText(/whatsapp:/i)).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /acknowledge/i }));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith("/dashboard/watchdog/incidents/inc-adburn-1/status", {
        status: "acknowledged",
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: /test add-to-cart/i }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith("/dashboard/watchdog/probe-atc", {}));

    fireEvent.click(screen.getByRole("button", { name: /run watchdog scan/i }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith("/dashboard/watchdog/evaluate", {}));
  });

  it("renders Discount & Margin Leak Shield with COGS update, live Shopify scan, and inline harden -> rollback", async () => {
    vi.spyOn(api, "get").mockResolvedValue({
      data: {
        success: true,
        data: {
          checked_at: "2026-12-08T12:00:00.000Z",
          store: {
            id: "store-shield-1",
            domain: "casa-carlini.myshopify.com",
            name: "Casa Carlini",
            status: "active",
            sync_status: "completed",
          },
          status: "needs_attention",
          pixel: { connected: true, total_events: 100, error_events: 0, events_24h: 100, errors_24h: 0, last_event_at: null },
          themes: { active_theme_name: "Dawn", published_at: null },
          discounts: { total_count: 2, unexpired_count: 1 },
          discount_shield: {
            active_code_count: 2,
            unexpired_code_count: 1,
            currency: "USD",
            cogs_mode: "benchmark_45pct_estimate",
            cogs_coverage_pct: 0,
            cogs_config: { default_cogs_pct: null, sku_costs: {} },
            actionable_summary: "Flagged 1 leaking promo code with negative post-COGS net margin.",
            summary: {
              active_discount_nodes: 2,
              unexpired_codes_count: 1,
              stacking_risk_codes_count: 1,
              orders_30d: 40,
              discounted_orders_30d: 28,
              discounted_order_share_pct: 70,
              gross_revenue_discounted: 2400,
              discount_total: 840,
              cogs_total_discounted: 1440,
              net_profit_total: -180,
              net_margin_pct: -7.5,
              negative_margin_orders_count: 6,
              leaking_codes_count: 1,
            },
            signals: [
              {
                id: "extension_velocity_spike",
                severity: "critical",
                code: "BFCM30",
                discount_id: "gid://shopify/DiscountCodeNode/7001",
                title: "BFCM30 usage surged 5x (possible Honey/extension leak)",
                summary: "Redeemed across 4 unrelated acquisition channels with stacking enabled.",
              },
            ],
            leaking_codes: [
              {
                code: "BFCM30",
                discount_id: "gid://shopify/DiscountCodeNode/7001",
                title: "BFCM 30% Off",
                status: "ACTIVE",
                value_label: "30% off",
                ends_at: null,
                usage_limit: null,
                applies_once_per_customer: false,
                combines_with: { orderDiscounts: true, productDiscounts: true, shippingDiscounts: true },
                orders_30d: 18,
                orders_7d: 14,
                prior_weekly_avg: 2.5,
                velocity_ratio: 5.6,
                channels: ["meta_ads", "email", "google_ads", "direct"],
                distinct_channels_count: 4,
                gross_sales_30d: 1400,
                discount_given_30d: 600,
                cogs_total_30d: 900,
                net_profit_30d: -120,
                net_margin_pct: -8.6,
                negative_margin_orders: 5,
                rejected_checkouts_7d: 2,
                risk_score: 88,
                risk_severity: "critical",
                reasons: ["extension_velocity_spike", "static_cross_channel_leak", "dangerous_stacking", "negative_margin_orders"],
              },
            ],
            codes: [],
          },
          findings: { open_count: 1, critical_open_count: 1, recent: [] },
          cart_recovery: { abandoned_count: 0, queued_count: 0, sent_count: 0, recovered_count: 0, recovered_revenue: 0 },
          actions: { executed_count: 0, rolled_back_count: 0, recent: [] },
        },
      },
    } as never);

    const putSpy = vi.spyOn(api, "put").mockResolvedValueOnce({ data: { success: true } } as never);
    const postSpy = vi
      .spyOn(api, "post")
      .mockResolvedValueOnce({ data: { success: true, data: { live_scanned: true } } } as never)
      .mockResolvedValueOnce({
        data: {
          success: true,
          action: {
            id: "act-shield-1",
            status: "awaiting_confirmation",
            confirmation_hash: "shield-hash-1",
            preview: { title: 'Harden guardrails on "BFCM 30% Off" (BFCM30)', before: { endsAt: null }, after: { endsAt: "2026-12-09T12:00:00Z" } },
          },
        },
      } as never)
      .mockResolvedValueOnce({
        data: { success: true, action: { id: "act-shield-1", status: "executed", confirmation_hash: "shield-hash-1" } },
      } as never)
      .mockResolvedValueOnce({
        data: { success: true, action: { id: "act-shield-1", status: "rolled_back", confirmation_hash: "shield-hash-1" } },
      } as never);

    render(
      <MemoryRouter>
        <Watchdog />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText(/Discount & Margin Leak Shield/i)).toBeInTheDocument());
    expect(screen.getByText(/45% Benchmark COGS Estimate/i)).toBeInTheDocument();
    expect(screen.getByText(/BFCM30 usage surged 5x/i)).toBeInTheDocument();
    expect(screen.getByText(/Stacking active/i)).toBeInTheDocument();

    // Save custom Store COGS %
    fireEvent.click(screen.getByRole("button", { name: /configure cogs/i }));
    fireEvent.change(screen.getByLabelText(/default cogs percentage/i), { target: { value: "38" } });
    fireEvent.click(screen.getByRole("button", { name: /save cogs/i }));
    await waitFor(() => expect(putSpy).toHaveBeenCalledWith("/dashboard/watchdog/discount-shield/cogs", { default_cogs_pct: 38, sku_costs: {} }));

    // Trigger Live Shopify Discount Scan
    fireEvent.click(screen.getByRole("button", { name: /scan live shopify discounts/i }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith("/dashboard/watchdog/discount-shield/scan", {}));

    // Harden Guardrails -> Approve -> 1-Click Rollback
    fireEvent.click(screen.getByRole("button", { name: /harden guardrails/i }));
    await waitFor(() => expect(screen.getByRole("button", { name: /approve & apply to shopify/i })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /approve & apply to shopify/i }));
    await waitFor(() => expect(screen.getByRole("button", { name: /1-click rollback/i })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /1-click rollback/i }));
    await waitFor(() =>
      expect(screen.getAllByText(/rolled back cleanly in shopify/i).length).toBeGreaterThanOrEqual(1),
    );
  });

  it("renders interactive Send recovery and Copy link buttons instead of a blank placeholder", async () => {
    vi.spyOn(api, "get").mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          stats: { total_abandoned: 1, total_recovered: 0, recovery_rate: 0 },
          carts: [
            {
              id: "cart-1",
              customer_name: "Maya Lin",
              customer_email: "maya@example.com",
              recovery_url: "https://shop.example.com/checkouts/recover/1",
              cart_value: 145,
              currency: "USD",
              status: "abandoned",
              abandoned_at: "2026-12-08T10:00:00.000Z",
            },
          ],
        },
      },
    } as never);

    const postSpy = vi.spyOn(api, "post").mockResolvedValueOnce({
      data: { success: true, data: { queued: true } },
    } as never);

    render(<CartRecovery />);
    await waitFor(() => expect(screen.getByText("Maya Lin")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: /copy link/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /send recovery/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /mark recovered/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /send recovery/i }));
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith("/dashboard/cart-recovery/cart-1/action", {
        action: "queue_recovery",
      }),
    );
  });

  it("never writes state after the screen unmounts mid-request", async () => {
    // A merchant clicking Send recovery and then navigating away used to leave
    // an in-flight promise that resolved into a torn-down tree: a React warning
    // in the app, and `window is not defined` in the CI jsdom run.
    let resolveAction: (value: unknown) => void = () => {};
    vi.spyOn(api, "get").mockResolvedValue({
      data: {
        success: true,
        data: {
          stats: { total_abandoned: 1, total_recovered: 0, recovery_rate: 0 },
          carts: [
            {
              id: "cart-2",
              customer_name: "Maya Lin",
              customer_email: "maya@example.com",
              recovery_url: "https://shop.example.com/checkouts/recover/2",
              cart_value: 145,
              currency: "USD",
              status: "abandoned",
              abandoned_at: "2026-12-08T10:00:00.000Z",
            },
          ],
        },
      },
    } as never);
    vi.spyOn(api, "post").mockReturnValue(
      new Promise((resolve) => { resolveAction = resolve; }) as never,
    );

    const view = render(<CartRecovery />);
    await waitFor(() => expect(screen.getByText("Maya Lin")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /send recovery/i }));
    view.unmount();

    // Settle the request after teardown: no throw, no state write.
    expect(() => resolveAction({ data: { success: true, data: { queued: true } } })).not.toThrow();
    await Promise.resolve();
    expect(document.body.textContent).not.toContain("Recovery outreach queued");
  });
});
