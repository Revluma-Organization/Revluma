'use strict';

const crypto = require('crypto');
const dns = require('dns').promises;
const logger = require('../utils/logger');
const { sendMail, isEmailConfigured } = require('../utils/mailer');
const { normalizeStoreDomain, assertPublicHost } = require('./publicStorefrontScanService');

const SETTINGS_GROUP = 'watchdog_channels';
const DELIVERY_TIMEOUT_MS = 5000;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
const E164_RE = /^\+[1-9]\d{6,14}$/;
const DEFAULT_DASHBOARD_URL = (process.env.DASHBOARD_URL || process.env.FRONTEND_URL || 'https://app.getrevluma.com').replace(/\/+$/, '');

function getCryptoHelpers(env = process.env) {
  const key = String(env.SHOPIFY_TOKEN_ENCRYPTION_KEY || '');
  if (/^[0-9a-fA-F]{64}$/.test(key)) {
    const enc = require('../utils/encryption');
    return {
      encrypt: enc.encrypt,
      decrypt: enc.decrypt,
    };
  }
  if (env.NODE_ENV === 'production') {
    throw Object.assign(new Error('Encryption key required in production.'), { code: 'ENCRYPTION_KEY_MISSING' });
  }
  // Test-only reversible encoding when SHOPIFY_TOKEN_ENCRYPTION_KEY is intentionally unset in local unit tests.
  return {
    encrypt: (val) => `testplain:${Buffer.from(String(val), 'utf8').toString('base64')}`,
    decrypt: (val) => {
      if (String(val || '').startsWith('testplain:')) {
        return Buffer.from(String(val).slice('testplain:'.length), 'base64').toString('utf8');
      }
      const enc = require('../utils/encryption');
      return enc.decrypt(val);
    },
  };
}

function safeEncrypt(value, env = process.env) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return null;
  return getCryptoHelpers(env).encrypt(trimmed);
}

function safeDecrypt(value, env = process.env) {
  if (!value) return null;
  try {
    return getCryptoHelpers(env).decrypt(value);
  } catch {
    return null;
  }
}

function maskUrlPreview(rawUrl) {
  try {
    const u = new URL(String(rawUrl));
    const path = u.pathname.length > 18 ? `${u.pathname.slice(0, 12)}•••${u.pathname.slice(-4)}` : u.pathname;
    return `${u.protocol}//${u.hostname}${path}`;
  } catch {
    return null;
  }
}

function maskPhone(phone) {
  const raw = String(phone || '').trim();
  if (raw.length <= 5) return raw ? '••••' : null;
  return `${raw.slice(0, 3)}••••${raw.slice(-3)}`;
}

async function assertSafeOutboundUrl(rawUrl, { lookup = dns.lookup, allowSlackHostOnly = false } = {}) {
  const str = String(rawUrl || '').trim();
  if (!str || str.length > 1000) {
    throw Object.assign(new Error('Webhook URL is required and must be under 1000 characters.'), { code: 'INVALID_WEBHOOK_URL', statusCode: 400 });
  }
  let parsed;
  try {
    parsed = new URL(str);
  } catch {
    throw Object.assign(new Error('Webhook URL could not be parsed.'), { code: 'INVALID_WEBHOOK_URL', statusCode: 400 });
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw Object.assign(new Error('Webhook URL must use HTTPS without embedded credentials.'), { code: 'INVALID_WEBHOOK_URL', statusCode: 400 });
  }
  const hostname = normalizeStoreDomain(parsed.hostname);
  if (allowSlackHostOnly && hostname !== 'hooks.slack.com' && !hostname.endsWith('.slack.com')) {
    throw Object.assign(new Error('Slack webhook URL must belong to hooks.slack.com.'), { code: 'INVALID_SLACK_WEBHOOK_URL', statusCode: 400 });
  }
  await assertPublicHost(hostname, lookup);
  return parsed.toString();
}

function defaultChannelConfig() {
  return {
    severity_threshold: 'all',
    cooldown_minutes: 120,
    slack: { enabled: false, webhook_url_enc: null, webhook_preview: null, channel_label: null },
    email: { enabled: false, recipients: [] },
    webhook: { enabled: false, url: null, secret_enc: null, has_secret: false },
    whatsapp: {
      enabled: false,
      provider: 'meta',
      to_number: null,
      phone_number_id: null,
      access_token_enc: null,
      account_sid: null,
      auth_token_enc: null,
      from_number: null,
    },
  };
}

