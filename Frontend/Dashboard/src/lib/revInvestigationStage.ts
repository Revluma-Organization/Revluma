/**
 * Investigation staging for the full-screen Rev call.
 *
 * The problem this solves: while Rev investigates, the call screen went quiet.
 * The only signal was the word "Checking your store…" over a static orb, and
 * users could not tell whether anything was happening.
 *
 * So the stage shows *work*: a sequence of real pipeline steps, rotated while
 * the investigation runs. These are the actual phases of the grounded
 * investigation pipeline — reading the queue, matching signals, checking
 * evidence freshness, ranking, composing — not decorative filler. We never
 * claim a step has completed, only that it is in progress, because the
 * transport does not report per-stage completion.
 */

/** One step of the investigation, in pipeline order. */
export interface InvestigationStage {
  /** Short label shown on the ticker. */
  label: string;
  /** What the step actually does, for the screen reader and the subtitle. */
  detail: string;
}

export const INVESTIGATION_STAGES: readonly InvestigationStage[] = [
  { label: "Reading your open findings", detail: "Loading the verified findings in the priority queue." },
  { label: "Matching signals across sources", detail: "Comparing the recorded signals against each other." },
  { label: "Checking evidence freshness", detail: "Confirming how recently each source was verified." },
  { label: "Ranking by priority", detail: "Ordering what matters most by recorded severity and confidence." },
  { label: "Composing the answer", detail: "Writing the answer from the evidence that supports it." },
] as const;

/**
 * How long each stage stays on screen.
 *
 * Long enough to read, short enough that a quick investigation does not flash
 * through two stages and look broken. The ticker is time-based, not
 * progress-based, because no progress is reported by the transport.
 */
export const STAGE_INTERVAL_MS = 2600;

/**
 * The stage for a given elapsed time.
 *
 * Deliberately not a percentage: we do not know how far along the pipeline is,
 * so we rotate through the known steps and hold on the last one rather than
 * inventing a completion figure. Holding (instead of looping) means a long
 * investigation does not appear to restart from the beginning.
 */
export function stageAt(elapsedMs: number): InvestigationStage {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return INVESTIGATION_STAGES[0];
  const index = Math.floor(elapsedMs / STAGE_INTERVAL_MS);
  const clamped = Math.min(index, INVESTIGATION_STAGES.length - 1);
  return INVESTIGATION_STAGES[clamped];
}

/** Index of the stage, to key the transition animation. */
export function stageIndexAt(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
  return Math.min(
    Math.floor(elapsedMs / STAGE_INTERVAL_MS),
    INVESTIGATION_STAGES.length - 1,
  );
}

/**
 * Glyph rain, generated deterministically.
 *
 * A seeded PRNG rather than `Math.random()` so the same layout renders on
 * every frame and in tests — a re-render must not reshuffle the screen. The
 * alphabet is deliberately narrow: hex digits and a few operators, which read
 * as machine output without pretending to be real data.
 */
const GLYPHS = "0123456789ABCDEFabcdef{}[]<>/\\|=+*^$#%&:;?!";

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface RainColumn {
  /** The glyph string for this column. */
  glyphs: string;
  /** Seconds before the column starts falling — staggers the rain. */
  delay: number;
  /** Seconds for one full pass. */
  duration: number;
  /** Opacity for depth: nearer columns read brighter. */
  opacity: number;
}

/**
 * Build the columns once. `count` is intentionally small — this is a texture
 * behind a status message, not the content. The skill's rule is "animate 1–2
 * key elements per view maximum", and the rain is the one moving element.
 */
export function buildRain(seed = 0x5e3f, count = 26): RainColumn[] {
  const random = mulberry32(seed);
  return Array.from({ length: count }, () => {
    // A tall stream, not a short block. The column animates from -100% to
    // +100% of its own height, so it has to be at least as tall as the
    // viewport for the field to look populated at every instant. Repeated
    // rows give it that height and keep the pulse continuous.
    const rows = 34;
    const width = 10;
    const lines: string[] = [];
    for (let r = 0; r < rows; r += 1) {
      let line = "";
      for (let i = 0; i < width; i += 1) line += GLYPHS[Math.floor(random() * GLYPHS.length)];
      lines.push(line);
    }
    return {
      glyphs: lines.join("\n"),
      // Negative delays start mid-fall, so the first paint is already busy
      // instead of the screen filling in from empty.
      delay: -random() * 8,
      duration: 7 + random() * 7,
      opacity: 0.22 + random() * 0.55,
    };
  });
}
