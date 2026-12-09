import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api } from "@/lib/api";
import Customers from "./Customers";

const payload = (overrides: Record<string, unknown> = {}) => ({
  success: true,
  data: {
    store_id: "store-1",
    currency: "NGN",
    stats: { total_customers: 1240, active_subscribers: 318 },
    customers: [
      {
        id: "c1",
        full_name: "Ada Lovelace",
        email: "ada@example.com",
        orders_count: 9,
        ltv: "₦1,204,500.00",
        rfm_segment: "champion",
        consent_email: true,
      },
      {
        id: "c2",
        full_name: "Grace Hopper",
        email: "grace@example.com",
        orders_count: 2,
        ltv: "₦40,000.00",
        rfm_segment: null,
        consent_email: false,
      },
    ],
    ...overrides,
  },
});

function renderCustomers() {
  return render(<MemoryRouter><Customers /></MemoryRouter>);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Customers screen", () => {
  it("renders the synced customers the API returns, never a timed zero", async () => {
    const get = vi.spyOn(api, "get").mockResolvedValue({ ok: true, status: 200, data: payload() } as never);
    renderCustomers();

    expect(await screen.findByText("Ada Lovelace")).toBeInTheDocument();
    expect(screen.getByText("ada@example.com")).toBeInTheDocument();
    expect(screen.getByText("₦1,204,500.00")).toBeInTheDocument();
    expect(screen.getByText("Champion")).toBeInTheDocument();
    expect(screen.getByText("1,240")).toBeInTheDocument();
    expect(screen.getByText("318")).toBeInTheDocument();
    // It reads the real endpoint, not a placeholder.
    expect(get).toHaveBeenCalledWith("/dashboard/customers");
  });

  it("shows the connect path only for a workspace with no store", async () => {
    vi.spyOn(api, "get").mockResolvedValue({
      ok: true,
      status: 200,
      data: payload({ store_id: null, currency: null, stats: { total_customers: 0, active_subscribers: 0 }, customers: [] }),
    } as never);
    renderCustomers();

    expect(await screen.findByText("No store connected yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Connect your store" })).toHaveAttribute("href", "/dashboard/integrations");
  });

  it("distinguishes an empty sync from a missing store", async () => {
    vi.spyOn(api, "get").mockResolvedValue({
      ok: true,
      status: 200,
      data: payload({ stats: { total_customers: 0, active_subscribers: 0 }, customers: [] }),
    } as never);
    renderCustomers();

    expect(await screen.findByText("No customers synced yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Check your connection" })).toHaveAttribute("href", "/dashboard/integrations");
  });

  it("surfaces a load failure with a retry that refetches", async () => {
    const get = vi.spyOn(api, "get")
      .mockRejectedValueOnce(new Error("Network down"))
      .mockResolvedValueOnce({ ok: true, status: 200, data: payload() } as never);
    renderCustomers();

    expect(await screen.findByRole("alert")).toHaveTextContent("Network down");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Ada Lovelace")).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("refreshes on demand", async () => {
    const get = vi.spyOn(api, "get").mockResolvedValue({ ok: true, status: 200, data: payload() } as never);
    renderCustomers();
    await screen.findByText("Ada Lovelace");
    fireEvent.click(screen.getByRole("button", { name: /refresh/i }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });
});