function mergeStoredConfig(raw) {
  const def = defaultChannelConfig();
  if (!raw || typeof raw !== 'object') return def;
  return {
    severity_threshold: raw.severity_threshold === 'critical' ? 'critical' : 'all',
    cooldown_minutes: Number.isInteger(raw.cooldown_minutes) && raw.cooldown_minutes >= 5 && raw.cooldown_minutes <= 1440
      ? raw.cooldown_minutes : 120,
    slack: { ...def.slack, ...(raw.slack || {}) },
    email: { ...def.email, ...(raw.email || {}), recipients: Array.isArray(raw.email?.recipients) ? raw.email.recipients : [] },
    webhook: { ...def.webhook, ...(raw.webhook || {}) },
    whatsapp: { ...def.whatsapp, ...(raw.whatsapp || {}) },
  };
}

function maskChannelsForResponse(storedRaw, env = process.env) {
  const cfg = mergeStoredConfig(storedRaw);
  const platformMetaReady = Boolean(String(env.WHATSAPP_PHONE_NUMBER_ID || '').trim() && String(env.WHATSAPP_ACCESS_TOKEN || '').trim());
  const platformTwilioReady = Boolean(String(env.TWILIO_ACCOUNT_SID || '').trim() && String(env.TWILIO_AUTH_TOKEN || '').trim() && String(env.TWILIO_WHATSAPP_FROM || '').trim());

  const whatsappMetaConfigured = Boolean(cfg.whatsapp.to_number && ((cfg.whatsapp.phone_number_id && cfg.whatsapp.access_token_enc) || platformMetaReady));
  const whatsappTwilioConfigured = Boolean(cfg.whatsapp.to_number && ((cfg.whatsapp.account_sid && cfg.whatsapp.auth_token_enc && cfg.whatsapp.from_number) || platformTwilioReady));

  return {
    severity_threshold: cfg.severity_threshold,
    cooldown_minutes: cfg.cooldown_minutes,
    slack: {
      enabled: Boolean(cfg.slack.enabled),
      configured: Boolean(cfg.slack.webhook_url_enc),
      webhook_preview: cfg.slack.webhook_preview || null,
      channel_label: cfg.slack.channel_label || null,
    },
    email: {
      enabled: Boolean(cfg.email.enabled),
      configured: Boolean(isEmailConfigured(env)),
      recipients: cfg.email.recipients,
      provider_configured: Boolean(isEmailConfigured(env)),
    },
    webhook: {
      enabled: Boolean(cfg.webhook.enabled),
      configured: Boolean(cfg.webhook.url),
      url_preview: cfg.webhook.url ? maskUrlPreview(cfg.webhook.url) : null,
      url: cfg.webhook.url || null,
      has_secret: Boolean(cfg.webhook.secret_enc),
    },
    whatsapp: {
      enabled: Boolean(cfg.whatsapp.enabled),
      configured: cfg.whatsapp.provider === 'twilio' ? whatsappTwilioConfigured : whatsappMetaConfigured,
      provider: cfg.whatsapp.provider === 'twilio' ? 'twilio' : 'meta',
      to_masked: maskPhone(cfg.whatsapp.to_number),
      to_number: cfg.whatsapp.to_number || null,
      from_masked: maskPhone(cfg.whatsapp.from_number),
      has_custom_credentials: Boolean(cfg.whatsapp.access_token_enc || cfg.whatsapp.auth_token_enc),
      uses_platform_credentials: cfg.whatsapp.provider === 'twilio' ? platformTwilioReady : platformMetaReady,
    },
  };
}

/**
 * Validates and persists channel updates from Watchdog UI / Settings API.
 * Preserves existing encrypted secrets when the merchant submits blank fields.
 */
