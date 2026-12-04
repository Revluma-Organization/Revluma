'use strict';

// Detector wave A findings travel through every consumer: certification,
// the priority projection, recommendations and the bounded merchant context.

const test = require('node:test');
const assert = require('node:assert/strict');

const fixtures = require('./findingContractV2.fixtures');
const { LEAK_TYPE_SET, LEAK_FINDING_TYPES, certifiedLeakFinding } = require('../leakDetectorContract');
const { certifiedFinding, boundedEvidence } = require('../revMerchantContext');
const priority = require('../priorityFindingService');
const { narrativeGuardrailErrors } = require('../revClaimGuardrails');

const NOW = new Date('2026-12-04T20:30:00Z');
const rows = () => fixtures.sampleFindings()
  .filter(({ finding }) => LEAK_TYPE_SET.has(finding.type))
  .map(({ name, finding }) => ({ ...finding, id: name, store_id: finding.scope.storeId, organization_id: fixtures.ORG, status: 'open',
    detected_at: NOW, updated_at: NOW, last_seen_at: NOW }));

test('every wave A type has a fixture and the fixture is certified', () => {
  const samples = rows();
  assert.deepEqual(samples.map((f) => f.type).sort(), [...LEAK_FINDING_TYPES].sort());
  for (const finding of samples) {
    assert.equal(certifiedLeakFinding(finding), true, finding.type);
    assert.equal(certifiedFinding(finding), true, finding.type);
  }
});

test('certification fails closed: wrong store, unverified, below threshold', () => {
  const [first] = rows();
  assert.equal(certifiedLeakFinding({ ...first, store_id: 'other' }), false);
  assert.equal(certifiedLeakFinding({ ...first, evidence: { ...first.evidence, verified: false } }), false);
  assert.equal(certifiedLeakFinding({ ...first, evidence: { ...first.evidence, knownCustomerCheckoutsCount: 3 } }), false);
  assert.equal(certifiedLeakFinding({ ...first, type: 'revenue_change' }), false);
});

test('priority projection: observations, limitations and a recommendation for every type', () => {
  for (const finding of rows()) {
    const assessment = priority.assessFinding(finding, { now: NOW });
    assert.equal(assessment.current_validity, 'current_evidence_verified', finding.type);
    const presented = priority.presentPriorityFinding({ finding, assessment, duplicates: [] }, fixtures.ORG);
    assert.ok(presented.evidence.observations.length > 0, `${finding.type} observations`);
    assert.notEqual(presented.signal_category, undefined);
    for (const line of assessment.limitations) assert.deepEqual(narrativeGuardrailErrors(line), [], line);
    const recommendation = priority.recommendationForFinding(finding, assessment);
    assert.equal(recommendation.available, true, `${finding.type} recommendation`);
  }
});

test('merchant context keeps the scalar evidence each type needs', () => {
  const byType = Object.fromEntries(rows().map((f) => [f.type, boundedEvidence(f.evidence)]));
  assert.equal(byType.abandoned_checkout_recovery_gap.unconvertedContactableValue, 642.3);
  assert.equal(byType.payment_decline_pattern.topErrorCode, 'DO_NOT_HONOR');
  assert.equal(byType.discount_dependence.topCode, 'SWALLOWS40');
  assert.equal(byType.broken_internal_links.topBrokenTargetStatus, 'draft');
  assert.equal(byType.theme_change_conversion_drop.beforeDays, 14);
  assert.equal(byType.late_fulfillment_against_promise.promisedBusinessDays, 5);
});
