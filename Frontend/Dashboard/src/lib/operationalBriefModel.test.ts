import { describe, expect, it } from "vitest";
import type { CommandCenterData } from "@/components/command-center/types";
import { ccFixture, ccPriorityFixture, ccResource } from "@/test/commandCenterFixtures";
import { businessHealthFixture } from "@/test/businessHealthFixtures";
import { formatBriefTime, formatShortDay, resolveOperationalBrief } from "./operationalBriefModel";

/**
 * The brief's rules, tested where they are decided.
 *
 * Every one of these is a way the document could lie to a merchant: a
 * percentage of nothing, a metric that cannot be evidenced shown as zero, a
 * number with a percent sign the backend never computed. The render layer is
 * downstream of all of it.
 */

describe("resolveOperationalBrief — coverage", () => {
  it("computes the verified percentage from the resources actually reported", () => {
    const data = ccFixture({
      evidence: {
        ...ccFixture().evidence,
        resources: [
          ccResource({ resource: "orders", label: "orders", availability: "available" }),
          ccResource({ resource: "products", label: "products", availability: "available" }),
          ccResource({ resource: "inventory", label: "inventory", availability: "unauthorized" }),
          ccResource({ resource: "customers", label: "customers", availability: "available" }),
        ] as CommandCenterData["evidence"]["resources"],
      },
    });
    const model = resolveOperationalBrief(data);
    expect(model.window.verifiedChip?.label).toBe("75% Telemetry Verified");
    // 75% must not be toned as if it were fine.
    expect(model.window.verifiedChip?.tone).toBe("attention");
  });

  it("does not claim 100% when nothing was reported", () => {
    const data = ccFixture({
      evidence: { ...ccFixture().evidence, resources: [] },
    });
    // A percentage of nothing is not certainty; the chip is withheld entirely.
    expect(resolveOperationalBrief(data).window.verifiedChip).toBeNull();
  });

  it("states evidence quality even when it is good news", () => {
    const model = resolveOperationalBrief(ccFixture());
    expect(model.assessment.dataQuality.label).toBeTruthy();
    expect(model.assessment.isStale).toBe(false);
  });

  it("flags a stale brief rather than presenting it as current", () => {
    const base = ccFixture();
    const model = resolveOperationalBrief({
      ...base,
      business_state: { ...base.business_state, stale: true, presentation_status: "stale" },
    });
    expect(model.assessment.isStale).toBe(true);
    expect(model.assessment.dataQuality.label).toMatch(/stale/i);
  });
});

describe("resolveOperationalBrief — metrics never fabricate", () => {
  it("omits a metric whose value is null instead of showing zero", () => {
    const base = ccFixture();
    const model = resolveOperationalBrief({
      ...base,
      metrics: base.metrics.map((m) => ({ ...m, value: null, availability: "unknown" as const })),
    });
    expect(model.metrics).toHaveLength(0);
    // And the absence is stated, not left as a blank grid.
    expect(model.performanceNote).toBeTruthy();
  });

  it("omits a withheld zero rather than printing it as evidence", () => {
    const base = ccFixture();
    const model = resolveOperationalBrief({
      ...base,
      metrics: [
        {
          ...base.metrics[0],
          value: 0,
          zero_semantics: "unverified_zero_withheld" as const,
        },
      ],
    });
    expect(model.metrics).toHaveLength(0);
  });

  it("only adds a change chip when the backend computed one", () => {
    const data = ccFixture();
    const withoutHealth = resolveOperationalBrief({ ...data, business_health: null });
    for (const metric of withoutHealth.metrics) {
      expect(metric.change).toBeNull();
    }
  });

  it("takes the comparison from the indicator rather than deriving it", () => {
    const data = ccFixture({ business_health: businessHealthFixture() });
    const model = resolveOperationalBrief(data);
    const health = data.business_health!;
    for (const metric of model.metrics) {
      const indicator = health.indicators.find(
        (i) => i.title.toLowerCase() === metric.label.toLowerCase(),
      );
      if (indicator?.change_pct != null) {
        expect(metric.change?.label).toBe(
          `${indicator.change_pct > 0 ? "+" : ""}${indicator.change_pct.toFixed(1)}%`,
        );
      }
    }
  });
});

