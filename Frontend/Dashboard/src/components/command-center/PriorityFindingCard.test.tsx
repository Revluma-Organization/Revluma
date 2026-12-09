import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import axe from "axe-core";
import { PriorityFindingCard } from "./PriorityFindingCard";
import { ccFinding } from "@/test/commandCenterFixtures";
import type { Finding } from "./types";

afterEach(() => {
  cleanup();
});

function primaryFinding(extra: Record<string, unknown> = {}): Finding {
  return ccFinding({
    id: "finding-1",
    severity: "critical",
    title: "Checkout conversion dropped sharply",
    description: "Verified checkout completion fell across the current comparison window.",
    signal_category: "conversion_purchasing",
    ...extra,
  }) as Finding;
}

function openDrawer() {
  fireEvent.click(screen.getByRole("button", { name: "View full details" }));
  return screen.getByRole("dialog");
}

describe("PriorityFindingCard: minimal card with full-details drawer", () => {
  it("renders the severity identity, rank, category, verification state, and detection time", () => {
    render(
      <PriorityFindingCard
        finding={primaryFinding()}
        rank={1}
        isPrimary
        onInvestigate={() => {}}
      />,
    );

    const article = document.querySelector("article[data-priority-primary='true']");
    expect(article?.getAttribute("data-severity")).toBe("critical");
    expect(screen.getByText("Critical priority")).toBeInTheDocument();
    expect(screen.getByText("01")).toBeInTheDocument();
    expect(screen.getByText("Conversion & purchasing")).toBeInTheDocument();
    expect(screen.getByText("Verified finding")).toBeInTheDocument();
    expect(screen.getByText(/Detected (\d+[mhd] ago|Just now|Yesterday|Recently)/)).toBeInTheDocument();
    expect(screen.getByLabelText("Impact level 3 of 3")).toBeInTheDocument();
  });

  it("adapts the severity identity and impact meter per severity without flashing", () => {
    const { rerender } = render(
      <PriorityFindingCard
        finding={primaryFinding({ severity: "medium" })}
        rank={2}
        isPrimary={false}
        onInvestigate={() => {}}
      />,
    );
    expect(screen.getByText("Medium priority")).toBeInTheDocument();
    expect(screen.getByText("02")).toBeInTheDocument();
    expect(screen.getByLabelText("Impact level 2 of 3")).toBeInTheDocument();

    rerender(
      <PriorityFindingCard
        finding={primaryFinding({ severity: "low" })}
        rank={3}
        isPrimary={false}
        onInvestigate={() => {}}
      />,
    );
    expect(screen.getByText("Low priority")).toBeInTheDocument();
    expect(screen.getByLabelText("Impact level 1 of 3")).toBeInTheDocument();
  });

  it("keeps the card minimal: verbatim title, description, primary impact, and actions only", () => {
    render(
      <PriorityFindingCard
        finding={primaryFinding()}
        rank={1}
        isPrimary
        onInvestigate={() => {}}
      />,
    );

    expect(
      screen.getByRole("heading", { name: "Checkout conversion dropped sharply", level: 3 }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Verified checkout completion fell across the current comparison window."),
    ).toBeInTheDocument();
    expect(screen.getByText("$650.00")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View full details" })).toBeInTheDocument();

    // Full detail stays behind the drawer until requested.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText("Recommended next step")).not.toBeInTheDocument();
    expect(screen.queryByText("Why this is the priority")).not.toBeInTheDocument();
    expect(screen.queryByText("Evidence and provenance")).not.toBeInTheDocument();
  });

  it("opens a side drawer with the full evidence, recommendation, and provenance", () => {
    render(
      <PriorityFindingCard
        finding={primaryFinding()}
        rank={1}
        isPrimary
        onInvestigate={() => {}}
      />,
    );

    const dialog = openDrawer();
    const drawer = within(dialog);
    expect(drawer.getByRole("heading", { name: "Checkout conversion dropped sharply" })).toBeInTheDocument();
    expect(drawer.getByLabelText("Key supporting evidence")).toBeInTheDocument();
    expect(drawer.getByText("$650.00")).toBeInTheDocument();
    expect(drawer.getByText("Recommended next step")).toBeInTheDocument();
    expect(
      drawer.getByText("Compare order count and average order value for both periods."),
    ).toBeInTheDocument();
    expect(drawer.getByText(/Preview first\. Approve 1-click fixes with instant rollback\./)).toBeInTheDocument();
    expect(drawer.getByRole("heading", { name: "Why this is the priority" })).toBeInTheDocument();
    expect(drawer.getByRole("heading", { name: "Confidence" })).toBeInTheDocument();
    expect(drawer.getByRole("heading", { name: "Limits of this conclusion" })).toBeInTheDocument();
    expect(drawer.getByText("finding-1")).toBeInTheDocument();
  });

  it("closes the drawer from the close control and the Escape key", () => {
    render(
      <PriorityFindingCard
        finding={primaryFinding()}
        rank={1}
        isPrimary
        onInvestigate={() => {}}
      />,
    );

    openDrawer();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    openDrawer();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens Rev Intelligence with the exact finding route from the Ask Rev action", () => {
    const onInvestigate = vi.fn();
    render(
      <PriorityFindingCard
        finding={primaryFinding()}
        rank={1}
        isPrimary
        onInvestigate={onInvestigate}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Ask Rev about this" }));
    expect(onInvestigate).toHaveBeenCalledTimes(1);
    expect(onInvestigate).toHaveBeenCalledWith("/dashboard/rev-intell?finding=finding-1");
  });

  it("investigates from the drawer footer with the exact finding route", () => {
    const onInvestigate = vi.fn();
    render(
      <PriorityFindingCard
        finding={primaryFinding()}
        rank={1}
        isPrimary
        onInvestigate={onInvestigate}
      />,
    );

    const dialog = openDrawer();
    fireEvent.click(within(dialog).getByRole("button", { name: "Ask Rev about this finding" }));
    expect(onInvestigate).toHaveBeenCalledTimes(1);
    expect(onInvestigate).toHaveBeenCalledWith("/dashboard/rev-intell?finding=finding-1");
  });

  it("uses Investigate with Rev for secondary cards while preserving backend labels", () => {
    const onInvestigate = vi.fn();
    const { rerender } = render(
      <PriorityFindingCard
        finding={primaryFinding({
          next_step: { label: "Investigate with Rev", route: "/dashboard/rev-intell?finding=finding-1" },
        })}
        rank={2}
        isPrimary={false}
        onInvestigate={onInvestigate}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Investigate with Rev" }));
    expect(onInvestigate).toHaveBeenCalledWith("/dashboard/rev-intell?finding=finding-1");

    rerender(
      <PriorityFindingCard
        finding={primaryFinding({
          next_step: { label: "Investigate", route: "/dashboard/rev-intell?finding=finding-1" },
        })}
        rank={2}
        isPrimary={false}
        onInvestigate={onInvestigate}
      />,
    );
    expect(screen.getByRole("button", { name: "Investigate" })).toBeInTheDocument();
  });

  it("navigates on card body click but not on button interaction", () => {
    const onInvestigate = vi.fn();
    render(
      <PriorityFindingCard
        finding={primaryFinding()}
        rank={1}
        isPrimary
        onInvestigate={onInvestigate}
      />,
    );

    fireEvent.click(screen.getByText("Checkout conversion dropped sharply"));
    expect(onInvestigate).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "View full details" }));
    expect(onInvestigate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("renders ranks zero-padded without padding past two digits", () => {
    const { rerender } = render(
      <PriorityFindingCard finding={primaryFinding()} rank={9} isPrimary={false} onInvestigate={() => {}} />,
    );
    expect(screen.getByText("09")).toBeInTheDocument();
    rerender(
      <PriorityFindingCard finding={primaryFinding()} rank={12} isPrimary={false} onInvestigate={() => {}} />,
    );
    expect(screen.getByText("12")).toBeInTheDocument();
  });

  it("gives the top item the primary CTA and every other row the quiet secondary style", () => {
    const { unmount } = render(
      <PriorityFindingCard finding={primaryFinding()} rank={1} isPrimary onInvestigate={() => {}} />,
    );
    const primaryCta = screen.getByRole("button", { name: "Ask Rev about this" });
    // Gradient declarations do not survive jsdom's CSS parser, so the
    // primary-only CTA shadow + white text pin the primary treatment.
    expect(primaryCta.getAttribute("style") ?? "").toContain("31, 6, 172");
    expect(primaryCta.className).toContain("text-white");
    unmount();

    render(
      <PriorityFindingCard
        finding={primaryFinding({
          next_step: { label: "Investigate with Rev", route: "/dashboard/rev-intell?finding=finding-1" },
        })}
        rank={2}
        isPrimary={false}
        onInvestigate={() => {}}
      />,
    );
    const secondaryCta = screen.getByRole("button", { name: "Investigate with Rev" });
    expect(secondaryCta.getAttribute("style")).toBeNull();
    expect(secondaryCta.className).toContain("border-line");
    expect(secondaryCta.className).not.toContain("text-white");
  });

  it("uses a borderless queue row with a primary accent rail", () => {
    const { container } = render(
      <PriorityFindingCard finding={primaryFinding()} rank={1} isPrimary onInvestigate={() => {}} />,
    );
    const surface = container.querySelector("article > div") as HTMLElement;
    // Rows share one queue surface; the primary item is marked by a brand
    // accent rail instead of another nested card border.
    expect(surface.className).toContain("border-l-[3px]");
    expect(surface.className).toContain("border-l-brand");
    expect(surface.className).toContain("bg-veil/60");
    expect(surface.className).not.toContain("rounded-xl");
  });

  it("passes axe-core checks for primary and secondary severities", async () => {
    for (const severity of ["critical", "high", "medium", "low"] as const) {
      const { container, unmount } = render(
        <PriorityFindingCard
          finding={primaryFinding({ severity })}
          rank={1}
          isPrimary
          onInvestigate={() => {}}
        />,
      );
      const results = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
      expect(results.violations).toEqual([]);
      unmount();
    }
  });

  it("renders COGS-adjusted true margin impact on the row and full Margin Lens inside the drawer", () => {
    const withMargin = primaryFinding({
      margin_impact: {
        status: "verified",
        source: "shopify_unit_costs",
        truth_status: "verified_shopify_unit_costs",
        currency: "USD",
        gross_sales_low: 650,
        gross_sales_likely: 750,
        gross_sales_high: 850,
        margin_low: 260,
        margin_likely: 300,
        margin_high: 340,
        headline_amount: 260,
        contribution_margin_low: 210,
        gross_margin_pct: 40,
        contribution_margin_pct: 32.3,
        cogs_coverage_pct: 95,
        note: "Adjusted from gross sales using 40% store gross margin (95% COGS coverage).",
      },
    });
    render(<PriorityFindingCard finding={withMargin} rank={1} isPrimary onInvestigate={() => {}} />);

    expect(screen.getByText(/True margin impact: \$260\.00 \(40% margin\)/)).toBeInTheDocument();

    const dialog = openDrawer();
    const drawer = within(dialog);
    const lens = drawer.getByLabelText("COGS Margin Lens");
    expect(within(lens).getByText("Gross Sales Exposure")).toBeInTheDocument();
    expect(within(lens).getByText("True Margin Impact")).toBeInTheDocument();
    expect(within(lens).getByText("$260.00")).toBeInTheDocument();
    expect(within(lens).getByText(/40% gross margin · 95% COGS coverage/)).toBeInTheDocument();
  });
});
