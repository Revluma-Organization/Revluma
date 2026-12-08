import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { api, ApiError } from "@/lib/api";
import { CONNECTION_CHECK_TIMEOUT_MS, StoreConnectionCheck } from "./StoreConnectionCheck";
import { resourceLanguage } from "@/lib/workspaceCommunication";

const response = (overrides: Record<string, unknown> = {}) => ({
  ok: true, status: 200, correlationId: "c",
  data: { success: true, data: {
    contract_version: "rev-connection-check-v1", store_id: "store-1", overall: "ok",
    checked_at: "2026-12-04T08:00:00Z", duration_ms: 1400,
    checks: [
      { id: "connection", status: "ok", title: "Shopify connection", message: "Shopify answered in 0.6 s for Casa Carlini." },
      { id: "permissions", status: "ok", title: "Permissions", message: "26 read-only permissions verified with Shopify." },
      { id: "data_sync", status: "ok", title: "Data synchronization", message: "Your data is available." },
      { id: "webhooks", status: "ok", title: "Live updates", message: "12 live update subscriptions are active." },
    ],
    ...overrides,
  } },
});

afterEach(() => vi.restoreAllMocks());

describe("StoreConnectionCheck", () => {
  it("checks the store with a bounded timeout and shows every result", async () => {
    const get = vi.spyOn(api, "get").mockResolvedValue(response() as never);
    render(<StoreConnectionCheck storeId="store-1" />);
    expect(screen.getByText("Checking with Shopify…")).toBeInTheDocument();
    expect(await screen.findByText(/Everything is working/)).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith("/stores/store-1/connection-check", undefined, { timeoutMs: CONNECTION_CHECK_TIMEOUT_MS });
    expect(CONNECTION_CHECK_TIMEOUT_MS).toBeLessThanOrEqual(30_000);
    for (const word of ["Shopify connection", "Permissions", "Data synchronization", "Live updates"]) {
      expect(screen.getAllByText(new RegExp(word)).length).toBeGreaterThan(0);
    }
  });

  it("reports an error with the next step instead of spinning", async () => {
    vi.spyOn(api, "get").mockResolvedValue(response({ overall: "error", checks: [
      { id: "connection", status: "error", title: "Shopify connection", code: "SHOPIFY_AUTHORIZATION_INVALID", action: "reconnect", message: "Shopify did not accept Revluma’s access." },
    ] }) as never);
    const onReconnect = vi.fn();
    const onAuthorizationInvalidated = vi.fn();
    render(<StoreConnectionCheck storeId="store-1" onReconnect={onReconnect} onAuthorizationInvalidated={onAuthorizationInvalidated} />);
    expect(await screen.findByText(/Needs attention/)).toBeInTheDocument();
    expect(onAuthorizationInvalidated).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Reconnect Shopify" }));
    expect(onReconnect).toHaveBeenCalled();
  });

  it("a request that fails or times out ends in an explicit message and can be retried", async () => {
    const get = vi.spyOn(api, "get").mockRejectedValueOnce(new ApiError(0, "timeout")).mockResolvedValueOnce(response() as never);
    render(<StoreConnectionCheck storeId="store-1" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("within 25 seconds");
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/Everything is working/)).toBeInTheDocument();
  });
});

describe("resourceLanguage", () => {
  it("never shows an unexplained 'Not yet verified' for recorded backend states and codes", () => {
    for (const state of ["ok", "running", "failed", "degraded", "blocked_by_auth_or_unsupported", "not_started",
      "never_synchronized", "stalled", "waiting_retrying", "scheduled", "partially_completed", "completed", "cancelled",
      "verified_zero", "synchronizing", "refreshing", "succeeded", "stale", "partial"]) {
      expect(resourceLanguage(state).label, state).not.toBe("Not yet verified");
    }
    expect(resourceLanguage("failed", "SYNC_INTERRUPTED").label).toBe("Retrying automatically");
    expect(resourceLanguage("failed", "RESOURCE_RESPONSE_TOO_LARGE").label).toBe("Too large to retrieve");
    expect(resourceLanguage("blocked_by_auth_or_unsupported", "SHOPIFY_CUSTOMERS_ACCESS_DENIED").label).toBe("Permission not granted");
    expect(resourceLanguage("ok", "SYNC_INTERRUPTED").label).toBe("Connected");
    expect(resourceLanguage("running", "SYNC_INTERRUPTED").label, "a new attempt outranks the previous error").toBe("Synchronizing");
    expect(resourceLanguage("unknown").label).toBe("Not yet verified");
  });
});