describe("resolveOperationalBrief — sections disappear, they do not pad", () => {
  it("offers no findings tab for a finding with no usable evidence", () => {
    const model = resolveOperationalBrief(ccFixture());
    expect(model.findings).toHaveLength(0);
  });

  it("keeps evidence and hypothesis in separate lists", () => {
    const model = resolveOperationalBrief(ccPriorityFixture());
    for (const finding of model.findings) {
      expect(finding.verifiedEvidence.length).toBeGreaterThan(0);
      // The two lists can never be the same array — that would be the bug this
      // separation exists to prevent.
      expect(finding.possibleFactors).not.toEqual(finding.verifiedEvidence);
    }
  });

  it("gives an empty priorities column a reason, not a blank", () => {
    const base = ccFixture();
    const model = resolveOperationalBrief({
      ...base,
      findings: [],
      priority_finding: null,
      priority_selection: {
        ...base.priority_selection,
        no_defensible_priority: true,
        reason: "No finding cleared the evidence threshold in this window.",
      },
    });
    expect(model.priorities).toHaveLength(0);
    expect(model.prioritiesEmpty?.explanation).toContain("evidence threshold");
  });

  it("never labels a system event as a business outcome", () => {
    const model = resolveOperationalBrief(ccFixture());
    // History rows come only from `activity.kind === "business"`.
    expect(model.history).toHaveLength(0);
  });
});

describe("formatBriefTime", () => {
  const now = new Date("2026-12-04T18:00:00Z");

  it("says Today only for the store's own calendar day", () => {
    const same = formatBriefTime("2026-12-04T07:40:00Z", "UTC", now);
    expect(same?.label).toBe("Today · 07:40");
  });

  it("says Yesterday for the previous local day", () => {
    const prev = formatBriefTime("2026-12-03T16:15:00Z", "UTC", now);
    expect(prev?.label).toBe("Yesterday · 16:15");
  });

  it("falls back to the date beyond that, and keeps the timezone in the title", () => {
    const older = formatBriefTime("2026-12-01T09:20:00Z", "UTC", now);
    expect(older?.label).toBe("Dec 01 · 09:20");
    expect(older?.exact).toContain("UTC");
  });

  it("returns null rather than inventing a time for a bad value", () => {
    expect(formatBriefTime(null, "UTC", now)).toBeNull();
    expect(formatBriefTime("not-a-date", "UTC", now)).toBeNull();
  });

  it("formats a short day for the history table", () => {
    expect(formatShortDay("2026-12-01T09:20:00Z", "UTC")).toBe("Dec 01");
    expect(formatShortDay(null)).toBeNull();
  });
});

describe("resolveOperationalBrief — type surface", () => {
  it("returns a model with every documented section present as a key", () => {
    const model = resolveOperationalBrief(ccFixture());
    for (const key of [
      "window",
      "assessment",
      "signals",
      "metrics",
      "developments",
      "findings",
      "priorities",
      "history",
      "footerNotes",
    ] as const) {
      expect(model).toHaveProperty(key);
    }
  });

  it("does not mutate the payload it was given", () => {
    const data = ccFixture({ business_health: businessHealthFixture() });
    const before = JSON.stringify(data);
    resolveOperationalBrief(data);
    expect(JSON.stringify(data)).toBe(before);
  });
});

// Keep the imported type meaningfully referenced for the compiler.
export type _BriefTestData = CommandCenterData;

describe("resolveOperationalBrief — confidence is never fabricated", () => {
  it("carries a null score when the backend recorded no numerical_score", () => {
    const model = resolveOperationalBrief(ccPriorityFixture());
    const priority = model.signals.find((s) => s.isPriority);
    expect(priority).toBeTruthy();
    // The contract declares numerical_score as always null today. The point of
    // this assertion is that the model does not paper over that with a stand-in.
    expect(priority!.confidence!.score).toBeNull();
    expect(priority!.confidence!.band).toBe("High");
  });

  it("never prints a percentage in the recommended-priority label without a score", () => {
    const model = resolveOperationalBrief(ccPriorityFixture());
    const priority = model.priorities[0];
    expect(priority).toBeTruthy();
    // Regression guard: this label used to read "High · 90% conf." for a
    // finding whose payload contained no score at all.
    expect(priority.confidence.label).not.toMatch(/%/);
    expect(priority.confidence.label).toBe("High");
  });

  it("uses the backend's score when one is genuinely present", () => {
    const data = ccPriorityFixture();
    data.findings = data.findings.map((f) => ({
      ...f,
      confidence: { ...f.confidence, numerical_score: 0.42 },
    })) as CommandCenterData["findings"];
    data.priority_finding = data.findings[0];

    const model = resolveOperationalBrief(data);
    expect(model.signals.find((s) => s.isPriority)!.confidence!.score).toBeCloseTo(42, 5);
    expect(model.priorities[0].confidence.label).toBe("High \u00b7 42%");
  });

  it("clamps an out-of-range score rather than drawing past the ring", () => {
    const data = ccPriorityFixture();
    data.findings = data.findings.map((f) => ({
      ...f,
      confidence: { ...f.confidence, numerical_score: 140 },
    })) as CommandCenterData["findings"];
    data.priority_finding = data.findings[0];

    const model = resolveOperationalBrief(data);
    expect(model.signals.find((s) => s.isPriority)!.confidence!.score).toBe(100);
  });
});
