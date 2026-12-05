import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { api, ApiError } from "@/lib/api";
import { StorePixelCard } from "./StorePixelCard";
import { FindingFeedback } from "../command-center/FindingFeedback";

const pixel = (overrides: Record<string, unknown> = {}) => ({
  ok: true, status: 200,
  data: { success: true, data: { state: "not_installed", missing_scopes: [], can_connect: true, enabled_at: null, last_event_at: null, last_error: null, ...overrides } },
});

afterEach(() => vi.restoreAllMocks());

describe("StorePixelCard", () => {
  it("adds the pixel for the store and shows the waiting state", async () => {
    vi.spyOn(api, "get").mockResolvedValue(pixel() as never);
    const post = vi.spyOn(api, "post").mockResolvedValue(pixel({ state: "awaiting_events" }) as never);
    render(<StorePixelCard storeId="store-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on storefront insight" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/funnel/pixel/connect", { store_id: "store-1" }));
    expect(await screen.findByText(/waiting for the first visit/i)).toBeInTheDocument();
    expect(screen.getByText(/changes nothing in your store/)).toBeInTheDocument();
  });

  it("asks for a reconnect when pixel access is missing", async () => {
    vi.spyOn(api, "get").mockResolvedValue(pixel({ state: "missing_scope", can_connect: false, missing_scopes: ["write_pixels"] }) as never);
    const onReconnect = vi.fn();
    render(<StorePixelCard storeId="store-1" onReconnect={onReconnect} />);
    fireEvent.click(await screen.findByRole("button", { name: "Reconnect Shopify to approve pixel access" }));
    expect(onReconnect).toHaveBeenCalled();
  });

  // The bug this state exists to prevent: the store sat on an app version that
  // never declared `write_pixels`, and the card offered "Reconnect Shopify to
  // approve pixel access" anyway. The merchant reconnected repeatedly and got
  // the identical 25-scope grant every time.
  it("never offers a reconnect the app version cannot make succeed", async () => {
    vi.spyOn(api, "get").mockResolvedValue(
      pixel({
        state: "missing_scope",
        can_connect: false,
        missing_scopes: ["write_pixels", "read_customer_events"],
        access_reason: "app_version_missing_scope",
      }) as never,
    );
    const onReconnect = vi.fn();
    render(<StorePixelCard storeId="store-1" onReconnect={onReconnect} />);

    expect(await screen.findByText(/nothing you can do here will change this/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /reconnect shopify/i })).not.toBeInTheDocument();
    expect(onReconnect).not.toHaveBeenCalled();
  });

  it("names the app version as the cause, not the merchant", async () => {
    vi.spyOn(api, "get").mockResolvedValue(
      pixel({ state: "missing_scope", can_connect: false, missing_scopes: ["write_pixels"], access_reason: "app_version_missing_scope" }) as never,
    );
    render(<StorePixelCard storeId="store-1" />);
    expect(await screen.findByText(/revluma to update the app/i)).toBeInTheDocument();
  });

  it("keeps the reconnect when the merchant simply withheld consent", async () => {
    // Same state code, opposite remedy: the version declares the scope, so the
    // authorize screen can grant it and the button is honest.
    vi.spyOn(api, "get").mockResolvedValue(
      pixel({ state: "missing_scope", can_connect: false, missing_scopes: ["write_pixels"], access_reason: "consent_withheld" }) as never,
    );
    render(<StorePixelCard storeId="store-1" onReconnect={vi.fn()} />);
    expect(await screen.findByRole("button", { name: /reconnect shopify/i })).toBeInTheDocument();
    expect(screen.queryByText(/nothing you can do here/i)).not.toBeInTheDocument();
  });

  it("explains a refused request", async () => {
    vi.spyOn(api, "get").mockResolvedValue(pixel() as never);
    vi.spyOn(api, "post").mockRejectedValue(new ApiError(409, "conflict", { error: { code: "PIXEL_SCOPE_REQUIRED" } }));
    render(<StorePixelCard storeId="store-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on storefront insight" }));
    expect(await screen.findByText(/Reconnect the store to approve it/i)).toBeInTheDocument();
  });
});

