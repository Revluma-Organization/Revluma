import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api } from "@/lib/api";
import Overview from "./Overview";
import { commandCenterFixture } from "@/components/command-center/testFixtures";
import type { CommandCenterData } from "@/components/command-center/types";

// Stage 6 — the Operational overview composition.
//
// The design replaces the Stage 5 KPI-strip + rail grid with:
//
//   title row → [Store health & order pulse | Leak & risk breakdown]
//             → Priority queue (full width)
//             → [Evidence coverage | Sync telemetry]
//             → briefing digest (two columns)
//             → Signals & Activity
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
  it("leads with the title row, then health and leak panels side by side", async () => {
    await renderOverview(commandCenterFixture({ signal_evaluation: evaluation }));

    const title = screen.getByRole("heading", { name: "Operational overview", level: 1 });
    const health = screen.getByRole("heading", { name: "Store health & order pulse" });
    const leak = screen.getByRole("heading", { name: "Leak & risk breakdown" });

    expect(follows(title, health)).toBe(true);
    expect(follows(health, leak)).toBe(true);

    // 8/4 split at lg, both collapsing to one column below it.
    expect(health.closest("section")?.className).toContain("lg:col-span-8");
    expect(leak.closest("section")?.className).toContain("lg:col-span-4");
  });

  it("renders the priority queue full width beneath the summary panels", async () => {
    const { container } = await renderOverview(
      commandCenterFixture({ signal_evaluation: evaluation }),
    );
    const queue = container.querySelector("#priority-finding") as HTMLElement;
    expect(queue).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Today's Priorities", level: 2 })).toBeInTheDocument();
    // Full width: the queue is not nested in a grid column wrapper.
    expect(queue.parentElement?.className).not.toContain("col-span");
  });

  it("places evidence coverage and sync telemetry side by side under the queue", async () => {
    await renderOverview(commandCenterFixture({ signal_evaluation: evaluation }));
    const coverage = screen.getByRole("heading", { name: "Evidence coverage" }).closest("section") as HTMLElement;
    const telemetry = screen.getByRole("heading", { name: "Sync telemetry" }).closest("section") as HTMLElement;
    expect(coverage.className).toContain("lg:col-span-6");
    expect(telemetry.className).toContain("lg:col-span-6");
    expect(follows(coverage, telemetry)).toBe(true);
  });

  it("keeps the briefing digest and supporting intelligence in one final block", async () => {
    const { container } = await renderOverview(
      commandCenterFixture({ signal_evaluation: evaluation }),
    );
    const briefing = screen.getByRole("heading", {
      name: "Your latest synchronized business picture",
      level: 2,
    });
    const supporting = screen.getByRole("heading", { name: "Supporting intelligence" });
    const activity = screen.getByRole("heading", { name: "Operational activity" });

    expect(follows(briefing, supporting)).toBe(true);
    expect(follows(supporting, activity)).toBe(true);

    // Deep-link anchors survive the recomposition.
    expect(container.querySelector("#operational-briefing-heading")).toBeTruthy();
    expect(container.querySelector("#operational-activity-heading")).toBeTruthy();
    expect(container.querySelector("#evidence-heading")).toBeTruthy();
    expect(container.querySelector("#business-health-heading")).toBeTruthy();
  });

  it("renders every anchored section exactly once", async () => {
    const { container } = await renderOverview(
      commandCenterFixture({ signal_evaluation: evaluation }),
    );
    for (const selector of [
      "#priority-finding",
      "#evidence-coverage",
      "#evidence-card",
      "#sync-telemetry",
      "#signals-activity",
      "#evidence-heading",
    ]) {
      expect(container.querySelectorAll(selector)).toHaveLength(1);
    }
  });

  it("stacks to a single readable column below lg without horizontal scroll", async () => {
    const { container } = await renderOverview(
      commandCenterFixture({ signal_evaluation: evaluation }),
    );
    expect(container.querySelector("[data-command-center]")?.className).toContain("overflow-x-clip");
    // No page-level grid splits into columns before lg.
    for (const grid of container.querySelectorAll("[data-command-center] .grid")) {
      expect(grid.className).not.toMatch(/(^|\s)grid-cols-[2-9]/);
    }
  });

  it("keeps the supporting-intelligence panel reachable in the digest", async () => {
    const { container } = await renderOverview(
      commandCenterFixture({ signal_evaluation: evaluation }),
    );
    const panel = container.querySelector("#evidence-card") as HTMLElement;
    expect(within(panel).getByRole("heading", { name: "Supporting intelligence" })).toBeInTheDocument();
    // All five indicator domains still render, each with its own availability.
    expect(within(panel).getAllByText(/Available|Stale|Not yet synchronized|Limited access|Unknown/).length).toBeGreaterThan(0);
  });
});
