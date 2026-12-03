'use strict';
// Merchant visibility: read-only support views (services/supportAccess +
// authMiddleware), the merchant's switch, activity and error capture
// (services/merchantActivity) and the admin health checks
// (services/merchantHealth), with an in-memory database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'backend-test-jwt-secret-with-sufficient-length';
process.env.FRONTEND_URL = 'https://app.example.test';
process.env.NODE_ENV = 'test';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
const OWNER = '33333333-3333-4333-8333-333333333333';
const MEMBER = '44444444-4444-4444-8444-444444444444';
const STORE = '55555555-5555-4555-8555-555555555555';
const OTHER_STORE = '66666666-6666-4666-8666-666666666666';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };

function uuid() {
  return require('node:crypto').randomUUID();
}

function createDb() {
  const db = {
    orgs: new Map([
      [ORG, { id: ORG, owner_id: OWNER, company_name: 'Matsilver', support_access_enabled: true }],
      [OTHER_ORG, { id: OTHER_ORG, owner_id: MEMBER, company_name: 'Other', support_access_enabled: true }],
    ]),
    members: [
      { user_id: MEMBER, organization_id: ORG, role: 'admin', status: 'active', created_at: new Date('2026-01-01') },
      { user_id: OWNER, organization_id: ORG, role: 'owner', status: 'active', created_at: new Date('2026-02-01') },
    ],
    users: new Map([
      [OWNER, { id: OWNER, email: 'owner@shop.test', full_name: 'Sveto' }],
      [MEMBER, { id: MEMBER, email: 'member@shop.test', full_name: 'Ana' }],
    ]),
    grants: new Map(),
    audits: [],
    events: [],
    stores: [{ id: STORE, organization_id: ORG }, { id: OTHER_STORE, organization_id: OTHER_ORG }],
    failGrantLookup: false,
  };
  const pick = (row, select) => (select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]])) : { ...row });
  db.prisma = {
    organizations: {
      async findUnique({ where, select }) { const row = db.orgs.get(where.id); return row ? pick(row, select) : null; },
      async update({ where, data, select }) { const row = { ...db.orgs.get(where.id), ...data }; db.orgs.set(where.id, row); return pick(row, select); },
    },
    organization_members: {
      async findMany({ where }) {
        return db.members.filter((m) => m.organization_id === where.organization_id && m.status === where.status)
          .sort((a, b) => a.created_at - b.created_at);
      },
    },
    users: { async findUnique({ where, select }) { const row = db.users.get(where.id); return row ? pick(row, select) : null; } },
    audit_logs: { async create({ data }) { db.audits.push(data); return data; } },
    support_access_grants: {
      async create({ data }) {
        const row = { id: uuid(), created_at: new Date(), revoked_at: null, last_used_at: null, request_count: 0, ...data };
        db.grants.set(row.id, row);
        return row;
      },
      async findUnique({ where }) {
        if (db.failGrantLookup) throw Object.assign(new Error('db down'), { code: 'P1001' });
        const row = db.grants.get(where.id);
        return row ? { ...row } : null;
      },
      async update({ where, data }) {
        const row = { ...db.grants.get(where.id) };
        for (const [key, value] of Object.entries(data)) {
          row[key] = value && typeof value === 'object' && 'increment' in value ? (row[key] || 0) + value.increment : value;
        }
        db.grants.set(where.id, row);
        return row;
      },
      async updateMany({ where, data }) {
        let count = 0;
        for (const row of db.grants.values()) {
          if (row.organization_id === where.organization_id && row.revoked_at == null && row.expires_at > where.expires_at.gt) {
            Object.assign(row, data); count += 1;
          }
        }
        return { count };
      },
      async findMany({ where = {}, take, select }) {
        return [...db.grants.values()].filter((row) => !where.organization_id || row.organization_id === where.organization_id)
          .sort((a, b) => b.created_at - a.created_at).slice(0, take).map((row) => pick(row, select));
      },
    },
    merchant_activity_events: {
      async createMany({ data }) { db.events.push(...data); return { count: data.length }; },
      async deleteMany({ where }) {
        const before = db.events.length;
        db.events = db.events.filter((e) => !(e.created_at < where.created_at.lt));
        return { count: before - db.events.length };
      },
    },
    stores: {
      async findMany({ where }) {
        return db.stores.filter((s) => where.id.in.includes(s.id) && s.organization_id === where.organization_id).map((s) => ({ id: s.id }));
      },
    },
  };
  return db;
}

