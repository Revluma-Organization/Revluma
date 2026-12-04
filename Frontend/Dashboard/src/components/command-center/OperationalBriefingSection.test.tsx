import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import axe from "axe-core";
import { OperationalBriefingSection } from "./OperationalBriefingSection";
import { ccFixture, ccMetric } from "@/test/commandCenterFixtures";
import { businessHealthFixture } from "@/test/businessHealthFixtures";
import type { CommandCenterData } from "./types";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("react-router-dom", async (original) => ({
  ...(await original<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}));

const NOW = new Date("2026-11-08T12:00:00Z");

afterEach(() => {
  cleanup();
  navigate.mockReset();
});

function baseBriefingData(overrides: Partial<CommandCenterData> = {}): CommandCenterData {
  const base = ccFixture();
  return {
    ...base,
    context: {
      ...base.context,
      store: {
        id: "store-1",
        name: "acme-apparel.myshopify.com",
        shop_domain: "acme-apparel.myshopify.com",
        platform: "shopify",
        iana_timezone: "America/New_York",
      },
      reporting_period: {
        kind: "last_7_days",
        label: "Last 7 days",
        days: 7,
        timezone: "America/New_York",
        timezone_verified: true,
        note: "Rolling 7-day window in America/New_York.",
      },
      comparison_period: {
        kind: "previous_7_days",
        label: "Previous 7 days",
        timezone: "America/New_York",
        comparability: "same_metric_definition",
      },
    },
    business_state: {
      ...base.business_state,
      generated_at: "2026-11-08T11:55:00Z",
      data_freshness_at: "2026-11-08T11:40:00Z",
      presentation_status: "current",
      computation_status: "complete",
    },
    briefing: {
      ...base.briefing,
      headline: "Sales held steady while checkout traffic drifted.",
      summary:
        "You made $2,140 across 18 orders today. Traffic was healthy but fewer visitors than usual finished a purchase.",
      generated_at: "2026-11-08T11:55:00Z",
      previous_generated_at: "2026-11-08T06:00:00Z",
      has_previous_briefing: true,
      assessment: {
        state: "normal",
        label: "No major issue established",
        data_quality: "verified",
        data_quality_label: "Evidence verified",
      },
      featured_intelligence: {
        status: "empty",
        empty_state: "no_new_findings",
        item: null,
      },
      recent_developments: {
        empty_state: "no_changes",
        items: [],
      },
    },
    ...overrides,
  };
}

function withDevelopments(
  items: Array<Record<string, unknown>>,
  overrides: Partial<CommandCenterData> = {},
): CommandCenterData {
  const data = baseBriefingData(overrides);
  return {
    ...data,
    briefing: {
      ...data.briefing,
      recent_developments: { empty_state: null, items },
    } as CommandCenterData["briefing"],
  };
}

function development(extra: Record<string, unknown> = {}) {
  return {
    id: "dev-1",
    category: "sales",
    lifecycle: "new",
    title: "Sales reached $2,000 today",
    explanation: "Orders placed today totalled more than $2,000 for the first time this week.",
    occurred_at: "2026-11-08T10:00:00Z",
    finding_id: null,
    route: null,
    action_label: null,
    ...extra,
  };
}

function renderBriefing(
  data: CommandCenterData,
  extra: Partial<React.ComponentProps<typeof OperationalBriefingSection>> = {},
) {
  return render(
    <MemoryRouter initialEntries={["/dashboard/overview"]}>
      <OperationalBriefingSection data={data} nowOverride={NOW} {...extra} />
    </MemoryRouter>,
  );
}

describe("Today's brief", () => {
  it("is titled Today's brief and dated, not titled after a briefing run", () => {
    renderBriefing(baseBriefingData());

    expect(screen.getByRole("heading", { name: "Today\u2019s Brief", level: 2 })).toBeInTheDocument();
    // Date, reporting period and store timezone share one line so the header
    // stays to two rows at every width.
    expect(screen.getByText(/Sunday 8 November/)).toBeInTheDocument();
    // The timezone is named but not as a database slug.
    expect(screen.getByText(/America\/New York/)).toBeInTheDocument();
  });

  it("puts the Quick summary in its own card nested inside the brief card", () => {
    const { container } = renderBriefing(baseBriefingData());

    const quickSummary = screen.getByRole("heading", { name: "Executive summary", level: 3 });
    const block = quickSummary.closest("div[aria-labelledby='quick-summary-heading']");
    expect(block).toBeTruthy();

    // It is a genuine card: its own surface, border and radius.
    expect(block!.className).toMatch(/\bborder\b/);
    expect(block!.className).toMatch(/\brounded-lg\b/);

    // And it is nested inside the brief's outer card rather than being a sibling panel.
    const briefCard = screen
      .getByRole("heading", { name: "Today\u2019s Brief", level: 2 })
      .closest("div.rounded-2xl");
    expect(briefCard).toBeTruthy();
    expect(briefCard!.contains(block)).toBe(true);
    expect(container.querySelectorAll(".rounded-2xl")).toHaveLength(1);
  });

  it("keeps the developments list below the summary card, never inside it", () => {
    renderBriefing(
      withDevelopments([
        development({ id: "d1", title: "Sales reached $2,000 today" }),
        development({ id: "d2", title: "Most visitors stopped at checkout", lifecycle: "ongoing" }),
      ]),
    );

    const block = screen
      .getByRole("heading", { name: "Executive summary", level: 3 })
      .closest("div[aria-labelledby='quick-summary-heading']")!;

    const developmentTitle = screen.getByText("Sales reached $2,000 today");
    expect(block.contains(developmentTitle)).toBe(false);
    expect(within(block).queryByText("What changed")).not.toBeInTheDocument();
    expect(screen.getByText("What changed")).toBeInTheDocument();

    // The list follows the summary in document order.
    expect(
      block.compareDocumentPosition(developmentTitle) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows at most three developments and puts the rest behind View full brief", () => {
    renderBriefing(
      withDevelopments([
        development({ id: "d1", title: "Development one" }),
        development({ id: "d2", title: "Development two" }),
        development({ id: "d3", title: "Development three" }),
        development({ id: "d4", title: "Development four" }),
        development({ id: "d5", title: "Development five" }),
      ]),
    );

    expect(screen.getByText("Development one")).toBeInTheDocument();
    expect(screen.getByText("Development three")).toBeInTheDocument();
    expect(screen.queryByText("Development four")).not.toBeInTheDocument();
    expect(screen.queryByText("Development five")).not.toBeInTheDocument();

    const disclosure = screen.getByRole("button", { name: "View full brief (2 more)" });
    expect(disclosure).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(disclosure);
    expect(screen.getByText("Development four")).toBeInTheDocument();
    expect(screen.getByText("Development five")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show fewer" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("orders new developments ahead of ongoing and resolved ones", () => {
    const { container } = renderBriefing(
      withDevelopments([
        development({ id: "r1", title: "Resolved thing", lifecycle: "resolved" }),
        development({ id: "o1", title: "Ongoing thing", lifecycle: "ongoing" }),
        development({ id: "n1", title: "New thing", lifecycle: "new" }),
      ]),
    );

    const rows = Array.from(container.querySelectorAll("li")).map((n) => n.textContent ?? "");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("New thing");
    expect(rows[1]).toContain("Ongoing thing");
    expect(rows[2]).toContain("Resolved thing");
  });

  it("labels each development with its own kind so not every entry reads as a problem", () => {
    renderBriefing(
      withDevelopments([
        development({ id: "n1", title: "New thing", lifecycle: "new" }),
        development({ id: "o1", title: "Ongoing thing", lifecycle: "ongoing" }),
        development({ id: "r1", title: "Resolved thing", lifecycle: "resolved" }),
      ]),
    );

    expect(screen.getByText("New")).toBeInTheDocument();
    expect(screen.getByText("Ongoing")).toBeInTheDocument();
    expect(screen.getByText("Resolved")).toBeInTheDocument();
  });

  it("marks New as recency rather than danger, so a calm day does not look alarming", () => {
    renderBriefing(
      withDevelopments([
        development({ id: "n1", title: "Sales reached $2,000 today", lifecycle: "new" }),
        development({ id: "n2", title: "Three refunds came through", lifecycle: "new" }),
      ]),
    );

    for (const badge of screen.getAllByText("New")) {
      // Violet (brand), never the amber/warning family.
      expect(badge.className).toMatch(/brand/);
      expect(badge.className).not.toMatch(/warning|danger|amber/);
    }
  });

  it("does not repeat today's date under every development", () => {
    renderBriefing(
      withDevelopments([
        development({ id: "today", occurred_at: "2026-11-08T10:00:00Z" }),
      ]),
    );

    // The card is already headed with the date; a same-day row adds nothing.
    expect(screen.queryByText(/^Nov 8$/)).not.toBeInTheDocument();
  });

  it("never renders system plumbing or backend vocabulary", () => {
    renderBriefing(
      withDevelopments([
        development({ id: "s1", title: "Shopify store synced" }),
        development({ id: "s2", title: "Webhook delivery backfilled" }),
        development({ id: "b1", title: "Sales reached $2,000 today" }),
      ]),
    );

    expect(screen.queryByText(/synced/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/webhook/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/backfill/i)).not.toBeInTheDocument();
    expect(screen.getByText("Sales reached $2,000 today")).toBeInTheDocument();

    // None of the old technical panels survive anywhere in the card.
    for (const banned of [
      "Evidence & data coverage",
      "Operational data health",
      "How this briefing was prepared",
      "Store ID",
      "Source keys",
    ]) {
      expect(screen.queryByText(banned)).not.toBeInTheDocument();
    }
  });

  it("shows revenue, orders and units without inventing a comparison", () => {
    const data = baseBriefingData({
      metrics: [
        ccMetric({ id: "net_sales_today", label: "Net sales today", value: 2140, unit: "money", currency: "USD" }),
        ccMetric({ id: "orders_today", label: "Orders today", value: 18, unit: "count" }),
        ccMetric({ id: "units_sold_today", label: "Units sold today", value: 26, unit: "count" }),
      ],
    });
    renderBriefing(data);

    const summary = screen
      .getByRole("heading", { name: "Executive summary", level: 3 })
      .closest("div[aria-labelledby='quick-summary-heading']")!;

    // The human assessment still leads the summary; it is not replaced by data.
    expect(within(summary).getByText("Sales held steady while checkout traffic drifted.")).toBeInTheDocument();
    expect(within(summary).getByText("$2,140")).toBeInTheDocument();
    expect(within(summary).getByText("18")).toBeInTheDocument();
    expect(within(summary).getByText("26")).toBeInTheDocument();
    expect(within(summary).getByText("Revenue")).toBeInTheDocument();
    expect(within(summary).getByText("Orders")).toBeInTheDocument();
    expect(within(summary).getByText("Units sold")).toBeInTheDocument();
    // Never a computed percentage change.
    expect(within(summary).queryByText(/%/)).not.toBeInTheDocument();
  });

  it("omits figures it cannot verify, and never shows an unverified zero", () => {
    const data = baseBriefingData({
      metrics: [
        ccMetric({ id: "net_sales_today", value: 0, zero_semantics: "unverified_zero_withheld" }),
        ccMetric({ id: "orders_today", value: null, availability: "unavailable", availability_reason: "not connected" }),
        ccMetric({ id: "units_sold_today", value: 12, unit: "count" }),
      ],
    });
    renderBriefing(data);

    const summary = screen
      .getByRole("heading", { name: "Executive summary", level: 3 })
      .closest("div[aria-labelledby='quick-summary-heading']")!;

    expect(within(summary).getByText("12")).toBeInTheDocument();
    expect(within(summary).queryByText("Revenue")).not.toBeInTheDocument();
    expect(within(summary).queryByText("Orders")).not.toBeInTheDocument();
    expect(within(summary).queryByText("$0")).not.toBeInTheDocument();
  });

  it("says nothing meaningful changed rather than filling the card", () => {
    renderBriefing(baseBriefingData());

    expect(
      screen.getByText(
        "No significant new issue has been verified in the available data. We'll say so here when that changes.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /View full brief/ })).not.toBeInTheDocument();
  });

  it("does not claim a quiet day when the data simply could not be read", () => {
    const data = baseBriefingData();
    data.briefing = {
      ...data.briefing,
      assessment: {
        state: "insufficient_evidence",
        label: "Insufficient evidence",
        data_quality: "insufficient",
        data_quality_label: "Insufficient evidence",
      },
      no_findings_note: "We could not read enough of your store's data to brief you today.",
    };

    renderBriefing(data);

    expect(
      screen.getByText("We could not read enough of your store's data to brief you today."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/No significant new issue has been verified/)).not.toBeInTheDocument();
    expect(
      screen.getByText("Nothing to report until the store's data can be read again."),
    ).toBeInTheDocument();
  });

  it("keeps the review-priority link without repeating the priority finding's title", () => {
    const priority = {
      id: "priority-1",
      title: "Top priority revenue shift",
      category: "sales_revenue",
      severity: "high",
      priority: { score: 90, rank: 1, tie: null },
    };
    const data = baseBriefingData({
      priority_finding: priority,
      findings: [priority],
    } as unknown as Partial<CommandCenterData>);

    renderBriefing(data);

    // The recommendation is the single next focus. With a priority finding
    // present it routes to that finding, never to a generic in-page anchor,
    // and it appears exactly once in the card.
    expect(screen.getAllByText("Investigate next")).toHaveLength(1);
    expect(screen.getByRole("button", { name: /Investigate with Rev/ })).toBeInTheDocument();
    // The finding's own title is never repeated as the brief headline, because
    // the same string already names the top-priority card further up the page.
    expect(screen.queryByRole("heading", { name: "Top priority revenue shift" })).not.toBeInTheDocument();
  });

  it("navigates to Rev Intelligence from a development that has a route", () => {
    renderBriefing(
      withDevelopments([
        development({
          id: "d1",
          title: "Refund value increased",
          route: "/dashboard/rev-intell?finding=01234567-89ab-cdef-0123-456789abcdef",
          action_label: "Take a closer look",
        }),
      ]),
    );

    fireEvent.click(screen.getByRole("button", { name: /Refund value increased/ }));
    expect(navigate).toHaveBeenCalledWith(
      expect.stringContaining("finding=01234567-89ab-cdef-0123-456789abcdef"),
    );
  });

  it("refreshes only after the backend settles, and never on a duplicate click", () => {
    const onRefresh = vi.fn();
    const data = baseBriefingData();
    const { rerender } = renderBriefing(data, { onRefresh, refreshing: true });

    expect(screen.getByRole("button", { name: "Updating today's brief…" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Updating today's brief…" }));
    expect(onRefresh).not.toHaveBeenCalled();

    rerender(
      <MemoryRouter initialEntries={["/dashboard/overview"]}>
        <OperationalBriefingSection
          data={data}
          nowOverride={NOW}
          onRefresh={onRefresh}
          refreshing={false}
        />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Update today's brief" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    rerender(
      <MemoryRouter initialEntries={["/dashboard/overview"]}>
        <OperationalBriefingSection
          data={data}
          nowOverride={NOW}
          onRefresh={onRefresh}
          refreshing
        />
      </MemoryRouter>,
    );
    rerender(
      <MemoryRouter initialEntries={["/dashboard/overview"]}>
        <OperationalBriefingSection
          data={data}
          nowOverride={NOW}
          onRefresh={onRefresh}
          refreshing={false}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText("Updated")).toBeInTheDocument();
  });


  it("shows a supported comparison from business health, with the direction that is actually good", () => {
    const data = baseBriefingData({
      business_health: businessHealthFixture({
        indicators: [
          {
            id: "revenue_health",
            category: "revenue",
            status: "attention",
            data_quality: "complete",
            title: "Revenue health",
            explanation: "Revenue is down versus the comparison period.",
            value: 42510,
            comparison_value: 44840,
            change_pct: -5.2,
            metric_definition: "Net sales after refunds.",
            currency: "USD",
            reporting_period: { label: "Last 7 days", start: null, end: null },
            comparison_period: { label: "Previous 7 days", start: null, end: null },
            timezone: "UTC",
            source_evidence: ["orders"],
            last_verified_at: null,
            freshness: "complete",
            coverage: { complete: true, data_quality: "complete", reason: "", domains: [] },
            confidence: null,
            limitations: [],
            next_step: null,
            status_changed_at: "2026-11-08T12:00:00Z",
            value_components: null,
          },
        ],
        reporting_period: {
          current: { label: "Last 7 days", start: null, end: null },
          comparison: { label: "Previous 7 days", start: null, end: null },
          timezone: "UTC",
          period_basis: "rolling_7d_utc",
        },
      }),
    });
    renderBriefing(data);

    const summary = screen
      .getByRole("heading", { name: "Executive summary", level: 3 })
      .closest("div[aria-labelledby='quick-summary-heading']")!;

    // The backend computed −5.2%; we render its words, not our own maths.
    expect(within(summary).getByText("−5.2% vs previous 7 days")).toBeInTheDocument();
    // 42,510 abbreviates at 5 digits; the exact figure must stay reachable.
    expect(within(summary).getByTitle("$42,510")).toBeInTheDocument();
  });

  it("never shows a comparison when coverage is incomplete or the baseline is zero", () => {
    const indicator = (extra: Record<string, unknown>) => ({
      id: "revenue_health",
      category: "revenue",
      status: "insufficient_history",
      data_quality: "partial",
      title: "Revenue health",
      explanation: "Revenue coverage is partial; a business state is not asserted.",
      value: 1000,
      comparison_value: 500,
      change_pct: 100,
      metric_definition: null,
      currency: "USD",
      reporting_period: { label: "Last 7 days", start: null, end: null },
      comparison_period: { label: "Previous 7 days", start: null, end: null },
      timezone: "UTC",
      source_evidence: [],
      last_verified_at: null,
      freshness: "partial",
      coverage: { complete: false, data_quality: "partial", reason: "", domains: [] },
      confidence: null,
      limitations: [],
      next_step: null,
      status_changed_at: "2026-11-08T12:00:00Z",
      value_components: null,
      ...extra,
    });

    const { unmount } = renderBriefing(
      baseBriefingData({
        business_health: businessHealthFixture({
          indicators: [indicator({})],
        }),
      }),
    );
    // Incomplete coverage: the figure is context, not a trend.
    expect(screen.getByText("Limited coverage")).toBeInTheDocument();
    expect(screen.queryByText(/vs previous 7 days/)).not.toBeInTheDocument();
    unmount();

    renderBriefing(
      baseBriefingData({
        business_health: businessHealthFixture({
          indicators: [
            indicator({ data_quality: "complete", coverage: { complete: true, data_quality: "complete", reason: "", domains: [] }, comparison_value: 0 }),
          ],
        }),
      }),
    );
    // A change from a zero baseline is undefined, never "+∞%" or "+100%".
    expect(screen.queryByText(/vs previous 7 days/)).not.toBeInTheDocument();
  });

  it("recommends the backend's priority finding rather than inventing its own", () => {
    const priority = {
      id: "11111111-2222-3333-4444-555555555555",
      title: "Checkout completion fell",
      description: "Completed checkouts fell 18% versus the comparison period.",
      category: "conversion_purchasing",
      severity: "high",
      investigation: { finding_id: "11111111-2222-3333-4444-555555555555", route: "/dashboard/rev-intell?finding=11111111-2222-3333-4444-555555555555" },
      confidence: { classification: "high", rationale: [], numerical_score: null },
      limitations: [],
      recommendation: { rationale: "Checkout friction compounds quickly.", expected_result: null },
    };
    renderBriefing(
      baseBriefingData({
        priority_finding: priority,
        findings: [priority],
      } as unknown as Partial<CommandCenterData>),
    );

    expect(screen.getByText("Investigate next")).toBeInTheDocument();
    // The reason is the finding's own description, not re-written here.
    expect(
      screen.getByText("Completed checkouts fell 18% versus the comparison period."),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Investigate with Rev/ }));
    expect(navigate).toHaveBeenCalledWith(
      expect.stringContaining("finding=11111111-2222-3333-4444-555555555555"),
    );
  });

  it("says nothing needs investigating rather than manufacturing a task", () => {
    renderBriefing(baseBriefingData());

    expect(screen.getByText("No specific issue to investigate")).toBeInTheDocument();
    expect(screen.getByText("Nothing currently requires investigation")).toBeInTheDocument();
  });

  it("shows why a development matters only when the backend authored a rationale", () => {
    const finding = {
      id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      title: "Refund value increased",
      description: "Refund totals rose versus the comparison period.",
      category: "business_performance",
      severity: "medium",
      confidence: { classification: "moderate", rationale: [], numerical_score: null },
      limitations: ["Refunds may lag the original order by several days."],
      recommendation: { rationale: "Rising refunds can indicate a sizing or quality issue.", expected_result: null },
    };
    renderBriefing(
      withDevelopments(
        [
          development({
            id: "d1",
            title: "Refund value increased",
            finding_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
          }),
        ],
        { findings: [finding] } as unknown as Partial<CommandCenterData>,
      ),
    );

    // Collapsed: the rationale stays out of the 10-second read.
    expect(screen.queryByText(/Why it matters/)).not.toBeInTheDocument();

    // With a single development there is nothing hidden, but the rationale is
    // still reachable — the disclosure offers "why this matters" instead of
    // pretending there is more of the list.
    fireEvent.click(screen.getByRole("button", { name: /Why this matters/ }));
    expect(screen.getByText(/Rising refunds can indicate a sizing or quality issue/)).toBeInTheDocument();
    expect(screen.getByText(/Refunds may lag the original order by several days/)).toBeInTheDocument();
    expect(screen.getByText("Moderate confidence")).toBeInTheDocument();
  });

  it("passes automated axe-core structural accessibility checks", async () => {
    const { container } = renderBriefing(
      withDevelopments([
        development({ id: "d1" }),
        development({ id: "d2", title: "Most visitors stopped at checkout", lifecycle: "ongoing" }),
      ]),
    );

    const results = await axe.run(container, {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });
});

describe("Today's Brief — figures and header", () => {
  it("never surfaces a reporting-period slug as merchant copy", () => {
    const data = baseBriefingData();
    data.context = {
      ...data.context,
      reporting_period: {
        kind: "current_and_previous_utc_day",
        timezone: "UTC",
        note: "",
      } as never,
    };
    renderBriefing(data);

    expect(document.body.textContent).not.toMatch(/current_and_previous_utc_day/);
    expect(document.body.textContent).not.toMatch(/current and previous utc day/i);
    // Humanised instead: "Today" appears in the header context line.
    expect(screen.getAllByText(/Today/).length).toBeGreaterThan(0);
  });

  it("keeps the exact figure reachable when the display value is abbreviated", () => {
    renderBriefing(
      baseBriefingData({
        business_health: businessHealthFixture({
          indicators: [
            {
              ...businessHealthFixture().indicators[0],
              id: "revenue_health",
              category: "revenue",
              data_quality: "complete",
              value: 42510,
              comparison_value: 44840,
              change_pct: -5.2,
              currency: "USD",
              coverage: { complete: true, data_quality: "complete", reason: "", domains: [] },
            },
          ],
        }),
      }),
    );

    const summary = screen
      .getByRole("heading", { name: "Executive summary", level: 3 })
      .closest("div[aria-labelledby='quick-summary-heading']")!;
    // Abbreviated for the strip, exact in the title.
    expect(within(summary).getByText("$42.5K")).toBeInTheDocument();
    expect(within(summary).getByTitle("$42,510")).toBeInTheDocument();
  });

  it("lists every development when the full brief is expanded, in lifecycle order", () => {
    renderBriefing(
      withDevelopments([
        development({ id: "r1", title: "Resolved thing", lifecycle: "resolved" }),
        development({ id: "o1", title: "Ongoing thing", lifecycle: "ongoing" }),
        development({ id: "n1", title: "New thing one", lifecycle: "new" }),
        development({ id: "n2", title: "New thing two", lifecycle: "new" }),
      ]),
    );

    expect(screen.getByRole("button", { name: /View full brief/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /View full brief/ }));

    const list = document.getElementById("brief-full-list");
    expect(list).toBeTruthy();
    const text = list!.textContent ?? "";
    // Four developments, three visible, so the expanded block holds exactly
    // the fourth — the oldest (resolved) row after lifecycle ordering.
    expect(text).toContain("Resolved thing");
    expect(text).not.toContain("New thing one");
  });

  it("keeps development rows keyboard reachable and labelled", () => {
    renderBriefing(
      withDevelopments([
        development({
          id: "d1",
          title: "Refund value increased",
          route: "/dashboard/rev-intell?finding=01234567-89ab-cdef-0123-456789abcdef",
          action_label: "Examine finding",
        }),
      ]),
    );

    const row = screen.getByRole("button", { name: /Refund value increased/ });
    // A real button, focusable, with the action label inside its name.
    expect(row.tagName).toBe("BUTTON");
    expect(row).not.toHaveAttribute("tabindex", "-1");
    row.focus();
    expect(row).toHaveFocus();
  });
});
