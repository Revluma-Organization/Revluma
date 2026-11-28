import { describe, expect, it } from "vitest";
import {
  AXIS_SWING, PHASE_WRAP, amoebaTarget, createOrbMotion, nucleusOffset, speedTarget, stepOrbMotion, stretchAxis,
  stretchScales, stretchTarget,
  type OrbMotionInput,
} from "./revOrbMotion";

const input = (over: Partial<OrbMotionInput> = {}): OrbMotionInput =>
  ({ dt: 1 / 60, now: 0, activity: "listening", output: 0, waiting: false, muted: false, ...over });

function run(frames: number, over: (frame: number) => Partial<OrbMotionInput>, state = createOrbMotion()) {
  for (let f = 0; f < frames; f++) stepOrbMotion(state, input({ now: (f * 1000) / 60, ...over(f) }));
  return state;
}

describe("revOrbMotion", () => {
  it("only turns amoeboid while Rev speaks, more with a louder voice", () => {
    expect(amoebaTarget("listening", 1)).toBe(0);
    expect(amoebaTarget("user", 1)).toBe(0);
    expect(amoebaTarget("thinking", 1)).toBe(0);
    expect(amoebaTarget("rev", 0)).toBeCloseTo(0.45);
    expect(amoebaTarget("rev", 1)).toBe(1);
    expect(amoebaTarget("rev", 0.2)).toBeGreaterThan(amoebaTarget("rev", 0.1));
  });

  it("morphs into the amoeba quickly and relaxes back into the round orb", () => {
    const state = run(30, () => ({ activity: "rev", output: 0.7 }));
    expect(state.amoeba).toBeGreaterThan(0.8);
    run(150, () => ({ activity: "listening" }), state);
    expect(state.amoeba).toBeLessThan(0.01);
  });

  it("picks a plasma speed per moment, with Rev's voice winning over mute", () => {
    expect(speedTarget("listening", 0, false, false)).toBeCloseTo(0.9);
    expect(speedTarget("checking", 0, true, false)).toBeCloseTo(1.8);
    expect(speedTarget("listening", 0, false, true)).toBeCloseTo(0.5);
    expect(speedTarget("rev", 1, false, true)).toBeCloseTo(2.4);
  });

  it("integrates speed into phase without jumps and wraps for float precision", () => {
    const state = createOrbMotion();
    const before = state.phase;
    stepOrbMotion(state, input({ dt: 1 / 60 }));
    expect(state.phase - before).toBeGreaterThan(0);
    expect(state.phase - before).toBeLessThan(0.05);
    state.phase = PHASE_WRAP - 0.001;
    stepOrbMotion(state, input({ dt: 1 / 60 }));
    expect(state.phase).toBeLessThan(1);
  });

  it("pulls hard only while Rev speaks, harder when he is loud", () => {
    expect(stretchTarget("listening", 1)).toBe(0);
    expect(stretchTarget("user", 1)).toBe(0);
    expect(stretchTarget("thinking", 1)).toBe(0);
    expect(stretchTarget("rev", 0)).toBeCloseTo(0.4);
    expect(stretchTarget("rev", 1)).toBe(1);
  });

  it("holds a long stretch through speech, yanks further on syllables and recoils when he stops", () => {
    let peak = 0;
    const state = createOrbMotion();
    run(240, (f) => {
      peak = Math.max(peak, state.stretch);
      // ~4 syllables a second.
      return { activity: "rev", output: Math.sin((f / 60) * Math.PI * 8) > 0 ? 0.8 : 0.1 };
    }, state);
    expect(peak).toBeGreaterThan(0.9);
    expect(peak).toBeLessThanOrEqual(1.25);
    expect(state.stretch).toBeGreaterThan(0.4);
    let lowest = Infinity;
    run(180, () => { lowest = Math.min(lowest, state.stretch); return { activity: "listening" }; }, state);
    // One elastic recoil past round (a brief squash), then settled.
    expect(lowest).toBeLessThan(0);
    expect(lowest).toBeGreaterThanOrEqual(-0.15);
    expect(Math.abs(state.stretch)).toBeLessThan(0.005);
  });

  it("does not stretch for the merchant's voice or while idle", () => {
    const state = run(240, (f) => ({ activity: "user", output: f % 20 < 10 ? 1 : 0 }));
    expect(state.stretch).toBe(0);
    expect(state.amoeba).toBe(0);
    expect(stretchScales(state)).toEqual([1, 1]);
  });

  it("stays stable when frames stall (backgrounded tab)", () => {
    const state = { ...createOrbMotion(), stretch: 1.2, stretchVelocity: 40 };
    stepOrbMotion(state, input({ dt: 5, activity: "rev", output: 1, now: 1000 }));
    expect(Number.isFinite(state.stretch)).toBe(true);
    expect(state.stretch).toBeLessThanOrEqual(1.25);
    expect(state.stretch).toBeGreaterThanOrEqual(-0.15);
  });

  it("elongates along the pull and thins across it, roughly keeping its volume", () => {
    const [long, short] = stretchScales({ ...createOrbMotion(), stretch: 1.25 });
    expect(long).toBeGreaterThan(1.7);
    expect(short).toBeLessThan(0.7);
    expect(long * short).toBeGreaterThan(0.9);
    expect(long * short).toBeLessThan(1.3);
    const [sl, ss] = stretchScales({ ...createOrbMotion(), stretch: -0.15 });
    expect(sl).toBeLessThan(1);
    expect(ss).toBeGreaterThan(1);
  });

  it("swings the pull direction but never down over the label", () => {
    const state = createOrbMotion();
    const seen = new Set<number>();
    for (let p = 0; p < 400; p += 0.37) {
      state.phase = p;
      const axis = stretchAxis(state);
      expect(Math.abs(axis)).toBeLessThanOrEqual(AXIS_SWING + 1e-9);
      seen.add(Math.round(axis * 10));
    }
    expect(seen.size).toBeGreaterThan(5);
  });

  it("keeps the nucleus centred on the round orb and lets it drift in the amoeba", () => {
    expect(nucleusOffset(createOrbMotion())).toEqual([0, 0]);
    const [x, y] = nucleusOffset({ ...createOrbMotion(), amoeba: 1, phase: 7 });
    expect(Math.hypot(x, y)).toBeGreaterThan(0);
    expect(Math.hypot(x, y)).toBeLessThanOrEqual(0.16);
  });
});
