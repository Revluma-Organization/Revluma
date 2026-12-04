import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { commandCenterFixture } from "@/components/command-center/testFixtures";

/**
 * Horizontal-overflow gate (from the `ckw-design` skill).
 *
 * The skill's rule: before any web UI is called done, measure
 * `scrollWidth − clientWidth` at ~390 px and ~1024 px and require 0.
 *
 * jsdom has no layout engine, so this cannot measure pixels. Instead it asserts
 * the *structural precondition* that makes overflow impossible: the page clips
 * horizontally, and every table has a clipping ancestor so a too-wide table
 * scrolls inside its own card rather than pushing the document sideways.
 *
 * That is the failure this actually catches in practice — a new table or a
 * long unbroken store domain widening the page at phone widths.
 */

const hookState = vi.hoisted(() => ({
  data: null as ReturnType<typeof commandCenterFixture> | null,
  loading: false,
  refreshing: false,
  failure: null,
  lastSuccessfulAt: null,
  announcement: null,
  refetch: vi.fn(),
}));

vi.mock("@/hooks/useCommandCenter", () => ({ useCommandCenter: () => hookState }));
vi.mock("@/store/authStore", () => ({
  useAuthStore: (selector: (state: unknown) => unknown) =>
    selector({ user: { full_name: "Ada Lovelace" } }),
}));

import Overview from "./Overview";

const WIDTHS = [320, 375, 390, 430, 768, 1024, 1280, 1440] as const;

describe("Command Center has no horizontal overflow precondition", () => {
  it.each(WIDTHS)("%ipx: the page clips and every table is contained", (width) => {
    Object.defineProperty(window, "innerWidth", { writable: true, configurable: true, value: width });
    hookState.data = commandCenterFixture();

    const { container } = render(
      <MemoryRouter initialEntries={["/dashboard/overview"]}>
        <Overview />
      </MemoryRouter>,
    );

    const page = container.querySelector("[data-command-center]") as HTMLElement;
    expect(page).toBeTruthy();
    expect(page.className).toContain("overflow-x-clip");

    // `sr-only` is `position:absolute`. Without a positioned ancestor such a
    // label resolves against the nearest scrolling box instead of its cell,
    // which pushed a 1px box to the far edge of a 640px table and widened the
    // document by 200px+ on phones. Any sr-only inside a scroll container
    // must therefore have a positioned ancestor.
    for (const label of Array.from(container.querySelectorAll(".sr-only"))) {
      const scroller = label.closest(".overflow-x-auto, .overflow-auto, .overflow-scroll");
      if (!scroller) continue;
      const positioned = label.closest(".relative, .absolute, .fixed, .sticky");
      expect(
        positioned && scroller.contains(positioned),
        "sr-only inside a scroll container needs a positioned ancestor",
      ).toBe(true);
    }

    for (const table of Array.from(container.querySelectorAll("table"))) {
      let element: HTMLElement | null = table.parentElement;
      let contained = false;
      while (element && element !== page) {
        if (/overflow-(x-)?(auto|hidden|clip|scroll)/.test(element.className)) {
          contained = true;
          break;
        }
        element = element.parentElement;
      }
      expect(contained, `table without a clipping ancestor at ${width}px`).toBe(true);
    }
  });
});
