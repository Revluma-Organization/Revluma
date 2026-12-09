import { render, screen } from "@testing-library/react";
import { act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WakingRevIndicator,
} from "./WakingRevIndicator";
import {
  WAKING_REV_DETAIL,
  WAKING_REV_LABEL,
  WAKING_REV_OVERDUE,
  isWarmingOverdue,
  warmingFromEvent,
} from "@/lib/revReadiness";

afterEach(() => {
  vi.useRealTimers();
});

const warming = (expectedMaxMs?: number) => ({
  reason: "python_cold_start",
  expectedMaxMs: expectedMaxMs ?? null,
});

describe("WakingRevIndicator", () => {
  it("names the wait and says the question is saved, with no invented countdown", () => {
    render(<WakingRevIndicator warming={warming(90_000)} />);
    const status = screen.getByRole("status", { name: WAKING_REV_LABEL });
    expect(status).toHaveTextContent(WAKING_REV_LABEL);
    expect(status).toHaveTextContent(/your question is already saved/i);
    // Up to a minute is honest for a hosting cold start; a countdown is not,
    // because the server cannot predict the wake.
    expect(status).toHaveTextContent(/up to a minute/i);
    expect(status.textContent).not.toMatch(/\b\d+\s*(s|sec|seconds?)\b/i);
    expect(status).not.toHaveAttribute("data-rev-waking", "overdue");
  });

  it("shows the cold-start state instead of the generic thinking pulse", () => {
    const { container } = render(<WakingRevIndicator warming={warming()} />);
    // It replaces the loading text rather than stacking on top of it.
    expect(container.querySelector("[data-rev-thinking]")).toBeNull();
    expect(screen.getByText(WAKING_REV_LABEL)).toBeInTheDocument();
    // The keepalive animation is decorative.
    expect(container.querySelector("svg")?.closest("[aria-hidden='true']")).not.toBeNull();
  });

  it("stops implying it will be quick once the server's own bound has passed", () => {
    vi.useFakeTimers();
    const startedAt = Date.now();
    render(<WakingRevIndicator warming={warming(90_000)} startedAt={startedAt} />);
    expect(screen.getByText(WAKING_REV_DETAIL)).toBeInTheDocument();

    // Inside the bound: still the ordinary explanation.
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByText(WAKING_REV_DETAIL)).toBeInTheDocument();

    // Past bound + grace: an honest change of expectation, not a spinner forever.
    act(() => { vi.advanceTimersByTime(50_000); });
    expect(screen.getByText(WAKING_REV_OVERDUE)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveAttribute("data-rev-waking", "overdue");
    // The reassurance changes: the question survives leaving the page.
    expect(screen.getByRole("status")).toHaveTextContent(/you can leave this page/i);
  });

  it("is a polite live region that announces once, not a per-tick chatter", () => {
    render(<WakingRevIndicator warming={warming()} />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveAttribute("aria-label", WAKING_REV_LABEL);
  });

  it("stops its overdue timer when the wait ends", () => {
    vi.useFakeTimers();
    const clearSpy = vi.spyOn(window, "clearInterval");
    const { unmount } = render(<WakingRevIndicator warming={warming()} />);
    unmount();
    expect(clearSpy).toHaveBeenCalled();
    clearSpy.mockRestore();
  });
});

describe("warming payloads", () => {
  it("reads the server's upper bound when it sends one", () => {
    expect(warmingFromEvent({ reason: "python_cold_start", expected_max_ms: 90_000 }))
      .toEqual({ reason: "python_cold_start", expectedMaxMs: 90_000 });
  });

  it("falls back to the cold-start reason and no bound on a partial frame", () => {
    expect(warmingFromEvent({})).toEqual({ reason: "python_cold_start", expectedMaxMs: null });
    expect(warmingFromEvent(null)).toEqual({ reason: "python_cold_start", expectedMaxMs: null });
    expect(warmingFromEvent({ expected_max_ms: "soon" })).toEqual({ reason: "python_cold_start", expectedMaxMs: null });
  });

  it("only calls a wait overdue after the bound plus grace, defaulting to 90s", () => {
    expect(isWarmingOverdue(warming(90_000), 90_000)).toBe(false);
    expect(isWarmingOverdue(warming(90_000), 104_000)).toBe(false);
    expect(isWarmingOverdue(warming(90_000), 106_000)).toBe(true);
    // No bound reported: the same default applies, never "overdue" at once.
    expect(isWarmingOverdue(warming(), 1_000)).toBe(false);
    expect(isWarmingOverdue(warming(), 106_000)).toBe(true);
  });
});
