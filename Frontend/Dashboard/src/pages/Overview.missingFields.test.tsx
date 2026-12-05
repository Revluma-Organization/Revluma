import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ccFixture, ccFinding } from "@/test/commandCenterFixtures";

/**
 * The overview must survive a payload whose optional fields are absent.
 *
 * Every one of these mutations previously took the whole page down with
 * `TypeError: Cannot read properties of undefined (reading 'replaceAll')`,
 * surfaced as a blank screen by the top-level boundary:
 *
 *   confidence.classification   -> findingDisplay.confidenceTextFor
 *   reporting_period.kind       -> findingDisplay.periodLabelFor
 *   evidence.source             -> findingDisplay.categoryLabelFor
 *   category                    -> operationalBriefModel.categoryLabel
 *
 * They *used* to be typed as required strings in `Finding`, which is exactly
 * why the compiler never objected and the fixtures never exercised them: the
 * declared type was treated as a guarantee about the wire. It is not. A finding
 * stored before a field existed, or one built by a producer that omits it,
 * arrives without it.
 *
 * `Finding` now marks those fields optional and `tsconfig.app.json` enables
 * `strictNullChecks`, so the compiler rejects an unguarded read at build time
 * (see `findingTypeContract.test.ts`). This test stays as the runtime half of
 * the pair: it proves the guards are actually in place, not merely type-safe.
 *
 * This renders the real page with a mocked hook and asserts it renders at all.
 */

const hookState: any = {
  data: null, loading: false, refreshing: false, failure: null, announcement: "", refetch: vi.fn(),
};
vi.mock("@/hooks/useCommandCenter", () => ({ useCommandCenter: () => hookState }));
vi.mock("@/store/authStore", () => ({
  useAuthStore: (selector: any) => selector({ user: { first_name: "Test", email: "t@example.com" } }),
}));

// Imported after the mocks so the module graph sees them.
const { default: Overview } = await import("@/pages/Overview");

function base() {
  const finding = ccFinding({ id: "f1", severity: "high" });
  const data: any = ccFixture({ findings: [finding], priority_finding: finding } as any);
  return { data, finding };
}

const cases: Array<[string, (data: any, finding: any) => void]> = [
  ["confidence.classification missing", (_d, f) => { f.confidence = { classification: undefined }; }],
  ["confidence missing entirely", (_d, f) => { f.confidence = undefined; }],
  ["confidence.rationale missing", (_d, f) => { f.confidence = { ...f.confidence, rationale: undefined }; }],
  ["reporting_period.kind missing", (_d, f) => { f.reporting_period = { kind: undefined, timezone: undefined }; }],
  ["evidence.source missing", (_d, f) => { f.evidence.source = undefined; }],
  ["evidence.observations missing", (_d, f) => { f.evidence.observations = undefined; }],
  ["evidence.references missing", (_d, f) => { f.evidence.references = undefined; }],
  ["lifecycle missing", (_d, f) => { f.lifecycle = undefined; }],
  ["category missing", (_d, f) => { f.category = undefined; }],
  ["observation period missing", (_d, f) => {
    f.evidence.observations = [
      { label: "Orders with a discount", value: 12, unit: "count", currency: null, period: undefined, availability: "available" },
    ];
  }],
  ["several at once", (_d, f) => {
    f.confidence = undefined;
    f.category = undefined;
    f.reporting_period = { kind: undefined, timezone: undefined };
    f.evidence.source = undefined;
    f.evidence.observations = undefined;
    f.evidence.references = undefined;
  }],
];

describe("Overview — payload fields missing", () => {
  for (const [name, mutate] of cases) {
    it(`renders with ${name}`, () => {
      const { data, finding } = base();
      mutate(data, finding);
      hookState.data = data;

      expect(() => render(<MemoryRouter><Overview /></MemoryRouter>)).not.toThrow();
    });
  }
});
