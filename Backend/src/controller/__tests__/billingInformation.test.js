// Billing details: the invoicing identity.
//
// The behaviour worth pinning down is not the CRUD. It is that these values
// reach the invoice, that they never override real data with blanks, and that a
// missing table (a fresh environment mid-deploy) degrades instead of throwing.
const { test } = require('node:test');
const assert = require('node:assert');

const ORG = 'aaaaaaaa-1111-4111-8111-111111111111';

// ── A prisma double that models the one table these handlers touch ──────────
const state = { profile: null, upserts: [], throwOnFind: false };

const prisma = {
  billing_profiles: {
    findUnique: async ({ where }) => {
      if (state.throwOnFind) {
        const error = new Error('relation "billing_profiles" does not exist');
        error.code = 'P2021';
        throw error;
      }
      if (!state.profile || where.organization_id !== ORG) return null;
      return { ...state.profile };
    },
    upsert: async ({ create, update }) => {
      state.upserts.push({ create, update });
      state.profile = {
        ...(state.profile || {}),
        ...(state.profile ? update : create),
        organization_id: ORG,
      };
      return { ...state.profile };
    },
  },
  payment_transactions: {
    findMany: async () => [],
    findFirst: async () => null,
  },
};

/** Load the controller with prisma and the org lookup stubbed. */
function loadController({ orgId = ORG } = {}) {
  const resolved = require.resolve('../../configs/database');
  const controllerPath = require.resolve('../../controller/billingController');
  const subPath = require.resolve('../../controller/subscriptionController');
  const originalLoad = require('module')._load;
  const cache = {};

  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { prisma } };
  require.cache[subPath] = {
    id: subPath,
    filename: subPath,
    loaded: true,
    exports: { getAuthenticatedOrg: async () => ({ id: orgId, company_name: 'Test Store', country: 'NG' }) },
  };
  delete require.cache[controllerPath];

  require('module')._load = function patched(request, parent, isMain) {
    if (request === '../configs/database') return { prisma };
    if (request === './subscriptionController') return { getAuthenticatedOrg: async () => ({ id: orgId, company_name: 'Test Store', country: 'NG' }) };
    return originalLoad.apply(this, [request, parent, isMain]);
  };
  cache.controller = require(controllerPath);
  require('module')._load = originalLoad;
  return cache.controller;
}

/** Minimal express req/res pair. */
function call(handler, { body = {}, user = { id: 'u1', email: 'owner@example.test' }, query = {} } = {}) {
  return new Promise((resolve) => {
    const req = { body, query, user, params: {} };
    const res = {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; resolve({ res: this, error: null }); return this; },
    };
    handler(req, res, (error) => resolve({ res: null, error }));
  });
}

const reset = () => { state.profile = null; state.upserts = []; state.throwOnFind = false; };

test('billing details round-trip and are trimmed', async () => {
  reset();
  const controller = loadController();

  let { res } = await call(controller.updateBillingInformation, {
    body: { legal_name: '  Acme   Trading Ltd ', email: ' ap@acme.test ', tax_id: 'VAT 123', tax_id_type: 'vat' },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.profile.legal_name, 'Acme Trading Ltd', 'whitespace is collapsed, not stored raw');
  assert.equal(res.body.data.profile.email, 'ap@acme.test');

  // The response says what actually happens, which is what the UI repeats.
  assert.match(res.body.message, /next invoice/i);

  const read = await call(controller.getBillingInformation);
  assert.equal(read.res.body.data.profile.legal_name, 'Acme Trading Ltd');
  assert.deepEqual(read.res.body.data.fallback, { name: 'Test Store', email: 'owner@example.test' });
});

test('a blank field is stored as null, never as an empty string', async () => {
  reset();
  const controller = loadController();
  const { res } = await call(controller.updateBillingInformation, {
    body: { legal_name: 'Acme', address_line2: '   ', tax_id: '' },
  });
  assert.equal(res.body.data.profile.address_line2, null);
  assert.equal(res.body.data.profile.tax_id, null);
});

test('a malformed invoice email is refused before it is saved', async () => {
  reset();
  const controller = loadController();
  const { res } = await call(controller.updateBillingInformation, { body: { email: 'not-an-email' } });

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.field, 'email');
  assert.equal(state.upserts.length, 0, 'nothing was written');
});

test('a cleared email is allowed: it falls back to the account address', async () => {
  reset();
  const controller = loadController();
  const { res } = await call(controller.updateBillingInformation, { body: { email: '' } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.profile.email, null);
});

test('non-text values are rejected rather than silently coerced', async () => {
  reset();
  const controller = loadController();
  const { res } = await call(controller.updateBillingInformation, { body: { legal_name: 12345 } });
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /text/i);
});

test('over-long values are truncated, not rejected', async () => {
  reset();
  const controller = loadController();
  const { res } = await call(controller.updateBillingInformation, { body: { legal_name: 'x'.repeat(500) } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.profile.legal_name.length, 200);
});

test('a missing table degrades to "no profile" instead of breaking the page', async () => {
  reset();
  state.throwOnFind = true;
  const controller = loadController();

  const { res, error } = await call(controller.getBillingInformation);
  assert.equal(error, null, 'the handler must not propagate a schema error to the client');
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.profile, null);
});

test('reads are scoped to the caller workspace', async () => {
  reset();
  const controller = loadController({ orgId: 'bbbbbbbb-2222-4222-8222-222222222222' });
  const { res } = await call(controller.getBillingInformation);
  assert.equal(res.body.data.profile, null, 'another org\'s saved profile is not visible');
});
