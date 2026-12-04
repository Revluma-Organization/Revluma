import { render, screen, act } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  InvestigationOverlay,
  InvestigationStatus,
  shouldShowInvestigation,
} from "./RevInvestigationOverlay";
import {
  stageAt,
  stageIndexAt,
  buildRain,
  STAGE_INTERVAL_MS,
  INVESTIGATION_STAGES,
} from "@/lib/revInvestigationStage";

/**
 * The investigation takeover.
 *
 * The bug this whole feature answers: while Rev investigated, the full-screen
 * call went quiet — "it doesn't tell the user, it just goes quiet". So the
 * things worth pinning are (a) the takeover is scoped to the full-screen view
 * and the investigating activity only, (b) it always names what is happening,
 * (c) it never claims progress it cannot know, and (d) it disappears the
 * moment the investigation finishes so the normal orb returns.
 */

describe("shouldShowInvestigation", () => {
  it("takes over only on the full-screen view while investigating", () => {
    expect(shouldShowInvestigation("checking", "full")).toBe(true);
  });

  it("leaves the in-chat call bar alone", () => {
    // The compact bar keeps its own activity text; a full-screen takeover
    // inside a composer would be unusable.
    expect(shouldShowInvestigation("checking", "chat")).toBe(false);
  });

  it("does not take over for any other activity", () => {
    for (const activity of ["listening", "user", "rev", "thinking"]) {
      expect(shouldShowInvestigation(activity, "full")).toBe(false);
    }
  });

  it("returns to the normal orb as soon as the investigation ends", () => {
    // The activity flips to "rev" when Rev starts speaking the answer.
    expect(shouldShowInvestigation("rev", "full")).toBe(false);
  });
});

describe("investigation stages", () => {
  it("rotates through the pipeline on a timer", () => {
    expect(stageIndexAt(0)).toBe(0);
    expect(stageIndexAt(STAGE_INTERVAL_MS - 1)).toBe(0);
    expect(stageIndexAt(STAGE_INTERVAL_MS)).toBe(1);
    expect(stageIndexAt(STAGE_INTERVAL_MS * 2)).toBe(2);
  });

  it("holds on the last stage instead of looping", () => {
    // A long investigation must not look like it restarted from the top.
    const last = INVESTIGATION_STAGES.length - 1;
    expect(stageIndexAt(STAGE_INTERVAL_MS * 999)).toBe(last);
    expect(stageAt(STAGE_INTERVAL_MS * 999)).toBe(INVESTIGATION_STAGES[last]);
  });

  it("never reports a percentage or a completion figure", () => {
    // We do not know how far along the pipeline is; claiming progress would be
    // invented data.
    for (const stage of INVESTIGATION_STAGES) {
      expect(stage.label).not.toMatch(/\d+\s*%/);
      expect(stage.detail).not.toMatch(/\d+\s*%/);
    }
  });

  it("tolerates nonsense elapsed times", () => {
    expect(stageAt(Number.NaN)).toBe(INVESTIGATION_STAGES[0]);
    expect(stageAt(-500)).toBe(INVESTIGATION_STAGES[0]);
  });
});

describe("glyph rain", () => {
  it("is deterministic, so a re-render does not reshuffle the screen", () => {
    expect(buildRain()).toEqual(buildRain());
    expect(buildRain(1)).not.toEqual(buildRain(2));
  });

  it("builds tall streams, not short blocks", () => {
    // A short block leaves most columns off-screen at any instant, which
    // renders as an empty field with a few stray glyphs.
    for (const column of buildRain()) {
      expect(column.glyphs.split("\n").length).toBeGreaterThan(20);
    }
  });
});

describe("InvestigationOverlay", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("renders nothing when no investigation is running", () => {
    const { container } = render(<InvestigationOverlay active={false} elapsedMs={0} />);
    expect(container.querySelector("[data-rev-investigation]")).toBeNull();
  });

  it("is hidden from assistive tech — the status text carries the meaning", () => {
    const { container } = render(<InvestigationOverlay active elapsedMs={0} />);
    expect(container.querySelector("[data-rev-investigation]")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });

  it("does not trap the pointer, so call controls stay reachable", () => {
    const { container } = render(<InvestigationOverlay active elapsedMs={0} />);
    expect(container.querySelector("[data-rev-investigation]")!.className).toContain(
      "pointer-events-none",
    );
  });
});

describe("InvestigationStatus", () => {
  it("says what is happening and which step", () => {
    render(<InvestigationStatus active elapsedMs={0} />);
    expect(screen.getByText(/Investigating/)).toBeInTheDocument();
    expect(screen.getByText(/Reading your open findings/)).toBeInTheDocument();
  });

  it("advances the step as time passes", () => {
    const { rerender } = render(<InvestigationStatus active elapsedMs={0} />);
    expect(screen.getByText(/Reading your open findings/)).toBeInTheDocument();
    rerender(<InvestigationStatus active elapsedMs={STAGE_INTERVAL_MS * 2} />);
    expect(screen.getByText(/Checking evidence freshness/)).toBeInTheDocument();
  });

  it("shows an elapsed timer, so a long wait is visibly progressing", () => {
    render(<InvestigationStatus active elapsedMs={65_000} />);
    expect(screen.getByText("01:05")).toBeInTheDocument();
  });

  it("is announced politely once, not on every rotation", () => {
    const { container } = render(<InvestigationStatus active elapsedMs={0} />);
    const region = container.querySelector("[data-rev-investigation-status]");
    expect(region).toHaveAttribute("role", "status");
    expect(region).toHaveAttribute("aria-live", "polite");
  });

  it("disappears when the investigation ends", () => {
    const { container } = render(<InvestigationStatus active={false} elapsedMs={0} />);
    expect(container.querySelector("[data-rev-investigation-status]")).toBeNull();
  });
});
