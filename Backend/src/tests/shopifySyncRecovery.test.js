'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { STALE_SYNC_MS, MAX_CONSECUTIVE_SYNC_ATTEMPTS, storeSyncEligibility } = require('../services/shopifySyncRecovery');

const NOW = Date.parse('2026-10-29T12:00:00Z');
function matches(row, clause) {
  return Object.entries(clause).every(([key, rule]) => {
    if (key === 'OR') return rule.some(part => matches(row, part));
    const value = row[key];
    if (rule && typeof rule === 'object' && !(rule instanceof Date)) {
      if ('in' in rule) return rule.in.includes(value);
      if ('lte' in rule) return value != null && new Date(value).getTime() <= rule.lte.getTime();
      if ('lt' in rule) return value == null || Number(value) < Number(rule.lt);
    }
    return value === rule;
  });
}

test('a syncing store is only reclaimed after two hours, not twenty minutes', () => {
  const where = storeSyncEligibility(NOW);
  assert.equal(STALE_SYNC_MS, 2 * 60 * 60 * 1000);
  assert.equal(matches({ platform: 'shopify', status: 'syncing', updated_at: new Date(NOW - STALE_SYNC_MS) }, where), true);
});

// The production failure: a full first pass takes longer than 20 minutes, so the
// old window reclaimed the store mid-run. The later run took the job id and the
// earlier one's completion matched nothing — forever. Progress must survive.
test('a long-running first sync is not displaced at 20 minutes', () => {
  const where = storeSyncEligibility(NOW);
  const twentyMinutesIn = new Date(NOW - 20 * 60 * 1000);
  assert.equal(matches({ platform: 'shopify', status: 'syncing', updated_at: twentyMinutesIn }, where), false);
  const anHourIn = new Date(NOW - 60 * 60 * 1000);
  assert.equal(matches({ platform: 'shopify', status: 'syncing', updated_at: anHourIn }, where), false);
});

test('a recent syncing store is excluded to avoid duplicate execution', () => {
  const where = storeSyncEligibility(NOW);
  assert.equal(matches({ platform: 'shopify', status: 'syncing', updated_at: new Date(NOW - STALE_SYNC_MS + 1) }, where), false);
});

// A store that has restarted this many times is not progressing; retrying it
// faster is what created the loop, so it stops being selected automatically.
test('a store that exhausted its retry budget is not reclaimed again', () => {
  const where = storeSyncEligibility(NOW);
  const stale = new Date(NOW - STALE_SYNC_MS - 1);
  assert.equal(matches({ platform: 'shopify', status: 'syncing', updated_at: stale, sync_attempt_count: MAX_CONSECUTIVE_SYNC_ATTEMPTS - 1 }, where), true);
  assert.equal(matches({ platform: 'shopify', status: 'syncing', updated_at: stale, sync_attempt_count: MAX_CONSECUTIVE_SYNC_ATTEMPTS }, where), false);
  assert.equal(matches({ platform: 'shopify', status: 'syncing', updated_at: stale, sync_attempt_count: 1498 }, where), false);
});

test('active store with old sync is eligible but fresh active store is not', () => {
  const where = storeSyncEligibility(NOW);
  assert.equal(matches({ platform: 'shopify', status: 'active', last_synced_at: new Date(NOW - 16 * 60 * 1000) }, where), true);
  assert.equal(matches({ platform: 'shopify', status: 'active', last_synced_at: new Date(NOW - 2 * 60 * 1000) }, where), false);
});

test('non-Shopify and disconnected stores are never retried', () => {
  const where = storeSyncEligibility(NOW);
  assert.equal(matches({ platform: 'woocommerce', status: 'syncing', updated_at: new Date(0) }, where), false);
  assert.equal(matches({ platform: 'shopify', status: 'disconnected', updated_at: new Date(0) }, where), false);
});
