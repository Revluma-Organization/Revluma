'use strict';
// Email delivery: Resend first, SendGrid as the fallback, and the real
// emailService templates going through it unchanged.
const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const sgMail = require('@sendgrid/mail');
const logger = require('../logger');

for (const level of ['info', 'warn', 'error', 'debug']) logger[level] = () => {};

const { sendMail, isEmailConfigured, primaryProvider, missingAutomationEmailConfig, resendTags } = require('../mailer');

const RESEND = { RESEND_API_KEY: 're_test_key', EMAIL_FROM: 'Revluma <hello@getrevluma.com>' };
const SENDGRID = { SENDGRID_API_KEY: 'SG.test', SENDGRID_FROM_EMAIL: 'old-sender@example.test' };

function fakeHttp(response) {
  const calls = [];
  return {
    calls,
    async post(url, body, config) {
      calls.push({ url, body, config });
      if (response instanceof Error) throw response;
      return response;
    },
  };
}

function fakeSendGrid({ fail = null } = {}) {
  const calls = [];
  return {
    calls,
    keys: [],
    setApiKey(key) { this.keys.push(key); },
    async send(msg) {
      calls.push(msg);
      if (fail) throw fail;
      return [{ statusCode: 202, headers: { 'x-message-id': 'sg-message-1' } }];
    },
  };
}

const message = {
  to: 'merchant@example.test',
  subject: 'Verify Your Email Address',
  text: 'Your code is 123456',
  html: '<p>Your code is <strong>123456</strong></p>',
};

test('Resend sends from EMAIL_FROM with the same subject and body', async () => {
  const http = fakeHttp({ status: 200, data: { id: 'resend-email-1' } });
  const sendGrid = fakeSendGrid();
  const result = await sendMail(message, { env: { ...RESEND, ...SENDGRID }, http, sendGridClient: sendGrid });

  assert.deepEqual(result, { provider: 'resend', messageId: 'resend-email-1', statusCode: 200 });
  assert.equal(http.calls.length, 1);
  const { url, body, config } = http.calls[0];
  assert.equal(url, 'https://api.resend.com/emails');
  assert.deepEqual(body, {
    from: 'Revluma <hello@getrevluma.com>',
    to: ['merchant@example.test'],
    subject: message.subject,
    html: message.html,
    text: message.text,
  });
  assert.equal(config.headers.Authorization, 'Bearer re_test_key');
  assert.equal(config.headers['Idempotency-Key'], undefined);
  assert.ok(config.timeout > 0, 'a hung provider must not hang the request');
  assert.equal(sendGrid.calls.length, 0, 'SendGrid is not touched when Resend succeeds');
});

test('custom args become Resend tags and an idempotency key is forwarded', async () => {
  const http = fakeHttp({ status: 200, data: { id: 'resend-email-2' } });
  await sendMail({
    ...message,
    replyTo: 'support@getrevluma.com',
    customArgs: { sequence_send_id: '0b9c2f1e-1111-4a4a-9c9c-000000000001', action_key: 'cart:abc/1 2', empty: '' },
    idempotencyKey: 'recovery-0b9c2f1e',
    trackingSettings: { clickTracking: { enable: false } },
  }, { env: RESEND, http });

  const { body, config } = http.calls[0];
  assert.equal(body.reply_to, 'support@getrevluma.com');
  assert.deepEqual(body.tags, [
    { name: 'sequence_send_id', value: '0b9c2f1e-1111-4a4a-9c9c-000000000001' },
    { name: 'action_key', value: 'cart_abc_1_2' },
  ]);
  assert.equal(body.trackingSettings, undefined, 'SendGrid-only fields are not sent to Resend');
  assert.equal(config.headers['Idempotency-Key'], 'recovery-0b9c2f1e');
});

test('EMAIL_REPLY_TO is used when the message has no reply-to', async () => {
  const http = fakeHttp({ status: 200, data: { id: 'x' } });
  await sendMail(message, { env: { ...RESEND, EMAIL_REPLY_TO: 'support@getrevluma.com' }, http });
  assert.equal(http.calls[0].body.reply_to, 'support@getrevluma.com');
});

