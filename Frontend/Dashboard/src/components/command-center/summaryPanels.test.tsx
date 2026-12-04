import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  resolvePulseSeries,
  resolvePulseWindow,
  StoreHealthPulse,
} from "./StoreHealthPulse";
import { resolveStoreHealth } from "@/lib/storeHealth";
import { resolveLeakCategories, LeakRiskBreakdown } from "./LeakRiskBreakdown";
import { resolveCoverageTiles, EvidenceCoverageCard } from "./EvidenceCoverageCard";
import { resolveSyncTelemetry, SyncTelemetryCard } from "./SyncTelemetryCard";
import { readinessSummary, ReadinessPill, SnapshotPill } from "./OverviewStatusPills";
import { commandCenterFixture } from "./testFixtures";
import { ccFinding } from "@/test/commandCenterFixtures";
import type { CommandCenterData, Finding } from "./types";

/**
 * Contract tests for the design's summary panels. Each panel is pinned on the
 * thing that matters: that it shows recorded values, and that it states
 * "unavailable" rather than a fabricated zero/score.
 */

const finding = (severity: Finding["severity"], extra: Partial<Finding> = {}) =>
  ccFinding({ severity, ...extra }) as Finding;

const withData = (extra: Partial<CommandCenterData>) => commandCenterFixture(extra);

describe("Store health pulse", () => {
  const data = withData({
    findings: [
      finding("high", { id: "a", detected_at: "2026-11-02T09:00:00Z" }),
      finding("medium", { id: "b", detected_at: "2026-11-05T09:00:00Z" }),
    ],
  });

  it("resolves the window from the reporting contract, never a bare default", () => {
    const window = resolvePulseWindow({
      ...data,
      context: {
        ...data.context,
        reporting_period: {
          ...data.context.reporting_period,
          start: "2026-11-01T00:00:00Z",
          end: "2026-11-08T00:00:00Z",
        } as CommandCenterData["context"]["reporting_period"],
      },
    });
    expect(window.days).toBe(7);
    expect(window.fromContract).toBe(true);
  });

  it("falls back to a labelled 14-day window when no period is recorded", () => {
    const window = resolvePulseWindow(
      withData({ findings: [], signal_evaluation: null }),
      new Date("2026-11-08T12:00:00Z"),
    );
    expect(window.days).toBe(14);
    expect(window.fromContract).toBe(false);
  });

  it("builds a cumulative step series from real detection dates", () => {
    const window = {
      start: new Date("2026-11-01T00:00:00Z"),
      end: new Date("2026-11-08T00:00:00Z"),
      days: 7,
      fromContract: true,
    };
    const health = resolveStoreHealth(data)!;
    const series = resolvePulseSeries(health, window);
    expect(series.findingsInWindow).toBe(2);
    const counts = series.points.map((point) => point.count);
    // Non-decreasing: a cumulative step chart can never fall.
    for (let index = 1; index < counts.length; index += 1) {
      expect(counts[index]).toBeGreaterThanOrEqual(counts[index - 1]);
    }
    expect(counts[counts.length - 1]).toBe(2);
  });

  it("ignores findings detected outside the window", () => {
    const late = withData({
      findings: [finding("high", { id: "late", detected_at: "2026-10-01T00:00:00Z" })],
    });
    const series = resolvePulseSeries(resolveStoreHealth(late)!, {
      start: new Date("2026-11-01T00:00:00Z"),
      end: new Date("2026-11-08T00:00:00Z"),
      days: 7,
      fromContract: true,
    });
    expect(series.findingsInWindow).toBe(0);
  });

  it("renders the score, its basis, and an explicit unavailable state", () => {
    const health = resolveStoreHealth(data)!;
    const { rerender } = render(
      <StoreHealthPulse
        health={health}
        series={resolvePulseSeries(health, {
          start: new Date("2026-11-01T00:00:00Z"),
          end: new Date("2026-11-08T00:00:00Z"),
          days: 7,
          fromContract: true,
        })}
        ordersValue={null}
        windowLabel="7d"
      />,
    );
    expect(screen.getByRole("heading", { name: "Store health & order pulse" })).toBeInTheDocument();
    expect(screen.getByText("/100")).toBeInTheDocument();
    expect(screen.getByText(/2 open findings/)).toBeInTheDocument();

    rerender(
      <StoreHealthPulse
        health={null}
        series={{ points: [], findingsInWindow: 0, ordersValue: null, maxCount: 1, start: new Date(), days: 0, fromContract: false }}
        ordersValue={null}
        windowLabel="14d"
      />,
    );
    expect(screen.getByText(/Health cannot be scored yet/)).toBeInTheDocument();
    expect(screen.queryByText("/100")).not.toBeInTheDocument();
  });

  it("discloses the arithmetic instead of a period delta", () => {
    const health = resolveStoreHealth(data)!;
    render(
      <StoreHealthPulse
        health={health}
        series={resolvePulseSeries(health, {
          start: new Date("2026-11-01T00:00:00Z"),
          end: new Date("2026-11-08T00:00:00Z"),
          days: 7,
          fromContract: true,
        })}
        ordersValue={null}
        windowLabel="7d"
      />,
    );
    // No invented comparison exists anywhere on the card.
    expect(screen.queryByText(/vs prior|pts vs|previous period/i)).not.toBeInTheDocument();

    // The arithmetic is available on demand, and it states the omission.
    const toggle = screen.getByRole("button", { name: /How this score is calculated/i });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/Start at 100/)).toBeInTheDocument();
    expect(screen.getByText(/No trend vs a previous period is shown/)).toBeInTheDocument();
  });
});

