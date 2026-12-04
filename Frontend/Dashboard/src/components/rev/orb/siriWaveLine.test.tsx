import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SiriWaveLine } from "./siriWaveLine";
import { createStateMix, blendStates, approach, stateEnergy, clamp01 } from "./orbState";
import { mixRgb, rgba } from "./orbColor";

/**
 * The assistant orb's contract.
 *
 * jsdom has no canvas and no layout, so these pin the *model* — the maths that
 * decides what the orb draws — plus the DOM contract the call bar depends on.
 * Rendering is verified separately in Chromium (payload grows with state:
 * idle 326px → speaking 1136px of painted pixels).
 */

describe("orb state model", () => {
  it("blends weights that always sum to one", () => {
    const mix = createStateMix("idle");
    for (let i = 0; i < 40; i += 1) mix.update("listening", 1 / 60);
    const total = Object.values(mix.weights).reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(1, 6);
  });

  it("reaches the target state and releases the previous one", () => {
    const mix = createStateMix("idle");
    for (let i = 0; i < 60; i += 1) mix.update("listening", 1 / 60);
    expect(mix.weights.listening).toBeGreaterThan(0.99);
    expect(mix.weights.idle).toBeLessThan(0.01);
  });

  it("blends parameter tables by weight", () => {
    const mix = createStateMix("idle");
    for (let i = 0; i < 60; i += 1) mix.update("speaking", 1 / 60);
    const table = {
      idle: { amp: 0, fill: 0 },
      connecting: { amp: 0, fill: 0 },
      listening: { amp: 0, fill: 0 },
      thinking: { amp: 0, fill: 0 },
      speaking: { amp: 1, fill: 1 },
      error: { amp: 0, fill: 0 },
      disabled: { amp: 0, fill: 0 },
    };
    const blended = blendStates(mix.weights, table);
    expect(blended.amp).toBeCloseTo(1, 2);
  });

  it("gives every active state a non-zero idle energy", () => {
    // A silent orb in a live state must still breathe, or the call looks frozen.
    for (const state of ["connecting", "listening", "thinking", "speaking"] as const) {
      expect(stateEnergy(state, 1.234)).toBeGreaterThan(0);
    }
    // Idle and disabled are genuinely still.
    expect(stateEnergy("idle", 1.234)).toBe(0);
    expect(stateEnergy("disabled", 1.234)).toBe(0);
  });

  it("approaches a target without overshooting", () => {
    let value = 0;
    for (let i = 0; i < 100; i += 1) value = approach(value, 1, 10, 1 / 60);
    expect(value).toBeLessThanOrEqual(1);
    expect(value).toBeGreaterThan(0.99);
  });

  it("clamps to 0..1", () => {
    expect(clamp01(-3)).toBe(0);
    expect(clamp01(3)).toBe(1);
    expect(clamp01(0.4)).toBe(0.4);
  });
});

describe("orb colour", () => {
  it("mixes in linear light, so midpoints do not dim", () => {
    const mid = mixRgb([0, 0, 0], [255, 255, 255], 0.5);
    // Linear-light blending of black and white lands near 188, not 128: a
    // naive sRGB average would make every blend look muddy.
    expect(mid[0]).toBeGreaterThan(170);
    expect(mid[0]).toBeLessThan(200);
  });

  it("formats rgba with clamped alpha", () => {
    expect(rgba([10, 20, 30], 2)).toBe("rgba(10,20,30,1.000)");
    expect(rgba([10, 20, 30], -1)).toBe("rgba(10,20,30,0.000)");
  });
});

describe("SiriWaveLine", () => {
  it("renders a canvas with an accessible name", () => {
    const { container } = render(<SiriWaveLine state="listening" size={44} />);
    expect(screen.getByRole("img", { name: /Rev is listening/ })).toBeInTheDocument();
    expect(container.querySelector("canvas")).toBeTruthy();
  });

  it("exposes the state on the DOM so styling and tests can read it", () => {
    const { container } = render(<SiriWaveLine state="thinking" />);
    expect(container.querySelector("[data-state]")).toHaveAttribute("data-state", "thinking");
  });

  it("applies size and colour as CSS variables for theming", () => {
    const { container } = render(
      <SiriWaveLine size={120} colorFrom="#22d3ee" colorTo="#e879f9" />,
    );
    const host = container.querySelector("[data-state]") as HTMLElement;
    expect(host.style.getPropertyValue("--orb-size")).toBe("120px");
    expect(host.style.getPropertyValue("--orb-color-from")).toBe("#22d3ee");
    expect(host.style.getPropertyValue("--orb-color-to")).toBe("#e879f9");
  });

  it("falls back to no accessible name when decorative", () => {
    // In the call bar the label is empty: the bar already names the call, so a
    // second naming would double-announce.
    const { container } = render(<SiriWaveLine label="" />);
    expect(container.querySelector("[role='img']")).toHaveAttribute("aria-label", "");
  });
});
