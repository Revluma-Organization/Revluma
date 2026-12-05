import { describe, expect, it } from "vitest";
import type { CommandCenterData } from "@/components/command-center/types";
import { ccFixture, ccPriorityFixture, ccResource } from "@/test/commandCenterFixtures";
import { businessHealthFixture } from "@/test/businessHealthFixtures";
import {
  sharedIndicatorNote,
  buildReadinessPerformanceModel,
  resolveGaps,
  resolveHeadlines,
  resolveHistory,
  resolveIndicators,
  resolveReadiness,
} from "./storeReadiness";

/**
 * The screen's rules, tested where they are decided.
 *
 * Every assertion here corresponds to a figure in the supplied design that the
 * payload cannot support. The design was convincing precisely because its
 * numbers looked authoritative — which is the failure mode this file exists to
 * prevent.
 */

const withHealth = (extra: Partial<CommandCenterData> = {}) =>
  ccFixture({ business_health: businessHealthFixture(), ...extra });

const resource = (extra: Partial<CommandCenterData["evidence"]["resources"][number]> = {}) =>
  ccResource(extra) as CommandCenterData["evidence"]["resources"][number];

/**
 * A payload where every foundation check can be graded: all six resources are
 * readable and certified, the period is long enough for depth, and the
 * integration indicator is present.
 */
const withFullCoverage = () =>
  ccFixture({
    business_health: businessHealthFixture(),
    evidence: {
      ...ccFixture().evidence,
      resources: [
        resource({ resource: "shop identity", label: "shop identity" }),
        resource({ resource: "products", label: "products" }),
        resource({ resource: "orders", label: "orders" }),
        resource({ resource: "customers", label: "customers" }),
        resource({ resource: "inventory.levels", label: "inventory levels" }),
        resource({ resource: "webhooks", label: "webhooks" }),
      ],
    },
  });

describe("readiness", () => {
  it("grades the six foundations and never counts an ungraded check as a failure", () => {
    const model = resolveReadiness(withHealth());
    expect(model.checks.map((check) => check.id)).toEqual([
      "integration",
      "catalogue",
      "order_customer_sync",
      "inventory_coverage",
      "historical_depth",
      "webhook_freshness",
    ]);
    // A check that could not be graded must not be counted as a failure.
    expect(model.graded + model.unknown).toBe(model.checks.length);
    // This fixture leaves one check unassessed, so no percentage is claimed —
    // the counts carry the story instead.
    expect(model.unknown).toBeGreaterThan(0);
    expect(model.scorePct).toBeNull();
    expect(model.summary).toMatch(new RegExp(`^${model.ready} of ${model.graded}`));
  });

  it("reports a null score rather than 0% when nothing could be assessed", () => {
    const data = ccFixture();
    data.evidence.resources = [];
    const model = resolveReadiness({ ...data, business_health: undefined });
    // 0% would read as "everything failed". Nothing was assessed at all.
    expect(model.ready).toBe(0);
    expect(model.graded).toBe(0);
    expect(model.scorePct).toBeNull();
    expect(model.summary).toMatch(/could be assessed/i);
  });

  it("never grades an unreadable resource as ready", () => {
    const data = withHealth({
      evidence: {
        ...ccFixture().evidence,
        resources: [resource({ resource: "inventory.levels", label: "inventory levels", availability: "unauthorized" })],
      },
    });
    const inventory = resolveReadiness(data).checks.find((check) => check.id === "inventory_coverage");
    expect(inventory?.state).toBe("attention");
    // Separate from a resource that is readable but uncertified.
    expect(inventory?.detail).toMatch(/could not be read/i);
  });

  it("distinguishes a data gap from a commercial failure in the check wording", () => {
    const data = withHealth({
      evidence: {
        ...ccFixture().evidence,
        resources: [resource({ resource: "inventory.levels", label: "inventory levels", coverage: "not_certified" })],
      },
    });
    const inventory = resolveReadiness(data).checks.find((check) => check.id === "inventory_coverage");
    expect(inventory?.state).toBe("incomplete");
    expect(inventory?.detail).toMatch(/readable but not certified/i);
    expect(inventory?.detail).not.toMatch(/out of stock|failing|broken/i);
  });

  it("calls a short window incomplete instead of pretending depth is fine", () => {
    const data = withHealth();
    // A 4-day window on the health contract itself.
    data.business_health!.reporting_period.current = {
      label: "Last 4 days",
      start: "2026-11-04T00:00:00Z",
      end: "2026-11-08T00:00:00Z",
    };
    const depth = resolveReadiness(data).checks.find((check) => check.id === "historical_depth");
    expect(depth?.state).toBe("incomplete");
    expect(depth?.detail).toMatch(/4 days/);
  });

  it("reads the window from the health contract before any other source", () => {
    // Regression: only the store context was consulted, so a store with a
    // complete health contract still reported "the reporting period length was
    // not reported" — a false unknown that suppressed the readiness score for
    // every real store. The health contract's own window is the authoritative
    // one, because it is the window the figures were computed over.
    const data = withHealth();
    data.context.reporting_period = { ...data.context.reporting_period, start: null, end: null };
    const depth = resolveReadiness(data).checks.find((check) => check.id === "historical_depth");
    expect(depth?.state).not.toBe("unknown");
    expect(depth?.detail).toMatch(/7 days/);
  });

  it("does not quote one contract-wide sentence as the integration reason", () => {
    // The integration indicator's explanation is often the revenue sentence,
    // which under "Shopify integration" reads as a claim about the connection.
    const data = withHealth();
    const integration = resolveReadiness(data).checks.find((check) => check.id === "integration");
    expect(integration?.state).toBe("ready");
    expect(integration?.detail).toMatch(/Shopify connection as healthy/i);
    expect(integration?.detail).not.toMatch(/Revenue is steady/);
  });

  it("treats a missing integration assessment as unknown, not healthy", () => {
    const data = withHealth();
    data.business_health = { ...data.business_health!, indicators: data.business_health!.indicators.filter((i) => i.category !== "integration") };
    const integration = resolveReadiness(data).checks.find((check) => check.id === "integration");
    expect(integration?.state).toBe("unknown");
  });
});