test('a Resend error falls back to SendGrid with the SendGrid sender', async () => {
  for (const failure of [
    { status: 403, data: { statusCode: 403, name: 'validation_error', message: 'The getrevluma.com domain is not verified.' } },
    { status: 500, data: { name: 'internal_server_error' } },
    Object.assign(new Error('timeout of 10000ms exceeded'), { code: 'ECONNABORTED' }),
  ]) {
    const http = fakeHttp(failure);
    const sendGrid = fakeSendGrid();
    const result = await sendMail({ ...message, idempotencyKey: 'k' }, {
      env: { ...RESEND, ...SENDGRID }, http, sendGridClient: sendGrid,
    });
    assert.deepEqual(result, { provider: 'sendgrid', messageId: 'sg-message-1', statusCode: 202 });
    assert.equal(sendGrid.calls.length, 1);
    assert.equal(sendGrid.calls[0].from, 'old-sender@example.test');
    assert.equal(sendGrid.calls[0].subject, message.subject);
    assert.equal(sendGrid.calls[0].html, message.html);
    assert.equal('idempotencyKey' in sendGrid.calls[0], false);
    assert.deepEqual(sendGrid.keys, ['SG.test']);
  }
});

test('without Resend settings SendGrid keeps working exactly as before', async () => {
  const http = fakeHttp({ status: 200, data: { id: 'never' } });
  const sendGrid = fakeSendGrid();
  for (const env of [SENDGRID, { ...SENDGRID, RESEND_API_KEY: 're_only_key' }, { ...SENDGRID, EMAIL_FROM: RESEND.EMAIL_FROM }]) {
    const result = await sendMail(message, { env, http, sendGridClient: sendGrid });
    assert.equal(result.provider, 'sendgrid');
  }
  assert.equal(http.calls.length, 0);
  assert.equal(sendGrid.calls.length, 3);
});

test('a Resend failure with no fallback is reported with its code and status', async () => {
  const http = fakeHttp({ status: 422, data: { name: 'invalid_parameter', message: 'Invalid `to` field: someone@x' } });
  await assert.rejects(sendMail(message, { env: RESEND, http }), (error) => {
    assert.equal(error.code, 'invalid_parameter');
    assert.equal(error.provider, 'resend');
    assert.equal(error.response.statusCode, 422);
    assert.doesNotMatch(error.message, /someone@x/, 'provider messages that echo addresses are dropped');
    return true;
  });
});

test('both providers failing surfaces the SendGrid error', async () => {
  const sgError = Object.assign(new Error('Forbidden'), { code: 403, response: { statusCode: 403 } });
  await assert.rejects(
    sendMail(message, { env: { ...RESEND, ...SENDGRID }, http: fakeHttp({ status: 500, data: {} }), sendGridClient: fakeSendGrid({ fail: sgError }) }),
    (error) => error === sgError,
  );
});

test('no provider configured is a clear error', async () => {
  await assert.rejects(sendMail(message, { env: {} }), (error) => error.code === 'email_not_configured');
  assert.equal(isEmailConfigured({}), false);
  assert.equal(isEmailConfigured({ RESEND_API_KEY: ' ', EMAIL_FROM: RESEND.EMAIL_FROM }), false);
  assert.equal(isEmailConfigured(RESEND), true);
  assert.equal(isEmailConfigured(SENDGRID), true);
});

test('primary provider and readiness gaps follow the active provider', () => {
  assert.equal(primaryProvider({ ...RESEND, ...SENDGRID }), 'resend');
  assert.equal(primaryProvider(SENDGRID), 'sendgrid');
  assert.equal(primaryProvider({}), null);

  assert.deepEqual(missingAutomationEmailConfig({}), ['RESEND_API_KEY', 'EMAIL_FROM']);
  assert.deepEqual(missingAutomationEmailConfig(RESEND), ['RESEND_WEBHOOK_SECRET']);
  assert.deepEqual(missingAutomationEmailConfig({ ...RESEND, RESEND_WEBHOOK_SECRET: 'whsec_x' }), []);
  assert.deepEqual(missingAutomationEmailConfig(SENDGRID), ['SENDGRID_WEBHOOK_VERIFICATION_KEY']);
  assert.deepEqual(missingAutomationEmailConfig({ ...SENDGRID, SENDGRID_WEBHOOK_VERIFICATION_KEY: 'k' }), []);
});

