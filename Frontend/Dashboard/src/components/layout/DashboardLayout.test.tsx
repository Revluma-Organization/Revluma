import { describe, expect, it } from "vitest";
import { resolveSectionTitle } from "./DashboardLayout";

// Stage 2 — the breadcrumb names the nav-owned `?section=` overview views.
// Signals is an anchor, not a route, so the title comes from the query string;
// every other state keeps the route-level workspace title.
describe("resolveSectionTitle", () => {
  it("keeps the workspace title on the priority queue, which is part of the overview", () => {
    // Priorities used to have its own sidebar entry and breadcrumb. It is a
    // section of the Command Center, so the breadcrumb must not invent a page.
    expect(resolveSectionTitle("/dashboard/overview", "priority")).toBe("Overview");
  });
  it("names the Signals view", () => {
    expect(resolveSectionTitle("/dashboard/overview", "signals")).toBe("Signals");
  });
  it("keeps the workspace title on the plain overview", () => {
    expect(resolveSectionTitle("/dashboard/overview", null)).toBe("Overview");
  });
  it("keeps the workspace title for non-nav overview sections", () => {
    expect(resolveSectionTitle("/dashboard/overview", "activity")).toBe("Overview");
    expect(resolveSectionTitle("/dashboard/overview", "evidence")).toBe("Overview");
  });
  it("ignores section hints outside the overview", () => {
    expect(resolveSectionTitle("/dashboard/rev-intell", "priority")).toBe("Rev Intelligence");
  });
  it("falls back to Overview for unknown routes", () => {
    expect(resolveSectionTitle("/dashboard/unknown", null)).toBe("Overview");
  });
});

describe('DashboardLayout pricing modal', () => {
  it('never mounts the removed in-app pricing modal', async () => {
    const source = await import('./DashboardLayout.tsx?raw');
    expect(source.default).not.toMatch(/OnboardingPaywallModal|Unlock full revenue potential/);
  });
});

describe("DashboardLayout help wiring", () => {
  it("mounts the help drawer alongside the tour and notification panel", async () => {
    const source = await import("./DashboardLayout.tsx?raw");
    expect(source.default).toContain("<HelpPanel />");
    expect(source.default).toContain("<ProductTour />");
  });
});
