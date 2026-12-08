'use strict';

// One place that delivers every email Revluma sends.
//
// Resend is the primary provider once RESEND_API_KEY and EMAIL_FROM are set.
// SendGrid stays as a fallback (and as the only provider until Resend is
// configured), so switching providers never leaves sign-up codes, password
// resets or security alerts without a way out.
//
// Callers pass a SendGrid-style message ({ to, subject, text, html, replyTo,
// customArgs, trackingSettings }). The sender address is chosen here per
// provider, because each provider only accepts the sender it has verified.

const axios = require('axios');
const sgMail = require('@sendgrid/mail');
const logger = require('./logger');

const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const RESEND_TIMEOUT_MS = 10000;

function clean(value) {
  return String(value ?? '').trim();
}

function resendSettings(env = process.env) {
  return {
    apiKey: clean(env.RESEND_API_KEY),
    from: clean(env.EMAIL_FROM),
    replyTo: clean(env.EMAIL_REPLY_TO),
  };
}

function sendGridSettings(env = process.env) {
  return {
    apiKey: clean(env.SENDGRID_API_KEY),
    from: clean(env.SENDGRID_FROM_EMAIL),
  };
}

function resendConfigured(env = process.env) {
  const settings = resendSettings(env);
  return Boolean(settings.apiKey && settings.from);
}

function sendGridConfigured(env = process.env) {
  const settings = sendGridSettings(env);
  return Boolean(settings.apiKey && settings.from);
}

function isEmailConfigured(env = process.env) {
  return resendConfigured(env) || sendGridConfigured(env);
}

/** The provider new mail goes to first: 'resend', 'sendgrid' or null. */
function primaryProvider(env = process.env) {
  if (resendConfigured(env)) return 'resend';
  if (sendGridConfigured(env)) return 'sendgrid';
  return null;
}

/**
 * Settings the beta automation readiness check still needs. Sending needs one
 * configured provider; delivery tracking needs the webhook secret of the
 * provider that is actually sending.
 */
function missingAutomationEmailConfig(env = process.env) {
  const missing = [];
  const provider = primaryProvider(env);
  if (!provider) {
    if (!resendSettings(env).apiKey) missing.push('RESEND_API_KEY');
    if (!resendSettings(env).from) missing.push('EMAIL_FROM');
    return missing;
  }
  if (provider === 'resend' && !clean(env.RESEND_WEBHOOK_SECRET)) {
    missing.push('RESEND_WEBHOOK_SECRET');
  }
  if (provider === 'sendgrid' && !clean(env.SENDGRID_WEBHOOK_VERIFICATION_KEY)) {
    missing.push('SENDGRID_WEBHOOK_VERIFICATION_KEY');
  }
  return missing;
}

// Resend tag names and values allow ASCII letters, digits, "_" and "-" only.
function resendTags(customArgs) {
  if (!customArgs || typeof customArgs !== 'object') return undefined;
  const tags = Object.entries(customArgs)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([name, value]) => ({
      name: String(name).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 256),
      value: String(value).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 256),
    }));
  return tags.length ? tags : undefined;
}

function providerError(code, statusCode, provider) {
  const error = new Error(code);
  error.code = code;
  error.provider = provider;
  error.response = { statusCode: statusCode || null };
  return error;
}

async function sendWithResend(msg, settings, http) {
  const body = {
    from: settings.from,
    to: Array.isArray(msg.to) ? msg.to : [msg.to],
    subject: msg.subject,
  };
  if (msg.html) body.html = msg.html;
  if (msg.text) body.text = msg.text;
  const replyTo = msg.replyTo || settings.replyTo;
  if (replyTo) body.reply_to = replyTo;
  const tags = resendTags(msg.customArgs);
  if (tags) body.tags = tags;
  // Attachments: base64 content, same shape for both providers.
  if (Array.isArray(msg.attachments) && msg.attachments.length) {
    body.attachments = msg.attachments.map((item) => ({
      filename: item.filename,
      content: item.content,
      ...(item.type ? { content_type: item.type } : {}),
    }));
  }

  const headers = {
    Authorization: `Bearer ${settings.apiKey}`,
    'Content-Type': 'application/json',
  };
  if (msg.idempotencyKey) headers['Idempotency-Key'] = String(msg.idempotencyKey).slice(0, 256);

  let response;
  try {
    response = await http.post(RESEND_ENDPOINT, body, {
      headers,
      timeout: RESEND_TIMEOUT_MS,
      validateStatus: () => true,
    });
  } catch (error) {
    throw providerError(error?.code || 'resend_network_error', null, 'resend');
  }
  if (response.status < 200 || response.status >= 300) {
    // Resend errors look like { statusCode, name, message }. Only the name is
    // kept: the message can echo addresses.
    throw providerError(response.data?.name || 'resend_error', response.status, 'resend');
  }
  return { provider: 'resend', messageId: response.data?.id || null, statusCode: response.status };
}

async function sendWithSendGrid(msg, settings, client) {
  client.setApiKey(settings.apiKey);
  const { idempotencyKey: _ignored, ...rest } = msg;
  const [response] = await client.send({ ...rest, from: settings.from });
  return {
    provider: 'sendgrid',
    messageId: response?.headers?.['x-message-id'] || null,
    statusCode: response?.statusCode || null,
  };
}

/**
 * Deliver one message. Resolves to { provider, messageId, statusCode } and
 * rejects with an error that has `code`, `provider` and `response.statusCode`.
 */
async function sendMail(msg, { kind = 'email', env = process.env, http = axios, sendGridClient = sgMail } = {}) {
  const resend = resendSettings(env);
  const sendGrid = sendGridSettings(env);
  const canResend = Boolean(resend.apiKey && resend.from);
  const canSendGrid = Boolean(sendGrid.apiKey && sendGrid.from);

  if (!canResend && !canSendGrid) {
    throw providerError('email_not_configured', null, null);
  }
  if (!canResend) return sendWithSendGrid(msg, sendGrid, sendGridClient);

  try {
    return await sendWithResend(msg, resend, http);
  } catch (error) {
    if (!canSendGrid) throw error;
    logger.warn('email_provider_fallback', {
      kind,
      from_provider: 'resend',
      to_provider: 'sendgrid',
      error_type: error.code || 'resend_error',
      provider_status: error.response?.statusCode || null,
    });
    return sendWithSendGrid(msg, sendGrid, sendGridClient);
  }
}

module.exports = {
  isEmailConfigured,
  missingAutomationEmailConfig,
  primaryProvider,
  resendTags,
  sendMail,
};
