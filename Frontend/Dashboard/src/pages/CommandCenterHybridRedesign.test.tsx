import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import axe from "axe-core";
import Overview from "./Overview";
import TodaysBrief from "./TodaysBrief";
import { api } from "@/lib/api";
import { StateBadge, type AppState } from "@/components/command-center/StateBadge";
import { cc, shell } from "@/components/command-center/tokens";
import { ccFixture, ccPriorityFixture, ccResource } from "@/test/commandCenterFixtures";
import type { CommandCenterData } from "@/components/command-center/types";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("react-router-dom", async (original) => ({
  ...(await original<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}));

const mockUser = vi.hoisted(() => ({
  current: { full_name: "Ada Lovelace", nickname: "Ada" } as {
    full_name?: string | null;
    nickname?: string | null;
  } | null,
}));

vi.mock("@/store/authStore", () => ({
  useAuthStore: (selector: (s: { user: typeof mockUser.current }) => unknown) =>
    selector({ user: mockUser.current }),
}));

function mockCommandCenterApi(data: CommandCenterData) {
  return vi.spyOn(api, "get").mockImplementation((() =>
    Promise.resolve({ ok: true, status: 200, data: { success: true, data } })) as typeof api.get);
}

async function renderOverview(data: CommandCenterData) {
  mockCommandCenterApi(data);
  const view = render(
    <MemoryRouter initialEntries={["/dashboard/overview"]}>
      <Overview />
    </MemoryRouter>,
  );
  await screen.findByRole("heading", { name: "Today's Priorities", level: 2 });
  return view;
}

async function renderBrief(data: CommandCenterData) {
  mockCommandCenterApi(data);
  const view = render(
    <MemoryRouter initialEntries={["/dashboard/brief"]}>
      <TodaysBrief />
    </MemoryRouter>,
  );
  await screen.findByRole("heading", { name: "Operational Brief", level: 1 });
  return view;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  navigate.mockReset();
  mockUser.current = { full_name: "Ada Lovelace", nickname: "Ada" };
});

