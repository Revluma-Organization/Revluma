import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api } from "@/lib/api";
import { ccFixture, ccResource } from "@/test/commandCenterFixtures";
import type { CommandCenterData } from "@/components/command-center/types";
import TodaysBrief from "./TodaysBrief";
import { ccPriorityFixture } from "@/test/commandCenterFixtures";

// Today's Brief is now its own screen (it was Band 2 of the Command Center).
//
// These tests exist for one reason: moving a band into a page is exactly the
// kind of change where a disclosure quietly gets dropped. The brief's honesty
// obligations — coverage, freshness, "we could not read part of your store" —
// are the thing worth pinning, so they are asserted here against the page a
// merchant actually lands on.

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
});

describe("Today's Brief screen", () => {
  it("is a page, not a band: the brief's title is the document heading", async () => {
    await renderPage(ccFixture());
    // The brief is a document now, so it opens with its own masthead heading.
    expect(
      screen.getByRole("heading", { name: "Operational Brief", level: 1 }),
    ).toBeInTheDocument();
    // And exactly one h1: a second page-level heading would break the outline.
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("names the store the brief describes, from the payload it renders", async () => {
    const data = ccFixture();
    await renderPage(data);
    const store = data.context?.store;
    const label = store?.name ?? store?.shop_domain ?? "No store connected";
    // Whatever the payload says, the page says the same thing. It must never
    // fall back to a different store or to silence.
    expect(screen.getAllByText(label).length).toBeGreaterThan(0);
  });

  it("lays the brief out in the documented reading order", async () => {
    await renderPage(ccPriorityFixture());

    const order = [...document.querySelectorAll("h1, h2")]
      .map((h) => h.textContent?.trim() ?? "")
      .filter((t) => /^[A-F]\.\s/.test(t) || t === "Operational Brief");

    // A → B → (E, C) → D → F. The screens are lettered precisely so this order
    // is assertable; a rebuild that shuffled them would be a different document.
    const indexOf = (prefix: string) => order.findIndex((t) => t.startsWith(prefix));
    expect(indexOf("Operational Brief")).toBe(0);
    expect(indexOf("A.")).toBe(1);
    expect(indexOf("B.")).toBe(2);
    expect(indexOf("E.")).toBeGreaterThan(indexOf("B."));
    expect(indexOf("C.")).toBeGreaterThan(indexOf("B."));
  });

  it("states the reporting window next to the title, because every figure depends on it", async () => {
    await renderPage(ccFixture());
    const masthead = screen.getByRole("heading", { name: "Operational Brief", level: 1 }).closest("header");
    expect(masthead?.textContent).toMatch(/Window:/);
  });

  it("keeps the coverage disclosure: a partly-readable store is never an all-clear", async () => {
    await renderPage(
      ccFixture({
        evidence: {
          ...ccFixture().evidence,
          resources: [
            ccResource({
              resource: "inventory",
              label: "inventory",
              availability: "unauthorized",
              reason: "The required Shopify inventory permission is not granted.",
              coverage: "unknown",
            }),
          ] as CommandCenterData["evidence"]["resources"],
        },
      }),
    );

    // The sentence a merchant needs when part of their store could not be read.
    // The rebuild replaced the badge with a computed percentage in the
    // masthead — which must never read as 100% when a source is limited.
    expect(screen.queryByText(/100% Telemetry Verified/)).toBeNull();
    expect(screen.getByText(/Telemetry Verified/)).toBeInTheDocument();
    // Never the all-clear.
    expect(screen.queryByText(/Everything is healthy/i)).toBeNull();
  });

  it("never claims total coverage when the picture is only partly verified", async () => {
    await renderPage(
      ccFixture({
        business_state: { ...ccFixture().business_state, presentation_status: "partial" },
        evidence: {
          ...ccFixture().evidence,
          resources: [
            ccResource({ resource: "orders", label: "orders", availability: "available" }),
            ccResource({ resource: "products", label: "products", availability: "unavailable" as never }),
          ] as CommandCenterData["evidence"]["resources"],
        },
      }),
    );

    // 1 of 2 sources verified must read as 50%, not as a whole number rounded
    // up to certainty. The chip is the brief's headline claim about itself.
    expect(screen.getByText("50% Telemetry Verified")).toBeInTheDocument();
    expect(screen.queryByText(/Everything is healthy/i)).toBeNull();
  });

  it("says when the brief is stale rather than presenting it as current", async () => {
    await renderPage(
      ccFixture({
        business_state: { ...ccFixture().business_state, presentation_status: "stale" },
      }),
    );
    // The brief is still readable, but nothing on the page may imply the numbers
    // are current. `stale` must be stated, not merely styled.
    expect(screen.getByText(/stale/i)).toBeInTheDocument();
  });

  it("gives every section an accessible name and a valid heading order", async () => {
    await renderPage(ccPriorityFixture());

    // A `<section>` with no accessible name is not a landmark, so it cannot be
    // navigated to. This was silently broken once: the reveal wrapper dropped
    // `aria-labelledby`, leaving five unnamed sections on a long document.
    const sections = [...document.querySelectorAll("section")];
    expect(sections.length).toBeGreaterThan(0);
    for (const section of sections) {
      const named =
        section.hasAttribute("aria-labelledby") || section.hasAttribute("aria-label");
      expect(named).toBe(true);
    }

    // Exactly one h1, and no heading level is skipped on the way down.
    const levels = [...document.querySelectorAll("h1, h2, h3, h4")].map((h) =>
      Number(h.tagName.slice(1)),
    );
    expect(levels.filter((l) => l === 1)).toHaveLength(1);
    for (let i = 1; i < levels.length; i += 1) {
      expect(levels[i] - levels[i - 1]).toBeLessThanOrEqual(1);
    }
  });

  it("labels evidence and hypothesis as different kinds of claim", async () => {
    await renderPage(ccPriorityFixture());

    // The findings layer exists to stop a hypothesis from reading like a
    // measurement. Both labels are present whenever a panel is: showing
    // "Verified evidence" alone would imply there are no open questions, which
    // is a claim the backend never makes.
    const panel = screen.queryByRole("tabpanel");
    if (panel) {
      const text = panel.textContent ?? "";
      expect(text).toMatch(/Verified evidence/i);
      expect(text).toMatch(/Possible factors \(unconfirmed\)/i);
    }
  });

  it("survives the sparse case without inventing sections", async () => {
    // A brand-new store: no findings, no activity, no metrics.
    await renderPage({
      ...ccFixture(),
      findings: [],
      priority_finding: null,
      activity: [],
      metrics: [],
    } as CommandCenterData);

    // The document still opens.
    expect(screen.getByRole("heading", { name: "Operational Brief", level: 1 })).toBeInTheDocument();

    // Sections that have no data at all are absent — not rendered as empty
    // shells: no performance grid, no findings tabs, no history table.
    expect(screen.queryByRole("heading", { name: /^B\./ })).toBeNull();
    expect(screen.queryByRole("heading", { name: /^D\./ })).toBeNull();
    expect(screen.queryByRole("heading", { name: /^F\./ })).toBeNull();

    // E is different in kind: it still renders, because "we found no defensible
    // priority" is a finding a merchant must read, not a blank to hide.
    const priorities = screen.getByRole("heading", { name: /^E\./ });
    expect(priorities).toBeInTheDocument();
    expect(document.body.textContent).toMatch(/evidence threshold|defensible/i);
  });

  it("asks the same authoritative endpoint, and only that endpoint", async () => {
    await renderPage(ccFixture());
    // The brief reads the one command-center payload; it must not introduce a
    // second source of truth for the same numbers.
    const urls = new Set(
      (api.get as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0])),
    );
    expect([...urls]).toEqual(["/rev/command-center"]);
  });
});