describe("indicators", () => {
  it("states the backend's own status word and never a synthesised one", () => {
    const rows = resolveIndicators(withHealth());
    const revenue = rows.find((row) => row.id === "revenue");
    expect(revenue?.status).toBe("healthy");
    expect(revenue?.note).toBeTruthy();
  });

  it("formats a revenue measurement without inventing a currency", () => {
    const rows = resolveIndicators(withHealth());
    const revenue = rows.find((row) => row.id === "revenue");
    expect(revenue?.measurement).toContain("42,510.50");
    expect(revenue?.measurement).toContain("-5.2%");
    expect(revenue?.measurement).toContain("$42,510.50");
  });

  it("drops a measurement it cannot format rather than printing a placeholder", () => {
    const data = withHealth();
    data.business_health = {
      ...data.business_health!,
      indicators: data.business_health!.indicators.map((indicator) =>
        indicator.category === "revenue" ? { ...indicator, value: null } : indicator,
      ),
    };
    const revenue = resolveIndicators(data).find((row) => row.id === "revenue");
    expect(revenue?.measurement).toBeNull();
  });

  it("reports abandoned checkouts as a count, never as a percentage", () => {
    // The checkout indicator's `value` is the number of abandoned checkouts.
    // Formatting it as a rate turned 9 into "9.0%", a figure the payload never
    // contained. conversion_rate is a separate field and is labelled as such.
    const rows = resolveIndicators(withHealth());
    const checkouts = rows.find((row) => row.id === "checkouts");
    expect(checkouts?.measurement).toContain("9 abandoned");
    expect(checkouts?.measurement).toContain("76.9% completed");
    expect(checkouts?.measurement).not.toMatch(/^9\.0%/);
  });

  it("refuses a percentage while any check is still unassessed", () => {
    // Regression: a store with no business health at all showed "100%" on the
    // ring and a green "2 of 2 ready" badge, because the score divided two ready
    // checks by the two that happened to be assessable and ignored the four that
    // were not. A percentage over a minority of the checks is not a headline.
    const model = resolveReadiness(ccPriorityFixture());
    expect(model.graded).toBeLessThan(model.checks.length);
    expect(model.graded * 2).toBeLessThan(model.checks.length);
    expect(model.scorePct).toBeNull();
    expect(model.summary).toMatch(/counts rather than a percentage/i);
    expect(model.summary).not.toMatch(/%/);
  });

  it("reports a percentage once every check could be assessed", () => {
    // The guard must not suppress a legitimate score: with no unknowns left
    // there is no denominator to second-guess, so the percent stands.
    const model = resolveReadiness(withFullCoverage());
    expect(model.unknown).toBe(0);
    expect(model.scorePct).toBe(Math.round((model.ready / model.checks.length) * 100));
  });

  it("surfaces a note shared by every indicator once, and only then", () => {
    // A single identical explanation on all rows is a statement about the
    // contract, not five findings. The table shows it once instead of repeating
    // it down a column.
    const shared = withHealth();
    expect(sharedIndicatorNote(resolveIndicators(shared))).toBe(
      "Revenue is steady versus the previous 7 days.",
    );

    const distinct = withHealth();
    distinct.business_health!.indicators = distinct.business_health!.indicators.map(
      (indicator, index) => ({ ...indicator, explanation: `Distinct note ${index}.` }),
    );
    expect(sharedIndicatorNote(resolveIndicators(distinct))).toBeNull();

    // One row is not a "shared" note — it is just that row's note.
    const single = withHealth();
    single.business_health!.indicators = [single.business_health!.indicators[0]];
    expect(sharedIndicatorNote(resolveIndicators(single))).toBeNull();
  });

  it("returns nothing when business health is absent", () => {
    expect(resolveIndicators(ccFixture())).toEqual([]);
  });
});

