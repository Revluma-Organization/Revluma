'use strict';

// Normalizes Shopify Web Pixel standard events sent by the Revluma pixel
// extension into bounded `events` rows. The browser is untrusted: every field
// is re-validated, truncated and reduced to what the funnel detectors need.
//
// Never stored: names, emails, phone numbers, street addresses, full user
// agents, raw checkout tokens, query strings. Only a coarse device class, the
// country code, a salted hash of the checkout token and commerce amounts.

const crypto = require('crypto');

const PIXEL_SOURCE = 'web_pixel';
const MAX_EVENTS_PER_BATCH = 50;

const EVENT_TYPE_BY_NAME = Object.freeze({
  page_viewed: 'PAGE_VIEW',
  product_viewed: 'PRODUCT_VIEW',
  collection_viewed: 'COLLECTION_VIEW',
  search_submitted: 'SEARCH_SUBMITTED',
  product_added_to_cart: 'ADD_TO_CART',
  product_removed_from_cart: 'REMOVE_FROM_CART',
  cart_viewed: 'CART_VIEW',
  checkout_started: 'CHECKOUT_STARTED',
  checkout_contact_info_submitted: 'CHECKOUT_STEP',
  checkout_address_info_submitted: 'CHECKOUT_STEP',
  checkout_shipping_info_submitted: 'CHECKOUT_STEP',
  payment_info_submitted: 'PAYMENT_INFO_SUBMITTED',
  checkout_completed: 'PURCHASE_COMPLETED',
  alert_displayed: 'CHECKOUT_ALERT',
  ui_extension_errored: 'CHECKOUT_EXTENSION_ERROR',
});

const CHECKOUT_STEP_BY_NAME = Object.freeze({
  checkout_contact_info_submitted: 'contact',
  checkout_address_info_submitted: 'address',
  checkout_shipping_info_submitted: 'shipping',
});

const PIXEL_EVENT_TYPES = Object.freeze([...new Set(Object.values(EVENT_TYPE_BY_NAME))]);

const text = (value, max) => {
  if (value === null || value === undefined) return null;
  const out = String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return out ? out.slice(0, max) : null;
};
const money = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number < 1e9 ? Math.round(number * 100) / 100 : null;
};
const int = (value, max = 100000) => {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 && number <= max ? number : null;
};
const currency = (value) => (/^[A-Z]{3}$/.test(String(value || '')) ? String(value) : null);
const shopifyId = (value) => {
  const match = String(value || '').match(/(\d{1,20})\s*$/);
  return match ? match[1] : null;
};
const ID_PATTERN = /^[A-Za-z0-9._:-]{6,128}$/;

function deviceClass(userAgent) {
  const ua = String(userAgent || '');
  if (!ua) return null;
  if (/iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(ua)) return 'tablet';
  if (/Mobi|iPhone|iPod|Android.*Mobile|Windows Phone|BlackBerry|Opera Mini/i.test(ua)) return 'mobile';
  return 'desktop';
}

