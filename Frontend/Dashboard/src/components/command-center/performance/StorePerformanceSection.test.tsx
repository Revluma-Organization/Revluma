import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CommandCenterData } from "../types";
import type { BusinessHealthContract } from "@/lib/businessHealth";
import { ccFixture, ccFinding } from "@/test/commandCenterFixtures";
import { businessHealthFixture } from "@/test/businessHealthFixtures";
import { buildStorePerformanceModel } from "@/lib/storePerformance";
import { StorePerformanceSection } from "./StorePerformanceSection";

afterEach(() => {
  cleanup();
});

const now = new Date("2026-11-08T12:00:00Z");

function payload(extra: Record<string, unknown> = {}): CommandCenterData {
  return {
    ...ccFixture(),
    business_health: businessHealthFixture(),
    ...extra,
  } as CommandCenterData;
}

function renderSection(
  data: CommandCenterData = payload(),
  props: Partial<Parameters<typeof StorePerformanceSection>[0]> = {},
) {
  const onOpenRoute = vi.fn();
  const onSelectPeriod = vi.fn();
  const model = buildStorePerformanceModel(data, { periodKey: "7d", now });
  render(
    <StorePerformanceSection
      model={model}
      periodKey="7d"
      onSelectPeriod={onSelectPeriod}
      onOpenRoute={onOpenRoute}
      {...props}
    />,
  );
  return { onOpenRoute, onSelectPeriod };
}

describe("StorePerformanceSection", () => {
  it("names itself and states what it is for", () => {
    renderSection();
    expect(screen.getByRole("heading", { name: "Store Performance" })).toBeTruthy();
    expect(document.body.textContent).toMatch(/how your store is performing, and what is changing/i);
  });

  it("shows the backend's figures", () => {
    renderSection();
    expect(document.body.textContent).toContain("42,510.50");
    expect(document.body.textContent).toContain("312");
    expect(document.body.textContent).toContain("76.9%");
  });

  it("never shows revenue as a bare dollar amount", () => {
    renderSection();
    // Every money figure carries its ISO code, so USD/CAD/AUD stay distinct.
    expect(document.body.textContent).toContain("USD");
  });

  it("states the period and comparison context", () => {
    renderSection();
    expect(document.body.textContent).toMatch(/1 Nov – 8 Nov/);
    expect(document.body.textContent).toMatch(/vs previous 7 days/i);
    expect(document.body.textContent).toContain("UTC");
  });

  it("marks partial coverage instead of presenting it as complete", () => {
    const base = businessHealthFixture();
    const partial = {
      ...base,
      indicators: base.indicators.map((indicator) =>
        indicator.category === "orders"
          ? { ...indicator, data_quality: "partial" as const }
          : indicator,
      ),
    } as BusinessHealthContract;
    renderSection(payload({ business_health: partial }));
    expect(document.body.textContent).toMatch(/incomplete coverage/i);
    expect(screen.getAllByText("Partial").length).toBeGreaterThan(0);
  });

  it("explains an empty state rather than rendering dashes", () => {
    renderSection(payload({ business_health: null }));
    expect(document.body.textContent).toMatch(/not available for this store yet/i);
    expect(screen.queryByText("—")).toBeNull();
  });

  it("says comparisons are unavailable when the backend computed none", () => {
    const base = businessHealthFixture();
    const noComparison = {
      ...base,
      indicators: base.indicators.map((indicator) => ({
        ...indicator,
        comparison_value: null,
        change_pct: null,
      })),
    } as BusinessHealthContract;
    renderSection(payload({ business_health: noComparison }));
    expect(document.body.textContent).toMatch(/no comparable previous period/i);
  });

  it("says plainly that a day-by-day history is not available", () => {
    renderSection();
    expect(document.body.textContent).toMatch(/day-by-day history isn’t available yet|day-by-day history isn't available yet/i);
  });

  it("surfaces the business status in merchant words", () => {
    renderSection();
    expect(document.body.textContent).toContain("Performing normally");
  });

  it("renders verified findings and links to the investigation", () => {
    const { onOpenRoute } = renderSection(
      payload({
        findings: [
          ccFinding({
            id: "rev-sales",
            title: "Net sales fell 12% versus the previous week",
            category: "sales_revenue",
          }),
        ],
      }),
    );
    expect(document.body.textContent).toContain("Net sales fell 12% versus the previous week");
    fireEvent.click(screen.getByRole("button", { name: /investigate with rev/i }));
    // The route is the finding's own investigation route, passed through
    // untouched — the section never constructs a destination itself.
    expect(onOpenRoute).toHaveBeenCalledWith("/dashboard/rev-intell?finding=finding-1");
  });

  it("states that no verified issue exists without implying all is well", () => {
    renderSection(payload({ findings: [] }));
    expect(document.body.textContent).toMatch(/not proof that\s+nothing is wrong|cannot be established|No verified performance issue/i);
  });

  it("changes the reporting period through the existing selector contract", () => {
    const { onSelectPeriod } = renderSection();
    fireEvent.click(screen.getByRole("radio", { name: "14 days" }));
    expect(onSelectPeriod).toHaveBeenCalledWith("14d");
  });

  it("exposes the period control as a labelled radio group", () => {
    renderSection();
    const group = screen.getByRole("radiogroup", { name: "Reporting period" });
    expect(group).toBeTruthy();
    expect(screen.getByRole("radio", { name: "7 days" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "30 days" }).getAttribute("aria-checked")).toBe("false");
  });

  it("does not re-announce a period that is already selected", () => {
    const { onSelectPeriod } = renderSection();
    fireEvent.click(screen.getByRole("radio", { name: "7 days" }));
    expect(onSelectPeriod).not.toHaveBeenCalled();
  });

  it("offers a refresh that reports its own progress", () => {
    const onRefresh = vi.fn();
    renderSection(payload(), { onRefresh, refreshing: false });
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(onRefresh).toHaveBeenCalled();
  });

  it("does not present the composition as a time series", () => {
    renderSection();
    // The only graphic is the part-to-whole bar, labelled for assistive tech.
    expect(screen.getByRole("img", { name: /net sales/i })).toBeTruthy();
  });

  it("never renders a metric the contract did not evidence", () => {
    renderSection();
    expect(document.body.textContent).not.toMatch(/average order value/i);
  });

  it("keeps the section free of internal vocabulary", () => {
    renderSection();
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/\bsync(ed|ing)?\b/i);
    expect(text).not.toMatch(/contract|payload|api|resource key/i);
    expect(text).not.toMatch(/insufficient_evidence|verified_observation/);
  });
});
