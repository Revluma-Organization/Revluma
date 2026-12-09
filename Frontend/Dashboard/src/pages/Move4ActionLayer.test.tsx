import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api } from "@/lib/api";
import { VerifiedValueLedgerCard } from "@/components/command-center/VerifiedValueLedgerCard";
import { ActionStudioCard } from "@/components/command-center/ActionStudioCard";
import CartRecovery from "./CartRecovery";
import type { Finding, VerifiedValueLedger } from "@/components/command-center/types";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function makeFinding(overrides: Partial<Finding>): Finding {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    store_id: "22222222-2222-2222-2222-222222222222",
    type: "traffic_to_unavailable_products",
    category: "Traffic",
    severity: "high",
    title: "Unavailable product pages receiving traffic",
    description: "Visitors hit dead routes.",
    impact: { estimated: false, text: "Traffic loss" },
    observation: null,
    confidence: { level: "high", reason: "ShopifyQL landing snapshots" },
    priority: {
      score: 88,
      rank: 1,
      method_version: "v1",
      tie: null,
      rationale: ["Direct conversion leak"],
    },
    recommendation: {
      available: true,
      step: "Apply deterministic fix.",
      expected_result: "Stops traffic bleed cleanly.",
      prerequisites: [],
    },
    coverage: {
      run_id: "run-1",
      completed_at: "2026-12-03T10:00:00.000Z",
      freshness: "fresh",
    },
    lifecycle: { status: "open", current_validity: "valid" },
    limitations: [],
    unknowns: [],
    detected_at: "2026-12-03T09:00:00.000Z",
    last_verified_at: "2026-12-03T10:00:00.000Z",
    investigation: { route: "/dashboard/rev-intell" },
    ...overrides,
  };
}

const SAMPLE_LEDGER: VerifiedValueLedger = {
  summary: {
    total_actions: 2,
    executed_count: 2,
    rolled_back_count: 0,
    awaiting_confirmation_count: 0,
    cleared_findings_count: 1,
    resolved_findings_count: 0,
    verified_cleared_after_action_count: 1,
    token_matched_recovered_orders_count: 1,
    token_matched_recovered_revenue: 148.5,
    currency: "USD",
    post_fix_redirect_telemetry: {
      before_broken_sessions: 120,
      after_broken_sessions: 4,
      after_target_sessions: 95,
    },
    attribution_method: "strict_state_and_checkout_token",
  },
  timeline: [
    {
      id: "tl-1",
      kind: "action_executed",
      action_id: "act-redirect-1",
      action_type: "url_redirect_create",
      title: "Smart 404 Redirect — /products/old-boot",
      status: "executed",
      occurred_at: "2026-12-03T09:00:00.000Z",
      rollback_available: true,
      confirmation_hash: "hash-redirect-1",
      before_after: {
        before_label: "Before: /products/old-boot -> 404 / Not Found",
        after_label: "After: /products/old-boot -> /products/classic-leather-boot",
        measurement_note: "ShopifyQL landing snapshots",
      },
      measured_reality: [
        { label: "Pre-fix dead visits", value: "120 sessions", tone: "neutral" },
        { label: "Post-fix dead visits", value: "4 sessions", tone: "attention" },
      ],
    },
  ],
  executed: 2,
  rolled_back: 0,
  cleared_findings: 1,
};