function pathOnly(url) {
  try {
    const parsed = new URL(String(url));
    return parsed.pathname.slice(0, 200) || '/';
  } catch {
    const raw = String(url || '');
    return raw.startsWith('/') ? raw.split(/[?#]/)[0].slice(0, 200) : null;
  }
}

function hostOnly(url) {
  try {
    return new URL(String(url)).hostname.toLowerCase().slice(0, 120) || null;
  } catch {
    return null;
  }
}

const SAFE_UTM_TOKEN_RE = /^[a-z0-9._-]{1,40}$/i;
const PAID_MEDIUM_RE = /^(cpc|ppc|paid|paid[_-]?social|paid[_-]?search|cpm|display|retargeting|prospecting|social[_-]?paid)$/i;
const PAID_SOURCE_RE = /^(meta|facebook|fb|ig|instagram|tiktok|google_ads|adwords|pinterest_ads|snapchat|taboola|outbrain)$/i;
const ORGANIC_MEDIUM_RE = /^(organic|email|sms|direct|referral|newsletter)$/i;
const NOT_FOUND_TITLE_RE = /\b(404|page not found|not found|cannot be found)\b/i;

function safeMarketingToken(raw, max = 40) {
  const cleaned = text(raw, max);
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase().replace(/\s+/g, '_');
  return SAFE_UTM_TOKEN_RE.test(lower) ? lower : null;
}

/**
 * Extracts strictly allowlisted, PII-free marketing attribution signals from an
 * incoming storefront URL and page title. Raw query strings, tokens, secrets,
 * emails, and ad click ID values are NEVER stored.
 */
function extractMarketingContext(url, title = null) {
  let parsed = null;
  try {
    const raw = String(url || '');
    parsed = raw.startsWith('/') ? new URL(raw, 'https://store.invalid') : new URL(raw);
  } catch {
    parsed = null;
  }

  const params = parsed ? parsed.searchParams : null;
  const utmSource = params ? safeMarketingToken(params.get('utm_source'), 40) : null;
  const utmMedium = params ? safeMarketingToken(params.get('utm_medium'), 40) : null;
  const rawCampaign = params ? text(params.get('utm_campaign'), 120) : null;
  const utmCampaign = rawCampaign
    ? redactAlertText(rawCampaign.toLowerCase()).replace(/[^a-z0-9._:-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || null
    : null;

  let adClickPlatform = null;
  if (params) {
    if (params.has('fbclid')) adClickPlatform = 'meta';
    else if (params.has('ttclid')) adClickPlatform = 'tiktok';
    else if (params.has('gclid') || params.has('gbraid') || params.has('wbraid')) adClickPlatform = 'google';
    else if (params.has('msclkid')) adClickPlatform = 'microsoft';
    else if (params.has('epik')) adClickPlatform = 'pinterest';
    else if (params.has('sccid')) adClickPlatform = 'snapchat';
  }

  const rawVariant = params ? String(params.get('variant') || '').trim() : '';
  const landingVariantId = /^\d{4,20}$/.test(rawVariant) ? rawVariant : null;

  const isPaidTraffic = Boolean(
    adClickPlatform ||
    (utmMedium && PAID_MEDIUM_RE.test(utmMedium)) ||
    (utmSource && PAID_SOURCE_RE.test(utmSource) && !(utmMedium && ORGANIC_MEDIUM_RE.test(utmMedium))),
  );

  const normalizedPath = parsed ? (parsed.pathname || '/').toLowerCase() : '';
  const cleanTitle = text(title, 140);
  const pageNotFound = Boolean(
    /^\/(404|not-found)\b/i.test(normalizedPath) ||
    (cleanTitle && NOT_FOUND_TITLE_RE.test(cleanTitle)),
  );

  return compact({
    utm_source: utmSource,
    utm_medium: utmMedium,
    utm_campaign: utmCampaign,
    ad_click_platform: adClickPlatform,
    landing_variant_id: landingVariantId,
    is_paid_traffic: isPaidTraffic ? true : null,
    page_not_found: pageNotFound ? true : null,
  });
}

function hashToken(storeId, token) {
  const raw = text(token, 200);
  if (!raw) return null;
  return crypto.createHash('sha256').update(`${storeId}:${raw}`).digest('hex').slice(0, 32);
}

function consentFlags(consent) {
  if (!consent || typeof consent !== 'object') return null;
  const flag = (value) => (typeof value === 'boolean' ? value : null);
  return {
    analytics: flag(consent.analytics),
    marketing: flag(consent.marketing),
    preferences: flag(consent.preferences),
    sale_of_data: flag(consent.saleOfData ?? consent.sale_of_data),
  };
}

// Server-side copy of the extension's redaction: the browser is untrusted.
function redactAlertText(value) {
  const raw = text(value, 400);
  if (!raw) return null;
  return raw.replace(/[^\s@]+@[^\s@]+/g, '[email]').replace(/\+?\d[\d\s().-]{5,}\d/g, '[number]').slice(0, 160);
}

const LABEL_PATTERN = /^[A-Za-z0-9 _.()&'+-]{1,60}$/;
const label = (value, max = 60) => {
  const out = text(value, max);
  // Labels only: no email-like text and no runs of digits (card or phone numbers).
  return out && LABEL_PATTERN.test(out) && !/\d{4,}/.test(out) ? out : null;
};

/** First payment of a completed checkout: provider and method type, nothing about the card or payer. */
function paymentFields(payments) {
  const first = Array.isArray(payments) ? payments.find((p) => p && typeof p === 'object') : null;
  if (!first) return {};
  return {
    payment_gateway: label(first.gateway),
    payment_method_type: label(first.methodType, 30),
    payment_method_name: label(first.methodName),
  };
}

/**
 * A discount code typed at checkout is kept only when it is one of the
 * store's own codes (from the synced discount nodes). Anything else, such as
 * a gift card number or free text, is recorded only as "not a store code".
 */
function discountCodeFields(code, discountCodes) {
  const typed = text(code, 64);
  if (!typed) return {};
  if (!(discountCodes instanceof Map)) return {};
  const canonical = discountCodes.get(typed.toUpperCase());
  return canonical ? { discount_code: canonical, discount_code_known: true } : { discount_code_known: false };
}

function checkoutFields(storeId, checkout) {
  if (!checkout || typeof checkout !== 'object') return {};
  return {
    checkout_token_hash: hashToken(storeId, checkout.token),
    subtotal: money(checkout.subtotal),
    shipping: money(checkout.shipping),
    total: money(checkout.total),
    currency: currency(checkout.currency),
    line_count: int(checkout.lineCount, 1000),
    discount_count: int(checkout.discountCount, 100),
    country: /^[A-Z]{2}$/.test(String(checkout.country || '')) ? String(checkout.country) : null,
    order_id: shopifyId(checkout.orderId),
    ...paymentFields(checkout.payments),
  };
}

function compact(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== null && value !== undefined));
}

/** True when a raw batch contains a discount alert, so the caller loads the store's codes. */
function needsDiscountCodes(events) {
  return Array.isArray(events) && events.some((e) => e && e.name === 'alert_displayed' && e.data && String(e.data.type || '').toUpperCase() === 'DISCOUNT_ERROR' && e.data.code);
}

/** Map of upper-cased code -> code as the merchant wrote it, from synced discount-nodes payloads. */
function discountCodeMap(payloads) {
  const map = new Map();
  for (const payload of payloads || []) {
    const nodes = payload?.discount?.codes?.nodes;
    if (!Array.isArray(nodes)) continue;
    for (const node of nodes) {
      const code = text(node?.code, 64);
      if (code) map.set(code.toUpperCase(), code);
    }
  }
  return map;
}

/**
 * Turn one browser event into an `events` row, or return null when it is not
 * a supported, well-formed Revluma pixel event.
 */
function normalizePixelEvent(storeId, raw, { now = new Date(), discountCodes = null } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name || '');
  const eventType = EVENT_TYPE_BY_NAME[name];
  if (!eventType) return null;
  const id = text(raw.id, 128);
  if (!id || !ID_PATTERN.test(id)) return null;
  const timestamp = Date.parse(raw.ts);
  if (!Number.isFinite(timestamp)) return null;
  // Reject clock skew beyond a day in the future or events older than 7 days.
  if (timestamp > now.getTime() + 86400000 || timestamp < now.getTime() - 7 * 86400000) return null;
  const clientId = text(raw.clientId, 128);
  const sessionId = text(raw.sid, 128);
  if (!sessionId || !ID_PATTERN.test(sessionId)) return null;

  const data = raw.data && typeof raw.data === 'object' ? raw.data : {};
  const context = raw.ctx && typeof raw.ctx === 'object' ? raw.ctx : {};
  const marketing = ['page_viewed', 'product_viewed', 'product_added_to_cart', 'checkout_started'].includes(name)
    ? extractMarketingContext(context.url, context.title)
    : {};
  const payload = {
    shopify_event: name,
    path: pathOnly(context.url),
    referrer_host: hostOnly(context.referrer),
    device: deviceClass(context.ua),
    consent: consentFlags(raw.consent),
    ...marketing,
  };

  if (CHECKOUT_STEP_BY_NAME[name]) payload.step = CHECKOUT_STEP_BY_NAME[name];
  if (['product_viewed', 'product_added_to_cart', 'product_removed_from_cart'].includes(name)) {
    Object.assign(payload, {
      variant_id: shopifyId(data.variantId),
      product_id: shopifyId(data.productId),
      product_title: text(data.productTitle, 160),
      price: money(data.price),
      quantity: int(data.quantity, 10000),
      value: money(data.value),
      currency: currency(data.currency),
    });
  }
  if (name === 'collection_viewed') {
    Object.assign(payload, { collection_id: shopifyId(data.collectionId), collection_title: text(data.collectionTitle, 160) });
  }
  if (name === 'search_submitted') {
    // Lower-cased, redacted (emails, long numbers) and truncated; detectors only surface queries seen repeatedly.
    const query = redactAlertText(String(data.query || '').toLowerCase());
    Object.assign(payload, { search_query: query ? query.slice(0, 100) : null, search_results: int(data.resultCount, 100000) });
  }
  if (name === 'cart_viewed') {
    Object.assign(payload, { line_count: int(data.lineCount, 1000), value: money(data.value), currency: currency(data.currency) });
  }
  if (name.startsWith('checkout_') || ['payment_info_submitted', 'alert_displayed', 'ui_extension_errored'].includes(name)) {
    Object.assign(payload, checkoutFields(storeId, data.checkout));
  }
  if (name === 'alert_displayed') {
    const alertType = text(data.type, 60);
    Object.assign(payload, {
      alert_type: alertType,
      alert_target: text(data.target, 120),
      alert_message: redactAlertText(data.message),
      ...(alertType && alertType.toUpperCase() === 'DISCOUNT_ERROR' ? discountCodeFields(data.code, discountCodes) : {}),
    });
  }
  if (name === 'ui_extension_errored') {
    Object.assign(payload, {
      extension_app: text(data.appName, 80),
      extension_name: text(data.extensionName, 80),
      extension_target: text(data.extensionTarget, 120),
      error_type: text(data.errorType, 60),
      error_message: redactAlertText(data.message),
    });
  }

  return {
    store_id: storeId,
    session_id: sessionId,
    anonymous_id: clientId,
    event_type: eventType,
    payload: compact({ ...payload, consent: payload.consent ? compact(payload.consent) : null }),
    created_at: new Date(timestamp),
    source: PIXEL_SOURCE,
    source_event_id: id,
    received_at: now,
  };
}

module.exports = {
  PIXEL_SOURCE,
  MAX_EVENTS_PER_BATCH,
  EVENT_TYPE_BY_NAME,
  PIXEL_EVENT_TYPES,
  normalizePixelEvent,
  extractMarketingContext,
  needsDiscountCodes,
  discountCodeMap,
  redactAlertText,
  deviceClass,
  hashToken,
  pathOnly,
  hostOnly,
};
