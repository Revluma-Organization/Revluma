'use strict';

/**
 * Guards the store-sync eligibility filter against the real Prisma schema.
 *
 * `shopifySyncRecovery.test.js` checks the filter's *intent* with a hand-written
 * `matches()` helper. That helper implements its own idea of comparison
 * semantics, so it happily accepted `{ sync_attempt_count: null }` — while
 * Prisma rejected it, because `sync_attempt_count` is a required `Int`. The
 * validation error aborted `runStoreSyncPass`'s `findMany` on every pass, so no
 * store was synced at all and the failure was invisible: the job recorded
 * `PrismaClientValidationError` with no counters, and the domain ledger simply
 * stopped changing.
 *
 * The lesson is the same one that produced two broken catalog queries: a test
 * that reimplements the contract cannot catch a contract violation. So this
 * test reads `schema.prisma` itself and rejects a `null` comparison against any
 * field that is not optional.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { storeSyncEligibility } = require('../services/shopifySyncRecovery');

const SCHEMA_PATH = path.join(__dirname, '..', '..', 'prisma', 'schema.prisma');

/** Parse the `stores` model into { fieldName: { optional, type } }. */
function storesModel() {
  const source = fs.readFileSync(SCHEMA_PATH, 'utf8');
  const match = source.match(/^model\s+stores\s*\{([\s\S]*?)^\}/m);
  assert.ok(match, 'prisma/schema.prisma must declare a `stores` model');

  const fields = {};
  for (const rawLine of match[1].split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//') || line.startsWith('@@')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const [name, rawType] = parts;
    fields[name] = {
      optional: rawType.endsWith('?'),
      list: rawType.endsWith('[]'),
      type: rawType.replace(/[?[\]]/g, ''),
    };
  }
  return fields;
}

/** Every `{ field: null }` comparison anywhere in a Prisma `where` clause. */
function nullComparisons(node, found = []) {
  if (Array.isArray(node)) {
    node.forEach(item => nullComparisons(item, found));
    return found;
  }
  if (!node || typeof node !== 'object' || node instanceof Date) return found;

  for (const [key, value] of Object.entries(node)) {
    if (key === 'AND' || key === 'OR' || key === 'NOT') {
      nullComparisons(value, found);
      continue;
    }
    if (value === null) {
      found.push(key);
      continue;
    }
    // `{ field: { equals: null } }` / `{ not: null }` are the same violation.
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      if ('equals' in value && value.equals === null) found.push(key);
      if ('not' in value && value.not === null) found.push(key);
    }
  }
  return found;
}

test('no null comparison is made against a required `stores` field', () => {
  const fields = storesModel();
  const where = storeSyncEligibility(Date.parse('2026-12-05T12:00:00Z'));

  const offenders = nullComparisons(where).filter(field => {
    const meta = fields[field];
    assert.ok(meta, `eligibility filter references unknown field \`${field}\` on stores`);
    return !meta.optional;
  });

  assert.deepEqual(
    offenders,
    [],
    `Prisma rejects null against required columns (throws PrismaClientValidationError, `
      + `invalidating the entire query): ${offenders.join(', ')}`,
  );
});

test('every field the filter references exists on the stores model', () => {
  const fields = storesModel();
  const seen = new Set();
  const walk = node => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object' || node instanceof Date) return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'AND' || key === 'OR' || key === 'NOT') walk(value);
      else seen.add(key);
    }
  };
  walk(storeSyncEligibility(Date.parse('2026-12-05T12:00:00Z')));

  for (const field of seen) {
    assert.ok(fields[field], `eligibility filter references \`${field}\`, which is not a column on stores`);
  }
});

// The retry-budget guard must still work now that the null branch is gone. The
// column defaults to 0, so "no attempts yet" is 0, not null — the `<` test alone
// covers every real row.
test('the retry budget still gates a stale syncing store', () => {
  const { MAX_CONSECUTIVE_SYNC_ATTEMPTS } = require('../services/shopifySyncRecovery');
  const where = storeSyncEligibility(Date.parse('2026-12-05T12:00:00Z'));
  const syncingBranch = where.OR.find(branch => branch.status === 'syncing');

  assert.ok(syncingBranch, 'eligibility must keep a stale-syncing branch');
  assert.equal(MAX_CONSECUTIVE_SYNC_ATTEMPTS, syncingBranch.sync_attempt_count.lt);
  assert.equal(0 < syncingBranch.sync_attempt_count.lt, true, 'a fresh store (0 attempts) must be eligible');
});
