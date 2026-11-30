'use strict';
// Resend delivery webhooks: Svix signature checks, event mapping, and the
// controller path that records cart-recovery delivery events. SendGrid
// handling is unchanged and covered in intelligence.contract.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function load(file, mocks) {
  const filename = path.resolve(__dirname, file);
  const originalRequire = createRequire(filename);
  const module = { exports: {} };
  const requireMock = (name) => (Object.hasOwn(mocks, name) ? mocks[name] : originalRequire(name));
  vm.runInThisContext(`(function(require,module,exports){${fs.readFileSync(filename, 'utf8')}\n})`, { filename })(requireMock, module, module.exports);
  return module.exports;
}

const SEND_ID = '0b9c2f1e-1111-4a4a-9c9c-000000000001';

function memoryDb() {
  const state = {
    sends: [{ id: SEND_ID, customer_id: 'cust-1', status: 'sent', external_message_id: null }],
    events: [],
    customers: [{ id: 'cust-1', consent_email: true }],
  };
  const prisma = {
    sequence_sends: {
      findUnique: async ({ where }) => state.sends.find((row) => row.id === where.id) || null,
      findFirst: async ({ where }) => state.sends.find((row) => where.OR.some((c) => c.external_message_id === row.external_message_id)) || null,
      update: async ({ where, data }) => Object.assign(state.sends.find((row) => row.id === where.id), data),
    },
    sequence_events: {
      create: async ({ data }) => {
        if (state.events.some((row) => row.external_event_id === data.external_event_id)) {
          throw Object.assign(new Error('duplicate'), { code: 'P2002' });
        }
        state.events.push(data);
        return data;
      },
    },
    customers: {
      update: async ({ where, data }) => Object.assign(state.customers.find((row) => row.id === where.id), data),
    },
  };
  return { state, prisma };
}

const SECRET_BYTES = crypto.randomBytes(24);
const SECRET = `whsec_${SECRET_BYTES.toString('base64')}`;

function sign(body, { id = 'msg_2abc', timestamp = Math.floor(Date.now() / 1000), secret = SECRET_BYTES } = {}) {
  const signature = crypto.createHmac('sha256', secret).update(`${id}.${timestamp}.${body}`).digest('base64');
  return { id, timestamp: String(timestamp), signature: `v1,${signature}` };
}

function resendEvent(type, extra = {}) {
  return {
    type,
    created_at: '2026-11-30T15:00:00.000Z',
    data: {
      email_id: '4ef9a417-02e9-4d39-ad75-9611e0fcc33c',
      from: 'Revluma <hello@getrevluma.com>',
      to: ['shopper@example.test'],
      subject: 'Your cart is waiting',
      created_at: '2026-11-30T14:59:58.000Z',
      tags: { sequence_send_id: SEND_ID, action_key: 'cart_1' },
      ...extra,
    },
  };
}

const quiet = { info() {}, warn() {}, error() {}, debug() {} };

function setup() {
  const db = memoryDb();
  const service = load('../messageWebhookService.js', { '../configs/database': { prisma: db.prisma } });
  const controller = load('../../controller/messageWebhookController.js', {
    '../utils/logger': quiet,
    '../services/messageWebhookService': service,
  });
  return { ...db, service, controller };
}

async function post(controller, provider, body, headers) {
  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
  let nextError = null;
  await controller.receive({ params: { provider }, body: Buffer.from(body), headers }, res, (error) => { nextError = error; });
  if (nextError) throw nextError;
  return res;
}

function svixHeaders(signed) {
  return { 'svix-id': signed.id, 'svix-timestamp': signed.timestamp, 'svix-signature': signed.signature };
}

test('verifyResendSignature accepts genuine Svix signatures only', () => {
  const { service } = setup();
  const body = JSON.stringify(resendEvent('email.delivered'));
  const raw = Buffer.from(body);
  const signed = sign(body);

  assert.equal(service.verifyResendSignature(raw, signed, SECRET), true);
  // Rotated secrets send several signatures; any valid v1 entry passes.
  assert.equal(service.verifyResendSignature(raw, { ...signed, signature: `v1,bm90LWl0 ${signed.signature}` }, SECRET), true);

  assert.equal(service.verifyResendSignature(Buffer.from(body.replace('delivered', 'bounced')), signed, SECRET), false, 'tampered body');
  assert.equal(service.verifyResendSignature(raw, { ...signed, id: 'msg_other' }, SECRET), false, 'id is signed');
  assert.equal(service.verifyResendSignature(raw, signed, `whsec_${crypto.randomBytes(24).toString('base64')}`), false, 'wrong secret');
  assert.equal(service.verifyResendSignature(raw, { ...signed, signature: signed.signature.replace('v1,', 'v2,') }, SECRET), false, 'unknown version');
  assert.equal(service.verifyResendSignature(raw, signed, ''), false, 'missing secret');
  assert.equal(service.verifyResendSignature(raw, { ...signed, signature: '' }, SECRET), false, 'missing signature');

  const stale = sign(body, { timestamp: Math.floor(Date.now() / 1000) - 600 });
  assert.equal(service.verifyResendSignature(raw, stale, SECRET), false, 'replayed outside 5 minutes');
});

