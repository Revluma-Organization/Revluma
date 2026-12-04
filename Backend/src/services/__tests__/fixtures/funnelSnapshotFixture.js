'use strict';

// Synthetic funnel_daily_snapshots rows for the Phase 1 traffic tests.
//
// Shaped like the pilot's data (2026-10-01..2026-12-03) without reproducing it:
// a home market that buys, a large country that sends bot-like sessions and
// never adds to cart, a small country with zero carts that is too small to
// judge, and a mid-size country with weak but real intent. Every day's country
// split adds up exactly to the store total, as ShopifyQL's does.

const DAY = 86400000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

// Deterministic pseudo-random sequence (no Math.random in tests).
function sequence(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const COUNTRIES = Object.freeze([
  // value, mean daily sessions, cart rate, checkout | cart, completed | checkout, bounce, seconds
  { value: 'Homeland', sessions: 110, cart: 0.025, checkout: 0.3, completed: 0.4, bounce: 0.7, seconds: 115 },
  { value: 'Botland', sessions: 32, cart: 0, checkout: 0, completed: 0, bounce: 0.95, seconds: 1.2 },
  { value: 'Smallland', sessions: 2.5, cart: 0, checkout: 0, completed: 0, bounce: 0.84, seconds: 44 },
  { value: 'Midland', sessions: 9, cart: 0, cartEvery: 9, checkout: 0, completed: 0, bounce: 0.76, seconds: 58 },
]);

/**
 * @param {{ start?: string, end?: string, seed?: number }} options
 * @returns {object[]} rows for dimensions total and session_country
 */
function buildSnapshotRows({ start = '2026-10-01', end = '2026-12-03', seed = 7 } = {}) {
  const random = sequence(seed);
  const rows = [];
  let index = 0;
  for (let ms = Date.parse(`${start}T00:00:00Z`); ms <= Date.parse(`${end}T00:00:00Z`); ms += DAY, index += 1) {
    const day = isoDay(ms);
    const total = { day, dimension: 'total', dimension_value: 'all', sessions: 0, cart_sessions: 0, checkout_sessions: 0, completed_sessions: 0, bounces: 0, secondsWeighted: 0 };
    for (const country of COUNTRIES) {
      const sessions = Math.max(0, Math.round(country.sessions * (0.75 + random() * 0.5)));
      const cart = country.cartEvery ? (index % country.cartEvery === 0 ? 1 : 0) : Math.round(sessions * country.cart * (0.5 + random()));
      const checkout = Math.min(cart, Math.round(cart * country.checkout * (0.5 + random())));
      const completed = Math.min(checkout, Math.round(checkout * country.completed * (0.5 + random())));
      const bounces = Math.round(sessions * country.bounce);
      rows.push({ day, dimension: 'session_country', dimension_value: country.value, sessions, cart_sessions: cart,
        checkout_sessions: checkout, completed_sessions: completed, bounces, avg_session_seconds: country.seconds });
      total.sessions += sessions;
      total.cart_sessions += cart;
      total.checkout_sessions += checkout;
      total.completed_sessions += completed;
      total.bounces += bounces;
      total.secondsWeighted += country.seconds * sessions;
    }
    const { secondsWeighted, ...row } = total;
    rows.push({ ...row, avg_session_seconds: total.sessions ? secondsWeighted / total.sessions : null });
  }
  return rows;
}

module.exports = { COUNTRIES, buildSnapshotRows };
