'use strict';

// Revenue-leak program, Phase 1, exit gate 1.3: traffic-quality model.

const test = require('node:test');
const assert = require('node:assert/strict');
const tq = require('../leakProgram/trafficQuality');
const { buildSnapshotRows } = require('./fixtures/funnelSnapshotFixture');

const rows = buildSnapshotRows();
const byValue = (classification, value) => classification.segments.find((segment) => segment.value === value);

test('a large country with zero carts for 8 weeks and bot-like engagement is non-buying', () => {
  const result = tq.classifyTrafficSegments(rows);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.window, { start: '2026-10-09', end: '2026-12-03', weeks: 8, daysWithData: 56 });
  const bots = byValue(result, 'Botland');
  assert.equal(bots.class, 'non_buying');
  assert.equal(bots.nonBuying, true);
  assert.equal(bots.botSuspected, true);
  assert.equal(bots.excluded, true);
  assert.deepEqual(bots.reasons, ['zero_carts_8_weeks', 'bot_like_engagement']);
  assert.ok(bots.expectedCartsAtStoreRate >= 5, 'zero is not chance at the store\'s cart rate');
  assert.ok(bots.pZeroByChance < 0.01);
  assert.deepEqual(result.exclusions, ['Botland']);
  assert.equal(result.signature, 'excl:Botland');
});

test('zero carts on a small segment is not significant and stays qualified', () => {
  const small = byValue(tq.classifyTrafficSegments(rows), 'Smallland');
  assert.equal(small.class, 'qualified');
  assert.equal(small.carts, 0);
  assert.ok(small.expectedCartsAtStoreRate < 5);
  assert.deepEqual(small.reasons, ['zero_carts_not_significant']);
});

test('weak but real intent is qualified; buyers are qualified', () => {
  const result = tq.classifyTrafficSegments(rows);
  assert.equal(byValue(result, 'Midland').class, 'qualified');
  assert.ok(byValue(result, 'Midland').carts > 0);
  assert.equal(byValue(result, 'Homeland').class, 'qualified');
});

test('bot-like engagement with some carts is flagged, not excluded', () => {
  const tweaked = rows.map((row) => (row.dimension === 'session_country' && row.dimension_value === 'Botland' && row.day === '2026-11-20'
    ? { ...row, cart_sessions: 1 } : row));
  const bots = byValue(tq.classifyTrafficSegments(tweaked), 'Botland');
  assert.equal(bots.class, 'suspected_bot');
  assert.equal(bots.excluded, false);
  assert.equal(bots.botSuspected, true);
});

test('a segment seen in fewer than 4 weeks is not judged non-buying', () => {
  const recent = rows.filter((row) => !(row.dimension_value === 'Botland' && row.day < '2026-11-14'));
  const total = new Map();
  for (const row of recent) if (row.dimension === 'session_country') total.set(row.day, (total.get(row.day) || 0) + row.sessions);
  const consistent = recent.map((row) => (row.dimension === 'total' ? { ...row, sessions: total.get(row.day) } : row));
  const bots = byValue(tq.classifyTrafficSegments(consistent), 'Botland');
  assert.ok(bots.weeksObserved < 4);
  assert.notEqual(bots.class, 'non_buying');
});

test('qualified sessions = total minus excluded countries, per day', () => {
  const daily = tq.qualifiedDaily(rows, ['Botland']);
  const day = daily.find((entry) => entry.day === '2026-11-20');
  const total = rows.find((row) => row.dimension === 'total' && row.day === '2026-11-20');
  const bots = rows.find((row) => row.dimension_value === 'Botland' && row.day === '2026-11-20');
  assert.equal(day.rawSessions, total.sessions);
  assert.equal(day.excludedSessions, bots.sessions);
  assert.equal(day.sessions, total.sessions - bots.sessions);
  assert.equal(day.cart, total.cart_sessions);
});

