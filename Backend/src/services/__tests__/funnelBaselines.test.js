'use strict';

// Revenue-leak program, Phase 1: store-own rolling 4- and 8-week baselines.

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildFunnelBaselines } = require('../leakProgram/funnelBaselines');
const tq = require('../leakProgram/trafficQuality');
const { buildSnapshotRows } = require('./fixtures/funnelSnapshotFixture');

const rows = buildSnapshotRows();
const classification = tq.classifyTrafficSegments(rows);
const nonBuying = new Set(classification.segments.filter((s) => s.nonBuying).map((s) => `${s.dimension}\u0000${s.value}`));

function weekTotals(series, start) {
  const from = Date.parse(`${start}T00:00:00Z`);
  return series.filter((row) => { const d = Date.parse(`${row.day}T00:00:00Z`); return d >= from && d < from + 7 * 86400000; })
    .reduce((acc, row) => ({ sessions: acc.sessions + row.sessions, cart: acc.cart + row.cart }), { sessions: 0, cart: 0 });
}

test('4- and 8-week baselines use complete calendar weeks before the current week', () => {
  const result = buildFunnelBaselines(rows, { exclusions: classification.exclusions, nonBuying });
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.currentWeek, { start: '2026-11-30', end: '2026-12-03', elapsedDays: 4, complete: false });
  const { weeks4, weeks8 } = result.total;
  assert.equal(weeks4.status, 'ok');
  assert.equal(weeks8.status, 'ok');
  assert.deepEqual(weeks4.starts, ['2026-11-23', '2026-11-16', '2026-11-09', '2026-11-02']);
  assert.equal(weeks8.starts.length, 8);
  assert.equal(weeks8.starts.at(-1), '2026-10-05');
  assert.ok(!weeks4.starts.includes('2026-11-30'), 'the running week is never part of its own baseline');
});

test('the store total baseline is on qualified sessions', () => {
  const result = buildFunnelBaselines(rows, { exclusions: classification.exclusions, nonBuying });
  assert.equal(result.total.denominator, 'qualified_sessions');
  assert.deepEqual(result.total.excluded, ['Botland']);
  const qualified = tq.qualifiedDaily(rows, ['Botland']);
  let sessions = 0; let cart = 0;
  for (const start of result.total.weeks4.starts) {
    const week = weekTotals(qualified, start);
    sessions += week.sessions; cart += week.cart;
  }
  assert.equal(result.total.weeks4.totals.sessions, sessions);
  assert.equal(result.total.weeks4.stages.add_to_cart.successes, cart);
  assert.equal(result.total.weeks4.stages.add_to_cart.rate, Number((cart / sessions).toFixed(5)));
  const raw = buildFunnelBaselines(rows, {});
  assert.equal(raw.total.denominator, 'sessions');
  assert.ok(raw.total.weeks4.stages.add_to_cart.rate < result.total.weeks4.stages.add_to_cart.rate,
    'bot traffic in the denominator understates the cart rate');
});

test('stage rates carry a Wilson interval and the weekly spread', () => {
  const stage = buildFunnelBaselines(rows, { exclusions: ['Botland'], nonBuying }).total.weeks8.stages.add_to_cart;
  assert.ok(stage.low < stage.rate && stage.rate < stage.high);
  assert.ok(stage.weeklySd >= 0);
  assert.ok(Math.abs(stage.weeklyMean - stage.rate) < 0.01);
});

test('segments get their own baselines; non-buying segments are skipped', () => {
  const result = buildFunnelBaselines(rows, { exclusions: ['Botland'], nonBuying });
  const values = result.segments.map((segment) => segment.value);
  assert.ok(values.includes('Homeland'));
  assert.ok(!values.includes('Botland'), 'non-buying traffic has no conversion baseline');
  assert.ok(!values.includes('Smallland'), 'segments under 50 sessions a week are too small');
  const home = result.segments.find((segment) => segment.value === 'Homeland');
  assert.equal(home.weeks4.status, 'ok');
  assert.equal(home.weeks8.status, 'ok');
});

test('the current week is compared pro rata and its rates against the 4-week baseline', () => {
  const { current } = buildFunnelBaselines(rows, { exclusions: ['Botland'], nonBuying }).total;
  assert.equal(current.trend.status, 'ok');
  assert.equal(current.trend.method, 'equivalent_partial');
  assert.notEqual(current.trend.metrics.sessions.verdict, 'drop');
  assert.equal(current.rates.add_to_cart.significantDrop, false);
  assert.ok(Number.isFinite(current.rates.add_to_cart.baseline));
});

test('too little history gives insufficient_history, not a baseline', () => {
  const short = rows.filter((row) => row.day >= '2026-11-10');
  const result = buildFunnelBaselines(short, { exclusions: ['Botland'] });
  assert.equal(result.total.weeks4.status, 'insufficient_history');
  assert.equal(result.total.weeks4.completeWeeks, 2);
  assert.equal(result.total.weeks8.status, 'insufficient_history');
  assert.equal(result.total.current.rates, null);
  assert.deepEqual(buildFunnelBaselines([]), { status: 'no_data' });
});
