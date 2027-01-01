import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { invoice } from "@/lib/billing.fixtures";

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
const navigateTopMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ api: apiMock, ApiError: class extends Error { status: number; body: unknown; constructor(s: number, m: string, b?: unknown) { super(m); this.status = s; this.body = b; } } }));
vi.mock("@/lib/shopify/appBridge", () => ({
  navigateTopOrAppBridge: (...args: unknown[]) => navigateTopMock(...args),
}));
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

// A billing period end must stay in the future: the "active" branch of the plan
// card only renders "Renews <date>" while the period is still running. A pinned
// date made this test fail from 21 Dec 2026 onward, on every branch and on main.
const PERIOD_END = new Date(Date.now() + 21 * 24 * 60 * 60 * 1000);
const PERIOD_END_ISO = PERIOD_END.toISOString();
const PERIOD_END_LABEL = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
}).format(PERIOD_END);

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
  navigateTopMock.mockReset();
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

  it("routes choosing a plan and cycle directly to Shopify App Billing checkout without a duplicate trial flow", async () => {
    serve({ "/billing/subscription": null });
    renderAt(<Subscription />);
    await screen.findByText("No plan yet");
    fireEvent.click(screen.getByRole("radio", { name: /Yearly/ }));
    fireEvent.click(within(screen.getByTestId("plan-card-premium")).getByRole("button", { name: /Start free trial/ }));
    await screen.findByText("checkout page");
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it("shows active workspace 7-day trial consistently instead of 'No plan yet'", async () => {
    serve({
      "/billing/subscription": {
        plan: "free",
        billing_cycle: null,
        status: "trialing",
        read_only: false,
        days_remaining: 5,
        trial_days_remaining: 5,
        trial_ends_at: "2099-01-10T00:00:00Z",
        current_period_end: null,
      },
    });
    renderAt(<Subscription />);
    expect(await screen.findByText("Free 7-day trial")).toBeInTheDocument();
    expect(screen.getByTestId("current-plan")).toHaveTextContent("5 days left");
    expect(screen.queryByText("No plan yet")).not.toBeInTheDocument();
    expect(within(screen.getByTestId("plan-card-starter")).getByRole("button", { name: /Subscribe now/ })).toBeInTheDocument();
  });

  it("quotes a plan change before charging for it", async () => {
    serve({
      "/billing/subscription": { plan: "starter", billing_cycle: "monthly", status: "active", current_period_end: PERIOD_END_ISO },
      "/billing/plan-change/quote": {
        direction: "upgrade", due: 1000, credit: 0, charge: 1000, creditForward: 0,
        currency: "USD", tax: 0, tax_label: null, tax_note: null, total_due: 1000,
        daysRemaining: 16, description: "Prorated upgrade",
      },
    });
    apiMock.post.mockResolvedValue({
      data: {
        success: true,
        data: {
          requires_confirmation: true,
          confirmation_url: "https://admin.shopify.com/store/demo/charges/999/confirm_recurring",
          plan: "premium",
          billing_cycle: "monthly",
        },
      },
    });

    renderAt(<Subscription />);
    expect(await screen.findByText(new RegExp(`Renews ${PERIOD_END_LABEL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))).toBeInTheDocument();
    expect(within(screen.getByTestId("plan-card-starter")).getByRole("button", { name: /current plan/i })).toBeDisabled();

    fireEvent.click(within(screen.getByTestId("plan-card-premium")).getByRole("button", { name: /Upgrade to Premium/ }));

    // The click must NOT change plans immediately. It opens a quote first.
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Upgrade to Premium");
    await waitFor(() => expect(dialog).toHaveTextContent("$10.00"));
    expect(dialog).toHaveTextContent(/Estimated today/i);
    expect(apiMock.post).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Continue \(\$10\.00\)/i }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith(
      "/billing/subscriptions/plan-change",
      expect.objectContaining({ plan: "premium", billing_cycle: "monthly" }),
      expect.anything(),
    ));
    expect(navigateTopMock).toHaveBeenCalledWith(
      "https://admin.shopify.com/store/demo/charges/999/confirm_recurring",
    );
  });
});

describe("Payment methods tab", () => {
  it("shows Shopify Billing management and accepted brands before any invoice", async () => {
    serve({
      "/billing/payment-methods": {
        provider: "shopify",
        managed_in_shopify: true,
        shop_domain: "demo.myshopify.com",
        manage_url: "https://admin.shopify.com/store/demo/settings/billing",
        default: null,
        last_payment_at: null,
      },
    });
    renderAt(<PaymentMethods />);
    expect(await screen.findByTestId("card-empty")).toHaveTextContent("Managed through Shopify Billing");
    expect(screen.getByRole("button", { name: /Manage billing in Shopify Admin/i })).toBeInTheDocument();
    for (const name of ["Shopify Billing", "Visa", "Mastercard", "American Express", "Apple Pay", "Google Pay", "PayPal"]) {
      expect(screen.getAllByRole("img", { name }).length).toBeGreaterThan(0);
    }
  });

  it("shows historical card details alongside Shopify Admin management link", async () => {
    serve({
      "/billing/payment-methods": {
        provider: "shopify",
        managed_in_shopify: true,
        manage_url: "https://admin.shopify.com/store/demo/settings/billing",
        default: card,
        last_payment_at: card.last_used_at,
      },
    });
    renderAt(<PaymentMethods />);
    const panel = await screen.findByTestId("payment-method");
    expect(panel).toHaveTextContent("Visa ending in 4081");
    expect(panel).toHaveTextContent("12/30");
    expect(panel).toHaveTextContent("Test Bank");
    expect(panel).toHaveTextContent("On file");

    fireEvent.click(screen.getByRole("button", { name: /Update in Shopify Admin/i }));
    expect(navigateTopMock).toHaveBeenCalledWith("https://admin.shopify.com/store/demo/settings/billing");
  });

  it("offers a retry when the request fails", async () => {
    serve({ "/billing/payment-methods": new Error("down") });
    renderAt(<PaymentMethods />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn.t load/i);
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
    expect(screen.getByTestId("card-empty")).toHaveTextContent("Managed through Shopify Billing");
  });

  it("renders workspace trial honestly without claiming Renewal: Automatic", async () => {
    serve({
      "/billing/subscription": {
        plan: "free",
        billing_cycle: null,
        status: "trialing",
        days_remaining: 6,
        trial_ends_at: "2099-01-10T00:00:00Z",
        current_period_end: null,
      },
      "/billing/payment-methods": { default: null, last_payment_at: null },
      "/billing/invoices": [],
      "/billing/billing-information": { profile: null, fallback: { name: null, email: null }, country_hint: null },
    });
    renderAt(<BillingOverview />);
    const planCard = await screen.findByTestId("plan-card");
    expect(planCard).toHaveTextContent("7-day free trial");
    expect(planCard).toHaveTextContent("Starts after Shopify approval");
    expect(planCard).not.toHaveTextContent("Automatic");
  });
});
