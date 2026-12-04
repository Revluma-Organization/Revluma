import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { PriorityQueueTable } from "./PriorityQueueTable";
import { ccFinding } from "@/test/commandCenterFixtures";
import type { Finding } from "./types";

/**
 * Guard rails for the queue row layout.
 *
 * These are structure assertions, not pixel assertions — jsdom has no layout,
 * so what can be pinned is the *contract that produced* the layout: no
 * fixed-width secondary columns, a clamped title, and no separator that can
 * be stranded as its own flow item.
 *
 * The bug being guarded (Stage 8d): the table carried six columns, four of
 * them fixed-width, while the queue only occupies col-span-8 of the page. At
 * a 1280px viewport the finding column was left with 67px and a title wrapped
 * to eight lines. Measured in Chromium: row height 208px before, 87px after.
 */

const finding = (extra: Record<string, unknown> = {}): Finding =>
  ccFinding({
    id: "finding-1",
    severity: "high",
    title: "No recorded sales during the evaluated period",
    description: "No recorded sales during the evaluated period",
    ...extra,
  }) as unknown as Finding;

function renderTable(findings: Finding[]) {
  return render(
    <MemoryRouter>
      <PriorityQueueTable
        findings={findings}
        onAskRev={vi.fn()}
        onInvestigate={vi.fn()}
      />
    </MemoryRouter>,
  );
}

describe("PriorityQueueTable layout contract", () => {
  it("carries three columns at every width, none hidden by breakpoint", () => {
    const { container } = renderTable([finding()]);
    const table = container.querySelector("[data-queue-table] table") as HTMLElement;
    expect(table).toBeTruthy();

    const headers = within(table).getAllByRole("columnheader");
    expect(headers.map((header) => header.textContent?.trim())).toEqual([
      "#",
      "Finding",
      "Actions",
    ]);

    // No responsive column hiding: the old build hid category and detected
    // below `xl`, which is what starved the finding column.
    expect(table.querySelectorAll("th.hidden").length).toBe(0);
  });

  it("gives the finding cell no fixed width, so it absorbs slack", () => {
    const { container } = renderTable([finding()]);
    const headers = container.querySelectorAll("[data-queue-table] th");
    // The finding header must not carry a fixed w-[..] track.
    expect(headers[1].className).not.toMatch(/\bw-\[/);
  });

  it("clamps the row title to two lines instead of letting it wrap freely", () => {
    const { container } = renderTable([finding()]);
    // Second cell is the finding cell; the title is its first span.
    const title = container.querySelector(
      "[data-queue-row] td:nth-child(2) span",
    ) as HTMLElement;
    expect(title.className).toContain("line-clamp-2");
    // The full text stays reachable rather than being silently lost.
    expect(title).toHaveAttribute("title", "No recorded sales during the evaluated period");
  });

  it("keeps severity, category and detected time on the row, not in hidden columns", () => {
    const { container } = renderTable([finding({ signal_category: "sales_revenue" })]);
    const row = container.querySelector("[data-queue-row]") as HTMLElement;
    expect(within(row).getByText("High")).toBeInTheDocument();
    expect(within(row).getByText("Sales & revenue")).toBeInTheDocument();
    // Relative time renders as e.g. "9d ago"; assert the cell exists at all.
    expect(row.textContent).toMatch(/ago/);
  });

  it("never renders a separator as its own stranded flow item", () => {
    const { container } = renderTable([
      finding({
        evidence: {
          ...(finding().evidence as Finding["evidence"]),
          observations: [
            {
              label: "Orders",
              value: 0,
              unit: "count",
              currency: null,
              period: "current",
              availability: "available",
            },
          ],
        },
      }),
    ]);
    const caption = container.querySelector("[data-queue-row] td p") as HTMLElement;
    // The caption is a single text flow, so a `·` is always between two
    // phrases and can never wrap on its own.
    expect(caption.className).toContain("line-clamp-2");
    expect(caption.className).not.toContain("flex");
    // A zero observation keeps its noun: "0 orders", never a bare "0".
    expect(caption.textContent).toContain("0 orders");
    expect(caption.textContent).toContain("confidence");
  });
});