test('resendTags drops empty values and returns undefined when nothing is left', () => {
  assert.equal(resendTags(undefined), undefined);
  assert.equal(resendTags({ a: null, b: '' }), undefined);
  assert.deepEqual(resendTags({ 'kind.name': 'new sign-in' }), [{ name: 'kind_name', value: 'new_sign-in' }]);
});

test('the real email templates go out through Resend unchanged', async (t) => {
  const saved = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });
  Object.assign(process.env, RESEND, SENDGRID);

  const sent = [];
  const originalPost = axios.post;
  const originalSend = sgMail.send;
  axios.post = async (url, body) => { sent.push(body); return { status: 200, data: { id: `id-${sent.length}` } }; };
  sgMail.send = async () => { throw new Error('SendGrid must not be used while Resend works'); };
  t.after(() => { axios.post = originalPost; sgMail.send = originalSend; });

  const emailService = require('../emailService');
  const verification = await emailService.sendVerificationEmail('a@example.test', 'Ada', '482913');
  assert.equal(verification.success, true);
  await emailService.sendPasswordResetEmail('a@example.test', 'Ada', '771204');
  assert.equal(await emailService.sendPasswordChangedEmail('a@example.test', 'Ada'), true);
  await emailService.sendWelcomeEmail('a@example.test', { full_name: 'Ada', waitlist_position: 4 });
  await emailService.sendWaitlistResumeCode('a@example.test', { full_name: 'Ada', code: '123456' });
  await emailService.sendWaitlistNotification('a@example.test', 'Update', '<p>Hi</p>');
  assert.equal(await emailService.sendNewSignInAlert('a@example.test', {
    name: 'Ada Obi', device: 'Chrome on Windows', location: 'Lagos, NG', ip: '203.0.113.9', method: 'password',
    time: new Date('2026-11-30T10:00:00Z'), secureUrl: 'https://getrevluma.com/auth/secure?t=x', sessionsUrl: 'https://getrevluma.com/dashboard',
  }), true);
  assert.equal(await emailService.sendAccountSecuredEmail('a@example.test', { name: 'Ada', count: 2, resetUrl: 'https://getrevluma.com/auth/reset' }), true);
  assert.equal(await emailService.sendSecurityChangeEmail('a@example.test', { name: 'Ada', change: 'two_factor_enabled', device: 'Chrome', ip: '203.0.113.9' }), true);

  assert.equal(sent.length, 9);
  for (const body of sent) {
    assert.equal(body.from, 'Revluma <hello@getrevluma.com>');
    assert.deepEqual(body.to, ['a@example.test']);
    assert.ok(body.subject && body.html, 'every email keeps its subject and HTML body');
  }
  assert.deepEqual(sent.map((body) => body.subject), [
    'Verify Your Email Address',
    'Reset Your Revluma Password',
    'Your Revluma Password Was Changed',
    'Your Revluma early access: we are setting up your store',
    '123456 is your code to continue your Revluma application',
    'Update',
    'New sign-in from Chrome on Windows in Lagos, NG',
    'Your Revluma account has been secured',
    '2-step verification is on',
  ]);
  assert.match(sent[0].html, /482913/);
  assert.match(sent[1].html, /771204/);
  assert.match(sent[6].text, /This wasn't me, secure my account: https:\/\/getrevluma\.com\/auth\/secure\?t=x/);
});

test('emailService reports "not configured" when no provider is set', async (t) => {
  const saved = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });
  for (const key of ['RESEND_API_KEY', 'EMAIL_FROM', 'SENDGRID_API_KEY', 'SENDGRID_FROM_EMAIL']) delete process.env[key];
  const emailService = require('../emailService');
  const result = await emailService.sendVerificationEmail('a@example.test', 'Ada', '482913');
  assert.deepEqual(result, { success: false, message: 'Verification email service is not configured.' });
  assert.equal(await emailService.sendNewSignInAlert('a@example.test', { name: 'Ada', device: 'Chrome' }), false);
});