describe("Leak & risk breakdown", () => {
  const findings = [
    finding("high", { id: "a", signal_category: "sales_revenue", detected_at: "2026-11-07T00:00:00Z" }),
    finding("medium", { id: "b", signal_category: "product_inventory", detected_at: "2026-11-06T00:00:00Z" }),
    finding("medium", { id: "c", signal_category: "product_inventory", detected_at: "2026-11-05T00:00:00Z" }),
  ];

  it("groups findings by signal category with the highest severity", () => {
    const categories = resolveLeakCategories(findings);
    expect(categories).toHaveLength(2);
    expect(categories[0]).toMatchObject({
      id: "sales_revenue",
      label: "Sales & revenue",
      count: 1,
      highestSeverity: "high",
    });
    expect(categories[1]).toMatchObject({ id: "product_inventory", count: 2 });
  });

  it("counts only what the queue actually contains", () => {
    render(
      <LeakRiskBreakdown findings={findings} totalCategories={6} evaluatedCategories={6} />,
    );
    expect(screen.getByText("3 actionable of 3 signals")).toBeInTheDocument();
    expect(screen.getByText("100% evaluated")).toBeInTheDocument();
  });

  it("labels the badge as evaluated share, never a risk score", () => {
    render(
      <LeakRiskBreakdown findings={findings} totalCategories={6} evaluatedCategories={3} />,
    );
    expect(screen.getByText("50% evaluated")).toBeInTheDocument();
    expect(screen.queryByText(/risk score|severity score/i)).not.toBeInTheDocument();
  });

  it("says there is no leak to break down without implying health", () => {
    render(<LeakRiskBreakdown findings={[]} totalCategories={6} evaluatedCategories={6} />);
    expect(screen.getByText("No actionable signals")).toBeInTheDocument();
    expect(screen.getByText(/This is not proof that none exists/)).toBeInTheDocument();
  });
});

describe("Evidence coverage card", () => {
  it("reports verified resources and their real synchronization recency", () => {
    const now = new Date("2026-11-08T12:00:00Z");
    const data = withData({
      evidence: {
        ...commandCenterFixture().evidence,
        resources: [
          { ...commandCenterFixture().evidence.resources[0], resource: "orders", label: "Orders & line items", last_success_at: "2026-11-08T11:52:00Z" },
          { ...commandCenterFixture().evidence.resources[0], resource: "inventory.levels", label: "Products & variants", availability: "unauthorized", last_success_at: null },
        ],
      } as CommandCenterData["evidence"],
    });
    const tiles = resolveCoverageTiles(data, now);
    expect(tiles).toHaveLength(2);
    expect(tiles[0].recency).toBe("8m");
    expect(tiles[1].recency).toBe("never");
    expect(tiles[1].verified).toBe(false);
  });

  it("renders the verified count as a ratio, not a percentage", () => {
    render(<EvidenceCoverageCard data={commandCenterFixture()} />);
    expect(screen.getByText("1 / 1 verified")).toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });
});

