const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const openPaystackCheckoutMock = vi.hoisted(() => vi.fn());
const checkSessionMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock("@/lib/paystackInline", () => ({
  openPaystackCheckout: (...args: unknown[]) => openPaystackCheckoutMock(...args),
}));

vi.mock("@/lib/api", () => ({
  api: apiMock,
  getApiBaseUrl: () => "https://api.example.test/api/v1",
  ApiError: class extends Error {
    status: number;
    body: unknown;
    constructor(status: number, message: string, body?: unknown) {
      super(message);
      this.status = status;
      this.body = body;
    }
  },
}));

vi.mock("@/store/authStore", () => ({
  useAuthStore: (selector: (s: { user: { email: string } | null; checkSession: () => Promise<void> }) => unknown) =>
    selector({ user: { email: "owner@example.test" }, checkSession: checkSessionMock }),
}));

import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Checkout, resolveCheckoutSelection } from "./Checkout";

const post = apiMock.post;
const get = apiMock.get;

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Checkout />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  post.mockReset();
  get.mockReset();
  openPaystackCheckoutMock.mockReset();
  checkSessionMock.mockClear();
});

describe("Checkout", () => {
  it("resolves plan and cycle with USD prices", () => {
    expect(resolveCheckoutSelection("premium", "yearly")).toMatchObject({
      plan: "premium",
      cycle: "annual",
      perMonth: 23,
      total: 276,
    });
    expect(resolveCheckoutSelection("starter", "monthly")).toMatchObject({
      plan: "starter",
      cycle: "monthly",
      total: 19,
    });
    expect(resolveCheckoutSelection("growth", null)).toMatchObject({ plan: "starter" });
    expect(resolveCheckoutSelection("scale", "annual")).toMatchObject({ plan: "premium", total: 276 });
    expect(resolveCheckoutSelection("enterprise", "weekly")).toMatchObject({
      plan: "starter",
      cycle: "monthly",
    });
  });

  it("never asks for card details and shows USD total and accepted methods", () => {
    const { container } = renderAt("/dashboard/checkout?plan=premium&interval=yearly");
    expect(container.querySelectorAll("input")).toHaveLength(0);
    expect(screen.queryByText(/card number|cvv/i)).not.toBeInTheDocument();
    expect(screen.getByTestId("checkout-plan")).toHaveTextContent("Revluma Premium");
    expect(screen.getByTestId("checkout-total")).toHaveTextContent("$276");
    expect(screen.getByText("US dollars (USD)")).toBeInTheDocument();
    expect(screen.getByText(/Apple Pay, Google Pay, bank, USSD, bank transfer and mobile money/i)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/₦|NGN/);
  });

  it("opens Paystack Inline in-app when access_code + public_key are returned and verifies payment", async () => {
    post.mockResolvedValue({
      data: {
        success: true,
        data: {
          access_code: "acc_inline_1",
          public_key: "pk_test_inline",
          reference: "rev_inline_1",
          authorization_url: "https://checkout.paystack.com/rev_inline_1",
          plan: "starter",
          billing_cycle: "monthly",
        },
      },
    } as never);

    openPaystackCheckoutMock.mockImplementation(async (args: { onLoad?: () => void; onSuccess: (ref: string) => void }) => {
      args.onLoad?.();
      args.onSuccess("rev_inline_1");
    });

    get.mockResolvedValue({
      status: 200,
      data: {
        success: true,
        data: { plan: "starter", billing_cycle: "monthly", status: "active", recurring: true },
      },
    } as never);

    renderAt("/dashboard/checkout?plan=starter&interval=monthly");
    fireEvent.click(screen.getByRole("button", { name: /Pay \$19 now/ }));

    await waitFor(() => expect(screen.getByTestId("checkout-success")).toBeInTheDocument());
    expect(checkSessionMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("checkout-success")).toHaveTextContent("Revluma Starter is active");
    expect(screen.getByTestId("checkout-success")).toHaveTextContent("Automatic renewal is active");
    expect(openPaystackCheckoutMock).toHaveBeenCalledWith(
      expect.objectContaining({
        accessCode: "acc_inline_1",
        publicKey: "pk_test_inline",
        reference: "rev_inline_1",
      }),
    );
    expect(post).toHaveBeenCalledWith(
      "/subscriptions/initialize",
      { plan: "starter", billing_cycle: "monthly", currency: "USD" },
      { skipAuthRedirect: true },
    );
    expect(get).toHaveBeenCalledWith(
      "/subscriptions/verify/rev_inline_1",
      undefined,
      { skipAuthRedirect: true },
    );
  });

  it("handles bank transfer pending confirmation and verifies cleanly when confirmed", async () => {
    post.mockResolvedValue({
      data: {
        success: true,
        data: {
          access_code: "acc_bt_1",
          public_key: "pk_test_inline",
          reference: "rev_bt_1",
          authorization_url: "https://checkout.paystack.com/rev_bt_1",
        },
      },
    } as never);

    openPaystackCheckoutMock.mockImplementation(
      async (args: { onBankTransferConfirmationPending?: (ref: string) => void }) => {
        args.onBankTransferConfirmationPending?.("rev_bt_1");
      },
    );

    get.mockResolvedValueOnce({
      status: 200,
      data: {
        success: true,
        data: { plan: "starter", billing_cycle: "monthly", status: "active", recurring: false },
      },
    } as never);

    renderAt("/dashboard/checkout?plan=starter&interval=monthly");
    fireEvent.click(screen.getByRole("button", { name: /Pay \$19 now/ }));

    expect(await screen.findByTestId("checkout-transfer-pending")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Check payment status/ }));

    await waitFor(() => expect(screen.getByTestId("checkout-success")).toBeInTheDocument());
    expect(screen.getByTestId("checkout-success")).toHaveTextContent("One-off payment methods do not auto-renew");
  });

  it("returns calmly to idle when cancelled and reuses access_code on retry", async () => {
    post.mockResolvedValue({
      data: {
        success: true,
        data: {
          access_code: "acc_cancel",
          public_key: "pk_test_inline",
          reference: "rev_cancel",
          authorization_url: "https://checkout.paystack.com/rev_cancel",
        },
      },
    } as never);

    openPaystackCheckoutMock
      .mockImplementationOnce(async (args: { onCancel: () => void }) => {
        args.onCancel();
      })
      .mockImplementationOnce(async (args: { onSuccess: (ref: string) => void }) => {
        args.onSuccess("rev_cancel");
      });

    get.mockResolvedValue({
      status: 200,
      data: {
        success: true,
        data: { plan: "starter", billing_cycle: "monthly", status: "active", recurring: true },
      },
    } as never);

    renderAt("/dashboard/checkout?plan=starter&interval=monthly");
    fireEvent.click(screen.getByRole("button", { name: /Pay \$19 now/ }));

    expect(await screen.findByRole("status")).toHaveTextContent(/cancelled/i);
    const retryBtn = screen.getByRole("button", { name: /Pay \$19 now/ });
    expect(retryBtn).toBeEnabled();

    fireEvent.click(retryBtn);
    await waitFor(() => expect(screen.getByTestId("checkout-success")).toBeInTheDocument());
    expect(post).toHaveBeenCalledTimes(1);
    expect(openPaystackCheckoutMock).toHaveBeenCalledTimes(2);
  });

  it("falls back to hosted authorization_url when access_code or public_key is omitted", async () => {
    const assign = vi.fn();
    const original = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...original, set href(url: string) { assign(url); } },
    });

    post.mockResolvedValue({
      data: {
        success: true,
        data: { authorization_url: "https://checkout.paystack.com/abc" },
      },
    } as never);

    renderAt("/dashboard/checkout?plan=starter&interval=monthly");
    fireEvent.click(screen.getByRole("button", { name: /Pay \$19 now/ }));

    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://checkout.paystack.com/abc"));
    expect(openPaystackCheckoutMock).not.toHaveBeenCalled();
    Object.defineProperty(window, "location", { configurable: true, value: original });
  });

  it("falls back to hosted authorization_url if InlineJS errors before loading", async () => {
    const assign = vi.fn();
    const original = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...original, set href(url: string) { assign(url); } },
    });

    post.mockResolvedValue({
      data: {
        success: true,
        data: {
          access_code: "acc_fb",
          public_key: "pk_test_inline",
          reference: "rev_fb",
          authorization_url: "https://checkout.paystack.com/fallback",
        },
      },
    } as never);

    openPaystackCheckoutMock.mockImplementation(async (args: { onError: (info: { loaded: boolean; message: string }) => void }) => {
      args.onError({ loaded: false, message: "Blocked" });
    });

    renderAt("/dashboard/checkout?plan=starter&interval=monthly");
    fireEvent.click(screen.getByRole("button", { name: /Pay \$19 now/ }));

    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://checkout.paystack.com/fallback"));
    Object.defineProperty(window, "location", { configurable: true, value: original });
  });

  it("shows the server error and lets the merchant retry", async () => {
    post.mockRejectedValue(new Error("Owner access required."));
    renderAt("/dashboard/checkout");
    fireEvent.click(screen.getByRole("button", { name: /Pay \$19 now/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Owner access required.");
    expect(screen.getByRole("button", { name: /Pay \$19 now/ })).toBeEnabled();
  });
});