describe("gaps", () => {
  it("labels an uncertified source as a data gap, not a commercial one", () => {
    const data = withHealth({
      evidence: {
        ...ccFixture().evidence,
        resources: [resource({ resource: "inventory.levels", label: "inventory levels", coverage: "not_certified" })],
      },
    });
    const gap = resolveGaps(data).find((item) => item.id === "data-coverage");
    expect(gap?.kind).toBe("data");
    expect(gap?.explanation).toMatch(/not evidence that anything is broken/i);
  });

  it("never prints a confidence percentage for a finding", () => {
    const data = withHealth({ findings: ccPriorityFixture().findings });
    const commercial = resolveGaps(data).find((item) => item.kind === "commercial");
    expect(commercial).toBeTruthy();
    // confidence.numerical_score is typed null across the contract. "91%" would
    // be a number the backend never sent.
    expect(commercial!.confidence).not.toMatch(/%/);
    expect(commercial!.confidence).toMatch(/confidence/i);
  });

  it("ignores invalidated findings and unverified evidence", () => {
    const base = ccPriorityFixture().findings[0];
    const data = withHealth({
      findings: [
        { ...base, id: "invalidated", lifecycle: { ...base.lifecycle, invalidated: true } },
        { ...base, id: "hypothetical", evidence: { ...base.evidence, classification: "hypothesis" } },
      ] as CommandCenterData["findings"],
    });
    expect(resolveGaps(data).filter((item) => item.kind === "commercial")).toEqual([]);
  });
});

describe("headline figures", () => {
  it("shows net revenue with the backend's own change", () => {
    const figures = resolveHeadlines(withHealth());
    const revenue = figures.find((figure) => figure.id === "net-revenue");
    expect(revenue?.change).toBe("-5.2%");
    expect(revenue?.changeTone).toBe("negative");
  });

  it("omits the change chip when the backend computed no comparison", () => {
    const data = withHealth();
    data.business_health = {
      ...data.business_health!,
      indicators: data.business_health!.indicators.map((indicator) =>
        indicator.category === "revenue" ? { ...indicator, change_pct: null } : indicator,
      ),
    };
    expect(resolveHeadlines(data).find((f) => f.id === "net-revenue")?.change).toBeNull();
  });

  it("derives AOV only from two real numbers, and says so", () => {
    const figures = resolveHeadlines(withHealth());
    const aov = figures.find((figure) => figure.id === "average-order-value");
    // 42510.50 / 312 = 136.25 (rounded to 2dp by toLocaleString)
    expect(aov).toBeTruthy();
    // Carries the ISO code: a bare "136.25" beside a money label leaves the
    // unit ambiguous.
    expect(aov!.value).toMatch(/\$136\.2/);
    expect(aov!.note).toMatch(/derived/i);
    expect(aov!.note).toMatch(/312/);
  });

  it("refuses to divide by a zero order count", () => {
    const data = withHealth();
    data.business_health = {
      ...data.business_health!,
      indicators: data.business_health!.indicators.map((indicator) =>
        indicator.category === "orders" ? { ...indicator, value: 0 } : indicator,
      ),
    };
    expect(resolveHeadlines(data).find((f) => f.id === "average-order-value")).toBeUndefined();
  });
});

describe("history", () => {
  it("is empty, because the payload carries no previous snapshots", () => {
    // The design showed three dated entries. Substituting recorded sync activity
    // for readiness-over-time would be a different claim wearing the same label.
    expect(resolveHistory()).toEqual([]);
  });
});

describe("the model as a whole", () => {
  it("flags absent business health without throwing", () => {
    const model = buildReadinessPerformanceModel(ccFixture());
    expect(model.noHealth).toBe(true);
    expect(model.indicators).toEqual([]);
    expect(model.headlines).toEqual([]);
    // Readiness is still gradeable from evidence resources alone.
    expect(model.readiness.checks.length).toBe(6);
  });

  it("never mutates the payload", () => {
    const data = withHealth();
    const snapshot = JSON.stringify(data);
    buildReadinessPerformanceModel(data);
    expect(JSON.stringify(data)).toBe(snapshot);
  });
});
