'use strict';

// Revenue-leak program, Phase 1, exit gate 1.5: every detector has a data
// contract, and a detector whose contract is missing or unmet renders
// "can't assess" - never "nothing found".

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const contracts = require('../leakProgram/detectorContracts');
const { TYPES } = require('../intelligenceFindingsEngine');
const { FUNNEL_FINDING_TYPES, FUNNEL_TYPES } = require('../funnelFindingContract');

const NOW = new Date('2026-12-04T12:00:00Z');
const ALL_TYPES = [...new Set([...Object.values(TYPES), ...FUNNEL_FINDING_TYPES])];
const fresh = (domain) => [domain, { domain, status: 'ok', last_succeeded_at: new Date(NOW.getTime() - 3600000) }];

function fullContext() {
  const domains = new Set();
  const facts = {};
  for (const contract of Object.values(contracts.CONTRACTS)) {
    contract.resources.forEach(({ domain }) => domains.add(domain));
    contract.requires.forEach((fact) => { facts[fact] = true; });
  }
  const samples = {};
  for (const contract of Object.values(contracts.CONTRACTS)) contract.minSample.forEach(({ key, min }) => { samples[key] = Math.max(samples[key] || 0, min); });
  return { now: NOW, domainByKey: new Map([...domains].map(fresh)), facts, samples };
}

test('gate 1.5: every existing detector declares a data contract', () => {
  const missing = ALL_TYPES.filter((type) => !contracts.CONTRACTS[type]);
  assert.deepEqual(missing, []);
  // ... and the ground-truth harness knows no detector the contracts do not.
  const { KNOWN_FINDING_TYPES } = require('../leakProgram/groundTruthProbes');
  assert.deepEqual(KNOWN_FINDING_TYPES.filter((type) => !contracts.CONTRACTS[type]), []);
  for (const [type, contract] of Object.entries(contracts.CONTRACTS)) {
    assert.ok(contract.description, `${type} describes what it reads`);
    for (const fact of contract.requires) assert.ok(contracts.FACT_LABELS[fact], `${type}: precondition ${fact} has a label`);
  }
});

test('gate 1.5: a detector without a contract renders cannot_assess', () => {
  const [result] = contracts.assessDetectors(['brand_new_detector'], fullContext());
  assert.equal(result.state, contracts.STATES.CANNOT_ASSESS);
  assert.equal(result.contract, 'missing');
  assert.equal(result.reasons[0].code, 'no_data_contract');
  assert.equal(contracts.summarizeAssessments([result]).missing_contracts, 1);
});

test('a met contract with no finding is not_detected; a finding is detected', () => {
  const context = fullContext();
  const results = contracts.assessDetectors(ALL_TYPES, { ...context, findingTypes: [TYPES.INVENTORY_STOCKOUTS] });
  // The one detector the findings pass never runs has an unmet precondition by design.
  const notRun = results.find((item) => item.type === TYPES.NO_STOREFRONT_EVENTS);
  assert.equal(notRun.state, 'not_detected', 'met when the fact is supplied');
  for (const item of results) {
    assert.equal(item.contract_met, true, item.type);
    assert.equal(item.state, item.type === TYPES.INVENTORY_STOCKOUTS ? 'detected' : 'not_detected', item.type);
    if (item.state === 'not_detected') assert.deepEqual(item.reasons, []);
  }
});

test('unmet contracts explain what is missing', () => {
  const context = fullContext();
  const check = (type, patch) => contracts.assessDetectors([type], { ...context, ...patch })[0];

  const stale = check(TYPES.ABANDONED_CHECKOUTS_OPEN, { domainByKey: new Map([['abandoned_checkouts', { status: 'ok', last_succeeded_at: new Date(NOW.getTime() - 72 * 3600000) }]]) });
  assert.equal(stale.state, 'cannot_assess');
  assert.deepEqual(stale.reasons[0], { code: 'resource_stale', resource: 'abandoned_checkouts', maxAgeHours: 48, ageHours: 72 });

  const notSynced = check(FUNNEL_TYPES.STAGE_RATE_DROP, { domainByKey: new Map() });
  assert.equal(notSynced.reasons[0].code, 'resource_not_synced');

  const blocked = check(FUNNEL_TYPES.SEGMENT_CONVERSION_GAP, { domainByKey: new Map([['analytics.reports', { status: 'blocked_by_auth_or_unsupported', last_succeeded_at: null }]]) });
  assert.equal(blocked.reasons[0].code, 'resource_unavailable');

  const small = check(TYPES.REVENUE_CHANGE, { samples: { ...context.samples, orders_current: 2, orders_previous: 3 } });
  assert.equal(small.state, 'cannot_assess');
  assert.deepEqual(small.reasons.map((reason) => [reason.code, reason.observed]), [['sample_below_minimum', 2], ['sample_below_minimum', 3]]);

  const unknown = check(FUNNEL_TYPES.PAYMENT_FAILURES, { samples: {} });
  assert.equal(unknown.reasons[0].code, 'sample_unknown');

  const pixel = check(FUNNEL_TYPES.SHIPPING_COST_SHOCK, { facts: { ...context.facts, pixel_live: false } });
  assert.equal(pixel.reasons[0].code, 'precondition_not_met');
  assert.equal(pixel.reasons[0].precondition, 'pixel_live');

  const notReached = check(TYPES.RETURNING_CUSTOMER_CHANGE, { facts: { sync_verified: true } });
  assert.ok(notReached.reasons.some((reason) => reason.code === 'precondition_unknown' && reason.precondition === 'order_coverage_certified'));
});

