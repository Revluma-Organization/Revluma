'use strict';

// Revenue-leak program, Phase 1, exit gate 1.4: partial-period normalisation.
// A running week is compared with the same elapsed days of earlier weeks, so a
// four-day week stops reading as a -40% drop.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  weekStartOf, currentWeekWindow, compareCurrentPeriod, proRata, verdictOf, MIN_EXPECTED,
} = require('../leakProgram/periodNormalisation');

// Replay fixture: anonymised daily store totals (human sessions, sessions with a
// cart, reached checkout, completed checkout) for five calendar weeks, the last
// one cut after four days - the shape of the week the review misread.
const REPLAY = `2026-11-02 171 0 0 0|2026-11-03 177 3 0 0|2026-11-04 162 0 0 0|2026-11-05 258 5 2 2|2026-11-06 239 1 0 0|2026-11-07 190 3 1 0|2026-11-08 158 2 0 0
2026-11-09 230 3 0 0|2026-11-10 146 9 4 0|2026-11-11 177 2 1 0|2026-11-12 238 5 1 0|2026-11-13 189 5 5 1|2026-11-14 190 1 1 0|2026-11-15 164 1 0 0
2026-11-16 231 4 2 1|2026-11-17 233 16 2 1|2026-11-18 196 11 0 0|2026-11-19 175 5 0 0|2026-11-20 178 4 0 0|2026-11-21 180 7 0 0|2026-11-22 116 3 0 0
2026-11-23 132 3 0 0|2026-11-24 139 2 1 1|2026-11-25 171 2 0 0|2026-11-26 141 4 2 1|2026-11-27 135 1 0 0|2026-11-28 138 0 0 0|2026-11-29 144 1 0 0
2026-11-30 207 1 1 0|2026-12-01 210 0 0 0|2026-12-02 224 5 2 0|2026-12-03 192 2 2 0`
  .split(/[|\n]/).map((entry) => {
    const [day, sessions, cart, checkout, completed] = entry.trim().split(/\s+/);
    return { day, sessions: Number(sessions), cart_sessions: Number(cart), checkout_sessions: Number(checkout), completed_sessions: Number(completed) };
  });

test('weeks are ISO calendar weeks starting on Monday', () => {
  assert.equal(new Date(weekStartOf('2026-12-03')).toISOString().slice(0, 10), '2026-11-30'); // Thursday
  assert.equal(new Date(weekStartOf('2026-11-30')).toISOString().slice(0, 10), '2026-11-30'); // Monday
  assert.equal(new Date(weekStartOf('2026-12-06')).toISOString().slice(0, 10), '2026-11-30'); // Sunday
  assert.deepEqual(currentWeekWindow('2026-12-03'), { start: '2026-11-30', end: '2026-12-03', elapsedDays: 4, complete: false });
  assert.equal(currentWeekWindow('2026-12-06').complete, true);
});

test('gate 1.4: replaying the 4-day final week no longer reports a -40% drop', () => {
  const result = compareCurrentPeriod(REPLAY);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.window, { start: '2026-11-30', end: '2026-12-03', elapsedDays: 4, complete: false });
  assert.equal(result.method, 'equivalent_partial');
  assert.equal(result.comparison.weeks, 4);

  const sessions = result.metrics.sessions;
  assert.equal(sessions.current, 833);
  // The old reading: four days against the average full week.
  assert.ok(sessions.naiveChange <= -0.3, `naive change ${sessions.naiveChange} reproduces the fake drop`);
  // Like for like: Monday-Thursday against Monday-Thursday.
  assert.equal(sessions.expected, 744.25);
  assert.ok(sessions.change > 0, `normalised change ${sessions.change} is not a drop`);
  assert.equal(sessions.verdict, 'flat');

  for (const metric of Object.values(result.metrics)) {
    assert.notEqual(metric.verdict, 'drop', 'no metric of the partial week is reported as a drop');
  }
  // Carts swing with one spike week: inside the store's own weekly range.
  assert.equal(result.metrics.cart.verdict, 'within_range');
  assert.deepEqual(result.metrics.cart.range, { min: 8, max: 36 });
  // Too few checkouts and orders for any verdict.
  assert.equal(result.metrics.checkout.verdict, 'insufficient_volume');
  assert.equal(result.metrics.completed.verdict, 'insufficient_volume');
});

test('a real drop in a partial week is still reported', () => {
  const halved = REPLAY.map((row) => (row.day >= '2026-11-30' ? { ...row, sessions: Math.round(row.sessions / 3) } : row));
  const result = compareCurrentPeriod(halved);
  assert.equal(result.metrics.sessions.verdict, 'drop');
  assert.ok(result.metrics.sessions.change < -0.5);
});

test('a complete week compares with complete weeks', () => {
  const rows = [...REPLAY];
  for (const [day, sessions] of [['2026-12-04', 190], ['2026-12-05', 140], ['2026-12-06', 150]]) {
    rows.push({ day, sessions, cart_sessions: 1, checkout_sessions: 0, completed_sessions: 0 });
  }
  const result = compareCurrentPeriod(rows);
  assert.equal(result.method, 'complete_week');
  assert.equal(result.metrics.sessions.current, 833 + 480);
  assert.equal(result.metrics.sessions.expected, result.metrics.sessions.naiveExpected);
});

test('missing weekdays in the comparison weeks fall back to pro rata', () => {
  // One comparison week loses a day: the three complete weeks are used.
  const partial = compareCurrentPeriod(REPLAY.filter((row) => row.day !== '2026-11-24'));
  assert.equal(partial.method, 'equivalent_partial');
  assert.equal(partial.comparison.weeks, 3);
  // Every comparison week loses its Tuesday: no like-for-like weekdays remain,
  // so the per-day rate of the six known days is scaled to four days.
  const tuesdays = ['2026-11-03', '2026-11-10', '2026-11-17', '2026-11-24'];
  const result = compareCurrentPeriod(REPLAY.filter((row) => !tuesdays.includes(row.day)));
  assert.equal(result.method, 'pro_rata');
  assert.equal(result.comparison.weeks, 4);
  assert.notEqual(result.metrics.sessions.verdict, 'drop');
  // Fewer than five known days in every week: no comparison at all.
  const sparse = REPLAY.filter((row) => row.day >= '2026-11-30' || ['1', '4'].includes(String(new Date(`${row.day}T00:00:00Z`).getUTCDay())));
  assert.equal(compareCurrentPeriod(sparse).status, 'insufficient_history');
});

test('a gap inside the current week is insufficient history, never a drop', () => {
  const result = compareCurrentPeriod(REPLAY.filter((row) => row.day !== '2026-12-01'));
  assert.equal(result.status, 'insufficient_history');
});

test('pro rata and verdict helpers', () => {
  assert.equal(proRata(833, 4), 1457.75);
  assert.equal(proRata(10, 0), null);
  assert.equal(verdictOf(-0.5, { expected: MIN_EXPECTED - 1 }), 'insufficient_volume');
  assert.equal(verdictOf(-0.5, { expected: 50, current: 25, range: { min: 30, max: 70 } }), 'drop');
  assert.equal(verdictOf(-0.5, { expected: 50, current: 25, range: { min: 20, max: 70 } }), 'within_range');
  assert.equal(verdictOf(0.05, { expected: 50 }), 'flat');
  assert.equal(verdictOf(null), 'unknown');
  assert.deepEqual(compareCurrentPeriod([]), { status: 'no_data' });
});
