import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { api } from "@/lib/api";
import { ccFixture, ccResource } from "@/test/commandCenterFixtures";
import type { CommandCenterData } from "@/components/command-center/types";
import TodaysBrief from "./TodaysBrief";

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
  await screen.findByRole("heading", { name: "Today\u2019s Brief", level: 1 });
  return view;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Today's Brief screen", () => {
  it("is a page, not a band: the brief's title is the document heading", async () => {
    await renderPage(ccFixture());
    // `h1`, because the brief is the page now. As a band it was an `h2` under
    // the Command Center's `h1`, and leaving it at `h2` would leave this
    // document with no top-level heading at all.
    expect(
      screen.getByRole("heading", { name: "Today\u2019s Brief", level: 1 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Today\u2019s Brief", level: 2 })).toBeNull();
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

  it("renders the brief's own copy once, not twice", async () => {
    await renderPage(ccFixture());
    // The page supplies context; the section supplies the brief. A page header
    // repeating the section title would print the same words twice.
    expect(
      screen.getAllByRole("heading", { name: /Today\u2019s Brief/ }),
    ).toHaveLength(1);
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
    // It moved with the brief and must still be on screen, in words.
    expect(
      screen.getByText(/could not be read, so this picture may be incomplete/),
    ).toBeInTheDocument();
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
            ccResource({ resource: "products", label: "products", availability: "available" }),
          ] as CommandCenterData["evidence"]["resources"],
        },
      }),
    );

    const brief = document.querySelector("section[aria-labelledby='today-brief-heading']")!;
    // Partial data must be stated, and it must be stated as a hedge — never as
    // "everything verified". This is the disclosure that was easiest to lose in
    // the move, so it is pinned to the screen a merchant actually sees.
    expect(brief.textContent).toMatch(/may be incomplete/);
    expect(brief.textContent).not.toMatch(/Everything is healthy/i);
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
