import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { invoice } from "@/lib/billing.fixtures";

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
const openPaystackCheckoutMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ api: apiMock, ApiError: class extends Error { status: number; body: unknown; constructor(s: number, m: string, b?: unknown) { super(m); this.status = s; this.body = b; } } }));
vi.mock("@/lib/paystackInline", () => ({ openPaystackCheckout: (...args: unknown[]) => openPaystackCheckoutMock(...args) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

import Subscription from "./Subscription";
import PaymentMethods from "./PaymentMethods";
import InvoiceHistory from "./InvoiceHistory";
import BillingOverview from "./BillingOverview";

type Routes = Record<string, unknown>;
function serve(routes: Routes) {
  apiMock.get.mockImplementation(async (url: string) => {
    // Match with or without a query string: the real client sends
    // `/billing/plan-change/quote?plan=…&billing_cycle=…` as one URL.
    const key = url in routes ? url : url.split("?")[0];
    if (key in routes) {
      const value = routes[key];
      if (value instanceof Error) throw value;
      return { data: { success: true, data: value } };
    }
    throw new Error(`unexpected GET ${url}`);
  });
}

const card = { brand: "visa", last4: "4081", exp_month: 12, exp_year: 2030, bank: "Test Bank", channel: "card", country: "NG", last_used_at: "2026-11-20T10:00:00.000Z" };

function renderAt(element: React.ReactElement, path = "/") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/" element={element} />
        <Route path="/dashboard/checkout" element={<p>checkout page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  Object.values(apiMock).forEach((fn) => fn.mockReset());
  openPaystackCheckoutMock.mockReset();
});

describe("Plan tab", () => {
  it("shows the landing page plans and switches to yearly prices", async () => {
    serve({ "/billing/subscription": { plan: "free", billing_cycle: null, status: "active", current_period_end: null } });
    renderAt(<Subscription />);
    await screen.findByText("No plan yet");
    const starter = screen.getByTestId("plan-card-starter");
    const premium = screen.getByTestId("plan-card-premium");
    expect(within(starter).getByText("$19")).toBeInTheDocument();
    expect(within(premium).getByText("$29")).toBeInTheDocument();
    expect(within(premium).getByText("Recommended")).toBeInTheDocument();
    expect(within(screen.getByTestId("plan-card-enterprise")).getByRole("link", { name: /Contact sales/ })).toHaveAttribute("href", expect.stringContaining("mailto:"));

    fireEvent.click(screen.getByRole("radio", { name: /Yearly/ }));
    expect(within(starter).getByText("$15")).toBeInTheDocument();
    expect(within(premium).getByText("$23")).toBeInTheDocument();
    expect(within(premium).getByText(/\$276\/year/)).toBeInTheDocument();
  });

  it("starts the trial of the chosen plan and cycle", async () => {
    serve({ "/billing/subscription": null });
    apiMock.post.mockResolvedValue({ data: { success: true } });
    renderAt(<Subscription />);
    await screen.findByText("No plan yet");
    fireEvent.click(screen.getByRole("radio", { name: /Yearly/ }));
    fireEvent.click(within(screen.getByTestId("plan-card-premium")).getByRole("button", { name: /Start free trial/ }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith("/billing/start-trial", { plan: "premium", billing_cycle: "annual" }, expect.anything()));
  });

  it("quotes a plan change before charging for it", async () => {
    serve({
      "/billing/subscription": { plan: "starter", billing_cycle: "monthly", status: "active", current_period_end: "2026-12-20T00:00:00Z" },
      "/billing/plan-change/quote": {
        direction: "upgrade", due: 1000, credit: 0, charge: 1000, creditForward: 0,
        currency: "USD", tax: 0, tax_label: null, tax_note: null, total_due: 1000,
        daysRemaining: 16, description: "Prorated upgrade",
      },
    });
    apiMock.post.mockResolvedValue({
      data: {
        success: true,
        data: { plan: "premium", billing_cycle: "monthly", direction: "upgrade", due_today_minor: 1000, credit_remaining_minor: 0, recurring: true },
      },
    });

    renderAt(<Subscription />);
    expect(await screen.findByText(/Renews Dec 20, 2026/)).toBeInTheDocument();
    expect(within(screen.getByTestId("plan-card-starter")).getByRole("button", { name: /current plan/i })).toBeDisabled();

    fireEvent.click(within(screen.getByTestId("plan-card-premium")).getByRole("button", { name: /Upgrade to Premium/ }));

    // The click must NOT charge. It opens a quote, because an upgrade takes the
    // prorated difference off the saved card immediately and the merchant is
    // entitled to see that number — tax included — before it happens.
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Upgrade to Premium");
    await waitFor(() => expect(dialog).toHaveTextContent("$10.00"));
    expect(dialog).toHaveTextContent(/Charged today/i);
    expect(apiMock.post).not.toHaveBeenCalled();

    // Only now does the charge go through, and through `/plan-change` — never a
    // checkout page, which the server refuses while a plan is active.
    fireEvent.click(screen.getByRole("button", { name: /Pay \$10\.00 and switch/i }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith(
      "/billing/subscriptions/plan-change",
      { plan: "premium", billing_cycle: "monthly" },
      expect.anything(),
    ));
    expect(screen.queryByText("checkout page")).not.toBeInTheDocument();
  });
});

describe("Payment methods tab", () => {
  it("shows the accepted brands and an empty state before the first payment", async () => {
    serve({ "/billing/payment-methods": { default: null, last_payment_at: null } });
    renderAt(<PaymentMethods />);
    expect(await screen.findByTestId("card-empty")).toHaveTextContent("No card on file yet");
    for (const name of ["Visa", "Mastercard", "Verve", "American Express", "Apple Pay", "Google Pay", "PayPal", "Stripe", "Paystack"]) {
      expect(screen.getByRole("img", { name })).toBeInTheDocument();
    }
  });

  it("shows the real card on file without any card number", async () => {
    serve({ "/billing/payment-methods": { default: card, last_payment_at: card.last_used_at } });
    renderAt(<PaymentMethods />);
    const panel = await screen.findByTestId("payment-method");
    expect(panel).toHaveTextContent("Visa ending in 4081");
    expect(panel).toHaveTextContent("12/30");
    expect(panel).toHaveTextContent("Test Bank");
    expect(panel).toHaveTextContent("Default");
  });

  it("offers a retry when the request fails", async () => {
    serve({ "/billing/payment-methods": new Error("down") });
    renderAt(<PaymentMethods />);
    // Typography-agnostic: the copy uses a typographic apostrophe (’).
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn.t load/i);
  });

  it("replaces the card in-app via Paystack Inline and refreshes the card on file", async () => {
    const newCard = { ...card, brand: "mastercard", last4: "9012", exp_month: 4, exp_year: 2031 };
    let currentCard = card;
    apiMock.get.mockImplementation(async (url: string) => {
      if (url === "/billing/payment-methods") return { data: { success: true, data: { default: currentCard, last_payment_at: currentCard.last_used_at } } };
      throw new Error(`unexpected GET ${url}`);
    });
    apiMock.post.mockImplementation(async (url: string) => {
      if (url === "/subscriptions/card-update-initialize") {
        return {
          data: {
            success: true,
            data: { access_code: "acc_card_1", public_key: "pk_test_card", reference: "rev_card_1", authorization_url: "https://checkout.paystack.com/rev_card_1" },
          },
        };
      }
      if (url === "/subscriptions/card-update-complete") {
        currentCard = newCard;
        return {
          data: {
            success: true,
            data: { updated: true, card: { brand: "mastercard", last4: "9012", exp_month: 4, exp_year: 2031 }, old_subscription_disabled: true, refunded: true },
          },
        };
      }
      throw new Error(`unexpected POST ${url}`);
    });
    openPaystackCheckoutMock.mockImplementation(async (args: { onLoad?: () => void; onSuccess: (ref: string) => void }) => {
      args.onLoad?.();
      args.onSuccess("rev_card_1");
    });

    renderAt(<PaymentMethods />);
    expect(await screen.findByText("Visa ending in 4081")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Replace card/i }));

    expect(await screen.findByTestId("card-update-success")).toHaveTextContent(/Mastercard ending in 9012/);
    expect(screen.getByTestId("card-update-success")).toHaveTextContent(/\$2 verification charge has been refunded/i);
    expect(await screen.findByText("Mastercard ending in 9012")).toBeInTheDocument();
    expect(apiMock.post).toHaveBeenCalledWith("/subscriptions/card-update-initialize", {}, expect.anything());
    expect(apiMock.post).toHaveBeenCalledWith("/subscriptions/card-update-complete", { reference: "rev_card_1" }, expect.anything());
  });

  it("handles Paystack popup cancel cleanly when replacing a card", async () => {
    serve({ "/billing/payment-methods": { default: card, last_payment_at: card.last_used_at } });
    apiMock.post.mockResolvedValue({
      data: {
        success: true,
        data: { access_code: "acc_card_cancel", public_key: "pk_test_card", reference: "rev_card_cancel", authorization_url: "https://checkout.paystack.com/rev_card_cancel" },
      },
    });
    openPaystackCheckoutMock.mockImplementation(async (args: { onCancel: () => void }) => {
      args.onCancel();
    });

    renderAt(<PaymentMethods />);
    await screen.findByText("Visa ending in 4081");
    fireEvent.click(screen.getByRole("button", { name: /Replace card/i }));

    expect(await screen.findByRole("status")).toHaveTextContent(/Card replacement cancelled/i);
    expect(screen.getByText("Visa ending in 4081")).toBeInTheDocument();
  });
});

describe("Invoices tab", () => {
  it("shows an empty state instead of sample invoices", async () => {
    serve({ "/billing/invoices": [] });
    renderAt(<InvoiceHistory />);
    expect(await screen.findByTestId("invoices-empty")).toHaveTextContent("No invoices yet");
    expect(screen.queryByText(/INV-2026/)).not.toBeInTheDocument();
  });

  it("opens the full invoice when a row is clicked", async () => {
    serve({ "/billing/invoices": [invoice, { ...invoice, id: "11111111-2222-4333-8444-555555555555", number: "RVL-202610-11111111", status: "refunded" }] });
    renderAt(<InvoiceHistory />);
    expect(await screen.findAllByTestId("invoice-row")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: /Open invoice RVL-202611-3F2A9C1E/ }));
    const dialog = await screen.findByTestId("invoice-detail");
    expect(dialog).toHaveTextContent("RVL-202611-3F2A9C1E");
    expect(dialog).toHaveTextContent("Northwind Goods");
    expect(dialog).toHaveTextContent("owner@example.test");
    expect(dialog).toHaveTextContent("Revluma Premium plan, billed yearly");
    expect(dialog).toHaveTextContent("Mastercard •••• 5559");
    expect(dialog).toHaveTextContent("RVL-abc");
    expect(within(dialog).getAllByText("$756.00").length).toBeGreaterThan(1);
    expect(within(dialog).getByRole("button", { name: /Download PDF/ })).toBeInTheDocument();
  });

  it("filters by status", async () => {
    serve({ "/billing/invoices": [invoice, { ...invoice, id: "11111111-2222-4333-8444-555555555555", number: "RVL-202610-11111111", status: "refunded" }] });
    renderAt(<InvoiceHistory />);
    await screen.findAllByTestId("invoice-row");
    fireEvent.click(screen.getByRole("radio", { name: "Refunded" }));
    expect(screen.getAllByTestId("invoice-row")).toHaveLength(1);
    expect(screen.getByText("RVL-202610-11111111")).toBeInTheDocument();
  });

  it("opens an invoice from a shared ?invoice= link", async () => {
    serve({ "/billing/invoices": [invoice] });
    renderAt(<InvoiceHistory />, `/?invoice=${invoice.id}`);
    expect(await screen.findByTestId("invoice-detail")).toHaveTextContent("RVL-202611-3F2A9C1E");
  });
});