describe("Command Center — Premium Hybrid Redesign V1", () => {
  it("renders the workspace hierarchy: title -> status -> KPI strip -> Today's Priorities -> activity", async () => {
    const { container } = await renderOverview(ccPriorityFixture());

    // Stage 8 rebuild: the page follows the dashboard-design skill's Status
    // board layout (questions answered in order: broken? → how much? → what
    // first? → what happened?). The queue is still the work surface.
    //
    // Stage 8d: the queue collapsed from six columns to three. Severity,
    // category and detected time moved onto a metadata line inside the finding
    // cell. They were fixed-width columns (104+132+92+196 = 524px of fixed
    // track) but the queue only ever occupies col-span-8 of the page, so at a
    // 1280px viewport the Finding column was left with 67px, titles wrapped to
    // eight lines and rows grew to 208px. The columns were keyed to the
    // viewport while the table is sized by its card.
    // The header band is now the greeting alone: the store eyebrow, page title,
    // status pills, refresh button and status banner were all removed. Ordering
    // is therefore asserted from the greeting straight into the KPI strip.
    const welcome = screen.getByRole("heading", { name: "Operational overview", level: 1 });
    const greeting = document.querySelector("[data-greeting]") as HTMLElement;
    const kpis = screen.getByRole("region", { name: "Key store indicators" });
    const priorities = screen.getByRole("heading", { name: "Today's Priorities", level: 2 });
    const pulse = document.getElementById("pulse-heading") as HTMLElement;

    expect(greeting).toBeTruthy();
    expect(document.getElementById("store-status-label")).toBeNull();
    expect(welcome.compareDocumentPosition(greeting) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(greeting.compareDocumentPosition(kpis) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(kpis.compareDocumentPosition(priorities) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(priorities.compareDocumentPosition(pulse) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The recorded-activity band was removed, so the rail is the last thing on
    // the page and there is no band after it to order against.
    expect(screen.queryByRole("heading", { name: "Signals & recorded activity" })).not.toBeInTheDocument();

    // The queue is still a real table, and severity is still present on every
    // row — it is now a labelled pill in the finding cell rather than a
    // separate column, so it is never hidden behind a breakpoint.
    const table = container.querySelector("#priority-finding table");
    expect(table).toBeTruthy();
    expect(within(table as HTMLElement).getByRole("columnheader", { name: "Actions" })).toBeInTheDocument();
    expect(within(table as HTMLElement).getByRole("columnheader", { name: "Finding" })).toBeInTheDocument();
    expect(within(table as HTMLElement).getAllByText(/^(Critical|High|Medium|Low)$/).length).toBeGreaterThan(0);
  });

  it("opens with a greeting and nothing else: no store eyebrow, title, pills, banner or Refresh", async () => {
    await renderOverview(ccFixture());

    // The merchant asked for this band to be a greeting and nothing more, so
    // the absences are the assertion — a partial removal that left one pill or
    // the banner behind would read as a half-finished job.
    const greeting = document.querySelector("[data-greeting]") as HTMLElement;
    expect(greeting.textContent).toMatch(/Good (morning|afternoon|evening)/);

    expect(screen.queryByText("revluma-test-store-v1.myshopify.com")).toBeNull();
    // The eyebrow was the only place the store was named; nothing else on the
    // page should have picked up the duty.
    expect(screen.queryByText(/^revluma-test-store/i)).toBeNull();
    expect(screen.queryByText(/sources verified/)).toBeNull();
    expect(screen.queryByText(/Refreshing data|Syncing now/)).toBeNull();
    expect(screen.queryByText(/^Synced /)).toBeNull();
    expect(document.getElementById("store-status-label")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Refresh/ })).toBeNull();

    // The page title is still the document's h1 for assistive tech — it just is
    // not printed, because the greeting is the visible top of the page.
    const title = screen.getByRole("heading", { name: "Operational overview", level: 1 });
    expect(title.className).toContain("sr-only");

    // Refresh is not lost with the button: the page reads the one authoritative
    // endpoint, and the hook polls it on an interval and on window focus.
    expect(api.get).toHaveBeenCalledWith("/rev/command-center", expect.anything());
  });

  it("renders the Top Priorities empty state with exact required copy and a working Rev Intell navigation action", async () => {
    await renderOverview(ccFixture());

    expect(screen.getByRole("heading", { name: "Today's Priorities", level: 2 })).toBeInTheDocument();

    expect(screen.getByText("No verified priorities right now")).toBeInTheDocument();
    expect(
      screen.getByText(
        "No findings currently meet the evidence threshold. This doesn't mean there are no business problems. Further investigation may uncover issues.",
      ),
    ).toBeInTheDocument();

    // An empty queue offers no action, and above all no invented priority.
    expect(screen.queryAllByRole("button", { name: "Ask Rev" })).toHaveLength(0);
    expect(screen.queryAllByRole("button", { name: "Inspect" })).toHaveLength(0);
    // The backend's recorded reason explains the empty queue.
    expect(screen.getAllByText(/No open verified findings are recorded/i).length).toBeGreaterThan(0);
  });

  it("renders populated Today's Priorities after the KPI strip with verified evidence, read-only recommendation, and Rev handoff", async () => {
    const { container } = await renderOverview(ccPriorityFixture());
    const prioritiesSection = container.querySelector("#priority-finding") as HTMLElement;
    expect(prioritiesSection).toBeTruthy();

    // Design contract: rank, title, severity and the ACTIONS column.
    expect(within(prioritiesSection).getAllByText("01").length).toBeGreaterThan(0);
    expect(within(prioritiesSection).getAllByText("Net sales declined").length).toBeGreaterThan(0);
    expect(within(prioritiesSection).getAllByText(/\$650/).length).toBeGreaterThan(0);
    expect(within(prioritiesSection).getAllByText("High").length).toBeGreaterThan(0);
    expect(within(prioritiesSection).getByRole("columnheader", { name: "Actions" })).toBeInTheDocument();
    expect(
      within(prioritiesSection).queryByText(/Preview first\. Approve 1-click fixes with instant rollback\./),
    ).not.toBeInTheDocument();

    fireEvent.click(within(prioritiesSection).getAllByRole("button", { name: "Inspect" })[0]);
    const drawer = within(screen.getByRole("dialog"));
    expect(
      drawer.getByText(/Preview first\. Approve 1-click fixes with instant rollback\./),
    ).toBeInTheDocument();
    fireEvent.click(drawer.getByRole("button", { name: "Close" }));

    fireEvent.click(within(prioritiesSection).getAllByRole("button", { name: "Ask Rev" })[0]);
    expect(navigate).toHaveBeenCalledWith(expect.stringContaining("/dashboard/rev-intell?finding=finding-1"));
  });

  it("visually and semantically distinguishes all six canonical application states", () => {
    const states: AppState[] = ["current", "updating", "stale", "unavailable", "empty", "partial"];
    const { container } = render(
      <div>
        {states.map((state) => (
          <StateBadge key={state} state={state} />
        ))}
      </div>,
    );

    const badges = states.map((state) => container.querySelector(`[data-app-state="${state}"]`));
    for (const badge of badges) {
      expect(badge).toBeTruthy();
      expect(badge?.textContent?.trim().length).toBeGreaterThan(0);
    }

    // Every state must have distinct label text so meaning never depends solely on color
    const labels = new Set(badges.map((b) => b?.textContent?.trim()));
    expect(labels.size).toBe(6);
  });

  it("never uses a single green status to imply full data health when inventory coverage is unauthorized", async () => {
    const limited = ccResource({
      resource: "inventory.levels",
      label: "inventory levels",
      availability: "unauthorized",
      reason: "The required Shopify inventory permission is not granted.",
      coverage: "unknown",
    });
    await renderOverview(
      ccFixture({
        integration: {
          overall_status: "connected",
          status_explanation: "Shopify integration is connected.",
          authorization: { verified: true },
        },
        evidence: {
          ...ccFixture().evidence,
          resources: [ccResource(), limited] as CommandCenterData["evidence"]["resources"],
        },
      }),
    );

    // A connected store must never read as an all-clear. The per-resource
    // labels ("Limited access" and its reason) lived in the health panel inside
    // the removed Evidence & readiness band, so they are no longer available
    // here. The guarantee that still has to hold on this page is that the
    // unauthorized source drags the verified ratio below 100%, so the strip can
    // never show a clean "all verified".
    const strip = screen.getByRole("region", { name: "Key store indicators" });
    expect(within(strip).getByText("1/2")).toBeInTheDocument();
    expect(within(strip).getByText(/1 limited/)).toBeInTheDocument();
    expect(screen.queryByText(/Everything is healthy/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^All sources verified$/)).not.toBeInTheDocument();
    // And with the panel gone, the raw reason string is not reprinted elsewhere.
    expect(
      screen.queryByText("The required Shopify inventory permission is not granted."),
    ).not.toBeInTheDocument();
  });

  it("shows All sources verified (not Partial coverage) on the evidence card when every source is verified, without descending into webhook diagnostics", async () => {
    const webhookNote =
      "Webhooks are registered but no event was observed in the last seven days; this can mean either a quiet store or that events are not arriving.";
    await renderBrief(
      ccFixture({
        integration: {
          overall_status: "limited_access",
          status_reason: "limited_capabilities",
          status_explanation:
            "Store is connected with limited capabilities until webhook delivery is verified.",
          authorization: { verified: true },
          webhooks: {
            state: "unknown",
            note: webhookNote,
          },
        },
        evidence: {
          ...ccFixture().evidence,
          resources: [
            ccResource({ resource: "orders", label: "orders", availability: "available" }),
            ccResource({ resource: "products", label: "products", availability: "available" }),
          ] as CommandCenterData["evidence"]["resources"],
        },
      }),
    );

    // Every examined source verified: the brief must not hedge about its own
    // coverage just because webhook delivery is unproven. The rebuild states
    // coverage as a computed percentage in the masthead rather than the old
    // "Covering all N sources" sentence — same guarantee, one place.
    const masthead = screen
      .getByRole("heading", { name: "Operational Brief", level: 1 })
      .closest("header");
    expect(masthead).toBeTruthy();
    expect(masthead?.textContent).toContain("100% Telemetry Verified");
    expect(document.getElementById("evidence-heading-panel")).toBeNull();

    // Webhook vocabulary is banned from the merchant brief, so the note must not
    // appear anywhere inside it. (Scoped to the brief: the evidence card on the
    // Command Center prints the backend's own status explanation verbatim, which
    // is pre-existing and out of scope here.)
    expect(document.body.textContent).not.toContain(webhookNote);
    expect(masthead?.textContent).not.toMatch(/webhook/i);
  });

  it("enforces the Premium Hybrid V1 palette, typography, and layout tokens", () => {
    expect(shell.sidebar).toContain("#111318");
    expect(shell.workspace).toContain("#F4F5F8");
    expect(cc.surface).toContain("bg-white");
    expect(cc.surface).toContain("border-[#E7E9EF]");
    expect(cc.surface).not.toContain("shadow");
    expect(cc.page).toContain("max-w-[1360px]");
    expect(cc.primary).toContain("#4438E8");
    expect(cc.muted).toContain("#707582");
    expect(cc.title).toContain("#17191F");
  });

  it("passes automated axe-core structural accessibility checks across the full redesigned Overview page", async () => {
    const { container } = await renderOverview(ccPriorityFixture());
    const result = await axe.run(container, {
      rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
    });
    expect(result.violations).toEqual([]);
  });
});
