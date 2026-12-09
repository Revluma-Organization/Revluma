import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { Checkout, resolveCheckoutSelection } from "./Checkout";

const apiMock = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }));
const checkSessionMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const navigateTopMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api", () => ({
  api: apiMock,
  ApiError: class extends Error {
    status: number;
    body: unknown;
    constructor(s: number, m: string, b?: unknown) {
      super(m);
      this.status = s;
      this.body = b;
    }
  },
}));
vi.mock("@/lib/shopify/appBridge", () => ({
  navigateTopOrAppBridge: (...args: unknown[]) => navigateTopMock(...args),
}));
vi.mock("@/store/authStore", () => ({
  useAuthStore: (selector: (s: unknown) => unknown) =>
    selector({
      user: { email: "merchant@example.com", name: "Merchant" },
      checkSession: checkSessionMock,
    }),
}));

import { ApiError } from "@/lib/api";

function renderCheckout(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/dashboard/checkout" element={<Checkout />} />
        <Route path="/dashboard/overview" element={<p>overview</p>} />
        <Route path="/dashboard/settings/billing" element={<p>billing</p>} />
        <Route path="/dashboard/integrations" element={<p>integrations</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  apiMock.post.mockReset();
  apiMock.get.mockReset();
  checkSessionMock.mockClear();
  navigateTopMock.mockReset();
});

describe("resolveCheckoutSelection", () => {
  it("resolves plan names and annual totals in USD", () => {
    expect(resolveCheckoutSelection("starter", "monthly")).toEqual({
      plan: "starter",
      cycle: "monthly",
      name: "Starter",
      perMonth: 19,
      total: 19,
    });
    expect(resolveCheckoutSelection("premium", "annual")).toEqual({
      plan: "premium",
      cycle: "annual",
      name: "Premium",
      perMonth: 23,
      total: 276,
    });
    expect(resolveCheckoutSelection("growth", "yearly").plan).toBe("starter");
    expect(resolveCheckoutSelection("scale", "monthly").plan).toBe("premium");
  });
});

describe("Checkout page (Shopify App Billing)", () => {
  it("displays order summary without local card inputs and redirects to Shopify confirmation URL", async () => {
    apiMock.post.mockResolvedValue({
      data: {
        success: true,
        data: {
          mode: "graphql",
          confirmation_url: "https://admin.shopify.com/store/demo/charges/123/confirm_recurring",
          authorization_url: "https://admin.shopify.com/store/demo/charges/123/confirm_recurring",
          reference: "shp_ref_1",
          plan: "premium",
          billing_cycle: "annual",
        },
      },
    });

    const { container } = renderCheckout("/dashboard/checkout?plan=premium&interval=annual");

    expect(screen.getByTestId("checkout-plan")).toHaveTextContent("Revluma Premium");
    expect(screen.getByTestId("checkout-total")).toHaveTextContent("$276");
    expect(container.querySelectorAll("input")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: /Approve \$276 in Shopify/i }));

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith(
        "/subscriptions/initialize",
        expect.objectContaining({
          plan: "premium",
          billing_cycle: "annual",
          currency: "USD",
        }),
        { skipAuthRedirect: true },
      ),
    );
    expect(navigateTopMock).toHaveBeenCalledWith(
      "https://admin.shopify.com/store/demo/charges/123/confirm_recurring",
    );
  });

  it("reconciles ?charge_id= returns from Shopify Admin automatically", async () => {
    apiMock.post.mockResolvedValue({
      data: {
        success: true,
        data: {
          synced: true,
          active: true,
          plan: "starter",
          billing_cycle: "monthly",
          status: "active",
        },
      },
    });

    renderCheckout("/dashboard/checkout?plan=starter&charge_id=987654321");

    expect(await screen.findByTestId("checkout-success")).toHaveTextContent(
      "Revluma Starter is active",
    );
    expect(apiMock.post).toHaveBeenCalledWith(
      "/billing/subscriptions/sync",
      { charge_id: "987654321" },
      expect.anything(),
    );
    expect(checkSessionMock).toHaveBeenCalled();
  });

  it("prompts to connect a Shopify store on SHOPIFY_STORE_REQUIRED", async () => {
    apiMock.post.mockRejectedValue(
      new ApiError(409, "Connect a Shopify store before subscribing.", {
        code: "SHOPIFY_STORE_REQUIRED",
      }),
    );

    renderCheckout("/dashboard/checkout?plan=starter&interval=monthly");

    fireEvent.click(screen.getByRole("button", { name: /Approve \$19 in Shopify/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Connect a Shopify store before subscribing.",
    );
    expect(screen.getByRole("link", { name: /Connect Shopify store/i })).toHaveAttribute(
      "href",
      "/dashboard/integrations",
    );
  });

  it("shows remaining workspace trial days and $0.00 due today during a 7-day trial", async () => {
    apiMock.get.mockResolvedValue({
      data: {
        success: true,
        data: {
          plan: "free",
          billing_cycle: null,
          status: "trialing",
          days_remaining: 5,
          trial_days_remaining: 5,
          trial_ends_at: "2026-12-08T00:00:00Z",
          shopify_billing_active: false,
        },
      },
    });
    renderCheckout("/dashboard/checkout?plan=starter&interval=monthly");

    expect(await screen.findByTestId("checkout-trial-days")).toHaveTextContent("5 days left");
    expect(screen.getByText(/\$0\.00 \(billed \$19 after trial\)/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Start free trial & approve in Shopify/i })).toBeInTheDocument();
  });

  it("shows the server error when initialization fails", async () => {
    apiMock.post.mockRejectedValue(new Error("Shopify Billing API unavailable"));
    renderCheckout("/dashboard/checkout?plan=starter&interval=monthly");

    fireEvent.click(screen.getByRole("button", { name: /Approve \$19 in Shopify/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Shopify Billing API unavailable",
    );
  });
});
