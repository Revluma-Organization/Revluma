import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api } from "@/lib/api";
import { ccFixture, ccPriorityFixture, ccResource } from "@/test/commandCenterFixtures";
import { businessHealthFixture } from "@/test/businessHealthFixtures";
import type { CommandCenterData } from "@/components/command-center/types";
import StorePerformance from "./StorePerformance";

/**
 * Store Readiness & Performance.
 *
 * This screen was rebuilt from a design whose numbers were persuasive and almost
 * entirely unbacked: a 96px sparkline where no time series exists, a 99.98%
 * uptime that no field reports, and "96% confidence" against a contract whose
 * numerical_score is always null. The tests below exist to keep every one of
 * those out of the page, and to prove the honest version still renders something
 * a merchant can use.
 */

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
  await screen.findByRole("heading", { name: "Store readiness & performance", level: 1 });
  return view;
}

const withHealth = (extra: Partial<CommandCenterData> = {}) =>
  ccFixture({ business_health: businessHealthFixture(), ...extra });

const resource = (extra: Partial<CommandCenterData["evidence"]["resources"][number]> = {}) =>
  ccResource(extra) as CommandCenterData["evidence"]["resources"][number];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Store readiness & performance", () => {
  it("is one page with one top-level heading", async () => {
    await renderPage(withHealth());
    expect(
      screen.getByRole("heading", { name: "Store readiness & performance", level: 1 }),
    ).toBeInTheDocument();
    // Exactly one h1: sub-sections are h2 and must not compete with the page.
    expect(document.querySelectorAll("h1")).toHaveLength(1);
  });

  it("reads the four sections in the design's order", async () => {
    await renderPage(withHealth());
    const readiness = screen.getByRole("heading", { name: "Store readiness assessment" });
    const performance = screen.getByRole("heading", { name: "Store performance" });
    const gaps = screen.getByRole("heading", { name: "Weaknesses & improvements" });
    const indicators = screen.getByRole("heading", { name: "Performance indicators" });

    const order = [readiness, performance, gaps, indicators];
    for (let i = 1; i < order.length; i += 1) {
      expect(
        order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it("states every readiness check with a reason, not just a colour", async () => {
    await renderPage(withHealth());
    const hero = document.getElementById("readiness-assessment")!;
    // Six foundations, as named in the design.
    for (const label of [
      "Shopify integration",
      "Product catalogue",
      "Order & customer sync",
      "Inventory coverage",
      "Historical depth",
      "Webhook freshness",
    ]) {
      expect(within(hero).getByText(label)).toBeInTheDocument();
    }
    // Every check carries a sentence explaining its state.
    expect(within(hero).getAllByText(/\.$/).length).toBeGreaterThanOrEqual(6);
  });

  it("never prints a readiness score over checks it could not assess", async () => {
    const data = withHealth();
    data.evidence.resources = [];
    data.business_health = undefined;
    await renderPage(data);
    const hero = document.getElementById("readiness-assessment")!;
    // "0%" would read as total failure; nothing was assessed, so there is no
    // percentage at all.
    expect(within(hero).queryByText(/^\d+%$/)).toBeNull();
    expect(within(hero).getByText(/Not assessable/i)).toBeInTheDocument();
  });

  it("refuses a percentage even when some checks were assessable", async () => {
    // The dangerous case is not "nothing assessed" but "a little assessed": two
    // ready checks out of two graded, four unknown, ringing up "100%" next to a
    // green success badge. The page must report counts instead.
    const data = withHealth();
    data.business_health = undefined;
    data.evidence.resources = [
      resource({ resource: "shop identity", label: "shop identity" }),
      resource({ resource: "orders", label: "orders" }),
    ];
    await renderPage(data);
    const hero = document.getElementById("readiness-assessment")!;
    expect(within(hero).queryByText(/^\d+%$/)).toBeNull();
    expect(within(hero).getByText(/counts rather than a percentage/i)).toBeInTheDocument();
  });

  it("shows the backend's change chip and never invents one", async () => {
    await renderPage(withHealth());
    // businessHealthFixture: revenue -5.2%, orders -7.4%, checkouts +50%
    expect(screen.getByText("-5.2%")).toBeInTheDocument();
  });

  it("renders no sparkline, because the payload has no time series", async () => {
    const { container } = await renderPage(withHealth());
    const perf = document.getElementById("store-performance")!;
    // The design drew a 96x44 line. There is no series to draw it from, so the
    // headline cards contain no <path> at all.
    expect(perf.querySelectorAll("path").length).toBe(0);
    expect(perf.querySelectorAll("svg").length).toBe(0);
    expect(container.querySelector("[data-sparkline]")).toBeNull();
  });

  it("omits figures the contract does not carry", async () => {
    await renderPage(withHealth());
    // Uptime, error rate, returning-buyer share and items-per-cart are all
    // absent from CommandCenterData. None may appear as if measured.
    for (const invented of ["99.98", "0.02%", "38% returning", "items/cart", "1.4 items"]) {
      expect(screen.queryByText(new RegExp(invented.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))).toBeNull();
    }
    // And the page says why, rather than leaving a hole.
    expect(screen.getByText(/Reliability metrics such as uptime and error rate are not reported/i)).toBeInTheDocument();
  });

  it("never renders an unevidenced figure as zero", async () => {
    const base = ccFixture();
    await renderPage({ ...base, business_health: undefined });

    expect(screen.queryByText("$0.00")).toBeNull();
    expect(screen.queryByText("$0")).toBeNull();
    // The screen still renders, and states the absence.
    expect(screen.getByText("No business health was reported")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Store readiness & performance", level: 1 }),
    ).toBeInTheDocument();
  });

  it("separates a data gap from a commercial decline in words", async () => {
    const data = withHealth({ findings: ccPriorityFixture().findings });
    await renderPage(data);
    const gaps = document.getElementById("weaknesses-improvements")!;
    // The commercial finding is present and labelled as measured.
    expect(within(gaps).getByText(/Commercial — measured change/)).toBeInTheDocument();
  });

  it("prints no confidence percentage for a finding", async () => {
    const data = withHealth({ findings: ccPriorityFixture().findings });
    await renderPage(data);
    const gaps = document.getElementById("weaknesses-improvements")!;
    // "91% conf." in the design; numerical_score is typed null everywhere.
    expect(within(gaps).queryByText(/\d+% conf/i)).toBeNull();
    expect(within(gaps).getByText(/confidence/i)).toBeInTheDocument();
  });

  it("reuses the product's reporting period rather than inventing its own", async () => {
    await renderPage(withHealth());
    expect(screen.getByRole("radiogroup", { name: "Reporting period" })).toBeInTheDocument();
  });

  it("keeps the indicator table inside its own scroll container", async () => {
    await renderPage(withHealth());
    const table = document.querySelector("#performance-indicators table")!;
    expect(table).toBeTruthy();
    let element: HTMLElement | null = table.parentElement;
    let contained = false;
    while (element && element !== document.body) {
      if (/overflow-(x-)?(auto|hidden|clip|scroll)/.test(element.className)) {
        contained = true;
        break;
      }
      element = element.parentElement;
    }
    expect(contained).toBe(true);
  });

  it("sends a merchant back to the work surface without duplicating it", async () => {
    await renderPage(withHealth());
    const link = screen.getByRole("link", { name: /Open Today's Priorities/i });
    expect(link).toHaveAttribute("href", "/dashboard/overview?section=priority");
    expect(screen.queryByRole("heading", { name: "Today's Priorities", level: 2 })).toBeNull();
  });

  it("reads the one authoritative payload, and only that", async () => {
    await renderPage(withHealth());
    const urls = new Set(
      (api.get as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0])),
    );
    expect([...urls]).toEqual(["/rev/command-center"]);
  });
});
