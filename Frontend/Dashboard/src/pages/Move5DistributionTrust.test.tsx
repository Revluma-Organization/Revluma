import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api } from "@/lib/api";
import { FirstLeakReceiptCard } from "@/components/command-center/FirstLeakReceiptCard";
import { ShopifyFlowConnectorCard } from "@/components/watchdog/ShopifyFlowConnectorCard";
import NetProfit from "./NetProfit";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("Move 5 Distribution & Trust Architecture UI", () => {
  it("renders First Leak Receipt with <30s fast-pass badge, deep backfill progress, pixel state & top leaks", () => {
    render(
      <MemoryRouter>
        <FirstLeakReceiptCard
          receipt={{
            version: "first-leak-receipt-v1",
            store_id: "store-1",
            shop_domain: "demo.myshopify.com",
            shop_name: "Demo Studio",
            primary_domain_host: "demo.com",
            phase: "fast_pass_ready",
            generated_at: "2026-12-03T10:00:00.000Z",
            fast_pass_duration_ms: 14200,
            backfill_pending_domains: ["customers", "historical_orders"],
            pixel_status: "awaiting_events",
            currency: "USD",
            mixed_currency: false,
            window_60d: {
              orders_count: 142,
              net_sales: 18420,
              discounts_given: 1250,
              abandoned_carts_count: 9,
              abandoned_carts_value: 940,
              unit_cost_skus_synced: 38,
              unit_cost_items_synced: 42,
            },
            net_profit_headline: null,
            top_leaks: [
              {
                id: "find-1",
                type: "discount_dependence",
                title: "Stacked discount codes bleeding 18% net margin",
                severity: "high",
                summary: "41 orders stacked coupon codes.",
                impact_amount: 1250,
                currency: "USD",
                action_url: "/dashboard/watchdog",
              },
            ],
            open_findings_count: 1,
          }}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText(/First Leak Receipt · 14s fast pass/i)).toBeInTheDocument();
    expect(screen.getByText(/Deep backfill running in background \(2 domains\)/i)).toBeInTheDocument();
    expect(screen.getByText(/38 Shopify SKU costs synced/i)).toBeInTheDocument();
    expect(screen.getByText(/Stacked discount codes bleeding 18% net margin/i)).toBeInTheDocument();
  });

  it("renders Works with Shopify Flow triggers, templates, and triggers a test dispatch", async () => {
    const getSpy = vi.spyOn(api, "get").mockResolvedValue({
      ok: true,
      status: 200,
      correlationId: "c1",
      data: {
        success: true,
        data: {
          has_store: true,
          store: { id: "store-1", shop_domain: "demo.myshopify.com" },
          flow_scope_granted: true,
          config: {
            enabled: true,
            high_value_cart_threshold: 150,
            triggers: {
              revenue_leak_detected: true,
              checkout_error_spike: true,
              high_value_cart_unrecovered: true,
            },
            recent_deliveries: [],
          },
          triggers_catalog: [
            {
              key: "revenue_leak_detected",
              handle: "revluma-revenue-leak-detected",
              title: "Revluma: Revenue Leak Detected",
              description: "Fires on high-impact margin leak.",
              fields: ["finding_id"],
            },
            {
              key: "checkout_error_spike",
              handle: "revluma-checkout-error-spike",
              title: "Revluma: Checkout Error Spike",
              description: "Fires on checkout error spike.",
              fields: ["incident_id"],
            },
            {
              key: "high_value_cart_unrecovered",
              handle: "revluma-high-value-cart-unrecovered",
              title: "Revluma: High-Value Cart Unrecovered",
              description: "Fires on VIP cart.",
              fields: ["cart_id"],
            },
          ],
          templates: [
            {
              id: "slack_checkout_spike",
              trigger_key: "checkout_error_spike",
              name: "Alert #ops in Slack when Checkout Errors Spike",
              plan_requirement: "Grow, Advanced, or Plus",
              steps: ["Trigger: Revluma: Checkout Error Spike", "Action: Send Slack alert"],
            },
          ],
        },
      },
    });
    const postSpy = vi.spyOn(api, "post").mockResolvedValue({
      ok: true,
      status: 200,
      correlationId: "c2",
      data: {
        success: true,
        data: {
          delivered: true,
          receipt: { id: "rec-1", trigger_key: "revenue_leak_detected", handle: "revluma-revenue-leak-detected", status: "delivered", error: null, sent_at: "2026-12-03T10:00:00Z" },
        },
      },
    });

    render(<ShopifyFlowConnectorCard />);
    await screen.findByText("Works with Shopify Flow");
    expect(getSpy).toHaveBeenCalledWith("/dashboard/shopify-flow");
    expect(screen.getByText("Revluma: Checkout Error Spike")).toBeInTheDocument();

    const testBtns = screen.getAllByRole("button", { name: /Send Test Trigger/i });
    fireEvent.click(testBtns[0]);
    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("/dashboard/shopify-flow/test", { trigger_key: "revenue_leak_detected" });
    });
    await screen.findByText(/accepted by Shopify Flow/i);
  });

  it("renders True Net Profit Lens with Shopify unitCost SKUs, losing-money flags & ad spend update", async () => {
    const getSpy = vi.spyOn(api, "get").mockResolvedValue({
      ok: true,
      status: 200,
      correlationId: "np-1",
      data: {
        success: true,
        data: {
          has_store: true,
          store: { id: "store-1", shop_domain: "demo.myshopify.com" },
          period_days: 30,
          currency: "USD",
          truth_status: "verified_shopify_unit_costs",
          summary: {
            orders_count: 10,
            gross_collected: 1200,
            refunds_total: 100,
            discounts_given: 150,
            net_revenue: 1100,
            cogs_total: 600,
            cogs_coverage_pct: 100,
            verified_unit_cogs_pct: 100,
            shopify_unit_cost_units: 12,
            uncovered_units: 0,
            shipping_cost_total: 50,
            payment_fees_total: 32,
            contribution_margin_before_ads: 418,
            ad_spend_configured: true,
            ad_spend_total: 200,
            true_net_profit: 218,
            net_margin_pct: 19.8,
          },
          sku_leaderboard: [
            {
              key: "SKU-BLEED",
              sku: "SKU-BLEED",
              title: "Over-Discounted Bundle",
              variant_title: "Large",
              units_sold: 4,
              net_revenue: 180,
              discounts_given: 60,
              cogs_total: 220,
              unit_cost: 55,
              unit_cost_source: "shopify_unit_cost",
              contribution_margin: -40,
              margin_pct: -22.2,
              losing_money: true,
            },
          ],
          losing_money_skus: [
            {
              key: "SKU-BLEED",
              sku: "SKU-BLEED",
              title: "Over-Discounted Bundle",
              variant_title: "Large",
              units_sold: 4,
              net_revenue: 180,
              discounts_given: 60,
              cogs_total: 220,
              unit_cost: 55,
              unit_cost_source: "shopify_unit_cost",
              contribution_margin: -40,
              margin_pct: -22.2,
              losing_money: true,
            },
          ],
          costs_config: {
            shipping_per_order: 5,
            payment_fee_pct: 2.9,
            meta_ad_spend: 150,
            google_ad_spend: 50,
            other_ad_spend: 0,
            ad_spend_period_days: 30,
          },
          cogs_metadata: {
            default_cogs_pct: null,
            manual_sku_count: 0,
            shopify_unit_cost_items: 12,
            shopify_unit_cost_skus: 10,
            shopify_unit_costs_synced_at: "2026-12-03T09:00:00Z",
          },
        },
      },
    });
    const putSpy = vi.spyOn(api, "put").mockResolvedValue({ ok: true, status: 200, correlationId: "np-2", data: { success: true, data: null } });

    render(
      <MemoryRouter>
        <NetProfit />
      </MemoryRouter>,
    );

    await screen.findByRole("heading", { name: "True Net Profit Lens", level: 1 });
    expect(getSpy).toHaveBeenCalledWith("/dashboard/net-profit", { period_days: 30 });
    expect(screen.getByText(/100% unit coverage · 10 Shopify SKUs synced/i)).toBeInTheDocument();
    expect(screen.getByText("Over-Discounted Bundle")).toBeInTheDocument();
    expect(screen.getByText("Losing Money")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Save Cost Profile/i }));
    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledWith("/dashboard/net-profit/costs", expect.objectContaining({ period_days: 30 }));
    });
  });

  it("passes flat period_days query params on period switch and ignores stale responses", async () => {
    const buildPayload = (days: number, netRevenue: number) => ({
      ok: true,
      status: 200,
      correlationId: `np-${days}`,
      data: {
        success: true,
        data: {
          has_store: true,
          store: { id: "store-1", shop_domain: "demo.myshopify.com" },
          period_days: days,
          currency: "USD",
          truth_status: "verified_shopify_unit_costs",
          summary: {
            orders_count: days,
            gross_collected: netRevenue,
            refunds_total: 0,
            discounts_given: 0,
            net_revenue: netRevenue,
            cogs_total: 100,
            cogs_coverage_pct: 100,
            verified_unit_cogs_pct: 100,
            shopify_unit_cost_units: 10,
            uncovered_units: 0,
            shipping_cost_total: 20,
            payment_fees_total: 10,
            contribution_margin_before_ads: netRevenue - 130,
            ad_spend_configured: false,
            ad_spend_total: 0,
            true_net_profit: netRevenue - 130,
            net_margin_pct: 50,
          },
          sku_leaderboard: [],
          losing_money_skus: [],
          costs_config: {
            shipping_per_order: null,
            payment_fee_pct: null,
            meta_ad_spend: null,
            google_ad_spend: null,
            other_ad_spend: null,
            ad_spend_period_days: days,
          },
          cogs_metadata: {
            default_cogs_pct: null,
            manual_sku_count: 0,
            shopify_unit_cost_items: 1,
            shopify_unit_cost_skus: 1,
            shopify_unit_costs_synced_at: null,
          },
        },
      },
    });

    let resolveSlow7d: ((value: unknown) => void) | undefined;
    const getSpy = vi.spyOn(api, "get").mockImplementation((_path, params) => {
      const days = Number((params as { period_days?: number } | undefined)?.period_days ?? 30);
      if (days === 7) {
        return new Promise((resolve) => {
          resolveSlow7d = resolve;
        }) as ReturnType<typeof api.get>;
      }
      if (days === 60) {
        return Promise.resolve(buildPayload(60, 6000)) as ReturnType<typeof api.get>;
      }
      return Promise.resolve(buildPayload(30, 3000)) as ReturnType<typeof api.get>;
    });

    render(
      <MemoryRouter>
        <NetProfit />
      </MemoryRouter>,
    );

    await screen.findByText("$3,000.00");
    expect(getSpy).toHaveBeenCalledWith("/dashboard/net-profit", { period_days: 30 });

    // Switch rapidly from 7d (slow) to 60d (fast) and verify 60d wins even after 7d resolves.
    fireEvent.click(screen.getByRole("button", { name: "7d" }));
    fireEvent.click(screen.getByRole("button", { name: "60d" }));

    await waitFor(() => {
      expect(getSpy).toHaveBeenCalledWith("/dashboard/net-profit", { period_days: 7 });
      expect(getSpy).toHaveBeenCalledWith("/dashboard/net-profit", { period_days: 60 });
    });
    expect(await screen.findByText("$6,000.00")).toBeInTheDocument();

    resolveSlow7d?.(buildPayload(7, 777));
    await waitFor(() => {
      expect(screen.getByText("$6,000.00")).toBeInTheDocument();
      expect(screen.queryByText("$777.00")).not.toBeInTheDocument();
    });
  });
});