async function sanitizeAndBuildChannelUpdate(existingRaw, input, { env = process.env, lookup = dns.lookup } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw Object.assign(new Error('Invalid watchdog channel configuration payload.'), { code: 'INVALID_PAYLOAD', statusCode: 400 });
  }
  const current = mergeStoredConfig(existingRaw);
  const next = mergeStoredConfig(existingRaw);

  if (input.severity_threshold !== undefined) {
    next.severity_threshold = input.severity_threshold === 'critical' ? 'critical' : 'all';
  }
  if (input.cooldown_minutes !== undefined) {
    const mins = Number(input.cooldown_minutes);
    if (!Number.isInteger(mins) || mins < 5 || mins > 1440) {
      throw Object.assign(new Error('cooldown_minutes must be an integer between 5 and 1440.'), { code: 'INVALID_COOLDOWN', statusCode: 400 });
    }
    next.cooldown_minutes = mins;
  }

  // Slack
  if (input.slack && typeof input.slack === 'object') {
    const enabled = typeof input.slack.enabled === 'boolean' ? input.slack.enabled : current.slack.enabled;
    const rawWebhook = typeof input.slack.webhook_url === 'string' ? input.slack.webhook_url.trim() : '';
    let webhookEnc = current.slack.webhook_url_enc;
    let webhookPreview = current.slack.webhook_preview;
    if (input.slack.clear_webhook === true) {
      webhookEnc = null;
      webhookPreview = null;
    } else if (rawWebhook) {
      const safe = await assertSafeOutboundUrl(rawWebhook, { lookup, allowSlackHostOnly: true });
      webhookEnc = safeEncrypt(safe, env);
      webhookPreview = maskUrlPreview(safe);
    }
    if (enabled && !webhookEnc) {
      throw Object.assign(new Error('Provide a valid HTTPS Slack webhook URL before enabling Slack alerts.'), { code: 'SLACK_WEBHOOK_REQUIRED', statusCode: 400 });
    }
    const channelLabel = input.slack.channel_label !== undefined
      ? (String(input.slack.channel_label || '').trim().slice(0, 64) || null)
      : current.slack.channel_label;
    next.slack = { enabled, webhook_url_enc: webhookEnc, webhook_preview: webhookPreview, channel_label: channelLabel };
  }

  // Email
  if (input.email && typeof input.email === 'object') {
    const enabled = typeof input.email.enabled === 'boolean' ? input.email.enabled : current.email.enabled;
    let recipients = current.email.recipients;
    if (Array.isArray(input.email.recipients)) {
      recipients = [...new Set(
        input.email.recipients.map((r) => String(r || '').trim().toLowerCase()).filter(Boolean),
      )].slice(0, 10);
      for (const email of recipients) {
        if (!EMAIL_RE.test(email)) {
          throw Object.assign(new Error(`Invalid alert email recipient: ${email}`), { code: 'INVALID_EMAIL_RECIPIENT', statusCode: 400 });
        }
      }
    }
    next.email = { enabled, recipients };
  }

  // Custom HTTPS Webhook
  if (input.webhook && typeof input.webhook === 'object') {
    const enabled = typeof input.webhook.enabled === 'boolean' ? input.webhook.enabled : current.webhook.enabled;
    let url = current.webhook.url;
    if (input.webhook.clear_url === true) {
      url = null;
    } else if (typeof input.webhook.url === 'string' && input.webhook.url.trim()) {
      url = await assertSafeOutboundUrl(input.webhook.url.trim(), { lookup, allowSlackHostOnly: false });
    }
    let secretEnc = current.webhook.secret_enc;
    if (input.webhook.clear_secret === true) {
      secretEnc = null;
    } else if (typeof input.webhook.secret === 'string' && input.webhook.secret.trim()) {
      secretEnc = safeEncrypt(input.webhook.secret.trim().slice(0, 256), env);
    }
    if (enabled && !url) {
      throw Object.assign(new Error('Provide a valid HTTPS URL before enabling webhook alerts.'), { code: 'WEBHOOK_URL_REQUIRED', statusCode: 400 });
    }
    next.webhook = { enabled, url, secret_enc: secretEnc, has_secret: Boolean(secretEnc) };
  }

  // WhatsApp (Meta Cloud API or Twilio)
  if (input.whatsapp && typeof input.whatsapp === 'object') {
    const enabled = typeof input.whatsapp.enabled === 'boolean' ? input.whatsapp.enabled : current.whatsapp.enabled;
    const provider = input.whatsapp.provider === 'twilio' ? 'twilio' : (input.whatsapp.provider === 'meta' ? 'meta' : current.whatsapp.provider);
    let toNumber = current.whatsapp.to_number;
    if (input.whatsapp.to_number !== undefined) {
      const cleaned = String(input.whatsapp.to_number || '').replace(/[\s()-]/g, '').replace(/^whatsapp:/i, '');
      if (cleaned && !E164_RE.test(cleaned)) {
        throw Object.assign(new Error('WhatsApp number must be in E.164 format (e.g. +14155551234).'), { code: 'INVALID_WHATSAPP_NUMBER', statusCode: 400 });
      }
      toNumber = cleaned || null;
    }
    let phoneNumberId = current.whatsapp.phone_number_id;
    if (input.whatsapp.phone_number_id !== undefined) {
      phoneNumberId = String(input.whatsapp.phone_number_id || '').trim().slice(0, 64) || null;
    }
    let accessTokenEnc = current.whatsapp.access_token_enc;
    if (input.whatsapp.clear_credentials === true) {
      accessTokenEnc = null;
    } else if (typeof input.whatsapp.access_token === 'string' && input.whatsapp.access_token.trim()) {
      accessTokenEnc = safeEncrypt(input.whatsapp.access_token.trim().slice(0, 512), env);
    }

    let accountSid = current.whatsapp.account_sid;
    if (input.whatsapp.account_sid !== undefined) {
      accountSid = String(input.whatsapp.account_sid || '').trim().slice(0, 64) || null;
    }
    let authTokenEnc = current.whatsapp.auth_token_enc;
    if (input.whatsapp.clear_credentials === true) {
      authTokenEnc = null;
    } else if (typeof input.whatsapp.auth_token === 'string' && input.whatsapp.auth_token.trim()) {
      authTokenEnc = safeEncrypt(input.whatsapp.auth_token.trim().slice(0, 256), env);
    }
    let fromNumber = current.whatsapp.from_number;
    if (input.whatsapp.from_number !== undefined) {
      const cleanedFrom = String(input.whatsapp.from_number || '').replace(/[\s()-]/g, '').replace(/^whatsapp:/i, '');
      if (cleanedFrom && !E164_RE.test(cleanedFrom)) {
        throw Object.assign(new Error('WhatsApp sender number must be in E.164 format (e.g. +14155551234).'), { code: 'INVALID_WHATSAPP_FROM_NUMBER', statusCode: 400 });
      }
      fromNumber = cleanedFrom || null;
    }
    if (enabled && !toNumber) {
      throw Object.assign(new Error('Enter a WhatsApp recipient number in E.164 format before enabling WhatsApp alerts.'), { code: 'WHATSAPP_NUMBER_REQUIRED', statusCode: 400 });
    }
    next.whatsapp = {
      enabled,
      provider,
      to_number: toNumber,
      phone_number_id: phoneNumberId,
      access_token_enc: accessTokenEnc,
      account_sid: accountSid,
      auth_token_enc: authTokenEnc,
      from_number: fromNumber,
    };
  }

  return next;
}