function load(file, mocks) {
  const filename = path.resolve(__dirname, file);
  const originalRequire = createRequire(filename);
  const module = { exports: {} };
  const requireMock = (name) => (Object.hasOwn(mocks, name) ? mocks[name] : originalRequire(name));
  vm.runInThisContext(`(function(require,module,exports){${fs.readFileSync(filename, 'utf8')}\n})`, { filename })(requireMock, module, module.exports);
  return module.exports;
}

function fakeRes() {
  const res = new EventEmitter();
  Object.assign(res, {
    statusCode: 200,
    body: null,
    headers: {},
    headersSent: false,
    status(code) { this.statusCode = code; return this; },
    set(name, value) { this.headers[name] = value; return this; },
    setHeader(name, value) { this.headers[name] = value; },
    json(body) { this.body = body; this.headersSent = true; return this; },
  });
  return res;
}

async function runMiddleware(middleware, req) {
  const res = fakeRes();
  let nextCalled = false;
  await new Promise((resolve) => {
    const done = () => resolve();
    const origJson = res.json.bind(res);
    res.json = (body) => { origJson(body); done(); return res; };
    Promise.resolve(middleware(req, res, (error) => { nextCalled = !error; if (error) res.error = error; done(); })).catch(done);
  });
  return { res, nextCalled };
}

