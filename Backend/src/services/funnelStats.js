'use strict';

// Small, dependency-free statistics used by the funnel detectors. Every
// function is pure and returns null instead of a number when its inputs cannot
// support a conclusion, so a detector can never act on NaN or a zero sample.

const Z_95 = 1.959964;

const count = (value) => Number.isInteger(value) && value >= 0;

function rate(successes, trials) {
  if (!count(successes) || !count(trials) || trials === 0 || successes > trials) return null;
  return successes / trials;
}

// Wilson score interval for a single proportion.
function wilson(successes, trials, z = Z_95) {
  const p = rate(successes, trials);
  if (p === null) return null;
  const z2 = z * z;
  const denominator = 1 + z2 / trials;
  const centre = (p + z2 / (2 * trials)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / trials + z2 / (4 * trials * trials))) / denominator;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half), p };
}

/**
 * Compare a reference group (a) with a test group (b).
 * Returns the difference a - b, its 95% interval (Newcombe hybrid score,
 * which behaves well for small rates) and the pooled two-proportion z score.
 * A positive difference means the test group converts less.
 */
function compareProportions(aSuccesses, aTrials, bSuccesses, bTrials) {
  const a = wilson(aSuccesses, aTrials);
  const b = wilson(bSuccesses, bTrials);
  if (!a || !b) return null;
  const diff = a.p - b.p;
  const low = diff - Math.sqrt((a.p - a.low) ** 2 + (b.high - b.p) ** 2);
  const high = diff + Math.sqrt((a.high - a.p) ** 2 + (b.p - b.low) ** 2);
  const pooled = (aSuccesses + bSuccesses) / (aTrials + bTrials);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / aTrials + 1 / bTrials));
  const z = se > 0 ? diff / se : 0;
  return { reference_rate: a.p, test_rate: b.p, diff, diff_low: low, diff_high: high, z,
    relative_gap: a.p > 0 ? diff / a.p : null };
}

// Two-sided p-value from a z score (Abramowitz-Stegun 7.1.26 erf approximation).
function pValueFromZ(z) {
  if (!Number.isFinite(z)) return null;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-x * x);
  return Math.max(0, Math.min(1, 1 - erf));
}

const round = (value, digits = 4) => (Number.isFinite(value) ? Number(value.toFixed(digits)) : null);
const pct = (value, digits = 1) => (Number.isFinite(value) ? Number((value * 100).toFixed(digits)) : null);

module.exports = { Z_95, rate, wilson, compareProportions, pValueFromZ, round, pct };
