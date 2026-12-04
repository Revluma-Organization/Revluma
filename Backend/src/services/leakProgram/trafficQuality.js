'use strict';

// Traffic-quality model (revenue-leak program, Phase 1).
//
// Some traffic can never buy: a country the store does not ship to, a scraper
// that Shopify still counts as human, a referral farm. Counting it in the
// denominator makes every conversion rate look worse than the store really is,
// and a change in its volume reads as a funnel change. This module classifies
// segments from the store's own ShopifyQL snapshots and produces a "qualified
// sessions" denominator next to the raw count.
//
// Classes (per dimension value, over the last `weeks` weeks):
//   non_buying    - zero cart additions, checkouts and orders in every week it
//                   appeared (at least `minWeeksObserved` weeks), and the volume
//                   is large enough that zero is not chance: at the rest of the
//                   store's cart rate it would have been expected to add at
//                   least `minExpectedCarts` carts (Poisson P(0) <= e^-5 = 0.7%).
//                   Excluded from qualified sessions (country dimension only).
//   suspected_bot - bot-like engagement (bounce rate >= 90% and average session
//                   <= 5 s) but some carts: flagged, not excluded.
//   qualified     - everything else, including segments too small to judge.
// A non_buying segment with bot-like engagement also carries botSuspected.
//
// Only the country dimension is subtracted from the denominator. A session has
// exactly one country, so total - excluded countries is exact; subtracting a
// referrer as well would double count the sessions that sit in both. Referrer
// classifications are reported for the merchant but not subtracted.
//
// Reconciliation (exit gate 1.3): raw sessions are checked against the sum of
// the country split, and the computed qualified sessions against ShopifyQL
// itself, queried with the same exclusions (dimension 'qualified_sessions').
// Both must agree within +/-1%.

const crypto = require('crypto');

const DAY = 86400000;
const CLASSIFIED_DIMENSIONS = Object.freeze(['session_country', 'referrer_source']);
const EXCLUSION_DIMENSION = 'session_country';
const QUALIFIED_DIMENSION = 'qualified_sessions';
const RULES = Object.freeze({
  weeks: 8,
  minWeeksObserved: 4,
  minExpectedCarts: 5,
  minSessions: 100,
  botBounceRate: 0.9,
  botMaxSeconds: 5,
  reconcileTolerance: 0.01,
  maxExclusions: 20,
});

const dayMs = (value) => {
  const text = value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
  return Date.parse(`${text}T00:00:00Z`);
};
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const round = (value, digits = 4) => (Number.isFinite(value) ? Number(value.toFixed(digits)) : null);

// Values interpolated into ShopifyQL come from Shopify itself, but are still
// restricted to letters, digits and plain punctuation. A value outside this set
// (a quote, a backslash) is never interpolated; it stays classified but is not
// part of the verification query, which then reports itself as partial.
const QUOTABLE = /^[\p{L}\p{M}\p{N} .,()&-]{1,80}$/u;
const isQuotableValue = (value) => typeof value === 'string' && QUOTABLE.test(value);

function exclusionSignature(values) {
  const sorted = [...new Set((values || []).map(String))].sort();
  if (!sorted.length) return 'none';
  const plain = `excl:${sorted.join('|')}`;
  return plain.length <= 190 ? plain : `excl-sha1:${crypto.createHash('sha1').update(sorted.join('|')).digest('hex')}`;
}

function blank() {
  return { sessions: 0, cart: 0, checkout: 0, completed: 0, bounces: 0, bouncesKnown: true, secondsWeighted: 0, secondsKnown: true, weeks: new Set() };
}

function add(target, row, weekIndex) {
  const sessions = Number(row.sessions) || 0;
  target.sessions += sessions;
  target.cart += Number(row.cart_sessions) || 0;
  target.checkout += Number(row.checkout_sessions) || 0;
  target.completed += Number(row.completed_sessions) || 0;
  if (row.bounces === null || row.bounces === undefined) target.bouncesKnown = false;
  else target.bounces += Number(row.bounces) || 0;
  if (!Number.isFinite(row.avg_session_seconds)) target.secondsKnown = false;
  else target.secondsWeighted += row.avg_session_seconds * sessions;
  if (sessions > 0 && weekIndex !== null) target.weeks.add(weekIndex);
}

function latestTotalDay(rows) {
  const days = rows.filter((row) => row.dimension === 'total').map((row) => dayMs(row.day)).filter(Number.isFinite);
  return days.length ? Math.max(...days) : null;
}

/**
 * Classify traffic segments.
 * @param {object[]} rows funnel_daily_snapshots rows (any dimensions)
 * @param {{ latestDay?: string, rules?: object }} options
 * @returns {{ status, window, store, segments, exclusions, signature }}
 */
