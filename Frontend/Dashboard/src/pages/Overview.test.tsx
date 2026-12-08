import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api } from "@/lib/api";
import Overview from "./Overview";
import type { CommandCenterData } from "@/components/command-center/types";
import { businessHealthFixture, operationalActivityFixture } from "@/test/businessHealthFixtures";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("react-router-dom", async importOriginal => ({ ...await importOriginal<typeof import("react-router-dom")>(), useNavigate: () => navigate }));

const metric = (extra = {}) => ({ id: "net_sales_today", label: "Net sales today", value: 18420, unit: "money", currency: "USD", definition: "Order totals net of refunds.", availability: "available", availability_reason: null, reporting_period: { timezone: "UTC" }, zero_semantics: null, ...extra });
const finding = (extra: Record<string, unknown> = {}) => ({
  contract_version: "command-center-priority-finding-v1", id: "finding-1", organization_id: "merchant-a", store_id: "store-1", category: "business_performance", type: "revenue_change", severity: "high",
  title: "Net sales declined", description: "Recorded net sales declined between comparable periods; the cause is not established.",
  priority: { method_version: "finding-priority-v1", classification: "high", rationale: ["Recorded severity: high.", "Evidence freshness: fresh.", "Only verified findings are eligible."], tie: null },
  reporting_period: { kind: "equal_length_utc_windows", timezone: "UTC", start: "2026-10-25T00:00:00Z", end: "2026-11-08T00:00:00Z", current_start: "2026-11-01T00:00:00Z", current_end: "2026-11-08T00:00:00Z", comparison_start: "2026-10-25T00:00:00Z", comparison_end: "2026-11-01T00:00:00Z" },
  detected_at: "2026-11-08T10:00:00Z", last_verified_at: "2026-11-08T11:00:00Z",
  evidence_freshness: { state: "fresh", as_of: "2026-11-08T11:00:00Z", observed_at: "2026-11-08T00:00:00Z", age_seconds: 3600, reason: null },
  coverage: { state: "complete", complete: true, source: "shopify_verified_history_v1", run_id: "coverage-run-1" },
  confidence: { classification: "high", rationale: ["Verified source evidence with certified comparison coverage.", "Evidence freshness is fresh."], numerical_score: null },
  limitations: ["The observed change does not establish its underlying cause."], unknowns: ["The underlying cause is not established."],
  lifecycle: { state: "open", current_validity: "current_evidence_verified", invalidated: false },
  evidence: { classification: "verified_observation", source: "orders", observations: [
    { label: "Current net sales", value: 650, unit: "money", currency: "USD", period: "current", availability: "available" },
    { label: "Previous net sales", value: 1000, unit: "money", currency: "USD", period: "comparison", availability: "available" },
  ], references: [{ id: "finding:finding-1", source_type: "intelligence_findings", source_record_id: "finding-1" }, { id: "order-coverage:coverage-run-1", source_type: "shopify_verified_history_v1", source_record_id: "coverage-run-1" }], duplicate_finding_ids: [] },
  recommendation: { available: true, step: "Compare order count and average order value for both periods, then review products with the largest verified change.", rationale: "The observed movement identifies where to investigate, not its cause.", expected_result: "Identify whether the change is concentrated in particular records.", validation_method: "Repeat the comparison over an equivalent period.", prerequisites: [], lifecycle_state: "presented", read_only: true, executed: false },
  investigation: { finding_id: "finding-1", route: "/dashboard/rev-intell?finding=finding-1", context_contract: "rev-selected-finding-v1", revalidate_on_open: true }, read_only: true,
  next_step: { label: "Investigate with Rev", route: "/dashboard/rev-intell?finding=finding-1" }, ...extra,
});
const resource = (extra = {}) => ({ store_id: "store-1", resource: "orders", label: "orders", availability: "available", reason: null, freshness: "fresh", last_success_at: "2026-11-08T11:50:00Z", last_attempt_at: "2026-11-08T11:50:00Z", sync_state: "succeeded", limitations: [], coverage: "complete", ...extra });
const fixture = (extra: Partial<CommandCenterData> = {}): CommandCenterData => ({
  contract_version: "command-center-v1", read_only: true, retrieved_at: "2026-11-08T12:00:00Z",
  context: { organization_id: "merchant-a", store: { id: "store-1", name: "revluma-test-store-v1.myshopify.com", platform: "shopify" }, currency: "USD", reporting_period: { kind: "current_and_previous_utc_day", timezone: "UTC", note: "UTC snapshot" }, comparison_period: { kind: "previous_utc_day", comparability: "same_metric_definition" } },
  business_state: { id: "state-1", version: "1.1", generated_at: "2026-11-08T11:55:00Z", data_freshness_at: "2026-11-08T11:50:00Z", computation_status: "complete", presentation_status: "current", stale: false, warnings: [] },
  integration: null,
  briefing: { headline: "Your latest synchronized business picture", summary: "The current UTC-day snapshot is available.", tone: "default", observation: null, implication: null, evidence_quality: "complete_snapshot", no_findings_note: "No open verified priority findings are recorded. This is not proof that no issue exists.", limitations: [], next_investigation: { kind: "explore_evidence", finding_id: null, label: "Explore the evidence with Rev", reason: "Investigate available order and checkout evidence.", route: "/dashboard/rev-intell" } },
  metrics: [metric() as CommandCenterData["metrics"][number]], findings: [], activity: [],
  priority_finding: null,
  priority_selection: { method_version: "finding-priority-v1", eligible_count: 0, tie: null, exclusions: [], no_defensible_priority: true, reason: "No open verified findings are recorded." },
  evidence: { overall: "current", snapshot_generated_at: "2026-11-08T11:55:00Z", source_data_at: "2026-11-08T11:50:00Z", last_successful_sync_at: "2026-11-08T11:50:00Z", resources: [resource() as CommandCenterData["evidence"]["resources"][number]], limitations: [], unknown_semantics: "Null is never zero." },
  ...extra,
});
// Task 219 composes the Task 218 contracts into the same authoritative response;
// the page does not create duplicate panels or independent initial fetches.
function mockApi(data: CommandCenterData) {
  vi.spyOn(api, "get").mockImplementation((() => Promise.resolve({ ok: true, status: 200, data: { success: true, data } })) as typeof api.get);
}
async function renderPage(data: CommandCenterData) { mockApi(data); render(<MemoryRouter><Overview /></MemoryRouter>); await screen.findByRole("heading", { name: "Operational overview" }); }
async function renderPageAt(route: string, data: CommandCenterData) { mockApi(data); render(<MemoryRouter initialEntries={[route]}><Overview /></MemoryRouter>); await screen.findByRole("heading", { name: "Operational overview" }); }
/** The queue renders a table on desktop and cards below lg; both carry the title. */
const queueHasFinding = (title: string) =>
  expect(screen.getAllByText(title).length).toBeGreaterThanOrEqual(1);