async function fetchWithTimeout(fetchImpl, url, options = {}, timeoutMs = DELIVERY_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function formatIncidentLines(incident, store, dashboardUrl) {
  const shop = store?.shop_domain || 'Your store';
  const sev = String(incident.severity || 'high').toUpperCase();
  const url = `${dashboardUrl}${incident.action_url || '/dashboard/watchdog'}`;
  return {
    shop,
    sev,
    url,
    shortText: `[Revluma Watchdog · ${sev}] ${shop}\n${incident.title}\n${incident.summary}\nInspect & Fix: ${url}`,
  };
}

async function sendSlackAlert({ webhookUrl, incident, store, dashboardUrl = DEFAULT_DASHBOARD_URL, fetchImpl = fetch }) {
  const { shop, sev, url } = formatIncidentLines(incident, store, dashboardUrl);
  const emoji = sev === 'CRITICAL' ? ':rotating_light:' : ':warning:';
  const payload = {
    text: `${emoji} [${sev}] ${shop}: ${incident.title}`,
    blocks: [
      {
        type: 'header',
        text: { type: 'plain_text', text: `${sev === 'CRITICAL' ? 'CRITICAL' : 'HIGH'} Watchdog Alert · ${shop}`, emoji: false },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*${incident.title}*\n${incident.summary}`,
        },
      },
      {
        type: 'context',
        elements: [
          { type: 'mrkdwn', text: `*Detector:* ${incident.type}  |  *Detected:* ${incident.detected_at}` },
        ],
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            text: { type: 'plain_text', text: 'Inspect & Fix in Revluma' },
            url,
            style: sev === 'CRITICAL' ? 'danger' : 'primary',
          },
        ],
      },
    ],
  };

  const res = await fetchWithTimeout(fetchImpl, webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw Object.assign(new Error(`Slack returned HTTP ${res.status}`), { code: 'SLACK_HTTP_ERROR', status: res.status });
  }
  return { status: 'delivered', http_status: res.status };
}

async function sendEmailAlert({ recipients, incident, store, dashboardUrl = DEFAULT_DASHBOARD_URL, sendMailImpl = sendMail }) {
  if (!Array.isArray(recipients) || recipients.length === 0) {
    return { status: 'skipped', reason: 'no_recipients' };
  }
  const { shop, sev, url } = formatIncidentLines(incident, store, dashboardUrl);
  const badgeColor = sev === 'CRITICAL' ? '#dc2626' : '#d97706';
  const subject = `[Revluma ${sev}] ${shop}: ${incident.title}`.slice(0, 140);
  const html = `
    <!DOCTYPE html>
    <html>
      <body style="margin:0;padding:24px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#0f172a;">
        <div style="max-width:580px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;padding:28px;">
          <div style="display:inline-block;padding:4px 10px;border-radius:999px;background:${badgeColor};color:#ffffff;font-size:11px;font-weight:700;letter-spacing:.06em;">${escapeHtml(sev)} WATCHDOG ALERT</div>
          <p style="margin:12px 0 4px;font-size:12px;color:#64748b;">${escapeHtml(shop)} · ${escapeHtml(incident.type)}</p>
          <h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;color:#0f172a;">${escapeHtml(incident.title)}</h1>
          <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#334155;">${escapeHtml(incident.summary)}</p>
          <p style="margin:0 0 24px;">
            <a href="${escapeHtml(url)}" style="display:inline-block;padding:11px 20px;border-radius:10px;background:#0f172a;color:#ffffff;font-size:13px;font-weight:700;text-decoration:none;">Open Watchdog &amp; Fix Now</a>
          </p>
          <hr style="border:0;border-top:1px solid #e2e8f0;margin:20px 0 12px;">
          <p style="margin:0;font-size:12px;color:#64748b;">Revluma Checkout &amp; Ad-Burn Watchdog · Real-time store insurance</p>
        </div>
      </body>
    </html>
  `;
  const result = await sendMailImpl({
    to: recipients,
    subject,
    text: `${sev} Watchdog Alert (${shop})\n\n${incident.title}\n${incident.summary}\n\nOpen Watchdog: ${url}`,
    html,
  }, { kind: 'watchdog_alert' });

  return { status: 'delivered', provider: result?.provider || 'email', message_id: result?.messageId || null };
}

async function sendCustomWebhookAlert({ url, secret = null, incident, store, dashboardUrl = DEFAULT_DASHBOARD_URL, fetchImpl = fetch }) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const deliveryId = crypto.randomUUID();
  const body = JSON.stringify({
    event: 'watchdog.incident',
    delivery_id: deliveryId,
    sent_at: new Date().toISOString(),
    store: { id: store?.id || null, domain: store?.shop_domain || null },
    incident,
    dashboard_url: `${dashboardUrl}${incident.action_url || '/dashboard/watchdog'}`,
  });

  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': 'RevlumaWatchdog/2.0',
    'X-Revluma-Event': 'watchdog.incident',
    'X-Revluma-Delivery': deliveryId,
    'X-Revluma-Timestamp': timestamp,
  };
  if (secret) {
    const sig = crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
    headers['X-Revluma-Signature'] = `sha256=${sig}`;
  }

  const res = await fetchWithTimeout(fetchImpl, url, { method: 'POST', headers, body });
  if (!res.ok) {
    throw Object.assign(new Error(`Webhook returned HTTP ${res.status}`), { code: 'WEBHOOK_HTTP_ERROR', status: res.status });
  }
  return { status: 'delivered', http_status: res.status, delivery_id: deliveryId };
}

async function sendWhatsappAlert({
  whatsappConfig,
  incident,
  store,
  dashboardUrl = DEFAULT_DASHBOARD_URL,
  env = process.env,
  fetchImpl = fetch,
}) {
  const cfg = whatsappConfig || {};
  const to = String(cfg.to_number || '').trim();
  if (!to) return { status: 'skipped', reason: 'missing_recipient' };

  const { shortText } = formatIncidentLines(incident, store, dashboardUrl);
  const provider = cfg.provider === 'twilio' ? 'twilio' : 'meta';

  if (provider === 'twilio') {
    const sid = cfg.account_sid || String(env.TWILIO_ACCOUNT_SID || '').trim();
    const token = safeDecrypt(cfg.auth_token_enc, env) || String(env.TWILIO_AUTH_TOKEN || '').trim();
    const from = cfg.from_number || String(env.TWILIO_WHATSAPP_FROM || '').trim().replace(/^whatsapp:/i, '');
    if (!sid || !token || !from) {
      return { status: 'skipped', reason: 'twilio_credentials_missing' };
    }
    const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`;
    const form = new URLSearchParams({
      From: `whatsapp:${from}`,
      To: `whatsapp:${to}`,
      Body: shortText.slice(0, 1500),
    });
    const authHeader = Buffer.from(`${sid}:${token}`).toString('base64');
    const res = await fetchWithTimeout(fetchImpl, endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${authHeader}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });
    if (!res.ok) {
      throw Object.assign(new Error(`Twilio WhatsApp returned HTTP ${res.status}`), { code: 'TWILIO_WHATSAPP_ERROR', status: res.status });
    }
    return { status: 'delivered', provider: 'twilio', http_status: res.status };
  }

  const phoneNumberId = cfg.phone_number_id || String(env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  const accessToken = safeDecrypt(cfg.access_token_enc, env) || String(env.WHATSAPP_ACCESS_TOKEN || '').trim();
  if (!phoneNumberId || !accessToken) {
    return { status: 'skipped', reason: 'meta_whatsapp_credentials_missing' };
  }
  const graphEndpoint = `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`;
  const res = await fetchWithTimeout(fetchImpl, graphEndpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: to.replace(/^\+/, ''),
      type: 'text',
      text: { preview_url: false, body: shortText.slice(0, 4096) },
    }),
  });
  if (!res.ok) {
    throw Object.assign(new Error(`Meta WhatsApp returned HTTP ${res.status}`), { code: 'META_WHATSAPP_ERROR', status: res.status });
  }
  return { status: 'delivered', provider: 'meta', http_status: res.status };
}