test('normalizeResendEvent maps Resend events onto tracked outcomes', () => {
  const { service } = setup();
  const expectations = {
    'email.sent': 'processed',
    'email.delivered': 'delivered',
    'email.opened': 'opened',
    'email.clicked': 'clicked',
    'email.bounced': 'failed',
    'email.failed': 'failed',
    'email.suppressed': 'failed',
    'email.complained': 'unsubscribed',
  };
  for (const [type, canonical] of Object.entries(expectations)) {
    const normalized = service.normalizeResendEvent(resendEvent(type), 'msg_1');
    assert.equal(service.canonicalEvent('resend', normalized), canonical, type);
    assert.equal(normalized.sequence_send_id, SEND_ID);
    assert.equal(normalized.external_message_id, '4ef9a417-02e9-4d39-ad75-9611e0fcc33c');
    assert.equal(normalized.external_event_id, 'resend:msg_1');
  }
  assert.equal(service.normalizeResendEvent(resendEvent('email.delivery_delayed'), 'msg_1'), null, 'a delay is not a failure');
  assert.equal(service.normalizeResendEvent({ type: 'contact.created', data: {} }, 'msg_1'), null);
  const arrayTags = service.normalizeResendEvent(resendEvent('email.delivered', { tags: [{ name: 'sequence_send_id', value: SEND_ID }] }), 'm');
  assert.equal(arrayTags.sequence_send_id, SEND_ID);
});

test('a signed delivery event marks the recovery send delivered, once', async () => {
  process.env.RESEND_WEBHOOK_SECRET = SECRET;
  const { controller, state } = setup();
  const body = JSON.stringify(resendEvent('email.delivered'));
  const signed = sign(body);

  const first = await post(controller, 'resend', body, svixHeaders(signed));
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.body.data, [{ recorded: true, event_type: 'delivered' }]);
  assert.equal(state.sends[0].status, 'delivered');
  assert.equal(state.sends[0].delivered_at.toISOString(), '2026-11-30T15:00:00.000Z');
  assert.equal(state.events.length, 1);
  assert.deepEqual(state.events[0].metadata, { provider: 'resend' });

  // Resend retries with the same svix-id; the event is recorded only once.
  const retry = await post(controller, 'resend', body, svixHeaders(signed));
  assert.deepEqual(retry.body.data, [{ duplicate: true, event_type: 'delivered' }]);
  assert.equal(state.events.length, 1);
});

test('a complaint withdraws email consent, a bounce fails the send', async () => {
  process.env.RESEND_WEBHOOK_SECRET = SECRET;
  const { controller, state } = setup();
  const complaint = JSON.stringify(resendEvent('email.complained'));
  await post(controller, 'resend', complaint, svixHeaders(sign(complaint, { id: 'msg_c' })));
  assert.equal(state.customers[0].consent_email, false);

  const bounce = JSON.stringify(resendEvent('email.bounced', { bounce: { type: 'Permanent', subType: 'General', message: 'x' } }));
  await post(controller, 'resend', bounce, svixHeaders(sign(bounce, { id: 'msg_b' })));
  assert.equal(state.sends[0].status, 'failed');
});

test('untracked events are acknowledged without touching the database', async () => {
  process.env.RESEND_WEBHOOK_SECRET = SECRET;
  const { controller, state } = setup();
  for (const payload of [resendEvent('email.delivery_delayed'), { type: 'domain.updated', created_at: 'x', data: { id: 'd' } }]) {
    const body = JSON.stringify(payload);
    const res = await post(controller, 'resend', body, svixHeaders(sign(body)));
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.data, [{ ignored: true, reason: 'unsupported_event' }]);
  }
  assert.equal(state.events.length, 0);
  assert.equal(state.sends[0].status, 'sent');
});

test('transactional emails without a recovery tag are ignored, not errors', async () => {
  process.env.RESEND_WEBHOOK_SECRET = SECRET;
  const { controller } = setup();
  const body = JSON.stringify(resendEvent('email.delivered', { tags: undefined, email_id: 'not-a-recovery-email' }));
  const res = await post(controller, 'resend', body, svixHeaders(sign(body)));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.data, [{ ignored: true, reason: 'message_not_found' }]);
});

test('unsigned, forged or misconfigured Resend webhooks are rejected', async () => {
  const { controller, state } = setup();
  const body = JSON.stringify(resendEvent('email.delivered'));

  process.env.RESEND_WEBHOOK_SECRET = SECRET;
  assert.equal((await post(controller, 'resend', body, {})).statusCode, 401);
  const forged = sign(body, { secret: crypto.randomBytes(24) });
  assert.equal((await post(controller, 'resend', body, svixHeaders(forged))).statusCode, 401);

  delete process.env.RESEND_WEBHOOK_SECRET;
  assert.equal((await post(controller, 'resend', body, svixHeaders(sign(body)))).statusCode, 401, 'no secret configured');

  process.env.RESEND_WEBHOOK_SECRET = SECRET;
  const batch = JSON.stringify([resendEvent('email.delivered')]);
  assert.equal((await post(controller, 'resend', batch, svixHeaders(sign(batch)))).statusCode, 400);
  assert.equal(state.events.length, 0);
});

test('the SendGrid webhook still requires its own signature', async () => {
  const { controller } = setup();
  const body = JSON.stringify([{ event: 'delivered', sequence_send_id: SEND_ID }]);
  // A valid Resend signature must not unlock the SendGrid endpoint.
  const res = await post(controller, 'sendgrid', body, svixHeaders(sign(body)));
  assert.equal(res.statusCode, 401);
});
