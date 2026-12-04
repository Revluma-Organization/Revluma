'use strict';
// GET /api/v1/rev/findings/money-at-risk (finding contract v2): organization
// scoped, store ownership enforced, overlap groups counted once. Database
// mocked; controller, repository and contract module are the real ones.

const test = require('node:test');
const assert = require('node:assert/strict');

const ORG_A = '11111111-1111-4111-8111-111111111111';
const USER_A = '33333333-3333-4333-8333-333333333333';
const STORE_A = '22222222-2222-4222-8222-222222222222';
const STORE_OTHER = '99999999-9999-4999-8999-999999999999';

const { sampleFindings } = require('../services/__tests__/findingContractV2.fixtures');

const state = { rows: [], findManyCalls: [] };
const prismaMock = {
  organization_members: { findMany: async () => [{ id: 'm1', organization_id: ORG_A, role: 'owner', status: 'active' }] },
  organizations: { findUnique: async () => ({ id: ORG_A, company_name: 'Merchant A' }) },
  stores: { findFirst: async ({ where }) => (where.id === STORE_A && where.organization_id === ORG_A ? { id: STORE_A } : null) },
  intelligence_findings: {
    findMany: async (args) => {
      state.findManyCalls.push(args);
      return state.rows.filter((row) => row.organization_id === args.where.organization_id &&
        (!args.where.store_id || row.store_id === args.where.store_id) &&
        (!args.where.status?.in || args.where.status.in.includes(row.status)));
    },
  },
};

const databasePath = require.resolve('../configs/database');
require.cache[databasePath] = { id: databasePath, filename: databasePath, loaded: true, exports: { prisma: prismaMock, default: prismaMock } };

const controller = require('../controller/revController');

function call(handler, query = {}) {
  const res = { statusCode: null, payload: null,
    status(code) { res.statusCode = code; return res; }, json(payload) { res.payload = payload; return res; } };
  let error;
  return handler({ user: { id: USER_A, tenantId: ORG_A }, params: {}, query, body: {} }, res, (e) => { error = e; })
    .then(() => ({ res, error }));
}

function seed() {
  state.findManyCalls = [];
  state.rows = sampleFindings()
    .filter(({ finding }) => finding.scope.storeId === STORE_A)
    .map(({ name, finding }, index) => ({
      id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, organization_id: ORG_A, store_id: STORE_A,
      type: finding.type, status: 'open', dedupe_key: name, detected_at: new Date('2026-12-04T19:53:46Z'),
      evidence: { ...finding.evidence, contract_v2: finding.contract },
    }));
  // Another tenant's row must never be read.
  state.rows.push({ ...state.rows[0], id: 'foreign', organization_id: '77777777-7777-4777-8777-777777777777' });
}

test('money at risk: organization scoped, deduplicated, conservative headline', async () => {
  seed();
  const { res, error } = await call(controller.getFindingsMoneyAtRisk);
  assert.equal(error, undefined);
  assert.equal(res.statusCode, 200);
  assert.equal(state.findManyCalls[0].where.organization_id, ORG_A);
  const data = res.payload.data;
  assert.equal(data.headline, 'low');
  assert.equal(data.stores.length, 1);
  const usd = data.stores[0].currencies.find((row) => row.currency === 'USD');
  const counted = usd.groups.reduce((total, group) => total + Math.round(group.counted.low * 100), 0);
  assert.equal(Math.round(usd.low * 100), counted, 'one figure per overlap group');
  assert.ok(usd.uncounted_overlap_low > 0);
});

test('money at risk: a store outside the organization is not found', async () => {
  seed();
  const foreign = await call(controller.getFindingsMoneyAtRisk, { store_id: STORE_OTHER });
  assert.equal(foreign.res.statusCode, 404);
  assert.equal(foreign.res.payload.error.code, 'STORE_NOT_FOUND');
  const junk = await call(controller.getFindingsMoneyAtRisk, { store_id: "x' OR 1=1" });
  assert.equal(junk.res.statusCode, 404);
  assert.equal(state.findManyCalls.length, 0, 'no finding query for a store the merchant does not own');
  const own = await call(controller.getFindingsMoneyAtRisk, { store_id: STORE_A });
  assert.equal(own.res.statusCode, 200);
  assert.equal(state.findManyCalls[0].where.store_id, STORE_A);
});

test('findings list carries contracts and the deduplicated aggregate', async () => {
  seed();
  const { res } = await call(controller.getIntelligenceFindings, { status: 'active' });
  assert.equal(res.statusCode, 200);
  assert.ok(res.payload.data.findings.every((finding) => finding.contract && finding.contract.version === 'finding-contract-v2'));
  assert.equal(res.payload.data.money_at_risk.stores[0].store_id, STORE_A);
});