test('gate 1.3: raw and qualified sessions reconcile with ShopifyQL within 1%', () => {
  const classification = tq.classifyTrafficSegments(rows);
  // Without the ShopifyQL reference the qualified count is unverified, never assumed.
  assert.equal(tq.reconcileQualified(rows, classification).status, 'unverified');

  // ShopifyQL's own answer for the same days with the same exclusions, stored
  // by the funnel sync under the exclusion signature. Shopify revises a few
  // late sessions, so allow a small difference.
  const reference = tq.qualifiedDaily(rows, classification.exclusions).map((entry, index) => ({
    day: entry.day, dimension: tq.QUALIFIED_DIMENSION, dimension_value: classification.signature,
    sessions: entry.sessions + (index % 20 === 0 ? 1 : 0),
  }));
  const reconciled = tq.reconcileQualified([...rows, ...reference], classification);
  assert.equal(reconciled.status, 'reconciled');
  assert.equal(reconciled.raw.diffPct, 0);
  assert.ok(Math.abs(reconciled.qualified.diffPct) <= 1);
  assert.equal(reconciled.qualified.method, 'shopifyql_filtered_query');
  assert.equal(reconciled.raw.sessions - reconciled.qualified.excludedSessions, reconciled.qualified.sessions);

  // A reference stored for a different exclusion set does not count.
  const stale = reference.map((row) => ({ ...row, dimension_value: 'excl:Elsewhere' }));
  assert.equal(tq.reconcileQualified([...rows, ...stale], classification).status, 'unverified');

  // A 5% gap is a mismatch, reported as such.
  const off = reference.map((row) => ({ ...row, sessions: Math.round(row.sessions * 1.05) }));
  assert.equal(tq.reconcileQualified([...rows, ...off], classification).status, 'mismatch');

  // A country split that does not add up to the total fails the raw check.
  const missing = rows.filter((row) => !(row.dimension_value === 'Midland'));
  assert.equal(tq.reconcileQualified([...missing, ...reference], classification).status, 'mismatch');
});

test('no exclusions: qualified equals raw by definition', () => {
  const homeOnly = rows.filter((row) => row.dimension === 'total' || row.dimension_value === 'Homeland').map((row) => {
    if (row.dimension !== 'total') return row;
    const home = rows.find((r) => r.dimension_value === 'Homeland' && r.day === row.day);
    return { ...row, sessions: home.sessions, cart_sessions: home.cart_sessions, checkout_sessions: home.checkout_sessions, completed_sessions: home.completed_sessions };
  });
  const classification = tq.classifyTrafficSegments(homeOnly);
  assert.deepEqual(classification.exclusions, []);
  const result = tq.reconcileQualified(homeOnly, classification);
  assert.equal(result.status, 'reconciled');
  assert.equal(result.qualified.method, 'no_exclusions');
});

test('only plain values are ever interpolated into ShopifyQL', () => {
  assert.equal(tq.isQuotableValue('China'), true);
  assert.equal(tq.isQuotableValue('Bosnia & Herzegovina'), true);
  assert.equal(tq.isQuotableValue('Türkiye'), true);
  assert.equal(tq.isQuotableValue("Côte d'Ivoire"), false);
  assert.equal(tq.isQuotableValue("x' OR 1=1"), false);
  assert.equal(tq.isQuotableValue('a\\b'), false);
  assert.equal(tq.exclusionSignature([]), 'none');
  assert.equal(tq.exclusionSignature(['B', 'A', 'A']), 'excl:A|B');
  assert.match(tq.exclusionSignature(Array.from({ length: 40 }, (_, i) => `Country number ${i}`)), /^excl-sha1:[0-9a-f]{40}$/);
});

test('no data is reported as no data', () => {
  assert.equal(tq.classifyTrafficSegments([]).status, 'no_data');
  assert.equal(tq.reconcileQualified([], { exclusions: [], window: { start: '2026-01-01', end: '2026-01-02' } }).status, 'no_data');
});
