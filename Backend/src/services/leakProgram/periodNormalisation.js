'use strict';

// Partial-period normalisation (revenue-leak program, Phase 1).
//
// A calendar week that is still running has fewer days than a finished one, so
// comparing its raw total with a full week always looks like a drop: four days
// of normal traffic against seven days reads as about -43%. Every week-over-week
// comparison goes through compareCurrentPeriod, which compares like with like:
//
//   1. equivalent_partial - the same elapsed weekdays of each comparison week
//      (Monday-Thursday against Monday-Thursday). Keeps weekday seasonality.
//      Used whenever the comparison weeks have daily data for those weekdays.
//   2. pro_rata - the current per-day rate against the comparison per-day rate.
//      Used when daily alignment is not possible.
//
// Rates (cart rate, checkout completion) are ratios and need no scaling; only
// counts are normalised. A complete current week compares directly.
//
// Pure functions, UTC calendar days ('YYYY-MM-DD'), weeks start on Monday
// (ISO weeks, the same convention as REV-DEC-0012 reporting periods).

const DAY = 86400000;
const METRICS = Object.freeze(['sessions', 'cart', 'checkout', 'completed']);
const CHANGE_THRESHOLD = 0.2; // |change| below this reads as "flat"
const MIN_EXPECTED = 5; // below this many expected events no verdict is given

const dayMs = (value) => {
  if (typeof value === 'number') return value;
  const text = value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
  return Date.parse(`${text}T00:00:00Z`);
};
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Monday (UTC) of the ISO week that contains `day`. */
function weekStartOf(day) {
  const ms = dayMs(day);
  const weekday = (new Date(ms).getUTCDay() + 6) % 7; // Monday = 0
  return ms - weekday * DAY;
}

/**
 * The calendar week that ends on `latestDay` (the last complete day of data).
 * elapsedDays = 1..7; complete = elapsedDays === 7.
 */
function currentWeekWindow(latestDay) {
  const latest = dayMs(latestDay);
  const start = weekStartOf(latest);
  const elapsedDays = Math.round((latest - start) / DAY) + 1;
  return { start: isoDay(start), end: isoDay(latest), elapsedDays, complete: elapsedDays === 7 };
}

function emptyCounts() {
  return { sessions: 0, cart: 0, checkout: 0, completed: 0 };
}

/** Normalise one daily record: accepts snapshot column names or short names. */
function countsOf(row) {
  return {
    sessions: Number(row.sessions) || 0,
    cart: Number(row.cart ?? row.cart_sessions) || 0,
    checkout: Number(row.checkout ?? row.checkout_sessions) || 0,
    completed: Number(row.completed ?? row.completed_sessions) || 0,
  };
}

function addCounts(target, counts) {
  for (const metric of METRICS) target[metric] += counts[metric];
  return target;
}

/** Map of 'YYYY-MM-DD' -> counts, summing duplicate days. */
function indexDays(dailyRows) {
  const byDay = new Map();
  for (const row of dailyRows || []) {
    if (!row || row.day === undefined || row.day === null) continue;
    const key = isoDay(dayMs(row.day));
    if (!Number.isFinite(dayMs(key))) continue;
    byDay.set(key, addCounts(byDay.get(key) || emptyCounts(), countsOf(row)));
  }
  return byDay;
}

function relativeChange(current, expected) {
  if (!Number.isFinite(current) || !Number.isFinite(expected) || expected <= 0) return null;
  return (current - expected) / expected;
}

/**
 * drop / rise only when the change passes the threshold AND the current value
 * lies outside every comparison week's equivalent value; a change inside the
 * store's own week-to-week range is 'within_range'. Too few expected events
 * give 'insufficient_volume' rather than a verdict.
 */
function verdictOf(change, { threshold = CHANGE_THRESHOLD, current = null, expected = null, range = null } = {}) {
  if (change === null) return 'unknown';
  if (Number.isFinite(expected) && expected < MIN_EXPECTED) return 'insufficient_volume';
  const outside = (below) => !range || !Number.isFinite(current) || (below ? current < range.min : current > range.max);
  if (change <= -threshold) return outside(true) ? 'drop' : 'within_range';
  if (change >= threshold) return outside(false) ? 'rise' : 'within_range';
  return 'flat';
}