test('a finding from a detector whose contract is unmet is still reported as detected', () => {
  const [item] = contracts.assessDetectors([TYPES.INVENTORY_STOCKOUTS], { now: NOW, findingTypes: [TYPES.INVENTORY_STOCKOUTS] });
  assert.equal(item.state, 'detected');
  assert.equal(item.contract_met, false);
  assert.ok(item.reasons.length > 0);
});

test('contract minimums are the detectors\' own thresholds', () => {
  const { RULES } = require('../funnelLeakDetectors');
  assert.equal(contracts.FUNNEL_MINIMUMS.segmentSessions, RULES.segment.minSessions);
  assert.equal(contracts.FUNNEL_MINIMUMS.stageSessions, RULES.stage.add_to_cart.minCurrent);
  assert.equal(contracts.FUNNEL_MINIMUMS.mobileSessions, RULES.mobile.minSessions);
  assert.equal(contracts.FUNNEL_MINIMUMS.pixelCheckouts, RULES.checkoutErrors.minWithAlert + RULES.checkoutErrors.minWithoutAlert);
  assert.equal(contracts.FUNNEL_MINIMUMS.paymentOrders, RULES.payment.minOrders);
  assert.equal(contracts.FUNNEL_MINIMUMS.searches, RULES.search.minSearches);
  const engine = fs.readFileSync(path.join(__dirname, '..', 'intelligenceFindingsEngine.js'), 'utf8');
  assert.match(engine, new RegExp(`function detectRevenueChange\\(\\{[^}]*minimumOrders = ${contracts.ENGINE_MINIMUMS.orders}\\b`));
  assert.match(engine, new RegExp(`function detectOrderVolumeChange\\(\\{[^}]*minimumOrders = ${contracts.ENGINE_MINIMUMS.orders}\\b`));
  assert.match(engine, new RegExp(`function detectReturningCustomerChange\\(\\{[^}]*minimumCustomers = ${contracts.ENGINE_MINIMUMS.customers}\\b`));
  assert.match(engine, new RegExp(`function detectRefundIncrease\\(\\{[^}]*minimumTransactions = ${contracts.ENGINE_MINIMUMS.refunds}\\b`));
});

test('summary counts by state', () => {
  const summary = contracts.summarizeAssessments([
    { state: 'detected', contract: 'declared' }, { state: 'not_detected', contract: 'declared' },
    { state: 'cannot_assess', contract: 'declared' }, { state: 'cannot_assess', contract: 'missing' },
  ]);
  assert.deepEqual(summary, { detected: 1, not_detected: 1, cannot_assess: 2, missing_contracts: 1 });
});

test('detector wave A: every type has a contract; unassessable detectors stay cannot_assess on real facts', () => {
  const { LEAK_FINDING_TYPES, UNASSESSABLE_TYPES } = require('../leakDetectorContract');
  for (const type of [...LEAK_FINDING_TYPES, ...Object.values(UNASSESSABLE_TYPES)]) assert.ok(contracts.CONTRACTS[type], type);
  const ctx = fullContext();
  // The evaluator never reports these availability facts as true today.
  for (const fact of ['shipping_zone_countries_available', 'dispute_records_available', 'checkout_shipping_amounts_available', 'product_view_events_available']) delete ctx.facts[fact];
  const assessed = contracts.assessDetectors([...LEAK_FINDING_TYPES, ...Object.values(UNASSESSABLE_TYPES)], ctx);
  for (const item of assessed) {
    if (Object.values(UNASSESSABLE_TYPES).includes(item.type)) {
      assert.equal(item.state, 'cannot_assess', item.type);
      assert.ok(item.reasons.some((r) => r.code === 'precondition_unknown'), item.type);
    } else {
      assert.equal(item.state, 'not_detected', item.type);
    }
  }
  // Order-based wave A detectors need certified order history.
  ctx.facts.order_coverage_certified = false;
  const discount = contracts.assessDetectors(['discount_dependence', 'policy_catalogue_mismatch'], ctx);
  assert.equal(discount[0].state, 'cannot_assess');
  assert.equal(discount[1].state, 'not_detected');
});