describe("Move 4 Closed-Loop Action Layer Frontend", () => {
  it("renders VerifiedValueLedgerCard metrics, timeline chips, empty state, and 1-click rollback", async () => {
    const { rerender } = render(<VerifiedValueLedgerCard ledger={null} />);
    expect(screen.queryByText(/Verified Value Ledger/i)).toBeNull();

    rerender(
      <VerifiedValueLedgerCard
        ledger={{
          ...SAMPLE_LEDGER,
          summary: {
            ...SAMPLE_LEDGER.summary,
            total_actions: 0,
            executed_count: 0,
            cleared_findings_count: 0,
            token_matched_recovered_orders_count: 0,
            token_matched_recovered_revenue: null,
          },
          timeline: [],
        }}
      />,
    );
    expect(screen.getByText(/0 executed fixes recorded yet/i)).toBeTruthy();

    const onMutated = vi.fn();
    const postSpy = vi.spyOn(api, "post").mockResolvedValueOnce({
      data: { success: true, action: { id: "act-redirect-1", status: "rolled_back" } },
    });

    rerender(<VerifiedValueLedgerCard ledger={SAMPLE_LEDGER} onMutated={onMutated} />);
    expect(screen.getByText("Verified Value Ledger")).toBeTruthy();
    expect(screen.getByText("$148.50")).toBeTruthy();
    expect(screen.getByText(/Pre-fix dead visits:/i)).toBeTruthy();
    expect(screen.getByText("120 sessions")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Undo \/ Rollback/i }));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("/commerce/actions/act-redirect-1/rollback", {
        confirmation_hash: "hash-redirect-1",
      });
    });
    expect(onMutated).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/rolled back cleanly/i)).toBeTruthy();
  });

  it("renders Smart Redirect Engine target candidates and allows selecting + previewing", async () => {
    vi.spyOn(api, "get").mockResolvedValueOnce({
      data: {
        success: true,
        actions_enabled: true,
        store_id: "22222222-2222-2222-2222-222222222222",
        suggestions: [
          {
            finding_id: "11111111-1111-1111-1111-111111111111",
            finding_type: "traffic_to_unavailable_products",
            action_type: "url_redirect_create",
            label: "Redirect /products/old-boot -> /products/classic-leather-boot",
            scope_required: "write_online_store_navigation",
            has_write_scope: true,
            match_reason: "Closest active in-stock product matching URL keywords.",
            target_candidates: [
              { path: "/products/classic-leather-boot", label: "Classic Leather Boot", kind: "in_stock_product" },
              { path: "/collections/leather-boots", label: "Leather Boots", kind: "collection" },
            ],
            preview_payload: {
              action_type: "url_redirect_create",
              store_id: "22222222-2222-2222-2222-222222222222",
              path: "/products/old-boot",
              target: "/products/classic-leather-boot",
            },
          },
        ],
      },
    });

    const postSpy = vi.spyOn(api, "post").mockResolvedValueOnce({
      data: {
        success: true,
        action: {
          id: "act-1",
          status: "awaiting_confirmation",
          confirmation_hash: "h-1",
          preview: {
            title: "Create redirect",
            before: { path: "/products/old-boot", target: null },
            after: { path: "/products/old-boot", target: "/collections/leather-boots" },
          },
        },
      },
    });

    render(<ActionStudioCard finding={makeFinding({ type: "traffic_to_unavailable_products" })} />);
    fireEvent.click(screen.getByRole("button", { name: /Preview 1-Click Fix/i }));

    await waitFor(() => {
      expect(screen.getByText(/Smart Redirect Engine Matches/i)).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /Leather Boots/i }));
    fireEvent.click(screen.getByRole("button", { name: /Run Dry-Run Preview/i }));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        "/commerce/actions/preview",
        expect.objectContaining({
          action_type: "url_redirect_create",
          path: "/products/old-boot",
          target: "/collections/leather-boots",
        }),
      );
    });
  });

  it("supports checkout recovery, stockout visibility, and scope-gated store policy preview", async () => {
    vi.spyOn(api, "get")
      .mockResolvedValueOnce({
        data: {
          success: true,
          actions_enabled: true,
          store_id: "22222222-2222-2222-2222-222222222222",
          suggestions: [
            {
              action_type: "checkout_recovery_trigger",
              label: "Launch checkout recovery",
              scope_required: "read_checkouts",
              has_write_scope: true,
              preview_payload: {
                action_type: "checkout_recovery_trigger",
                store_id: "22222222-2222-2222-2222-222222222222",
                delivery_mode: "revluma_sequence",
                cart_ids: ["44444444-4444-4444-8444-444444444444"],
                discount_pct: 5,
              },
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        data: {
          success: true,
          actions_enabled: true,
          store_id: "22222222-2222-2222-2222-222222222222",
          suggestions: [
            {
              action_type: "shop_policy_publish",
              label: "Publish Refund Policy",
              scope_required: "write_legal_policies",
              has_write_scope: false,
              preview_payload: {
                action_type: "shop_policy_publish",
                store_id: "22222222-2222-2222-2222-222222222222",
                policy_type: "REFUND_POLICY",
                body: "30-day return window.",
              },
            },
          ],
        },
      });

    render(<ActionStudioCard finding={makeFinding({ type: "abandoned_checkout_recovery_gap" })} />);
    fireEvent.click(screen.getByRole("button", { name: /Preview 1-Click Fix/i }));

    await waitFor(() => {
      expect(screen.getByLabelText("Recovery delivery mode")).toBeTruthy();
    });
    expect((screen.getByLabelText("Abandoned cart IDs") as HTMLInputElement).value).toContain(
      "44444444-4444-4444-8444-444444444444",
    );

    cleanup();

    render(<ActionStudioCard finding={makeFinding({ type: "store_policies_missing" })} />);
    fireEvent.click(screen.getByRole("button", { name: /Preview 1-Click Fix/i }));

    await waitFor(() => {
      expect(screen.getByText(/write_legal_policies/i)).toBeTruthy();
    });
    expect((screen.getByLabelText("Policy body text") as HTMLTextAreaElement).value).toBe("30-day return window.");
  });

  it("renders 1-Click Automated Checkout Recovery batch orchestrator on CartRecovery page", async () => {
    vi.spyOn(api, "get").mockResolvedValue({
      data: {
        success: true,
        data: {
          store_id: "22222222-2222-2222-2222-222222222222",
          stats: { total_abandoned: 1, total_recovered: 0, recovery_rate: 0 },
          carts: [
            {
              id: "44444444-4444-4444-8444-444444444444",
              store_id: "22222222-2222-2222-2222-222222222222",
              customer_name: "Alice Buyer",
              recovery_url: "https://demo.myshopify.com/checkouts/chk-1/recover",
              cart_value: 112.0,
              currency: "USD",
              status: "abandoned",
              abandoned_at: "2026-12-03T08:00:00.000Z",
            },
          ],
        },
      },
    });

    const postSpy = vi
      .spyOn(api, "post")
      .mockResolvedValueOnce({
        data: {
          success: true,
          action: {
            id: "act-batch-1",
            status: "awaiting_confirmation",
            confirmation_hash: "h-batch-1",
            preview: {
              title: "Recover 1 open abandoned checkout",
              before: { pending_carts_count: 1 },
              after: { delivery_mode: "revluma_sequence" },
            },
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          success: true,
          action: {
            id: "act-batch-1",
            status: "executed",
            confirmation_hash: "h-batch-1",
          },
        },
      });

    render(
      <MemoryRouter>
        <CartRecovery />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("1-Click Automated Checkout Recovery")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /Preview 1-Click Recovery/i }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Approve & Launch Recovery/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /Approve & Launch Recovery/i }));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith("/commerce/actions/act-batch-1/confirm", {
        confirmation_hash: "h-batch-1",
      });
    });
  });
});
