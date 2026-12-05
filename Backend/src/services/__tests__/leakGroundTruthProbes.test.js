'use strict';

// The ground-truth probe registry (revenue-leak program, Phase 0) is the
// measuring stick for every later phase, so its own contract is pinned here:
// unique ids, valid metadata, read-only two-parameter SQL, no customer
// identifiers, matchers that name real finding types, and money/summary
// functions that never throw on an empty store.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PROBE_SET_VERSION, KINDS, CERTAINTY, FIDELITY, STAGES, MONEY_BASIS, KNOWN_FINDING_TYPES,
  listProbes, getProbe, describeProbe, fullTypes, partialTypes,
} = require('../leakProgram/groundTruthProbes');
const { TYPES } = require('../intelligenceFindingsEngine');
const { FUNNEL_FINDING_TYPES } = require('../funnelFindingContract');

const probes = listProbes();

// The zero row each probe returns on a store with no data (verified against
// PostgreSQL 16: every probe returns exactly one row on empty tables).
function emptyMetrics(probe) {
  const metrics = {};
  for (const match of probe.sql.matchAll(/\bAS\s+([a-z_][a-z0-9_]*)\s*(?:,|\n|$)/gi)) metrics[match[1]] = 0;
  return metrics;
}

test('probe set has a version and at least the Phase 0 register size', () => {
  assert.ok(Number.isInteger(PROBE_SET_VERSION) && PROBE_SET_VERSION >= 1);
  assert.ok(probes.filter((p) => p.kind === KINDS.LEAK).length >= 10, 'at least 10 leak probes (exit gate 0.1)');
});

test('probe ids are unique, stable snake_case and resolvable', () => {
  const ids = probes.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) {
    assert.match(id, /^[a-z][a-z0-9_]{2,63}$/);
    assert.equal(getProbe(id).id, id);
  }
  assert.equal(getProbe('no_such_probe'), null);
});

test('every probe declares valid metadata', () => {
  for (const p of probes) {
    assert.ok(Object.values(KINDS).includes(p.kind), `${p.id} kind`);
    assert.ok(Object.values(CERTAINTY).includes(p.certainty), `${p.id} certainty`);
    assert.ok(Object.values(FIDELITY).includes(p.fidelity), `${p.id} fidelity`);
    assert.ok(STAGES.includes(p.lifecycleStage), `${p.id} stage`);
    assert.ok(Number.isInteger(p.version) && p.version >= 1, `${p.id} version`);
    assert.ok(typeof p.title === 'string' && p.title.length >= 10, `${p.id} title`);
    assert.ok(typeof p.limitations === 'string' && p.limitations.length >= 20, `${p.id} limitations`);
    assert.ok(Array.isArray(p.matches), `${p.id} matches`);
    assert.equal(typeof p.money, 'function', `${p.id} money`);
    assert.equal(typeof p.summary, 'function', `${p.id} summary`);
    if (p.kind === KINDS.DATA_INTEGRITY) assert.equal(p.lifecycleStage, 'data_integrity', `${p.id} integrity stage`);
  }
});

test('probe SQL takes exactly $1 store uuid and $2 as-of instant', () => {
  for (const p of probes) {
    const params = new Set([...p.sql.matchAll(/\$(\d+)/g)].map((m) => m[1]));
    assert.deepEqual([...params].sort(), ['1', '2'], `${p.id} parameters`);
    assert.match(p.sql, /\$1::uuid/, `${p.id} casts $1`);
    assert.match(p.sql, /\$2::timestamptz/, `${p.id} casts $2`);
    assert.doesNotMatch(p.sql, /\$1(?!::uuid)/, `${p.id} every $1 is cast`);
    assert.doesNotMatch(p.sql, /\$2(?!::timestamptz)/, `${p.id} every $2 is cast`);
  }
});

test('probe SQL is a single read-only statement', () => {
  const writes = /\b(insert|update|delete|merge|alter|drop|create|truncate|grant|revoke|copy|vacuum|call|do|set|lock)\b/i;
  for (const p of probes) {
    // Strip string literals before scanning for keywords.
    const code = p.sql.replace(/'(?:[^']|'')*'/g, "''");
    assert.doesNotMatch(code, writes, `${p.id} is read-only`);
    assert.doesNotMatch(code, /;/, `${p.id} is one statement`);
    assert.match(code.trim(), /^(WITH|SELECT)\b/i, `${p.id} starts with WITH or SELECT`);
    assert.match(code, /\bAS present\b/, `${p.id} returns present`);
    assert.match(code, /\bAS sufficient\b/, `${p.id} returns sufficient`);
  }
});

test('probes never output customer or shopper identifiers', () => {
  const identifying = /\b(email|phone|first_name|last_name|customer_name|address1|address2|ip_address|browser_ip|token)\b/i;
  for (const p of probes) {
    for (const match of p.sql.matchAll(/\bAS\s+([a-z_][a-z0-9_]*)/gi)) {
      assert.doesNotMatch(match[1], identifying, `${p.id} output column ${match[1]}`);
    }
    assert.doesNotMatch(p.sql, /\b(email|phone|first_name|last_name)\b/i, `${p.id} reads no contact fields`);
  }
});