async function resolveFallbackEmailRecipients(db, organizationId) {
  if (!db?.organization_members?.findMany || !db?.users?.findMany) return [];
  try {
    const members = await db.organization_members.findMany({
      where: { organization_id: organizationId, status: 'active' },
      select: { user_id: true, role: true },
      take: 10,
    });
    const ownersOrAdmins = members.filter((m) => ['owner', 'admin'].includes(String(m.role || '').toLowerCase()));
    const targetIds = (ownersOrAdmins.length ? ownersOrAdmins : members).map((m) => m.user_id).filter(Boolean);
    if (!targetIds.length) return [];
    const users = await db.users.findMany({
      where: { id: { in: targetIds } },
      select: { email: true },
    });
    return [...new Set(users.map((u) => String(u.email || '').trim().toLowerCase()).filter((e) => EMAIL_RE.test(e)))];
  } catch {
    return [];
  }
}

/**
 * Dispatches one Watchdog incident across In-App Notifications, alert_queue,
 * and every enabled external channel (Slack, Email, Webhook, WhatsApp).
 * Returns a per-channel delivery receipt map.
 */
async function dispatchWatchdogIncident({
  db,
  organizationId,
  store,
  incident,
  channelConfig = null,
  selectedChannels = null,
  onlyExternal = false,
  env = process.env,
  fetchImpl = fetch,
  sendMailImpl = sendMail,
  lookup = dns.lookup,
} = {}) {
  const cfg = mergeStoredConfig(channelConfig);
  const receipts = {};

  const sevRank = { low: 1, medium: 2, high: 3, critical: 4 };
  if (!selectedChannels && cfg.severity_threshold === 'critical' && (sevRank[incident.severity] || 0) < 4) {
    return { skipped: 'below_severity_threshold', receipts: {} };
  }

  // 1. In-App Notifications + alert_queue idempotent record
  if (!onlyExternal && organizationId && db) {
    try {
      const hourBucket = Math.floor(Date.now() / (Math.max(5, cfg.cooldown_minutes) * 60 * 1000));
      const dedupeKey = `wd:${incident.dedupe_key}:${hourBucket}`.slice(0, 180);
      let shouldNotify = true;
      if (db.alert_queue?.create) {
        try {
          await db.alert_queue.create({
            data: {
              organization_id: organizationId,
              alert_type: incident.type,
              severity: incident.severity || 'high',
              message: `[Watchdog] ${incident.title}`,
              action_url: incident.action_url || '/dashboard/watchdog',
              payload: {
                requires_ai: false,
                incident_id: incident.id,
                store_id: store?.id || null,
                evidence: incident.evidence || {},
              },
              status: 'delivered',
              delivered_at: new Date(),
              dedupe_key: dedupeKey,
            },
          });
        } catch (err) {
          if (err?.code === 'P2002') shouldNotify = false;
        }
      }

      if (shouldNotify && db.organization_members?.findMany && db.notifications?.createMany) {
        const members = await db.organization_members.findMany({
          where: { organization_id: organizationId, status: 'active' },
          select: { user_id: true },
        });
        if (members.length) {
          await db.notifications.createMany({
            data: members.map((m) => ({
              user_id: m.user_id,
              type: incident.type,
              message: `[Watchdog] ${incident.title}`,
              action_url: incident.action_url || '/dashboard/watchdog',
            })),
          });
          receipts.in_app = { status: 'delivered', count: members.length };
        }
      } else if (!shouldNotify) {
        receipts.in_app = { status: 'deduplicated' };
      }
    } catch (error) {
      logger.warn('watchdog_in_app_notification_failed', {
        store_id: store?.id,
        error_type: error?.code || error?.name || 'notification_error',
      });
      receipts.in_app = { status: 'failed', error: String(error?.code || 'notification_error') };
    }
  }

  const wants = (name) => (Array.isArray(selectedChannels) ? selectedChannels.includes(name) : Boolean(cfg[name]?.enabled));
  const tasks = [];

  if (wants('slack') && cfg.slack.webhook_url_enc) {
    tasks.push((async () => {
      const webhookUrl = safeDecrypt(cfg.slack.webhook_url_enc, env);
      if (!webhookUrl) {
        receipts.slack = { status: 'failed', error: 'webhook_decrypt_failed' };
        return;
      }
      try {
        await assertSafeOutboundUrl(webhookUrl, { lookup, allowSlackHostOnly: true });
        receipts.slack = await sendSlackAlert({ webhookUrl, incident, store, fetchImpl });
      } catch (err) {
        receipts.slack = { status: 'failed', error: String(err?.code || err?.message || 'slack_failed').slice(0, 120) };
      }
    })());
  }

  if (wants('email')) {
    tasks.push((async () => {
      try {
        if (!isEmailConfigured(env) && sendMailImpl === sendMail) {
          receipts.email = { status: 'skipped', reason: 'email_provider_not_configured' };
          return;
        }
        const recipients = cfg.email.recipients.length
          ? cfg.email.recipients
          : await resolveFallbackEmailRecipients(db, organizationId);
        receipts.email = await sendEmailAlert({ recipients, incident, store, sendMailImpl });
      } catch (err) {
        receipts.email = { status: 'failed', error: String(err?.code || err?.message || 'email_failed').slice(0, 120) };
      }
    })());
  }

  if (wants('webhook') && cfg.webhook.url) {
    tasks.push((async () => {
      try {
        const safeUrl = await assertSafeOutboundUrl(cfg.webhook.url, { lookup, allowSlackHostOnly: false });
        const secret = safeDecrypt(cfg.webhook.secret_enc, env);
        receipts.webhook = await sendCustomWebhookAlert({ url: safeUrl, secret, incident, store, fetchImpl });
      } catch (err) {
        receipts.webhook = { status: 'failed', error: String(err?.code || err?.message || 'webhook_failed').slice(0, 120) };
      }
    })());
  }

  if (wants('whatsapp') && cfg.whatsapp.to_number) {
    tasks.push((async () => {
      try {
        receipts.whatsapp = await sendWhatsappAlert({ whatsappConfig: cfg.whatsapp, incident, store, env, fetchImpl });
      } catch (err) {
        receipts.whatsapp = { status: 'failed', error: String(err?.code || err?.message || 'whatsapp_failed').slice(0, 120) };
      }
    })());
  }

  await Promise.allSettled(tasks);
  return { skipped: null, receipts };
}

module.exports = {
  SETTINGS_GROUP,
  defaultChannelConfig,
  mergeStoredConfig,
  maskChannelsForResponse,
  sanitizeAndBuildChannelUpdate,
  assertSafeOutboundUrl,
  sendSlackAlert,
  sendEmailAlert,
  sendCustomWebhookAlert,
  sendWhatsappAlert,
  dispatchWatchdogIncident,
};
