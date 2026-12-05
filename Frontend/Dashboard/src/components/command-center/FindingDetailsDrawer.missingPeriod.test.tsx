import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { Sheet } from "@/components/ui/sheet";
import { FindingDetailsDrawer } from "./FindingDetailsDrawer";
import { ccFinding } from "@/test/commandCenterFixtures";
import type { Finding } from "./types";

/**
 * The drawer must survive observations whose `period` was never set.
 *
 * `priorityFindingService.observationFor` builds observations through three
 * helpers — `money`, `count` and `statusObs` — and only `statusObs` defaults
 * `period`. The money/count paths pass it positionally, so any type that
 * calls them without a period produces `period: undefined`. In production
 * that is not hypothetical: of the 25 open finding types, 12 produce such an
 * observation, and seven of them were open at the time this was written
 * (`discount_dependence`, `payment_decline_pattern`, `store_conversion_low`,
 * `traffic_decline`, `cart_to_checkout_drop`, `non_buying_traffic`,
 * `store_policies_missing`).
 *
 * The drawer rendered `{obs.period.replaceAll("_", " ")}`, so opening any of
 * those findings threw
 *
 *   TypeError: Cannot read properties of undefined (reading 'replaceAll')
 *
 * and took the whole page down via the error boundary. The fixtures used by
 * the other tests always carried a period, so nothing caught it.
 */

const findingWith = (overrides: Record<string, unknown>): Finding =>
  ccFinding({ id: "finding-1", severity: "high", ...overrides }) as Finding;

function renderDrawer(finding: Finding) {
  return render(
    <MemoryRouter>
      {/* The drawer renders into SheetPortal, which requires a Sheet ancestor. */}
      <Sheet open>
        <FindingDetailsDrawer finding={finding} rank={1} isPrimary onInvestigate={vi.fn()} />
      </Sheet>
    </MemoryRouter>,
  );
}

describe("FindingDetailsDrawer — observations without a period", () => {
  it("renders an observation whose period is undefined instead of throwing", () => {
    const finding = findingWith({
      evidence: {
        classification: "verified_observation",
        source: "intelligence_findings",
        observations: [
          // Exactly what `count(value, label)` produces for discount_dependence.
          { label: "Orders with a discount", value: 12, unit: "count", currency: null, period: undefined, availability: "available" },
        ],
        references: [],
        duplicate_finding_ids: [],
      },
    });

    expect(() => renderDrawer(finding)).not.toThrow();
    expect(screen.getByText("Orders with a discount")).toBeTruthy();
    // Falls back to a neutral noun rather than an empty styled line.
    expect(screen.getByText("Observation")).toBeTruthy();
  });

  it("renders an observation whose period is an empty string", () => {
    const finding = findingWith({
      evidence: {
        classification: "verified_observation",
        source: "intelligence_findings",
        observations: [
          { label: "Sessions", value: 3, unit: "count", currency: null, period: "", availability: "available" },
        ],
        references: [],
        duplicate_finding_ids: [],
      },
    });

    expect(() => renderDrawer(finding)).not.toThrow();
    expect(screen.getByText("Observation")).toBeTruthy();
  });

  it("still renders a real period, capitalised", () => {
    const finding = findingWith({
      evidence: {
        classification: "verified_observation",
        source: "intelligence_findings",
        observations: [
          { label: "Current orders", value: 4, unit: "count", currency: null, period: "current", availability: "available" },
        ],
        references: [],
        duplicate_finding_ids: [],
      },
    });

    renderDrawer(finding);
    expect(screen.getByText("current")).toBeTruthy();
  });

  it("renders a finding whose lifecycle validity is missing", () => {
    const finding = findingWith({
      lifecycle: { current_validity: undefined },
    });

    expect(() => renderDrawer(finding)).not.toThrow();
    expect(screen.getAllByText("Not recorded").length).toBeGreaterThan(0);
  });
});
