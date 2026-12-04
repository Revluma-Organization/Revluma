'use strict';

// Store-own rolling baselines (revenue-leak program, Phase 1).
//
// For the store total (qualified sessions) and each sizeable segment, the last
// 4 and 8 complete calendar weeks before the current week give:
//   - pooled stage rates (cart / sessions, checkout / cart, completed / checkout)
//     with a 95% Wilson interval,
//   - the spread of the weekly rates (mean and standard deviation),
//   - mean weekly and daily volumes.
// The current week is then compared with the 4-week baseline: counts through
// partial-period normalisation (periodNormalisation.compareCurrentPeriod), rates
// with a two-proportion test. Detectors and reports read these instead of
// comparing segments only with each other.
//
// Pure. Days are UTC 'YYYY-MM-DD'; weeks start on Monday.

const { wilson, compareProportions } = require('../funnelStats');
const { weekStartOf, currentWeekWindow, compareCurrentPeriod } = require('./periodNormalisation');
const { qualifiedDaily } = require('./trafficQuality');

const DAY = 86400000;
const WINDOWS = Object.freeze([4, 8]);
const SEGMENT_DIMENSIONS = Object.freeze(['referrer_source', 'session_device_type', 'session_country']);
const STAGES = Object.freeze([
  { key: 'add_to_cart', from: 'sessions', to: 'cart' },
  { key: 'reach_checkout', from: 'cart', to: 'checkout' },
  { key: 'complete_checkout', from: 'checkout', to: 'completed' },
]);
const RULES = Object.freeze({ minWeeklySessions: 50, maxSegmentsPerDimension: 10, minZ: 2.58 });

const dayMs = (value) => {
  const text = value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
  return Date.parse(`${text}T00:00:00Z`);
};
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const round = (value, digits = 4) => (Number.isFinite(value) ? Number(value.toFixed(digits)) : null);

function emptyCounts() { return { sessions: 0, cart: 0, checkout: 0, completed: 0 }; }

function seriesFromRows(rows, dimension, value) {
  return rows.filter((row) => row.dimension === dimension && String(row.dimension_value) === value).map((row) => ({
    day: isoDay(dayMs(row.day)),
    sessions: Number(row.sessions) || 0,
    cart: Number(row.cart_sessions) || 0,
    checkout: Number(row.checkout_sessions) || 0,
    completed: Number(row.completed_sessions) || 0,
  }));
}

/** Weekly totals for complete calendar weeks before `currentWeekStart`. */
function completeWeeks(series, currentWeekStart, count) {
  const byDay = new Map(series.map((entry) => [entry.day, entry]));
  const weeks = [];
  for (let w = 1; w <= count; w += 1) {
    const start = currentWeekStart - w * 7 * DAY;
    const totals = emptyCounts();
    let days = 0;
    for (let i = 0; i < 7; i += 1) {
      const entry = byDay.get(isoDay(start + i * DAY));
      if (!entry) continue;
      days += 1;
      for (const key of Object.keys(totals)) totals[key] += entry[key];
    }
    weeks.push({ start: isoDay(start), days, ...totals });
  }
  return weeks;
}

function stageStats(weeks) {
  const pooled = emptyCounts();
  for (const week of weeks) for (const key of Object.keys(pooled)) pooled[key] += week[key];
  const stages = {};
  for (const stage of STAGES) {
    const successes = pooled[stage.to];
    const trials = pooled[stage.from];
    const weekly = weeks.filter((week) => week[stage.from] > 0).map((week) => week[stage.to] / week[stage.from]);
    const mean = weekly.length ? weekly.reduce((a, b) => a + b, 0) / weekly.length : null;
    const sd = weekly.length > 1 ? Math.sqrt(weekly.reduce((a, b) => a + (b - mean) ** 2, 0) / (weekly.length - 1)) : null;
    const interval = trials > 0 ? wilson(successes, trials) : null;
    stages[stage.key] = {
      successes,
      trials,
      rate: trials > 0 ? round(successes / trials, 5) : null,
      low: interval ? round(interval.low, 5) : null,
      high: interval ? round(interval.high, 5) : null,
      weeklyMean: round(mean, 5),
      weeklySd: round(sd, 5),
    };
  }
  return {
    weeks: weeks.length,
    weeklySessionsMean: round(pooled.sessions / weeks.length, 1),
    dailySessionsMean: round(pooled.sessions / (weeks.length * 7), 2),
    totals: pooled,
    stages,
  };
}