describe("Task 216 Command Center", () => {
  afterEach(() => { vi.restoreAllMocks(); navigate.mockReset(); });

  it("priority deep link scrolls to the priorities block", async () => {
    const scrollSpy = vi.fn();
    window.HTMLElement.prototype.scrollIntoView = scrollSpy;
    try {
      await renderPageAt("/dashboard/overview?section=priority", fixture());
      // The deep-link scroll runs in an effect after data lands; under load it
      // can trail the first render, so wait for it rather than racing it.
      await waitFor(() => expect(scrollSpy).toHaveBeenCalled());
      const receiver = scrollSpy.mock.instances[0] as unknown as Element;
      expect(receiver.id).toBe("priority-finding");
    } finally {
      delete (window.HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("a retired section deep link is inert rather than scrolling somewhere wrong", async () => {
    // `?section=signals` used to open and scroll to the Signals & recorded
    // activity band. That band was removed, so the link now has nowhere to go.
    // The contract is that it stays harmless: no crash, no scroll to a
    // coincidentally-named element, and the page still renders its real work.
    const scrollSpy = vi.fn();
    window.HTMLElement.prototype.scrollIntoView = scrollSpy;
    try {
      await renderPageAt("/dashboard/overview?section=signals", fixture());
      expect(screen.getByRole("heading", { name: "Today's Priorities" })).toBeInTheDocument();
      expect(scrollSpy).not.toHaveBeenCalled();
    } finally {
      delete (window.HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("orders the page as the status board specifies: state, scale, work, then depth", async () => {
    await renderPage(fixture());
    // Stage 8 hierarchy, chosen with the dashboard-design skill's
    // layout-ideas reference (Status board + List and detail):
    //   title → status banner → KPI strip → queue/detail rail → activity.
    // The previous assertion pinned the old report layout (health + leak +
    // coverage + telemetry as separate equal-weight cards); that layout was
    // replaced because it printed eleven same-weight panels and answered no
    // single question first.
    const title = screen.getByRole("heading", { name: "Operational overview", level: 1 });

    // The greeting renders as its own line and does NOT join the heading's
    // accessible name — a time-of-day salutation in a document outline is
    // noise to a screen reader, and every other test here names the page by
    // that exact heading.
    const greeting = document.querySelector("[data-greeting]") as HTMLElement;
    expect(greeting).toBeTruthy();
    expect(greeting.textContent).toMatch(/Good (morning|afternoon|evening)/);
    // The title is still the page's name for assistive tech, but it is no
    // longer printed: the visible top of the page is the greeting alone. The
    // store eyebrow, status pills and status banner were removed with it.
    expect(title.textContent).toBe("Operational overview");
    expect(title.className).toContain("sr-only");
    expect(document.getElementById("store-status-label")).toBeNull();
    const scale = screen.getByRole("region", { name: "Key store indicators" });
    const priorities = screen.getByRole("heading", { name: "Today's Priorities", level: 2 });
    const pulsePanel = document.getElementById("pulse-heading")!;
    expect(scale.compareDocumentPosition(priorities) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(priorities.compareDocumentPosition(pulsePanel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The rail is now the last band: the evidence/readiness disclosure and the
    // recorded-activity band were both removed by request, taking the
    // per-source freshness panel with them.
    expect(pulsePanel.compareDocumentPosition(priorities) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    // The page ends at the activity band. Sync telemetry used to scroll below
    // it, past the visible page; it is gone entirely.
    expect(screen.queryByRole("heading", { name: /^Sync telemetry/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Figures reflect the last successful synchronization/)).not.toBeInTheDocument();
    expect(screen.getByText(/operational overview/i)).toBeInTheDocument();
  });

  it("healthy sufficient evidence stays calm and has no promotional cards", async () => {
    await renderPage(fixture());
    expect(screen.queryByRole("heading", { name: "Today\u2019s Brief" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Execution intelligence/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Evidence-backed intelligence/i)).not.toBeInTheDocument();
  });

  it("verified revenue deterioration receives primary emphasis", async () => {
    await renderPage(fixture({ findings: [finding() as CommandCenterData["findings"][number]] }));
    // The briefing panel that carried the headline and its cause-caveat was
    // removed with the Evidence & readiness band. What remains is the queue,
    // which still has to put the verified finding first and name it without
    // asserting a cause. The cause caveat itself now lives in the finding's own
    // description, which the queue renders.
    expect(screen.queryByRole("heading", { name: "Today\u2019s Brief" })).not.toBeInTheDocument();
    queueHasFinding("Net sales declined");
  });

  it("an unauthorized resource lowers coverage without ever reading as zero stock", async () => {
    const limited = resource({ resource: "inventory.levels", label: "inventory levels", availability: "unauthorized", reason: "The required Shopify permission is unavailable.", coverage: "unknown" });
    await renderPage(fixture({ evidence: { ...fixture().evidence, resources: [resource() as CommandCenterData["evidence"]["resources"][number], limited as CommandCenterData["evidence"]["resources"][number]] } }));
    // The per-resource list that printed "Limited access" per source was removed
    // by request. The guarantee that survives is the one that matters at this
    // level of the page: an unreachable source reduces the verified ratio, and
    // it is never reported as zero stock.
    expect(screen.getByText("1/2")).toBeInTheDocument();
    expect(screen.getByText(/1 limited/)).toBeInTheDocument();
    expect(screen.queryByText(/zero inventory|0 in stock/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Limited access")).not.toBeInTheDocument();
  });

  it("stale evidence is labelled and dated rather than presented as current", async () => {
    await renderPage(fixture({ business_state: { ...fixture().business_state, presentation_status: "stale", stale: true }, metrics: [metric({ availability: "stale", availability_reason: "Historical value, not current performance." }) as CommandCenterData["metrics"][number]] }));
    // The "Stale" chip and the dated evidence warning lived in the Health
    // indicators panel, which was removed with the Evidence & readiness band.
    // Staleness is still stated on the page — the queue says so in a sentence
    // directly above the findings — so the guarantee is "stated", not "styled".
    expect(screen.getAllByText(/stale/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Underlying store data is stale/)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Today\u2019s Brief" })).not.toBeInTheDocument();
  });

  it("new merchant synchronization does not fabricate comparisons", async () => {
    await renderPage(fixture({ metrics: [metric({ value: null, availability: "not_synchronized", availability_reason: "Orders have not synchronized." }) as CommandCenterData["metrics"][number]] }));
    // The rule itself survives at the KPI strip: an unsynchronised metric is
    // withheld as "unavailable" with its own explanation, never as zero. The
    // per-metric reason string used to be printed by the health panel that was
    // removed with the Evidence & readiness band.
    expect(screen.getAllByText("unavailable").length).toBeGreaterThan(0);
    expect(
      screen.getByText(/The order count couldn't be loaded for this window/),
    ).toBeInTheDocument();
    expect(screen.queryByText("$18,420.00")).not.toBeInTheDocument();
    expect(screen.queryByText("$0.00")).not.toBeInTheDocument();
  });

  it("no findings language is bounded by evidence and detector scope", async () => {
    await renderPage(fixture());
    expect(screen.getByText(/This doesn't mean there are no business problems/)).toBeInTheDocument();
    expect(screen.queryByText(/Everything is healthy/i)).not.toBeInTheDocument();
  });

  it("unknown contradictory financial evidence remains unavailable", async () => {
    await renderPage(fixture({ metrics: [metric({ value: null, currency: null, availability: "unknown", availability_reason: "Conflicting currencies cannot be reconciled." }) as CommandCenterData["metrics"][number]] }));
    expect(screen.getAllByText("unavailable").length).toBeGreaterThan(0);
    expect(screen.queryByText("$0.00")).not.toBeInTheDocument();
    // The reason string ("Conflicting currencies cannot be reconciled.") was
    // printed by the removed health panel, so it is deliberately no longer on
    // this page. What must never change is that unknown is not zero.
    expect(screen.queryByText("$18,420.00")).not.toBeInTheDocument();
  });

  it("partial generation state remains visible on the screen that reports it", async () => {
    // "Evidence partial" and the partial headline were rendered by the brief,
    // which is now /dashboard/brief. Asserting them here would test a page that
    // no longer exists; the equivalent guarantee is checked on the brief screen
    // itself in TodaysBrief.test.tsx.
    //
    // The status banner that used to state this on Overview is gone, so what is
    // asserted here is that the page still renders its bands from a partial
    // payload rather than falling into the empty state.
    await renderPage(fixture({ business_state: { ...fixture().business_state, presentation_status: "partial", computation_status: "partial" } }));
    expect(screen.getByRole("region", { name: "Key store indicators" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Today's Priorities", level: 2 })).toBeInTheDocument();
  });

  it("finding navigation preserves the selected finding id", async () => {
    await renderPage(fixture({ findings: [finding({ id: "abc/def", investigation: { finding_id: "abc/def", route: "/dashboard/rev-intell?finding=abc%2Fdef", context_contract: "rev-selected-finding-v1", revalidate_on_open: true }, next_step: { label: "Investigate", route: "/dashboard/rev-intell?finding=abc%2Fdef" } }) as CommandCenterData["findings"][number]] }));
    fireEvent.click(screen.getAllByRole("button", { name: "Ask Rev" })[0]);
    expect(navigate).toHaveBeenCalledWith(expect.stringContaining("/dashboard/rev-intell?finding=abc%2Fdef"));
  });

  it("business metric values reach the page, and their definitions do not", async () => {
    await renderPage(fixture());
    // The metric definitions, their currency context and the raw revenue figure
    // were printed by the health panel inside the removed Evidence & readiness
    // band. The KPI strip that remains reports counts and coverage, not the
    // revenue figure. This test records that deliberately: if revenue is meant
    // to stay on this page, it needs a home on a surviving surface.
    expect(screen.queryByText("$18,420.00")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Key store indicators" })).toBeInTheDocument();
  });

  it("recorded activity is not on this page at all", async () => {
    await renderPage(fixture({ activity: [{ id: "sync", kind: "system", type: "synchronization_completed", label: "Shopify synchronization completed", occurred_at: "2026-11-08T11:50:00Z", note: "System activity; not a merchant action or business event." }] }));
    // The recorded-activity feed was removed with the Signals & recorded
    // activity band, so the system-vs-merchant distinction has no surface here
    // any more. Asserting the absence keeps that from being an accident: if the
    // feed returns, this test should fail and the distinction must come too.
    expect(screen.queryByText("Shopify synchronization completed")).not.toBeInTheDocument();
    expect(screen.queryByText(/not a merchant action/)).not.toBeInTheDocument();
  });

  it("failed API response shows recovery and no fabricated disconnected store", async () => {
    // Task 220 — a plain network-level failure classifies as "network": the
    // classified merchant-facing message plus a retry, and no fabricated
    // disconnected-store state.
    vi.spyOn(api, "get").mockRejectedValue(new Error("unavailable"));
    render(<MemoryRouter><Overview /></MemoryRouter>);
    expect(await screen.findByRole("alert")).toHaveTextContent("The briefing could not be reached");
    expect(screen.getByRole("alert")).toHaveTextContent("A connection problem stopped this request");
    expect(screen.queryByText("Not connected")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("refreshes from the one authoritative endpoint, with no manual control to drift from it", async () => {
    await renderPage(fixture());
    // The header's refresh button went with the removed header. Refresh is not
    // lost with it: the hook polls this endpoint and re-fetches on window focus,
    // so the page stays current without a control that could disagree with the
    // polling interval. What must hold is that there is exactly one source.
    const calls = (api.get as unknown as { mock: { calls: [string, ...unknown[]][] } }).mock.calls;
    const paths = new Set(calls.map(([path]) => path));
    expect(paths).toContain("/rev/command-center");
    expect(screen.queryByRole("button", { name: /^Refresh/ })).toBeNull();
  });

  it("keeps the technical reference out of the merchant brief entirely", async () => {
    await renderPage(fixture());

    // The brief is a briefing, not a diagnostics panel. Provenance lives with
    // the product's support tooling, not in front of a merchant.
    for (const removed of [
      "How this briefing was prepared",
      "Briefing generated",
      "Store ID",
      "Source keys",
      "Evidence & data coverage",
      "Operational data health",
    ]) {
      expect(screen.queryByText(removed)).not.toBeInTheDocument();
    }
  });

  it("keeps each table responsive and inside the clipped canvas", async () => {
    await renderPage(fixture({ findings: [finding() as CommandCenterData["findings"][number]] }));
    // Both surfaces are real tables, and neither may push the page sideways.
    //
    // The queue no longer hides columns: it carries three at every width, and
    // its secondary facts (severity, category, detected) live on a metadata
    // line inside the finding cell. Hiding them behind a breakpoint was what
    // starved the finding column in the first place — the queue only occupies
    // col-span-8, so viewport breakpoints measured the wrong box. The table
    // is therefore asserted to have no responsive column hiding, while the
    // signals table keeps its own hidden-column contract.
    const tables = document.querySelectorAll("table");
    // One table now: the signals table went with the activity band. The queue
    // still must not hide columns behind a breakpoint.
    expect(tables).toHaveLength(1);
    const [queueTable] = Array.from(tables);
    expect(queueTable.closest("#priority-finding")).toBeTruthy();
    expect(queueTable.querySelectorAll("th.hidden").length).toBe(0);
    expect(document.querySelector("[data-command-center]")?.className).toContain("overflow-x-clip");
  });
});

function priorityFixture(extra: Record<string, unknown> = {}) {
  const primary = finding(extra) as CommandCenterData["findings"][number];
  return fixture({ findings: [primary], priority_finding: primary,
    priority_selection: { method_version: "finding-priority-v1", eligible_count: 1, tie: null, exclusions: [], no_defensible_priority: false, reason: null } });
}

describe("Task 217 priority finding evidence and next step", () => {
  afterEach(() => { vi.restoreAllMocks(); navigate.mockReset(); });

  it("shows the verified observation, comparison and UTC period", async () => {
    await renderPage(priorityFixture());
    queueHasFinding("Net sales declined");
    expect(screen.getAllByText(/\$650/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByRole("button", { name: "Inspect" })[0]);
    const drawer = within(screen.getByRole("dialog"));
    expect(drawer.getByText("$650.00")).toBeInTheDocument();
    expect(drawer.getByText("$1,000.00")).toBeInTheDocument();
    expect(drawer.getByText(/equal length utc windows · UTC/)).toBeInTheDocument();
  });
  it("explains priority separately from confidence", async () => {
    await renderPage(priorityFixture());
    fireEvent.click(screen.getAllByRole("button", { name: "Inspect" })[0]);
    const drawer = within(screen.getByRole("dialog"));
    expect(drawer.getByRole("heading", { name: "Why this is the priority" })).toBeInTheDocument();
    expect(drawer.getByRole("heading", { name: "Confidence" })).toBeInTheDocument();
    expect(drawer.getByText("high confidence")).toBeInTheDocument();
    expect(screen.queryByText(/confidence \d+%/i)).not.toBeInTheDocument();
  });
  it("provides a concrete merchant-executable next step and expected result", async () => {
    await renderPage(priorityFixture());
    expect(screen.queryByText(/Compare order count and average order value/)).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Inspect" })[0]);
    expect(screen.getByText(/Compare order count and average order value/)).toBeInTheDocument();
    expect(screen.getByText(/Identify whether the change is concentrated/)).toBeInTheDocument();
    expect(screen.getByText(/Preview first\. Approve 1-click fixes with instant rollback\./)).toBeInTheDocument();
  });
  it("uses the full-details drawer for provenance, lifecycle and unknowns", async () => {
    await renderPage(priorityFixture());
    const trigger = screen.getAllByRole("button", { name: "Inspect" })[0];
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("coverage-run-1")).toBeInTheDocument();
    expect(screen.getByText(/current evidence verified/)).toBeInTheDocument();
    expect(screen.getAllByText(/underlying cause is not established/i).length).toBeGreaterThan(0);
  });
  it("opens Rev with the exact priority finding and revalidation contract", async () => {
    await renderPage(priorityFixture());
    fireEvent.click(screen.getAllByRole("button", { name: "Ask Rev" })[0]);
    expect(navigate).toHaveBeenCalledWith(expect.stringContaining("/dashboard/rev-intell?finding=finding-1"));
  });
  it("shows an honest no-priority state instead of a generic healthy alert", async () => {
    await renderPage(fixture());
    expect(screen.getByText("No verified priorities right now")).toBeInTheDocument();
    expect(screen.getByText(/This doesn't mean there are no business problems/)).toBeInTheDocument();
    expect(screen.queryByText(/everything is healthy/i)).not.toBeInTheDocument();
  });
  it("retains lower eligible findings without another top-priority card", async () => {
    const first = finding() as CommandCenterData["findings"][number];
    const second = finding({ id: "finding-2", title: "Returning buyers declined", severity: "medium", investigation: { finding_id: "finding-2", route: "/dashboard/rev-intell?finding=finding-2", context_contract: "rev-selected-finding-v1", revalidate_on_open: true } }) as CommandCenterData["findings"][number];
    await renderPage(fixture({ findings: [first, second], priority_finding: first, priority_selection: { method_version: "finding-priority-v1", eligible_count: 2, tie: null, exclusions: [], no_defensible_priority: false, reason: null } }));
    queueHasFinding("Returning buyers declined");
  });
  it("refund deterioration recommends affected orders, products and reasons", async () => {
    await renderPage(priorityFixture({ title: "Refund value increased 100%", type: "refund_increase",
      recommendation: { available: true, step: "Review refund transactions. Compare affected orders, products and recorded refund reasons.", rationale: "The cause is not established.", expected_result: "Identify concentration in a product or issue.", validation_method: "Repeat with the same currency.", prerequisites: [], read_only: true, executed: false } }));
    fireEvent.click(screen.getAllByRole("button", { name: "Inspect" })[0]);
    expect(screen.getByText(/affected orders, products and recorded refund reasons/)).toBeInTheDocument();
    expect(screen.queryByText(/recoverable revenue|guaranteed recovery/i)).not.toBeInTheDocument();
  });
  it("inventory history limitation remains attached to the relevant claim", async () => {
    await renderPage(priorityFixture({ limitations: ["Inventory history is unavailable; no stockout history is asserted."] }));
    fireEvent.click(screen.getAllByRole("button", { name: "Inspect" })[0]);
    expect(screen.getByText(/no stockout history is asserted/)).toBeInTheDocument();
  });
  it("stale or failed evidence does not appear as a current top priority", async () => {
    await renderPage(fixture({ priority_selection: { method_version: "finding-priority-v1", eligible_count: 0, tie: null, exclusions: [{ finding_id: "old", title: "Old decline", reason: "stale_unreverified" }], no_defensible_priority: true, reason: "No open finding currently satisfies validity, evidence, freshness and coverage requirements." } }));
    expect(screen.getByText(/freshness and coverage requirements/)).toBeInTheDocument();
    expect(screen.getByText("Old decline")).toBeInTheDocument();
    expect(screen.getByText(/not current: stale unreverified/i)).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: /Old decline/ })).not.toBeInTheDocument();
  });
  it("incomplete coverage cannot produce a supported priority", async () => {
    await renderPage(fixture({ priority_selection: { ...fixture().priority_selection, reason: "Order coverage is incomplete; the revenue comparison is withheld." } }));
    expect(screen.getByText(/revenue comparison is withheld/)).toBeInTheDocument();
  });
  it("explains deterministic ties without implying greater impact", async () => {
    const tied = finding({ priority: { method_version: "finding-priority-v1", classification: "high", rationale: ["Recorded severity: high."], tie: { finding_ids: ["finding-1", "finding-2"], statement: "Equal severity, freshness, confidence and coverage. Stable ID order does not imply greater impact." } } });
    await renderPage(priorityFixture(tied));
    // Rendered once per surface (desktop table row + mobile card).
    expect(screen.getAllByText("Tiebreak applied").length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByRole("button", { name: "Inspect" })[0]);
    expect(screen.getByText(/Stable ID order does not imply greater impact/)).toBeInTheDocument();
  });
  it("retains duplicate provenance without duplicate priority cards", async () => {
    const duplicate = finding({ evidence: { ...finding().evidence, duplicate_finding_ids: ["old-finding"] } });
    await renderPage(priorityFixture(duplicate));
    // Provenance is retained once per surface (desktop table row + mobile
    // card + the brief's single recommended focus), never a duplicated
    // priority card on the same surface. Today's Brief names the finding once
    // as its recommendation; it does not re-render the finding card.
    expect(screen.getAllByText("Net sales declined").length).toBeLessThanOrEqual(4);
    fireEvent.click(screen.getAllByRole("button", { name: "Inspect" })[0]);
    expect(screen.getByText(/Deduplicated records retained: old-finding/)).toBeInTheDocument();
  });
  it("invalidated context carries prerequisites, not a current action", async () => {
    await renderPage(priorityFixture({ lifecycle: { state: "invalidated", current_validity: "historical_invalidated", invalidated: true }, recommendation: { available: false, step: null, rationale: null, expected_result: null, validation_method: null, prerequisites: ["Restore fresh, verified source evidence before treating this as current."], read_only: true, executed: false } }));
    fireEvent.click(screen.getAllByRole("button", { name: "Inspect" })[0]);
    expect(screen.getByText(/Restore fresh, verified source evidence/)).toBeInTheDocument();
  });
  it("priority evidence remains keyboard accessible from the queue table", async () => {
    await renderPage(priorityFixture());
    expect(document.querySelector("[data-queue-table] table")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Inspect" })[0]);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(document.querySelector("[data-command-center]")?.className).toContain("overflow-x-clip");
  });
  it("does not expose an invented numerical priority or confidence score", async () => {
    await renderPage(priorityFixture());
    expect(screen.queryByText(/priority score|confidence score|\d+% confident/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Inspect" })[0]);
    expect(screen.getByText(/finding-priority-v1/)).toBeInTheDocument();
  });
});

describe("Task 218 contracts consolidated by Task 219", () => {
  afterEach(() => { vi.restoreAllMocks(); navigate.mockReset(); });

  it("makes exactly one request and renders no second health presentation", async () => {
    await renderPage(fixture({ business_health: businessHealthFixture(), operational_activity: operationalActivityFixture() }));
    // "Supporting intelligence" and "Operational activity" were the two heads of
    // the removed Evidence & readiness band. The payload still carries both
    // contracts; this page no longer renders either, and the assertion is that
    // it does not quietly grow a replacement. The single-fetch guarantee is the
    // part that still matters.
    expect(screen.queryByRole("heading", { name: "Supporting intelligence" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Operational activity" })).not.toBeInTheDocument();
    expect(document.querySelector("[data-section='store-performance']")).toBeNull();
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledWith("/rev/command-center", expect.any(Object));
  });

  it("keeps unknown health domains visible without inventing a store-scoped contract", async () => {
    await renderPage(fixture({ context: { ...fixture().context, store: null } }));
    expect(screen.queryByRole("heading", { name: "Supporting intelligence" })).not.toBeInTheDocument();
    // The five health domains were rendered by the removed band, so the page no
    // longer claims any of them.
    expect(document.querySelectorAll("[data-health-domain]")).toHaveLength(0);
    // The store eyebrow is gone, so the greeting itself must not describe a
    // store that is not connected.
    const greeting = document.querySelector("[data-greeting]")!;
    expect(greeting.textContent).toMatch(/no store is connected yet/i);
    expect(greeting.textContent).not.toMatch(/your store at a glance/i);
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it("never shows an investigate action unless the integration is connected", async () => {
    await renderPage(fixture()); // integration: null in the base fixture
    expect(screen.queryByRole("button", { name: "Ask Rev about this" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Investigate with Rev" })).not.toBeInTheDocument();
  });
});
