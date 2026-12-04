import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api } from "@/lib/api";
import Overview from "./Overview";
import { commandCenterFixture } from "@/components/command-center/testFixtures";
import type { CommandCenterData } from "@/components/command-center/types";

// Stage 8 — the Operational overview composition.
//
// Replaces the Stage 6 eleven-panel report with the dashboard-design skill's
// Status board + List-and-detail layout:
//
//   title → status banner → KPI strip
//         → [Priority queue (8) | pulse + evidence rail (4)]
//         → briefing & evidence (open disclosure)
//         → signals & recorded activity (always visible)
//         → sync telemetry (closed disclosure)
//
// jsdom has no layout engine, so these assert the things the application
// controls: render order, grid spans, single-instance anchors, and the
// responsive class contracts.
const evaluation = {
  contract_version: "signal-evaluation-coverage-v1" as const,
  evaluated_at: "2026-11-24T12:00:00Z",
  period_days: 7,
  complete: true,
  incomplete: false,
  summary: {
    total_signals: 2, evaluated_count: 2, verified_findings_count: 1,
    not_detected_count: 1, not_evaluated_count: 0, failed_count: 0, stale_count: 0,
  },
  signals: [
    { id: "sales_revenue" as const, label: "Sales & revenue", category: "sales_revenue" as const, state: "verified" as const, finding_types: ["no_recent_orders"], source: "orders", last_evaluated_at: "2026-11-24T11:30:00.000Z", reason: "No recent orders." },
    { id: "traffic_acquisition" as const, label: "Traffic & acquisition", category: "traffic_acquisition" as const, state: "not_detected" as const, finding_types: [], source: "analytics.reports", last_evaluated_at: "2026-11-24T11:30:00.000Z", reason: "Active sessions recorded." },
  ],
};

async function renderOverview(data: CommandCenterData) {
  vi.spyOn(api, "get").mockImplementation((() =>
    Promise.resolve({ ok: true, status: 200, data: { success: true, data } })) as unknown as typeof api.get);
  const view = render(
    <MemoryRouter initialEntries={["/dashboard/overview"]}>
      <Overview />
    </MemoryRouter>,
  );
  await screen.findByRole("heading", { name: "Operational overview" });
  return view;
}

const follows = (a: HTMLElement, b: HTMLElement) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Operational overview composition (Stage 6)", () => {
  it("leads with the greeting, then the KPI strip", async () => {
    await renderOverview(commandCenterFixture({ signal_evaluation: evaluation }));

    // The title is still the document's h1 but is visually hidden; the visible
    // top of the page is the greeting, and the status banner that used to sit
    // between it and the KPI strip was removed.
    const title = screen.getByRole("heading", { name: "Operational overview", level: 1 });
    const greeting = document.querySelector("[data-greeting]") as HTMLElement;
    const strip = screen.getByRole("region", { name: "Key store indicators" });

    expect(greeting).toBeTruthy();
    expect(document.getElementById("store-status-label")).toBeNull();
    expect(follows(title, greeting)).toBe(true);
    expect(follows(greeting, strip)).toBe(true);
  });

  it("gives the priority queue the wide column of the list-and-detail grid", async () => {
    const { container } = await renderOverview(
      commandCenterFixture({ signal_evaluation: evaluation }),
    );
    const queue = container.querySelector("#priority-finding") as HTMLElement;
    expect(queue).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Today's Priorities", level: 2 })).toBeInTheDocument();
    // List and detail: the work surface takes 8 of 12 and is the only panel
    // that carries elevation, so the eye lands on the queue before the rail.
    expect(queue.className).toContain("lg:col-span-8");
    expect(queue.className).toContain("shadow-[");
  });

  it("keeps the derived pulse in the rail and no per-source freshness panel", async () => {
    await renderOverview(commandCenterFixture({ signal_evaluation: evaluation }));
    const pulse = document.getElementById("pulse-heading") as HTMLElement;
    expect(pulse).toBeTruthy();
    // The per-source freshness panel was removed by product decision: the list
    // of 22 internal resource names is plumbing, not something a merchant acts
    // on. The KPI card still carries the verified-source count. This assertion
    // exists so the panel cannot creep back onto the page.
    expect(screen.queryByRole("heading", { name: "Source freshness" })).not.toBeInTheDocument();
  });

  it("orders support below the work queue without re-hosting the moved bands", async () => {
    const { container } = await renderOverview(
      commandCenterFixture({ signal_evaluation: evaluation }),
    );
    const priorities = screen.getByRole("heading", { name: "Today's Priorities", level: 2 });
    const region = screen.getByRole("region", { name: "Key store indicators" });

    // Brief moved to /dashboard/brief AND the evidence/activity bands were
    // removed, so the page is now: greeting, KPI strip, queue + rail. The queue
    // must still sit below the strip.
    expect(follows(region, priorities)).toBe(true);
    expect(
      screen.queryByRole("heading", { name: "Today\u2019s Brief", level: 2 }),
    ).not.toBeInTheDocument();
    // The disclosure control and the bands it opened are gone.
    expect(screen.queryByRole("button", { name: /^Evidence & readiness/ })).toBeNull();

    // Anchors that belonged to the removed bands must be gone; the queue's own
    // anchor is the one that survives.
    expect(container.querySelector("#today-brief-heading")).toBeNull();
    expect(container.querySelector("#operational-activity-heading")).toBeNull();
    expect(container.querySelector("#business-health-heading")).toBeNull();
    expect(container.querySelector("#priority-finding")).toBeTruthy();
  });

  it("renders every anchored section exactly once", async () => {
    const { container } = await renderOverview(
      commandCenterFixture({ signal_evaluation: evaluation }),
    );
    // Only the queue anchor survives; the others belonged to removed bands and
    // must not leave a duplicate or dangling id behind.
    expect(container.querySelectorAll("#priority-finding")).toHaveLength(1);
    for (const selector of ["#evidence-card", "#signals-activity", "#evidence-heading"]) {
      expect(container.querySelectorAll(selector)).toHaveLength(0);
    }
  });

  it("stacks to a single readable column below lg without horizontal scroll", async () => {
    const { container } = await renderOverview(
      commandCenterFixture({ signal_evaluation: evaluation }),
    );
    expect(container.querySelector("[data-command-center]")?.className).toContain("overflow-x-clip");
    // No page-level layout grid splits into columns before lg. Two intentional
    // exceptions, both small-figure strips rather than content columns: the
    // KPI tiles (2×2 on phones) and Today's Brief's metric strip (2-up, so
    // four figures never truncate their labels on a 320px screen).
    for (const grid of container.querySelectorAll("[data-command-center] .grid")) {
      if (grid.closest('[aria-label="Key store indicators"]')) continue;
      if (grid.closest("[data-brief-metrics]")) continue;
      expect(grid.className).not.toMatch(/(^|\s)grid-cols-[2-9]/);
    }
  });

  it("no longer renders the supporting-intelligence panel or its domains", async () => {
    const { container } = await renderOverview(
      commandCenterFixture({ signal_evaluation: evaluation }),
    );
    // Removed by request. Both halves are asserted so a partial reintroduction
    // (the heading without the domains, or vice versa) fails loudly.
    expect(container.querySelector("#evidence-card")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Supporting intelligence" })).toBeNull();
    expect(container.querySelectorAll("[data-health-domain]")).toHaveLength(0);
    expect(screen.queryByText("Limited access")).toBeNull();
  });
});
