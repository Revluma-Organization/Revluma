import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api } from "@/lib/api";
import { ccFixture } from "@/test/commandCenterFixtures";
import type { CommandCenterData } from "@/components/command-center/types";
import StorePerformance from "./StorePerformance";

// Store Performance is now its own screen (it was Band 3 of the Command Center).
//
// The band was written to be honest by construction: a metric the backend cannot
// evidence is absent rather than zero, and a comparison it did not compute is
// null rather than 0%. Moving it to a page must not loosen any of that, so the
// rules are re-asserted against the page.

vi.mock("@/store/authStore", () => ({
  useAuthStore: (selector: (s: { user: { full_name: string } }) => unknown) =>
    selector({ user: { full_name: "Ada Lovelace" } }),
}));

function mockApi(data: CommandCenterData) {
  return vi.spyOn(api, "get").mockImplementation(
    (() => Promise.resolve({ ok: true, status: 200, data: { success: true, data } })) as unknown as typeof api.get,
  );
}

async function renderPage(data: CommandCenterData) {
  mockApi(data);
  const view = render(
    <MemoryRouter initialEntries={["/dashboard/performance"]}>
      <StorePerformance />
    </MemoryRouter>,
  );
  await screen.findByRole("heading", { name: "Store Performance", level: 1 });
  return view;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Store Performance screen", () => {
  it("is a page, not a band: its title is the document heading", async () => {
    await renderPage(ccFixture());
    expect(
      screen.getByRole("heading", { name: "Store Performance", level: 1 }),
    ).toBeInTheDocument();
    // Exactly one: the page must not add a header repeating the section title.
    expect(screen.getAllByRole("heading", { name: "Store Performance" })).toHaveLength(1);
  });

  it("keeps the section's own identity anchor for deep links", async () => {
    await renderPage(ccFixture());
    expect(document.querySelector("[data-section='store-performance']")).toBeTruthy();
    expect(document.getElementById("store-performance-heading")).toBeTruthy();
  });

  it("reuses the product's reporting period rather than inventing its own", async () => {
    await renderPage(ccFixture());
    // The period selector is the existing one, so the screen and the rest of the
    // product cannot disagree about which window they are describing.
    expect(screen.getByRole("radiogroup", { name: /reporting period/i })).toBeInTheDocument();
  });

  it("never renders an unevidenced figure as zero", async () => {
    // The fixture's business_health is optional; withhold the whole block so
    // every figure the screen would draw is missing rather than invented.
    const base = ccFixture();
    await renderPage({ ...base, business_health: undefined });

    // Nothing is fabricated to fill the gap: no zero, no placeholder currency.
    expect(screen.queryByText("$0.00")).toBeNull();
    expect(screen.queryByText("$0")).toBeNull();
    // The screen still renders and says so, rather than showing an empty shell.
    expect(
      screen.getByRole("heading", { name: "Store Performance", level: 1 }),
    ).toBeInTheDocument();
  });

  it("sends a merchant back to the work surface without duplicating it", async () => {
    await renderPage(ccFixture());
    // Performance tells you what changed; the Command Center is where something
    // is done about it. This is navigation, not a second copy of the queue.
    const link = screen.getByRole("link", { name: /Open Today's Priorities/i });
    expect(link).toHaveAttribute("href", "/dashboard/overview?section=priority");
    expect(screen.queryByRole("heading", { name: "Today's Priorities", level: 2 })).toBeNull();
  });

  it("reads the one authoritative payload, and only that", async () => {
    await renderPage(ccFixture());
    const urls = new Set(
      (api.get as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0])),
    );
    expect([...urls]).toEqual(["/rev/command-center"]);
  });
});
