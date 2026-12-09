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
  it("drives preview -> execute -> instant rollback in ActionStudioCard", async () => {
    vi.spyOn(api, "get").mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          storeId: "22222222-2222-2222-2222-222222222222",
          suggestions: [
            {
              actionType: "url_redirect_create",
              label: "Create 404 URL Redirect",
              description: "Route dead URLs to active product or collection.",
              reversible: true,
              requiresConfirmation: true,
              defaultInput: {
                storeId: "22222222-2222-2222-2222-222222222222",
                path: "/products/old-item",
                target: "/collections/all",
              },
            },
          ],
        },
      },
    } as never);

    const postSpy = vi
      .spyOn(api, "post")
      .mockResolvedValueOnce({
        data: {
          success: true,
          data: {
            id: "req-1",
            status: "previewed",
            confirm_token: "tok-123",
            diff: { before: null, after: { path: "/products/old-item", target: "/collections/all" } },
          },
        },
      } as never)
      .mockResolvedValueOnce({
        data: {
          success: true,
          data: { id: "req-1", status: "executed", target_id: "gid://shopify/UrlRedirect/99" },
        },
      } as never)
      .mockResolvedValueOnce({
        data: {
          success: true,
          data: { id: "req-1", status: "rolled_back" },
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
    expect(postSpy).toHaveBeenCalledTimes(3);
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
});
