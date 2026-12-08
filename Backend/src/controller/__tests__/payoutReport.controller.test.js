'use strict';

// Payout reports API: tenant scoping, roles and input checks.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ORG = 'a251e17b-94d9-4fc5-9349-bbecf9e90a9a';
const STORE_ID = '3ed79446-cb6d-4a1c-b174-9ec1ab91fe15';
const OTHER_STORE = '11111111-2222-4333-8444-555555555555';
let role = 'owner';
const upserts = [];

const prismaStub = {
  stores: { findFirst: async ({ where }) => (where.id === STORE_ID && where.organization_id === ORG ? { id: STORE_ID, organization_id: ORG, platform: 'shopify', shop_domain: 'x.myshopify.com' } : null) },
  payout_report_profiles: {
    findUnique: async () => null,
    upsert: async (args) => { upserts.push(args); return { ...args.create, updated_at: new Date() }; },
  },
  payout_reports: { findMany: async () => [], findFirst: async () => null },
  payout_report_runs: { findMany: async () => [] },
};

function stub(relative, exports) {
  const file = require.resolve(path.join(__dirname, relative));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
stub('../../configs/database.js', { prisma: prismaStub });
stub('../../utils/organizationContext.js', { requireMembership: async () => ({ organization_id: ORG, role }) });
const graphqlPath = path.join(__dirname, '..', '..', 'services', 'shopifyGraphql.js');
require.cache[graphqlPath] = { id: graphqlPath, filename: graphqlPath, loaded: true, exports: { shopifyGraphql: async () => { throw new Error('unexpected network call'); } } };

const controller = require('../payoutReportController');

function call(handler, { params = {}, body = {} } = {}) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200, headers: {},
      set(h) { Object.assign(this.headers, typeof h === 'string' ? { [h]: arguments[1] } : h); return this; },
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, body: payload }); return this; },
      send(payload) { resolve({ status: this.statusCode, body: payload }); return this; },
    };
    handler({ params, body, user: { id: 'u1', tenantId: ORG } }, res, reject);
  });
}

test('a store outside the organization is a 404', async () => {
  const result = await call(controller.getProfile, { params: { storeId: OTHER_STORE } });
  assert.equal(result.status, 404);
  assert.equal((await call(controller.listReports, { params: { storeId: 'not-a-uuid' } })).status, 404);
});

test('only an owner or admin can change the company details', async () => {
  role = 'member';
  const denied = await call(controller.updateProfile, { params: { storeId: STORE_ID }, body: { legal_name: 'Sveto AB' } });
  assert.equal(denied.status, 403);
  role = 'owner';
  const invalid = await call(controller.updateProfile, { params: { storeId: STORE_ID }, body: { legal_name: '' } });
  assert.equal(invalid.status, 400);
  const saved = await call(controller.updateProfile, { params: { storeId: STORE_ID }, body: { legal_name: 'Sveto AB', auto_email: true, recipients: ['info@sveto.biz'] } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.data.profile.legal_name, 'Sveto AB');
  assert.equal(upserts[0].create.organization_id, ORG);
  assert.ok(upserts[0].create.auto_email_enabled_at instanceof Date);
});

test('a report can only be generated for a valid, finished month', async () => {
  assert.equal((await call(controller.generateReport, { params: { storeId: STORE_ID, period: '2026-13' } })).status, 400);
  const current = controller._private.currentPeriod();
  const open = await call(controller.generateReport, { params: { storeId: STORE_ID, period: current } });
  assert.equal(open.status, 409);
  assert.equal(open.body.code, 'PERIOD_NOT_CLOSED');
  const noProfile = await call(controller.generateReport, { params: { storeId: STORE_ID, period: '2026-01' } });
  assert.equal(noProfile.status, 409);
  assert.equal(noProfile.body.code, 'PAYOUT_REPORT_PROFILE_REQUIRED');
});

test('the month list covers the last thirteen finished months', async () => {
  const result = await call(controller.listReports, { params: { storeId: STORE_ID } });
  assert.equal(result.status, 200);
  assert.equal(result.body.data.months.length, 13);
  assert.equal(result.body.data.profile_complete, false);
  assert.ok(result.body.data.months[0].period < controller._private.currentPeriod());
});
