// Motion model for the full-screen Rev voice orb (RevLiveOrb). Pure and
// frame-rate independent so it can be unit tested and stepped from any rAF.
//
// - amoeba: 0 = the round Rev Intelligence orb, 1 = fully amoeboid. Rises
//   while Rev speaks (louder = more pseudopodia), relaxes back when he stops.
// - energy: smoothed output level; drives membrane tremor and core pulse.
// - speed / phase: plasma time. Speed changes are integrated into phase so the
//   animation never jumps when the moment changes.
// - stretch: how hard the cell is pulled long while Rev talks (0 = round).
//   A moderately damped spring: syllables yank it out, it holds a long pull
//   through speech, and it recoils elastically (a brief squash) when he stops.
//   The orb never moves position; only its shape stretches.
import type { CallActivity } from "@/lib/revLiveCall";

export interface OrbMotion {
  phase: number;
  amoeba: number;
  energy: number;
  speed: number;
  stretch: number;
  stretchVelocity: number;
  slowOutput: number;
  lastPullAt: number;
}

export interface OrbMotionInput {
  /** Seconds since the previous step (clamped internally). */
  dt: number;
  /** Timestamp in ms (performance.now / rAF time). */
  now: number;
  activity: CallActivity;
  /** Rev's output level, 0..1. */
  output: number;
  /** Connecting, checking the store or thinking. */
  waiting: boolean;
  muted: boolean;
}

/** Phase wraps here to keep shader float precision high on long calls. */
export const PHASE_WRAP = 3600;
// ~1.3 Hz with damping ratio ~0.6: a rubbery pull with one soft recoil, no wobble.
const STRETCH_K = 70;
const STRETCH_C = 10;
const STRETCH_MIN = -0.15;
const STRETCH_MAX = 1.25;
/** How far the stretch axis may swing from horizontal (radians, ~29°). Keeps the
 *  long pull beside the orb, never down over the activity label. */
export const AXIS_SWING = 0.5;

export function createOrbMotion(): OrbMotion {
  return { phase: 0, amoeba: 0, energy: 0, speed: 1, stretch: 0, stretchVelocity: 0, slowOutput: 0, lastPullAt: -Infinity };
}

/** How amoeboid the orb should be right now. */
export function amoebaTarget(activity: CallActivity, output: number): number {
  return activity === "rev" ? 0.45 + 0.55 * Math.min(1, Math.max(0, output) * 1.8) : 0;
}

/** How hard the cell should be pulled: a firm stretch through speech, harder when loud. */
export function stretchTarget(activity: CallActivity, output: number): number {
  return activity === "rev" ? 0.4 + 0.6 * Math.min(1, Math.max(0, output) * 1.6) : 0;
}

/** Plasma speed for the moment (1 = the logo's own pace). Rev's voice wins over mute. */
export function speedTarget(activity: CallActivity, output: number, waiting: boolean, muted: boolean): number {
  if (activity === "rev") return 1 + Math.min(1, Math.max(0, output) * 1.6) * 1.4;
  if (muted) return 0.5;
  if (waiting) return 1.8;
  return 0.9;
}

const approach = (value: number, target: number, rate: number, dt: number) =>
  value + (target - value) * (1 - Math.exp(-rate * dt));

export function stepOrbMotion(state: OrbMotion, input: OrbMotionInput): OrbMotion {
  const dt = Math.min(0.1, Math.max(0, input.dt));
  const output = input.activity === "rev" ? Math.max(0, Math.min(1, input.output)) : 0;

  const amoeba = amoebaTarget(input.activity, output);
  state.amoeba = approach(state.amoeba, amoeba, amoeba > state.amoeba ? 6 : 2.5, dt);
  state.energy = approach(state.energy, output, 14, dt);
  state.speed = approach(state.speed, speedTarget(input.activity, output, input.waiting, input.muted), 3, dt);
  state.phase = (state.phase + dt * state.speed) % PHASE_WRAP;

  // Syllable onset: output jumps above its slow average -> yank the cell out.
  const rise = output - state.slowOutput;
  if (rise > 0.1 && input.now - state.lastPullAt > 150) {
    state.stretchVelocity += Math.min(2.2, 0.8 + rise * 5);
    state.lastPullAt = input.now;
  }
  state.slowOutput = approach(state.slowOutput, output, 5, dt);

  // Spring toward the target, semi-implicit Euler in small substeps (stable at any frame rate).
  const target = stretchTarget(input.activity, output);
  let remaining = dt;
  while (remaining > 0) {
    const h = Math.min(remaining, 1 / 120);
    state.stretchVelocity += (STRETCH_K * (target - state.stretch) - STRETCH_C * state.stretchVelocity) * h;
    state.stretch += state.stretchVelocity * h;
    remaining -= h;
  }
  if (state.stretch > STRETCH_MAX || state.stretch < STRETCH_MIN) {
    state.stretch = Math.max(STRETCH_MIN, Math.min(STRETCH_MAX, state.stretch));
    state.stretchVelocity = 0;
  }
  return state;
}

/** Long and short scale factors of the pulled cell (roughly area preserving). */
export function stretchScales(state: OrbMotion): [number, number] {
  const s = state.stretch;
  return [1 + 0.62 * s, 1 / (1 + 0.4 * s)];
}

/** Direction of the pull (radians): wanders slowly, staying within AXIS_SWING of horizontal. */
export function stretchAxis(state: OrbMotion): number {
  const p = state.phase;
  return AXIS_SWING * Math.sin(p * 0.19 + 0.7 * Math.sin(p * 0.07));
}

/** Where the nucleus has drifted to inside the cell (unit-sphere coordinates). */
export function nucleusOffset(state: OrbMotion): [number, number] {
  const p = state.phase;
  const reach = 0.16 * state.amoeba;
  return [
    reach * (0.7 * Math.sin(p * 0.37 + 1.3) + 0.3 * Math.sin(p * 0.23)),
    reach * (0.7 * Math.cos(p * 0.31) + 0.3 * Math.sin(p * 0.17 + 2)),
  ];
}