describe("Billing overview", () => {
  it("summarises the real plan, card and latest invoice", async () => {
    serve({
      "/billing/subscription": { plan: "premium", billing_cycle: "annual", status: "active", current_period_end: "2027-11-20T10:00:00Z" },
      "/billing/payment-methods": { default: card, last_payment_at: card.last_used_at },
      "/billing/invoices": [invoice],
      "/billing/billing-information": { profile: null, fallback: { name: "Acme", email: "ap@acme.test" }, country_hint: "NG" },
    });
    renderAt(<BillingOverview />);

    // The plan card answers what you're on, what it costs and when it renews,
    // in one region — the shape borrowed from ChatGPT's billing panel.
    const planCard = await screen.findByTestId("plan-card");
    expect(planCard).toHaveTextContent("Premium plan");
    expect(planCard).toHaveTextContent("$23");
    expect(planCard).toHaveTextContent("Renews");
    expect(planCard).toHaveTextContent("Automatic");

    expect(screen.getByTestId("payment-method")).toHaveTextContent("Visa ending in 4081");
    expect(screen.getByTestId("invoices-section")).toHaveTextContent("RVL-202611-3F2A9C1E");

    fireEvent.click(screen.getByRole("button", { name: /Open invoice RVL-202611-3F2A9C1E/ }));
    expect(await screen.findByTestId("invoice-detail")).toBeInTheDocument();
  });

  it("never invents a plan or usage when there is no data", async () => {
    serve({
      "/billing/subscription": null,
      "/billing/payment-methods": { default: null, last_payment_at: null },
      "/billing/invoices": [],
      "/billing/billing-information": { profile: null, fallback: { name: null, email: null }, country_hint: null },
    });
    renderAt(<BillingOverview />);
    const planCard = await screen.findByTestId("plan-card");
    expect(planCard).toHaveTextContent("No plan yet");
    // Nothing invented: no phantom plan, plan price, or usage numbers.
    expect(screen.queryByText(/Free Plan|Tracked Visitors|API Requests/)).not.toBeInTheDocument();
    expect(screen.getByTestId("invoices-empty")).toHaveTextContent("No invoices yet");
    expect(screen.getByTestId("card-empty")).toHaveTextContent("No card on file yet");
  });
});