describe("Sync telemetry card", () => {
  const activity = (statuses: string[]) => ({
    contract_version: "operational-activity-v1",
    organization_id: "org-1",
    store_id: "store-1",
    shop_domain: null,
    generated_at: "2026-11-08T12:00:00Z",
    window_days: 7,
    total: statuses.length,
    returned: statuses.length,
    has_more: false,
    next_cursor: null,
    limit: 20,
    items: statuses.map((status, index) => ({
      event_id: `sync:orders:${status}:${index}`,
      type: "sync",
      category: "sync",
      severity: "info" as const,
      title: `Synchronization completed for orders.${index}`,
      detail: "",
      status,
      occurred_at: "2026-11-08T23:40:00Z",
      received_at: "2026-11-08T23:40:00Z",
      source: "store_sync_domain_states",
      link: "/integrations",
    })),
  });

  it("shows the recorded lifecycle status, never an invented HTTP code", () => {
    const rows = resolveSyncTelemetry(activity(["succeeded", "failed"]));
    expect(rows).toHaveLength(2);
    expect(rows[0].statusLabel).toBe("OK");
    expect(rows[1].statusLabel).toBe("FAILED");
    expect(JSON.stringify(rows)).not.toContain("200");
  });

  it("counts events from the contract total", () => {
    render(
      <SyncTelemetryCard
        data={{ ...commandCenterFixture(), operational_activity: activity(["succeeded"]) }}
      />,
    );
    expect(screen.getByRole("heading", { name: "Sync telemetry" })).toBeInTheDocument();
    expect(screen.getByText("1 event")).toBeInTheDocument();
  });

  it("states the absence of sync events", () => {
    render(<SyncTelemetryCard data={commandCenterFixture()} />);
    expect(screen.getByText(/No synchronization events are recorded/)).toBeInTheDocument();
  });
});

describe("Overview status pills", () => {
  it("counts only verified resources as verified", () => {
    const data = withData({
      evidence: {
        ...commandCenterFixture().evidence,
        resources: [
          { ...commandCenterFixture().evidence.resources[0], resource: "a", availability: "available" },
          { ...commandCenterFixture().evidence.resources[0], resource: "b", availability: "stale" },
          { ...commandCenterFixture().evidence.resources[0], resource: "c", availability: "unauthorized" },
        ],
      } as CommandCenterData["evidence"],
    });
    expect(readinessSummary(data)).toEqual({ verified: 1, total: 3, complete: false });
  });

  it("renders the readiness ratio and an explicit no-sources state", () => {
    const { rerender } = render(
      <ReadinessPill
        data={withData({
          evidence: {
            ...commandCenterFixture().evidence,
            resources: [
              { ...commandCenterFixture().evidence.resources[0], resource: "a", availability: "available" },
              { ...commandCenterFixture().evidence.resources[0], resource: "b", availability: "available" },
            ],
          } as CommandCenterData["evidence"],
        })}
      />,
    );
    expect(screen.getByText("2 / 2 sources verified")).toBeInTheDocument();

    rerender(
      <ReadinessPill
        data={withData({
          evidence: { ...commandCenterFixture().evidence, resources: [] } as CommandCenterData["evidence"],
        })}
      />,
    );
    expect(screen.getByText("No sources reported")).toBeInTheDocument();
  });

  it("dates the snapshot from evidence, and says when it is syncing", () => {
    const { rerender } = render(
      <SnapshotPill
        data={commandCenterFixture()}
        now={new Date("2026-11-08T11:59:00Z")}
      />,
    );
    expect(screen.getByText(/Snapshot · 4m ago/)).toBeInTheDocument();

    // Already synchronized once: a running sync is a background refresh.
    rerender(<SnapshotPill data={commandCenterFixture()} refreshing now={new Date()} />);
    expect(screen.getByText("Refreshing data")).toBeInTheDocument();
    expect(screen.queryByText("Syncing now")).not.toBeInTheDocument();

    // Never synchronized: the first sync is still running.
    const firstSync = commandCenterFixture();
    rerender(
      <SnapshotPill
        data={{ ...firstSync, integration: null, evidence: { ...firstSync.evidence, last_successful_sync_at: null } }}
        refreshing
        now={new Date()}
      />,
    );
    expect(screen.getByText("Syncing now")).toBeInTheDocument();
  });
});
