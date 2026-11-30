'use strict';
// Cart-recovery emails go through the shared mailer: the tags that link
// delivery webhooks back to the send, a per-send idempotency key, and the
// provider that actually delivered recorded in the audit log.
const test = require('node:test');
const assert = require('node:assert/strict');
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

const SEND = {
  id: '0b9c2f1e-1111-4a4a-9c9c-000000000001',
  store_id: 'store-1',
  customer_id: 'cust-1',
  status: 'processing',
  metadata: { abandoned_cart_id: 'cart-1', action_key: 'abc123def4567890', discount_pct: 0 },
};

function harness({ configured = true, mailResult = { provider: 'resend', messageId: 'resend-email-9', statusCode: 200 }, mailError = null } = {}) {
  const writes = { updates: [], audits: [], mail: [] };
  const prisma = {
    stores: { findUnique: async () => ({ id: 'store-1', organization_id: 'org-1', platform: 'woocommerce', shop_domain: 'shop.example.test' }) },
    customers: { findUnique: async () => ({ id: 'cust-1', email: 'shopper@example.test', consent_email: true }) },
    store_settings: {
      findUnique: async () => ({
        settings: {
          enabled: true, kill_switch: false, allowed_actions: ['cart_recovery_message'], allowed_channels: ['email'],
          max_discount_pct: 0, max_messages_per_customer_24h: 1, max_actions_per_store_24h: 10,
        },
      }),
    },
    abandoned_carts: { findFirst: async () => ({ id: 'cart-1', recovery_url: 'https://shop.example.test/checkouts/c1/recover?key=k' }) },
    sequence_sends: { update: async (args) => { writes.updates.push(args); return args; } },
    audit_logs: { create: async (args) => { writes.audits.push(args); return args; } },
    $transaction: async (operations) => Promise.all(operations),
  };
  const mailer = {
    isEmailConfigured: () => configured,
    sendMail: async (msg, options) => {
      writes.mail.push({ msg, options });
      if (mailError) throw mailError;
      return mailResult;
    },
  };
  const service = load('../recoveryActionService.js', {
    '../configs/database': { prisma },
    '../utils/logger': { info() {}, warn() {}, error() {}, debug() {} },
    '../utils/mailer': mailer,
    './mlService': { predictSendTime: async () => ({ success: false }) },
    './shopifyGraphql': { shopifyGraphql: async () => ({}) },
  });
  return { service, writes };
}

test.beforeEach(() => { process.env.BETA_AUTOMATION_KILL_SWITCH = 'false'; });
test.after(() => { delete process.env.BETA_AUTOMATION_KILL_SWITCH; });

test('a recovery email carries its tracking tags and idempotency key', async () => {
  const { service, writes } = harness();
  assert.deepEqual(await service.processRecoverySend(SEND), { sent: true });

  assert.equal(writes.mail.length, 1);
  const { msg, options } = writes.mail[0];
  assert.equal(msg.to, 'shopper@example.test');
  assert.equal(msg.subject, 'Your cart is waiting');
  assert.equal(msg.from, undefined, 'the mailer picks the verified sender');
  assert.deepEqual(msg.customArgs, { sequence_send_id: SEND.id, action_key: SEND.metadata.action_key });
  assert.equal(msg.idempotencyKey, `recovery-${SEND.id}`);
  assert.match(msg.html, /Return to your checkout/);
  assert.equal(options.kind, 'cart_recovery');

  const sent = writes.updates.find((update) => update.data.status === 'sent');
  assert.equal(sent.data.metadata.provider_message_id, 'resend-email-9');
  assert.equal(writes.audits[0].data.context.provider, 'resend');
});

test('the audit log names SendGrid when the fallback delivered it', async () => {
  const { service, writes } = harness({ mailResult: { provider: 'sendgrid', messageId: null, statusCode: 202 } });
  await service.processRecoverySend(SEND);
  assert.equal(writes.audits[0].data.context.provider, 'sendgrid');
  const sent = writes.updates.find((update) => update.data.status === 'sent');
  assert.equal(sent.data.metadata.provider_message_id, `sendgrid:${SEND.metadata.action_key}`);
});

test('no email provider means no send and a clear error', async () => {
  const { service, writes } = harness({ configured: false });
  await assert.rejects(service.processRecoverySend(SEND), (error) => error.code === 'email_not_configured');
  assert.equal(writes.mail.length, 0);
});

test('a provider 5xx stays retryable through the queue', async () => {
  const providerError = Object.assign(new Error('internal_server_error'), { code: 'internal_server_error', response: { statusCode: 503 } });
  const { service } = harness({ mailError: providerError });
  await assert.rejects(service.processRecoverySend(SEND), (error) => error.response.statusCode === 503);
});