test('point-in-time probes bound timestamped reads by the as-of instant', () => {
  for (const p of probes.filter((x) => x.fidelity === FIDELITY.POINT_IN_TIME)) {
    assert.match(p.sql, /<\s*\$2::timestamptz|<=\s*\$2::timestamptz|< \(\$2::timestamptz/, `${p.id} has an upper bound at as-of`);
  }
  for (const p of probes.filter((x) => x.fidelity === FIDELITY.CURRENT_STATE)) {
    assert.ok(/current_state_read_at_or_after|\$2::timestamptz/.test(p.sql), `${p.id} records the as-of instant`);
  }
});

test('KNOWN_FINDING_TYPES is exactly what the detectors can emit', () => {
  const { LEAK_FINDING_TYPES } = require('../leakDetectorContract');
  assert.deepEqual([...KNOWN_FINDING_TYPES].sort(), [...new Set([...Object.values(TYPES), ...FUNNEL_FINDING_TYPES, ...LEAK_FINDING_TYPES])].sort());
});

test('every matcher names a real finding type and a valid coverage', () => {
  for (const p of probes) {
    for (const m of p.matches) {
      assert.ok(KNOWN_FINDING_TYPES.includes(m.type), `${p.id} matcher type ${m.type}`);
      assert.ok(['full', 'partial'].includes(m.coverage), `${p.id} coverage`);
      if (m.where !== undefined) assert.equal(typeof m.where, 'function');
    }
    assert.ok(Object.isFrozen(p.matches[0] || Object.freeze({})), `${p.id} matchers are frozen`);
  }
});

test('fullTypes and partialTypes split matchers by coverage without duplicates', () => {
  assert.deepEqual(fullTypes(getProbe('inventory_stockouts')), ['inventory_stockouts']);
  assert.deepEqual(partialTypes(getProbe('inventory_stockouts')), []);
  assert.deepEqual(partialTypes(getProbe('store_conversion_critically_low')).sort(), ['funnel_stage_rate_drop', 'traffic_without_orders']);
  assert.deepEqual(fullTypes(getProbe('traffic_decline')), ['traffic_decline']);
  assert.deepEqual(fullTypes(getProbe('store_conversion_critically_low')), ['store_conversion_low']);
});

test('segment matchers accept only the segment the probe found', () => {
  const country = getProbe('non_buying_traffic_segment').matches.find((m) => m.coverage === 'partial');
  const metrics = { segments: [{ value: 'China', sessions: 1572 }] };
  assert.equal(country.where({ dimension: 'session_country', dimensionValue: 'China' }, metrics), true);
  assert.equal(country.where({ dimension: 'session_country', dimensionValue: 'Germany' }, metrics), false);
  assert.equal(country.where({ dimension: 'referrer_source', dimensionValue: 'China' }, metrics), false);
  const search = getProbe('search_referral_dead_end').matches[0];
  assert.equal(search.where({ dimension: 'referrer_source', dimensionValue: 'Search' }, {}), true);
  assert.equal(search.where({ dimension: 'referrer_source', dimensionValue: 'Social' }, {}), false);
  const blog = getProbe('content_traffic_without_commerce').matches.find((m) => m.coverage === 'partial');
  assert.equal(blog.where({ dimension: 'landing_page_path', dimensionValue: '/blogs/news/a-post' }, {}), true);
  assert.equal(blog.where({ dimension: 'landing_page_path', dimensionValue: '/products/a' }, {}), false);
  const mobile = getProbe('mobile_cart_rate_gap').matches.find((m) => m.where);
  assert.equal(mobile.where({ dimension: 'session_device_type', dimensionValue: 'Mobile' }, {}), true);
  assert.equal(mobile.where({ dimension: 'session_device_type', dimensionValue: 'desktop' }, {}), false);
});

test('money and summary never throw on an empty store and money is well formed', () => {
  for (const p of probes) {
    const metrics = emptyMetrics(p);
    for (const key of ['segments', 'top_paths', 'top_handles', 'sample_products', 'top_codes', 'error_codes', 'gateways']) metrics[key] = [];
    metrics.currency = null;
    const money = p.money(metrics);
    assert.equal(money, null, `${p.id} has no money on an empty store`);
    const summary = p.summary(metrics);
    assert.equal(typeof summary, 'string', `${p.id} summary`);
    assert.ok(summary.length > 0 && summary.length <= 500, `${p.id} summary length`);
  }
});

test('recorded money uses the recorded amount and refuses mixed currencies', () => {
  const open = getProbe('open_abandoned_checkouts');
  assert.deepEqual(open.money({ open_value: 20.13, currency: 'USD', currencies: 1 }),
    { low: 20.13, likely: 20.13, high: 20.13, currency: 'USD', basis: MONEY_BASIS.RECORDED_CART_VALUE });
  assert.equal(open.money({ open_value: 20.13, currency: 'USD', currencies: 2 }), null);
  assert.equal(open.money({ open_value: 0, currency: 'USD', currencies: 1 }), null);
});

test('describeProbe is plain data for APIs and documents', () => {
  for (const p of probes) {
    const described = describeProbe(p);
    assert.deepEqual(JSON.parse(JSON.stringify(described)), described, `${p.id} is JSON`);
    assert.equal(described.id, p.id);
    assert.equal(described.sql, p.sql);
    assert.ok(Array.isArray(described.full_coverage_types));
  }
});

test('the register covers every lifecycle stage of the program brief', () => {
  const stages = new Set(probes.filter((p) => p.kind === KINDS.LEAK).map((p) => p.lifecycleStage));
  for (const stage of ['traffic', 'landing_content', 'product', 'cart', 'checkout', 'payment', 'fulfilment', 'refunds_returns', 'inventory', 'pricing_discounts', 'trust_policy']) {
    assert.ok(stages.has(stage), `stage ${stage} has a probe`);
  }
});