(async () => {
  const db = createDb();
  const support = load('../supportAccess.js', { '../configs/database': { prisma: db.prisma }, '../utils/logger': quiet });
  const auth = load('../../middlewares/authMiddleware.js', { '../services/supportAccess': support, '../utils/logger': quiet });
  const activity = load('../merchantActivity.js', { '../configs/database': { prisma: db.prisma }, '../utils/logger': quiet });
  const health = load('../merchantHealth.js', { '../configs/database': { prisma: db.prisma } });

  // 1. Opening a view needs a person and a reason, and shows the owner by default.
  await assert.rejects(support.mintSupportSession({ organizationId: ORG, actor: '', reason: 'check sync' }), { code: 'ACTOR_REQUIRED' });
  await assert.rejects(support.mintSupportSession({ organizationId: ORG, actor: 'Splendor', reason: '' }), { code: 'REASON_REQUIRED' });
  await assert.rejects(support.mintSupportSession({ organizationId: 'nope', actor: 'Splendor', reason: 'check sync' }), { code: 'INVALID_ORGANIZATION_ID' });
  await assert.rejects(support.mintSupportSession({ organizationId: ORG, userId: '77777777-7777-4777-8777-777777777777', actor: 'Splendor', reason: 'check' }), { code: 'MEMBER_NOT_FOUND' });

  const opened = await support.mintSupportSession({ organizationId: ORG, actor: 'Splendor', reason: 'First sync check', minutes: 9999 });
  assert.equal(opened.viewing_as.id, OWNER, 'defaults to the workspace owner, not the earliest member');
  assert.equal(opened.workspace.name, 'Matsilver');
  assert.ok(opened.url.startsWith('https://app.example.test/dashboard/overview#rv_support='), 'token travels in the fragment only');
  assert.ok(!opened.url.includes('?'), 'never in a query string');
  const ttl = new Date(opened.grant.expires_at).getTime() - Date.now();
  assert.ok(ttl <= support.MAX_MINUTES * 60_000 && ttl > (support.MAX_MINUTES - 1) * 60_000, 'capped at 4 hours');
  const claims = jwt.verify(opened.token, process.env.JWT_SECRET, { issuer: 'revluma-api', audience: 'revluma-client' });
  assert.equal(claims.type, 'support');
  assert.equal(claims.sid, opened.grant.id);
  assert.equal(claims.tenantId, ORG);
  assert.ok(db.audits.some((a) => a.action === 'support_view_opened' && a.organization_id === ORG && a.context.actor === 'Splendor'));

  const asMember = await support.mintSupportSession({ organizationId: ORG, userId: MEMBER, actor: 'Splendor', reason: 'Member view' });
  assert.equal(asMember.viewing_as.id, MEMBER);

  // 2. A support token reads as the merchant, through the real auth middleware.
  const get = (token, url = '/api/v1/rev/findings', method = 'GET') => ({
    method, originalUrl: url, url, headers: { authorization: `Bearer ${token}` }, cookies: {}, signedCookies: {},
  });
  let result = await runMiddleware(auth.authenticateToken, get(opened.token));
  assert.equal(result.nextCalled, true, 'GET passes');
  assert.equal(result.res.headers['Cache-Control'], 'no-store');

  const req = get(opened.token);
  await runMiddleware(auth.authenticateToken, req);
  assert.equal(req.user.id, OWNER);
  assert.equal(req.user.tenantId, ORG);
  assert.deepEqual(req.user.support, { grantId: opened.grant.id, actor: 'Splendor' });
  assert.ok(db.audits.some((a) => a.action === 'support_view_request' && a.context.path === '/api/v1/rev/findings'));

  // 3. Read-only: every write and every side-effect GET is refused before any lookup.
  for (const [method, url] of [
    ['POST', '/api/v1/rev/findings/abc/acknowledge'],
    ['PUT', '/api/v1/settings/branding'],
    ['PATCH', '/api/v1/workspace'],
    ['DELETE', '/api/v1/auth/sessions/xyz'],
    ['POST', '/api/v1/activity'],
    ['PUT', '/api/v1/settings/support-access'],
    ['GET', '/api/v1/shopify/install?shop=x.myshopify.com'],
    ['GET', '/api/v1/subscriptions/verify?reference=1'],
    ['GET', '/api/v1/admin/merchants'],
    ['POST', '/api/v1/auth/refresh'],
  ]) {
    const r = await runMiddleware(auth.authenticateToken, get(opened.token, url, method));
    assert.equal(r.nextCalled, false, `${method} ${url} must not pass`);
    assert.equal(r.res.statusCode, 403, `${method} ${url}`);
    assert.equal(r.res.body.code, 'SUPPORT_READ_ONLY');
  }

  // 4. Revoked, expired, tampered, switched-off: the view ends (401), and an
  //    unreachable database fails closed (503), never open.
  db.failGrantLookup = true;
  support.resetSupportAccessForTests();
  result = await runMiddleware(auth.authenticateToken, get(opened.token));
  assert.equal(result.res.statusCode, 503);
  assert.equal(result.nextCalled, false);
  db.failGrantLookup = false;

  await support.revokeSupportSession(asMember.grant.id, 'Splendor');
  result = await runMiddleware(auth.authenticateToken, get(asMember.token));
  assert.equal(result.res.statusCode, 401);
  assert.equal(result.res.body.code, 'SUPPORT_SESSION_ENDED');
  assert.ok(db.audits.some((a) => a.action === 'support_view_revoked'));

  const expired = await support.mintSupportSession({ organizationId: ORG, actor: 'Splendor', reason: 'Expiry check', minutes: 5 });
  db.grants.get(expired.grant.id).expires_at = new Date(Date.now() - 1000);
  support.resetSupportAccessForTests();
  result = await runMiddleware(auth.authenticateToken, get(expired.token));
  assert.equal(result.res.statusCode, 401, 'grant expiry is enforced even while the JWT is still valid');

  const forged = jwt.sign({ ...jwt.decode(opened.token), tenantId: OTHER_ORG }, process.env.JWT_SECRET, { algorithm: 'HS256' });
  support.resetSupportAccessForTests();
  result = await runMiddleware(auth.authenticateToken, get(forged));
  assert.equal(result.res.statusCode, 401, 'a token pointed at another workspace is refused');

  // 5. The merchant's switch: off ends open views at once and blocks new ones.
  let view = await support.supportAccessForMerchant(ORG);
  assert.equal(view.enabled, true, 'on by default');
  assert.ok(view.recent_views.some((v) => v.actor === 'Splendor' && v.reason === 'First sync check' && v.active));
  assert.ok(!('token' in view.recent_views[0]));

  const off = await support.setSupportAccessEnabled(ORG, false, { userId: OWNER });
  assert.equal(off.enabled, false);
  assert.ok(off.revoked >= 1, 'open views were revoked');
  result = await runMiddleware(auth.authenticateToken, get(opened.token));
  assert.equal(result.res.statusCode, 401, 'the open view ended immediately');
  await assert.rejects(support.mintSupportSession({ organizationId: ORG, actor: 'Splendor', reason: 'Try again' }), { code: 'SUPPORT_ACCESS_OFF', statusCode: 403 });
  assert.ok(db.audits.some((a) => a.action === 'support_access_disabled'));

  // Turned off directly in the database (another process): still refused.
  await support.setSupportAccessEnabled(ORG, true, { userId: OWNER });
  const later = await support.mintSupportSession({ organizationId: ORG, actor: 'Splendor', reason: 'After re-enable' });
  db.orgs.get(ORG).support_access_enabled = false;
  support.resetSupportAccessForTests();
  result = await runMiddleware(auth.authenticateToken, get(later.token));
  assert.equal(result.res.statusCode, 401);
  db.orgs.get(ORG).support_access_enabled = true;

  // 6. Activity: sanitised, scoped to the merchant's own stores, never from support views.
  const merchant = { id: OWNER, tenantId: ORG };
  const stored = await activity.recordClientEvents({
    user: merchant,
    events: [
      { kind: 'page_view', name: 'page_view', path: '/dashboard/findings?token=abc&email=a@b.c#x', store_id: STORE },
      { kind: 'action', name: 'finding.acknowledged', detail: { finding_type: 'price_mismatch', password: 'hunter2', email: 'x@y.z', note: 'Bearer abc.def.ghi and a@b.co' }, store_id: OTHER_STORE },
      { kind: 'api_error', name: 'api_error', path: 'https://api.getrevluma.com/api/v1/rev/findings?x=1', detail: { status: 500 } },
      { kind: 'server_error', name: 'spoofed' },
      { kind: 'page_view', name: 'has spaces <script>' },
      { kind: 'client_error', name: 'client_error', detail: { message: 'x'.repeat(5000) }, at: '1999-01-01T00:00:00Z' },
    ],
  });
  assert.equal(stored, 4, 'browser cannot claim server_error; invalid names are dropped');
  const [pageView, ack, apiError, clientError] = db.events;
  assert.equal(pageView.path, '/dashboard/findings', 'query strings and fragments are stripped');
  assert.equal(pageView.store_id, STORE);
  assert.equal(pageView.organization_id, ORG);
  assert.equal(pageView.source, 'dashboard');
  assert.equal(ack.store_id, null, "another workspace's store id is dropped");
  assert.equal(ack.detail.password, undefined);
  assert.equal(ack.detail.email, undefined);
  assert.ok(!JSON.stringify(ack.detail).includes('abc.def.ghi') && !JSON.stringify(ack.detail).includes('a@b.co'), 'tokens and emails in values are redacted');
  assert.equal(apiError.path, '/api/v1/rev/findings');
  assert.ok(JSON.stringify(clientError.detail).length < 2100, 'details are bounded');
  assert.ok(Date.now() - new Date(clientError.created_at).getTime() < 60_000, 'implausible browser clocks fall back to server time');

  const fromSupport = await activity.recordClientEvents({ user: { ...merchant, support: { grantId: 'g' } }, events: [{ kind: 'page_view', name: 'page_view' }] });
  assert.equal(fromSupport, 0, 'support views never count as merchant activity');

  activity.resetActivityForTests();
  const flood = Array.from({ length: 50 }, () => ({ kind: 'page_view', name: 'page_view' }));
  let total = 0;
  for (let i = 0; i < 6; i += 1) total += await activity.recordClientEvents({ user: { id: MEMBER, tenantId: ORG }, events: flood });
  assert.equal(total, 240, 'per-user ceiling per minute');

  // 7. Server errors seen by a merchant are captured; others are not.
  db.events.length = 0;
  for (const [status, user] of [[500, merchant], [503, merchant], [404, merchant], [500, null], [500, { ...merchant, support: {} }]]) {
    const res = fakeRes();
    res.statusCode = status;
    const reqE = { method: 'GET', originalUrl: '/api/v1/rev/findings?secret=1', baseUrl: '/api/v1/rev', route: { path: '/findings' }, user, requestId: 'req-1' };
    activity.serverErrorRecorder(reqE, res, () => {});
    res.emit('finish');
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(db.events.length, 2);
  assert.equal(db.events[0].kind, 'server_error');
  assert.equal(db.events[0].source, 'api');
  assert.equal(db.events[0].path, '/api/v1/rev/findings');
  assert.equal(db.events[0].detail.request_id, 'req-1');

  // 8. Retention.
  db.events.push({ created_at: new Date(Date.now() - 200 * 86_400_000) });
  assert.equal(await activity.pruneActivity(), 1);

  // 9. Health checks: a verdict per area that a release can be compared on.
  const now = Date.now();
  const healthy = {
    stores: [{ id: STORE, shop_domain: 'matsilver-se.myshopify.com', status: 'active', integration_state: 'connected', has_access_token: true, initial_sync_status: 'completed', refresh_token_expires_at: new Date(now + 60 * 86_400_000) }],
    sync_domains: [{ store_id: STORE, domain: 'orders', status: 'ok' }],
    activity: { summary: [] },
    members: [{ last_seen_at: new Date(now - 3600_000) }],
  };
  let checks = health.computeChecks(healthy, now);
  assert.equal(health.verdict(checks), 'healthy', JSON.stringify(checks));

  const broken = {
    ...healthy,
    stores: [{ ...healthy.stores[0], integration_state: 'authorization_required' }],
    sync_domains: [{ store_id: STORE, domain: 'orders', status: 'failed', error_code: 'ACCESS_DENIED' }],
    activity: { summary: [{ kind: 'api_error', last_24h: 25 }] },
  };
  checks = health.computeChecks(broken, now);
  assert.equal(health.verdict(checks), 'broken');
  assert.ok(checks.some((c) => c.id.startsWith('data_types') && c.level === 'warn' && c.message.includes('orders (ACCESS_DENIED)')));
  assert.ok(checks.some((c) => c.id === 'errors_24h' && c.level === 'fail'));

  checks = health.computeChecks({ stores: [], members: [], activity: { summary: [] } }, now);
  assert.equal(health.verdict(checks), 'setting_up');

  checks = health.computeChecks({ ...healthy, stores: [{ ...healthy.stores[0], refresh_token_expires_at: new Date(now + 3 * 86_400_000) }] }, now);
  assert.ok(checks.some((c) => c.id.startsWith('token:') && c.level === 'warn'));

  // 10. Admin controller: support sessions never echo the raw token back in lists.
  const controller = load('../../controller/adminMerchantsController.js', {
    '../services/supportAccess': support,
    '../services/merchantHealth': health,
    '../utils/logger': quiet,
  });
  const res = fakeRes();
  await controller.openSupportSession({ body: { organization_id: ORG, actor: 'Splendor', reason: 'Release check', minutes: 30 }, adminKey: { id: 'root', root: true } }, res, (e) => { throw e; });
  assert.equal(res.statusCode, 201);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.ok(res.body.data.url.includes('#rv_support='));
  assert.equal(res.body.data.support_session.active, true);
  const list = fakeRes();
  await controller.listSupportSessions({ query: { organization_id: ORG } }, list, (e) => { throw e; });
  assert.ok(list.body.data.support_sessions.length >= 1);
  assert.ok(!JSON.stringify(list.body).includes('rv_support'), 'tokens are only shown once, at opening');
  const bad = fakeRes();
  await controller.openSupportSession({ body: { organization_id: ORG, actor: 'Splendor' } }, bad, (e) => { throw e; });
  assert.equal(bad.statusCode, 400);

  support.resetSupportAccessForTests();
  console.log('merchant visibility: all checks passed');
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
