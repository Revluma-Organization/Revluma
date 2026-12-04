import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PulsePanel, resolvePulseRows } from "./PulsePanel";
import { palette } from "./tokens";
import type { Finding } from "./types";

/**
 * The composition ring's encoding contract.
 *
 * The merchant's rule: *"it should be 100% every time, the colour with the
 * highest number gets the most space"*, with a fixed colour map —
 * High red, Medium grey, Low blue.
 *
 * jsdom has no layout, so what is pinned here is the *geometry the SVG
 * declares* (dash arrays and offsets) and the *colour assignment*, not pixels.
 */

const finding = (severity: Finding["severity"], id: string) =>
  ({ id, severity }) as unknown as Finding;

function rowsFor(counts: Array<[Finding["severity"], number]>) {
  const findings: Finding[] = [];
  for (const [severity, count] of counts) {
    for (let i = 0; i < count; i += 1) findings.push(finding(severity, `${severity}-${i}`));
  }
  return resolvePulseRows("signals", { findings, metrics: [] });
}

function arcs(container: HTMLElement) {
  return [...container.querySelectorAll("svg circle")].filter((circle) =>
    circle.getAttribute("stroke-dasharray"),
  );
}

const CIRCUMFERENCE = 2 * Math.PI * (120 - 18) / 2;

describe("PulsePanel composition ring", () => {
  it("allocates the whole circumference, so the ring is always 100%", () => {
    const { rows, total } = rowsFor([["high", 2], ["medium", 2]]);
    const { container } = render(
      <PulsePanel metric="signals" metricLabel="Open issues by severity" headline="4"
        caption="c" rows={rows} total={total} />,
    );
    const drawn = arcs(container);
    expect(drawn).toHaveLength(2);
    // Each slice's visible length; together they must equal the full circle.
    const lengths = drawn.map((c) => Number.parseFloat(c.getAttribute("stroke-dasharray")!.split(" ")[0]));
    const sum = lengths.reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(CIRCUMFERENCE, 1);
  });

  it("gives the largest count the largest arc", () => {
    const { rows, total } = rowsFor([["high", 2], ["medium", 5], ["low", 1]]);
    const { container } = render(
      <PulsePanel metric="signals" metricLabel="Open issues by severity" headline="8"
        caption="c" rows={rows} total={total} />,
    );
    const lengths = arcs(container).map((c) =>
      Number.parseFloat(c.getAttribute("stroke-dasharray")!.split(" ")[0]),
    );
    // Drawn descending, so the first arc is the biggest — and Medium (5) wins.
    expect(lengths[0]).toBeGreaterThan(lengths[1]);
    expect(lengths[1]).toBeGreaterThan(lengths[2]);
    expect(lengths[0] / CIRCUMFERENCE).toBeCloseTo(5 / 8, 2);
  });

  it("maps High to red, Medium to grey and Low to our blue", () => {
    const { rows, total } = rowsFor([["high", 1], ["medium", 1], ["low", 1]]);
    const { container } = render(
      <PulsePanel metric="signals" metricLabel="Open issues by severity" headline="3"
        caption="c" rows={rows} total={total} />,
    );
    const strokes = arcs(container).map((c) => c.getAttribute("stroke"));
    expect(strokes).toContain(palette.arc.high);
    expect(strokes).toContain(palette.arc.medium);
    expect(strokes).toContain(palette.arc.low);
    // The pinned colours themselves: red, grey, and the brand blue.
    expect(palette.arc.high.toLowerCase()).toBe("#ba1a1a");
    expect(palette.arc.medium.toLowerCase()).toBe("#8c8c93");
    expect(palette.arc.low.toLowerCase()).toBe("#2a14b4");
  });

  it("names every slice, so nothing depends on colour alone", () => {
    const { rows, total } = rowsFor([["high", 2], ["medium", 2]]);
    const { container } = render(
      <PulsePanel metric="signals" metricLabel="Open issues by severity" headline="4"
        caption="c" rows={rows} total={total} />,
    );
    // The visible legend carries label + count + share as text.
    expect(screen.getByText("High")).toBeInTheDocument();
    expect(screen.getByText("Medium")).toBeInTheDocument();
    expect(screen.getAllByText("50%")).toHaveLength(2);
    // And the ring has a screen-reader table with the same facts.
    const srText = container.querySelector("ul.sr-only")!.textContent;
    expect(srText).toContain("High: 2 of 4 (50%)");
    expect(srText).toContain("Medium: 2 of 4 (50%)");
  });

  it("renders the empty state rather than an empty ring", () => {
    const { container } = render(
      <PulsePanel metric="signals" metricLabel="Open issues by severity" headline="0"
        caption="c" rows={[]} total={0} />,
    );
    expect(container.querySelector("svg")).toBeNull();
    expect(screen.getByText("No open findings")).toBeInTheDocument();
  });
});