/**
 * Compare the current (possibly partial) calendar week with the previous
 * `comparisonWeeks` complete weeks.
 *
 * @param {Array<{day, sessions, cart|cart_sessions, ...}>} dailyRows one row per day (store total or one segment)
 * @param {{ latestDay?: string, comparisonWeeks?: number, threshold?: number }} options
 * @returns {{
 *   window, comparison, method, metrics: { [metric]: { current, expected, naiveExpected, change, naiveChange, verdict } }
 * } | { status: 'insufficient_history', ... }}
 */
function compareCurrentPeriod(dailyRows, { latestDay = null, comparisonWeeks = 4, threshold = CHANGE_THRESHOLD } = {}) {
  const byDay = indexDays(dailyRows);
  if (!byDay.size) return { status: 'no_data' };
  const latest = latestDay ? dayMs(latestDay) : Math.max(...[...byDay.keys()].map(dayMs));
  const window = currentWeekWindow(latest);
  const weekStart = dayMs(window.start);

  const current = emptyCounts();
  let currentDays = 0;
  for (let i = 0; i < window.elapsedDays; i += 1) {
    const counts = byDay.get(isoDay(weekStart + i * DAY));
    if (counts) { addCounts(current, counts); currentDays += 1; }
  }

  // Comparison weeks: complete calendar weeks immediately before the current one.
  const weeks = [];
  for (let w = 1; w <= comparisonWeeks; w += 1) {
    const start = weekStart - w * 7 * DAY;
    const full = emptyCounts();
    const partial = emptyCounts();
    let fullDays = 0;
    let partialDays = 0;
    for (let i = 0; i < 7; i += 1) {
      const counts = byDay.get(isoDay(start + i * DAY));
      if (!counts) continue;
      addCounts(full, counts); fullDays += 1;
      if (i < window.elapsedDays) { addCounts(partial, counts); partialDays += 1; }
    }
    weeks.push({ start: isoDay(start), full, fullDays, partial, partialDays });
  }
  // Complete comparison weeks give like-for-like weekdays. Without any, weeks
  // with at least 5 of 7 days still give a per-day rate (pro rata).
  const complete = weeks.filter((week) => week.fullDays === 7);
  const usable = complete.length ? complete : weeks.filter((week) => week.fullDays >= 5);
  if (!usable.length || currentDays !== window.elapsedDays) {
    return { status: 'insufficient_history', window, currentDays, comparisonWeeksAvailable: usable.length };
  }
  const method = !complete.length ? 'pro_rata' : window.complete ? 'complete_week' : 'equivalent_partial';
  const metrics = {};
  for (const metric of METRICS) {
    const fullMean = usable.reduce((sum, week) => sum + (week.full[metric] / week.fullDays) * 7, 0) / usable.length;
    // Each comparison week's value for the same span as the current week.
    const values = usable.map((week) => (method === 'complete_week' ? week.full[metric]
      : method === 'equivalent_partial' ? week.partial[metric]
        : (week.full[metric] / week.fullDays) * window.elapsedDays));
    const expected = values.reduce((sum, value) => sum + value, 0) / values.length;
    const range = { min: Math.min(...values), max: Math.max(...values) };
    const change = relativeChange(current[metric], expected);
    const naiveChange = relativeChange(current[metric], fullMean);
    metrics[metric] = {
      current: current[metric],
      expected: Number(expected.toFixed(2)),
      range: { min: Number(range.min.toFixed(2)), max: Number(range.max.toFixed(2)) },
      naiveExpected: Number(fullMean.toFixed(2)),
      change: change === null ? null : Number(change.toFixed(4)),
      naiveChange: naiveChange === null ? null : Number(naiveChange.toFixed(4)),
      verdict: verdictOf(change, { threshold, current: current[metric], expected, range: usable.length >= 3 ? range : null }),
    };
  }
  return {
    status: 'ok',
    window,
    method,
    comparison: { weeks: usable.length, starts: usable.map((week) => week.start) },
    metrics,
  };
}

/**
 * Scale a count observed over `elapsedDays` to a full `periodDays` period.
 * Used where a single pro-rata figure is displayed next to full-period values.
 */
function proRata(count, elapsedDays, periodDays = 7) {
  if (!Number.isFinite(count) || !Number.isFinite(elapsedDays) || elapsedDays <= 0) return null;
  return (count / elapsedDays) * periodDays;
}

module.exports = {
  METRICS,
  CHANGE_THRESHOLD,
  MIN_EXPECTED,
  weekStartOf,
  currentWeekWindow,
  compareCurrentPeriod,
  proRata,
  verdictOf,
  indexDays,
};