describe("StorePixelCard honesty", () => {
  it("states the consequence of the pixel being off, not just its state", async () => {
    // The old copy said "Not added yet", which describes the mechanism and hides
    // the cost. A merchant needs to know what Revluma cannot answer without it.
    vi.spyOn(api, "get").mockResolvedValue(pixel() as never);
    render(<StorePixelCard storeId="store-1" />);
    expect(await screen.findByText(/Off — storefront insight is not being collected/)).toBeInTheDocument();
    expect(screen.getByText(/which checkout step shoppers abandon at/i)).toBeInTheDocument();
  });

  it("renders a readable state instead of nothing when the read fails", async () => {
    // Previously a failed /funnel/pixel left the component returning null, which
    // silently tells the merchant "no pixel" when the truth is "we could not
    // tell". Those are different claims and must not collapse into one.
    vi.spyOn(api, "get").mockRejectedValue(new Error("offline"));
    render(<StorePixelCard storeId="store-1" />);
    expect(await screen.findByText(/State could not be read/)).toBeInTheDocument();
    expect(screen.getByText(/not a store problem/i)).toBeInTheDocument();
  });

  it("shows a loading state before the first read resolves", () => {
    vi.spyOn(api, "get").mockReturnValue(new Promise(() => {}) as never);
    render(<StorePixelCard storeId="store-1" />);
    expect(screen.getByText(/Checking storefront insight/)).toBeInTheDocument();
  });

  it("warns that a silent pixel may have been removed or that nobody visited", async () => {
    vi.spyOn(api, "get").mockResolvedValue(pixel({ state: "silent" }) as never);
    render(<StorePixelCard storeId="store-1" />);
    expect(await screen.findByText(/nothing has arrived for 3 days/i)).toBeInTheDocument();
    expect(screen.getByText(/removed from your theme, or the storefront has had no visitors/i)).toBeInTheDocument();
  });
});

describe("StorePixelCard health", () => {
  const health = (overrides: Record<string, unknown> = {}) => ({
    status: "healthy", coverage: { days: 14, pixelSessions: 7000, shopifySessions: 10000, ratioPct: 70, measured: true },
    consent: { sessionsWithConsentState: 7000, marketingSharePct: 52 }, coverage_line_pct: 60, hours_since_last_event: 1, ...overrides,
  });

  it("shows how much of Shopify's traffic the pixel sees", async () => {
    vi.spyOn(api, "get").mockResolvedValue(pixel({ state: "active", last_event_at: "2026-12-10T11:00:00.000Z", health: health() }) as never);
    render(<StorePixelCard storeId="store-1" />);
    const line = await screen.findByTestId("pixel-health");
    expect(line.textContent).toMatch(/Seen in 70% of Shopify sessions over the last 14 days/);
    expect(line.textContent).not.toMatch(/below/);
  });

  it("flags coverage below the line and names the likely reasons", async () => {
    vi.spyOn(api, "get").mockResolvedValue(pixel({ state: "active", last_event_at: "2026-12-10T11:00:00.000Z",
      health: health({ status: "low_coverage", coverage: { days: 14, pixelSessions: 2000, shopifySessions: 10000, ratioPct: 20, measured: true } }) }) as never);
    render(<StorePixelCard storeId="store-1" />);
    expect((await screen.findByTestId("pixel-health")).textContent).toMatch(/below 60%.*decline analytics/);
  });

  it("does not judge coverage before there is enough traffic, and shows nothing without health", async () => {
    vi.spyOn(api, "get").mockResolvedValue(pixel({ state: "active", last_event_at: "2026-12-10T11:00:00.000Z",
      health: health({ status: "healthy_coverage_unmeasured", coverage: { days: 2, pixelSessions: 30, shopifySessions: 50, ratioPct: 60, measured: false } }) }) as never);
    const { unmount } = render(<StorePixelCard storeId="store-1" />);
    expect((await screen.findByTestId("pixel-health")).textContent).toMatch(/More days of traffic are needed/);
    unmount();
    vi.spyOn(api, "get").mockResolvedValue(pixel({ state: "active", last_event_at: "2026-12-10T11:00:00.000Z" }) as never);
    render(<StorePixelCard storeId="store-1" />);
    await screen.findByText(/Storefront insight is on/);
    expect(screen.queryByTestId("pixel-health")).toBeNull();
  });
});

describe("FindingFeedback", () => {
  it("saves the merchant's answer and marks it pressed", async () => {
    const post = vi.spyOn(api, "post").mockResolvedValue({ ok: true, status: 200, data: { success: true } } as never);
    render(<FindingFeedback findingId="f-1" />);
    const wrong = screen.getByRole("button", { name: "No, this is wrong" });
    fireEvent.click(wrong);
    await waitFor(() => expect(post).toHaveBeenCalledWith("/funnel/findings/f-1/feedback", { verdict: "incorrect" }));
    expect(await screen.findByText("Thanks. Your answer was saved.")).toBeInTheDocument();
    expect(wrong).toHaveAttribute("aria-pressed", "true");
  });

  it("restores the previous answer when saving fails", async () => {
    vi.spyOn(api, "post").mockRejectedValue(new Error("offline"));
    render(<FindingFeedback findingId="f-1" initial="correct" />);
    fireEvent.click(screen.getByRole("button", { name: "Not sure" }));
    expect(await screen.findByText("Your answer could not be saved. Try again.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Yes, this is right" })).toHaveAttribute("aria-pressed", "true");
  });
});