function baselineFor(series, currentWeekStart) {
  const longest = Math.max(...WINDOWS);
  const weeks = completeWeeks(series, currentWeekStart, longest);
  const out = {};
  for (const size of WINDOWS) {
    const slice = weeks.slice(0, size);
    const complete = slice.filter((week) => week.days === 7);
    out[`weeks${size}`] = complete.length === size
      ? { status: 'ok', ...stageStats(complete), starts: complete.map((week) => week.start) }
      : { status: 'insufficient_history', completeWeeks: complete.length, required: size };
  }
  return out;
}

function currentAgainst(series, baseline4, latestDay) {
  const trend = compareCurrentPeriod(series, { latestDay, comparisonWeeks: 4 });
  if (trend.status !== 'ok' || baseline4?.status !== 'ok') return { trend, rates: null };
  const window = currentWeekWindow(latestDay);
  const start = dayMs(window.start);
  const current = emptyCounts();
  for (const entry of series) {
    const d = dayMs(entry.day);
    if (d >= start && d <= dayMs(latestDay)) for (const key of Object.keys(current)) current[key] += entry[key];
  }
  const rates = {};
  for (const stage of STAGES) {
    const base = baseline4.stages[stage.key];
    const trials = current[stage.from];
    const successes = current[stage.to];
    const comparison = base.trials > 0 && trials > 0 && successes <= trials ? compareProportions(base.successes, base.trials, successes, trials) : null;
    rates[stage.key] = {
      current: trials > 0 ? round(successes / trials, 5) : null,
      baseline: base.rate,
      trials,
      relativeChange: comparison && base.rate ? round(-(comparison.relative_gap ?? 0), 4) : null,
      z: comparison ? round(comparison.z, 2) : null,
      significantDrop: Boolean(comparison && comparison.z >= RULES.minZ && comparison.diff_low > 0),
    };
  }
  return { trend, rates };
}

/**
 * Build rolling 4- and 8-week baselines.
 * @param {object[]} rows funnel_daily_snapshots rows
 * @param {{ latestDay?: string, exclusions?: string[], nonBuying?: Set<string> }} options
 *   exclusions: non-buying countries removed from the store total (qualified sessions)
 *   nonBuying: `${dimension}\u0000${value}` keys skipped as segments
 */
function buildFunnelBaselines(rows, { latestDay = null, exclusions = [], nonBuying = new Set() } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const totalDays = list.filter((row) => row.dimension === 'total').map((row) => dayMs(row.day)).filter(Number.isFinite);
  if (!totalDays.length) return { status: 'no_data' };
  const latest = latestDay ? dayMs(latestDay) : Math.max(...totalDays);
  const latestIso = isoDay(latest);
  const currentWeekStart = weekStartOf(latest);
  const inRange = list.filter((row) => dayMs(row.day) <= latest);

  const totalSeries = qualifiedDaily(inRange, exclusions).map(({ day, sessions, cart, checkout, completed }) => ({ day, sessions, cart, checkout, completed }));
  const totalBaseline = baselineFor(totalSeries, currentWeekStart);
  const total = {
    denominator: exclusions.length ? 'qualified_sessions' : 'sessions',
    excluded: exclusions,
    ...totalBaseline,
    current: currentAgainst(totalSeries, totalBaseline.weeks4, latestIso),
  };

  const segments = [];
  const eightWeeksAgo = currentWeekStart - 8 * 7 * DAY;
  for (const dimension of SEGMENT_DIMENSIONS) {
    const volume = new Map();
    for (const row of inRange) {
      if (row.dimension !== dimension || dayMs(row.day) < eightWeeksAgo || dayMs(row.day) >= currentWeekStart) continue;
      volume.set(String(row.dimension_value), (volume.get(String(row.dimension_value)) || 0) + (Number(row.sessions) || 0));
    }
    const candidates = [...volume.entries()]
      .filter(([value, sessions]) => !nonBuying.has(`${dimension}\u0000${value}`) && sessions / 8 >= RULES.minWeeklySessions)
      .sort((a, b) => b[1] - a[1])
      .slice(0, RULES.maxSegmentsPerDimension);
    for (const [value] of candidates) {
      const series = seriesFromRows(inRange, dimension, value);
      const baseline = baselineFor(series, currentWeekStart);
      segments.push({ dimension, value, ...baseline, current: currentAgainst(series, baseline.weeks4, latestIso) });
    }
  }
  return { status: 'ok', latestDay: latestIso, currentWeek: currentWeekWindow(latestIso), total, segments };
}

module.exports = {
  WINDOWS,
  SEGMENT_DIMENSIONS,
  STAGES,
  RULES,
  buildFunnelBaselines,
};