function classifyTrafficSegments(rows, { latestDay = null, rules: overrides = {} } = {}) {
  const rules = { ...RULES, ...overrides };
  const list = Array.isArray(rows) ? rows : [];
  const latest = latestDay ? dayMs(latestDay) : latestTotalDay(list);
  if (!Number.isFinite(latest)) return { status: 'no_data', segments: [], exclusions: [], signature: 'none' };
  const start = latest - (rules.weeks * 7 - 1) * DAY;
  const weekIndex = (row) => Math.floor((dayMs(row.day) - start) / (7 * DAY));
  const inWindow = (row) => { const d = dayMs(row.day); return d >= start && d <= latest; };

  const store = blank();
  const totalDays = new Set();
  for (const row of list) {
    if (row.dimension !== 'total' || !inWindow(row)) continue;
    add(store, row, weekIndex(row));
    totalDays.add(dayMs(row.day));
  }
  const window = { start: isoDay(start), end: isoDay(latest), weeks: rules.weeks, daysWithData: totalDays.size };
  if (!store.sessions) return { status: 'no_data', window, segments: [], exclusions: [], signature: 'none' };

  const groups = new Map();
  for (const row of list) {
    if (!CLASSIFIED_DIMENSIONS.includes(row.dimension) || !inWindow(row)) continue;
    const key = `${row.dimension}\u0000${row.dimension_value}`;
    if (!groups.has(key)) groups.set(key, { dimension: row.dimension, value: String(row.dimension_value), totals: blank() });
    add(groups.get(key).totals, row, weekIndex(row));
  }

  const segments = [];
  for (const { dimension, value, totals } of groups.values()) {
    const restSessions = store.sessions - totals.sessions;
    const restCartRate = restSessions > 0 ? Math.max(0, store.cart - totals.cart) / restSessions : 0;
    const expectedCarts = totals.sessions * restCartRate;
    const bounceRate = totals.bouncesKnown && totals.sessions ? totals.bounces / totals.sessions : null;
    const avgSeconds = totals.secondsKnown && totals.sessions ? totals.secondsWeighted / totals.sessions : null;
    const botLike = totals.sessions >= rules.minSessions && bounceRate !== null && avgSeconds !== null &&
      bounceRate >= rules.botBounceRate && avgSeconds <= rules.botMaxSeconds;
    const zeroIntent = totals.cart === 0 && totals.checkout === 0 && totals.completed === 0;
    const reasons = [];
    let cls = 'qualified';
    if (zeroIntent && totals.sessions >= rules.minSessions && totals.weeks.size >= rules.minWeeksObserved && expectedCarts >= rules.minExpectedCarts) {
      cls = 'non_buying';
      reasons.push(`zero_carts_${totals.weeks.size}_weeks`);
      if (botLike) reasons.push('bot_like_engagement');
    } else if (botLike) {
      cls = 'suspected_bot';
      reasons.push('bot_like_engagement');
    }
    if (cls === 'qualified' && totals.sessions < rules.minSessions) reasons.push('too_small_to_judge');
    else if (cls === 'qualified' && zeroIntent) reasons.push('zero_carts_not_significant');
    segments.push({
      dimension,
      value,
      class: cls,
      nonBuying: cls === 'non_buying',
      botSuspected: botLike,
      excluded: cls === 'non_buying' && dimension === EXCLUSION_DIMENSION,
      reasons,
      sessions: totals.sessions,
      sharePct: round((totals.sessions / store.sessions) * 100, 2),
      carts: totals.cart,
      checkouts: totals.checkout,
      completed: totals.completed,
      weeksObserved: totals.weeks.size,
      bounceRate: round(bounceRate),
      avgSeconds: round(avgSeconds, 1),
      expectedCartsAtStoreRate: round(expectedCarts, 2),
      pZeroByChance: zeroIntent ? round(Math.exp(-expectedCarts), 6) : null,
    });
  }
  segments.sort((a, b) => b.sessions - a.sessions);
  const exclusions = segments.filter((segment) => segment.excluded).slice(0, rules.maxExclusions).map((segment) => segment.value);
  return {
    status: 'ok',
    window,
    store: { sessions: store.sessions, carts: store.cart, checkouts: store.checkout, completed: store.completed },
    segments,
    exclusions,
    signature: exclusionSignature(exclusions),
  };
}

/**
 * Daily raw and qualified counts. Qualified = total - excluded countries.
 * @returns {Array<{ day, rawSessions, sessions, cart, checkout, completed, excludedSessions }>}
 */
function qualifiedDaily(rows, exclusions = []) {
  const excluded = new Set(exclusions.map(String));
  const byDay = new Map();
  const slot = (day) => {
    const key = isoDay(dayMs(day));
    if (!byDay.has(key)) byDay.set(key, { day: key, rawSessions: 0, sessions: 0, cart: 0, checkout: 0, completed: 0, excludedSessions: 0, hasTotal: false });
    return byDay.get(key);
  };
  for (const row of rows || []) {
    if (row.dimension === 'total') {
      const entry = slot(row.day);
      entry.hasTotal = true;
      entry.rawSessions += Number(row.sessions) || 0;
      entry.sessions += Number(row.sessions) || 0;
      entry.cart += Number(row.cart_sessions) || 0;
      entry.checkout += Number(row.checkout_sessions) || 0;
      entry.completed += Number(row.completed_sessions) || 0;
    }
  }
  for (const row of rows || []) {
    if (row.dimension !== EXCLUSION_DIMENSION || !excluded.has(String(row.dimension_value))) continue;
    const entry = byDay.get(isoDay(dayMs(row.day)));
    if (!entry?.hasTotal) continue;
    entry.excludedSessions += Number(row.sessions) || 0;
    entry.sessions -= Number(row.sessions) || 0;
    entry.cart -= Number(row.cart_sessions) || 0;
    entry.checkout -= Number(row.checkout_sessions) || 0;
    entry.completed -= Number(row.completed_sessions) || 0;
  }
  return [...byDay.values()].filter((entry) => entry.hasTotal).sort((a, b) => a.day.localeCompare(b.day)).map(({ hasTotal, ...entry }) => ({
    ...entry,
    sessions: Math.max(0, entry.sessions),
    cart: Math.max(0, entry.cart),
    checkout: Math.max(0, entry.checkout),
    completed: Math.max(0, entry.completed),
  }));
}

function diff(computed, reference) {
  if (!Number.isFinite(computed) || !Number.isFinite(reference)) return null;
  if (reference === 0) return computed === 0 ? 0 : 1;
  return (computed - reference) / reference;
}

/**
 * Reconcile raw and qualified sessions with ShopifyQL totals over [since, until].
 * status: reconciled | mismatch | unverified (no ShopifyQL qualified rows for
 * this exclusion set) | no_data.
 */
function reconcileQualified(rows, classification, { since = null, until = null, tolerance = RULES.reconcileTolerance } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const exclusions = classification?.exclusions || [];
  const signature = classification?.signature || exclusionSignature(exclusions);
  const lo = since ? dayMs(since) : dayMs(classification?.window?.start);
  const hi = until ? dayMs(until) : dayMs(classification?.window?.end);
  const inRange = (row) => { const d = dayMs(row.day); return d >= lo && d <= hi; };
  const daily = qualifiedDaily(list.filter(inRange), exclusions);
  if (!daily.length) return { status: 'no_data' };
  const days = new Set(daily.map((entry) => entry.day));
  const raw = daily.reduce((sum, entry) => sum + entry.rawSessions, 0);
  const qualified = daily.reduce((sum, entry) => sum + entry.sessions, 0);
  const countrySum = list.filter((row) => row.dimension === EXCLUSION_DIMENSION && inRange(row) && days.has(isoDay(dayMs(row.day))))
    .reduce((sum, row) => sum + (Number(row.sessions) || 0), 0);
  const rawDiff = diff(countrySum, raw);

  const reference = list.filter((row) => row.dimension === QUALIFIED_DIMENSION && inRange(row) && String(row.dimension_value) === signature);
  const referenceDays = new Set(reference.map((row) => isoDay(dayMs(row.day))));
  const result = {
    window: { since: isoDay(lo), until: isoDay(hi), days: days.size },
    signature,
    exclusions,
    raw: { sessions: raw, countrySplitSessions: countrySum, diffPct: rawDiff === null ? null : round(rawDiff * 100, 3) },
    qualified: { sessions: qualified, excludedSessions: raw - qualified, shopifyqlSessions: null, diffPct: null, method: null },
    tolerancePct: tolerance * 100,
  };
  if (!exclusions.length) {
    result.qualified.shopifyqlSessions = raw;
    result.qualified.diffPct = 0;
    result.qualified.method = 'no_exclusions';
  } else if ([...days].every((day) => referenceDays.has(day))) {
    const shopifyql = reference.filter((row) => days.has(isoDay(dayMs(row.day)))).reduce((sum, row) => sum + (Number(row.sessions) || 0), 0);
    const qualifiedDiff = diff(qualified, shopifyql);
    result.qualified.shopifyqlSessions = shopifyql;
    result.qualified.diffPct = qualifiedDiff === null ? null : round(qualifiedDiff * 100, 3);
    result.qualified.method = 'shopifyql_filtered_query';
  } else {
    result.qualified.method = 'shopifyql_reference_missing';
    result.status = 'unverified';
    return result;
  }
  const rawOk = rawDiff !== null && Math.abs(rawDiff) <= tolerance;
  const qualifiedOk = result.qualified.diffPct !== null && Math.abs(result.qualified.diffPct) <= tolerance * 100;
  result.status = rawOk && qualifiedOk ? 'reconciled' : 'mismatch';
  return result;
}

module.exports = {
  RULES,
  CLASSIFIED_DIMENSIONS,
  EXCLUSION_DIMENSION,
  QUALIFIED_DIMENSION,
  isQuotableValue,
  exclusionSignature,
  classifyTrafficSegments,
  qualifiedDaily,
  reconcileQualified,
};
