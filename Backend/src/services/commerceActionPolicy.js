'use strict';

const crypto = require('crypto');

const ACTION_PRODUCT_DESCRIPTION = 'product_update_description';
const ACTION_URL_REDIRECT_CREATE = 'url_redirect_create';
const ACTION_DISCOUNT_CODE_DEACTIVATE = 'discount_code_deactivate';
const ACTION_DISCOUNT_CODE_HARDEN = 'discount_code_harden';
const ACTION_CHECKOUT_RECOVERY_TRIGGER = 'checkout_recovery_trigger';
const ACTION_PRODUCT_VISIBILITY = 'product_visibility_update';
const ACTION_SHOP_POLICY_PUBLISH = 'shop_policy_publish';

const SUPPORTED_ACTIONS = Object.freeze([
  ACTION_PRODUCT_DESCRIPTION,
  ACTION_URL_REDIRECT_CREATE,
  ACTION_DISCOUNT_CODE_DEACTIVATE,
  ACTION_DISCOUNT_CODE_HARDEN,
  ACTION_CHECKOUT_RECOVERY_TRIGGER,
  ACTION_PRODUCT_VISIBILITY,
  ACTION_SHOP_POLICY_PUBLISH,
]);

const POLICY_TYPES = Object.freeze([
  'REFUND_POLICY',
  'PRIVACY_POLICY',
  'TERMS_OF_SERVICE',
  'SHIPPING_POLICY',
]);

const RECOVERY_DELIVERY_MODES = Object.freeze([
  'revluma_sequence',
  'klaviyo_webhook',
  'shopify_flow',
]);

const VISIBILITY_MODES = Object.freeze([
  'add_stockout_tag',
  'set_draft',
]);

const PREVIEW_TTL_MS = 10 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRODUCT_GID_RE = /^gid:\/\/shopify\/Product\/[1-9][0-9]*$/;
const DISCOUNT_GID_RE = /^gid:\/\/shopify\/DiscountCodeNode\/[1-9][0-9]*$/;
const KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const TAG_RE = /^[A-Za-z0-9_-]{2,40}$/;
const EVENT_NAME_RE = /^[A-Za-z0-9._-]{3,80}$/;
const MAX_DESCRIPTION_LENGTH = 100000;
const MAX_POLICY_BODY_LENGTH = 100000;

class CommerceActionError extends Error {
  constructor(code, message, httpStatus = 409) {
    super(message);
    this.name = 'CommerceActionError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function normalizePath(value, field, allowHttps = false) {
  const raw = String(value || '').trim();
  if (!raw || raw.length > 500 || /\s|\u0000/.test(raw)) {
    throw new CommerceActionError('INVALID_REDIRECT_PATH', `${field} must be a non-empty path up to 500 characters.`, 400);
  }
  if (raw.startsWith('/')) return raw;
  if (allowHttps && /^https:\/\/[^\s]+$/i.test(raw)) return raw;
  throw new CommerceActionError('INVALID_REDIRECT_PATH', `${field} must start with /${allowHttps ? ' or https://' : ''}.`, 400);
}

function isDisallowedHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) return true;
  if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.)/.test(host)) return true;
  if (/^172\.(1[6-9]|2[0-9]|3[01])\./.test(host)) return true;
  if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) return true;
  return false;
}

function normalizeHttpsDestination(value) {
  const raw = String(value || '').trim();
  if (!raw || raw.length > 600 || /\s|\u0000/.test(raw)) {
    throw new CommerceActionError('INVALID_DESTINATION_URL', 'destination_url must be a valid HTTPS URL under 600 characters.', 400);
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new CommerceActionError('INVALID_DESTINATION_URL', 'destination_url must be a valid HTTPS URL.', 400);
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || isDisallowedHostname(parsed.hostname)) {
    throw new CommerceActionError('INVALID_DESTINATION_URL', 'destination_url must target a public HTTPS endpoint without credentials.', 400);
  }
  return parsed.toString();
}

function assertActionInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new CommerceActionError('INVALID_ACTION_REQUEST', 'A JSON action request is required.', 400);
  }
  if (!SUPPORTED_ACTIONS.includes(body.action_type)) {
    throw new CommerceActionError('UNSUPPORTED_ACTION_TYPE', 'Unsupported commerce action type.', 400);
  }
  if (!UUID_RE.test(String(body.store_id || ''))) {
    throw new CommerceActionError('INVALID_STORE_ID', 'store_id must be a UUID.', 400);
  }
  if (!KEY_RE.test(String(body.idempotency_key || ''))) {
    throw new CommerceActionError('INVALID_IDEMPOTENCY_KEY', 'idempotency_key must be 8–128 URL-safe characters.', 400);
  }
  if (body.action_type === ACTION_PRODUCT_DESCRIPTION) {
    if (!PRODUCT_GID_RE.test(String(body.product_id || ''))) {
      throw new CommerceActionError('INVALID_PRODUCT_ID', 'product_id must be a Shopify Product GID.', 400);
    }
    if (typeof body.description !== 'string' || body.description.length > MAX_DESCRIPTION_LENGTH || body.description.includes('\u0000')) {
      throw new CommerceActionError('INVALID_DESCRIPTION', `description must be text of at most ${MAX_DESCRIPTION_LENGTH} characters without null bytes.`, 400);
    }
    // Preserve exact returned shape expected by legacy callers & policy unit tests.
    return { storeId: body.store_id, productId: body.product_id, description: body.description, idempotencyKey: body.idempotency_key };
  }
  if (body.action_type === ACTION_URL_REDIRECT_CREATE) {
    const path = normalizePath(body.path, 'path', false);
    const target = normalizePath(body.target, 'target', true);
    if (path === target) {
      throw new CommerceActionError('INVALID_REDIRECT_TARGET', 'Redirect path and target cannot be identical.', 400);
    }
    return { actionType: ACTION_URL_REDIRECT_CREATE, storeId: body.store_id, path, target, idempotencyKey: body.idempotency_key };
  }
  if (body.action_type === ACTION_CHECKOUT_RECOVERY_TRIGGER) {
    const deliveryMode = String(body.delivery_mode || 'revluma_sequence').trim();
    if (!RECOVERY_DELIVERY_MODES.includes(deliveryMode)) {
      throw new CommerceActionError('INVALID_RECOVERY_MODE', `delivery_mode must be one of: ${RECOVERY_DELIVERY_MODES.join(', ')}.`, 400);
    }
    let cartIds = null;
    if (body.cart_ids !== undefined && body.cart_ids !== null) {
      if (!Array.isArray(body.cart_ids) || body.cart_ids.length > 100 || body.cart_ids.some(id => !UUID_RE.test(String(id || '')))) {
        throw new CommerceActionError('INVALID_CART_IDS', 'cart_ids must be an array of at most 100 abandoned cart UUIDs.', 400);
      }
      cartIds = [...new Set(body.cart_ids.map(String))];
    }
    let destinationUrl = null;
    if (deliveryMode === 'klaviyo_webhook' || deliveryMode === 'shopify_flow') {
      destinationUrl = normalizeHttpsDestination(body.destination_url);
    } else if (body.destination_url) {
      destinationUrl = normalizeHttpsDestination(body.destination_url);
    }
    const flowEventName = body.flow_event_name
      ? String(body.flow_event_name).trim()
      : 'revluma_checkout_recovery_triggered';
    if (!EVENT_NAME_RE.test(flowEventName)) {
      throw new CommerceActionError('INVALID_FLOW_EVENT_NAME', 'flow_event_name must be 3–80 alphanumeric, dot, underscore, or dash characters.', 400);
    }
    const discountPctRaw = body.discount_pct === undefined || body.discount_pct === null || body.discount_pct === ''
      ? 0
      : Number(body.discount_pct);
    if (!Number.isInteger(discountPctRaw) || discountPctRaw < 0 || discountPctRaw > 20) {
      throw new CommerceActionError('INVALID_DISCOUNT_PCT', 'discount_pct must be an integer between 0 and 20.', 400);
    }
    return {
      actionType: ACTION_CHECKOUT_RECOVERY_TRIGGER,
      storeId: body.store_id,
      deliveryMode,
      cartIds,
      destinationUrl,
      flowEventName,
      discountPct: discountPctRaw,
      idempotencyKey: body.idempotency_key,
    };
  }
  if (body.action_type === ACTION_PRODUCT_VISIBILITY) {
    if (!PRODUCT_GID_RE.test(String(body.product_id || ''))) {
      throw new CommerceActionError('INVALID_PRODUCT_ID', 'product_id must be a Shopify Product GID.', 400);
    }
    const mode = String(body.mode || 'add_stockout_tag').trim();
    if (!VISIBILITY_MODES.includes(mode)) {
      throw new CommerceActionError('INVALID_VISIBILITY_MODE', `mode must be one of: ${VISIBILITY_MODES.join(', ')}.`, 400);
    }
    const tag = String(body.tag || 'revluma-stockout-hidden').trim();
    if (mode === 'add_stockout_tag' && !TAG_RE.test(tag)) {
      throw new CommerceActionError('INVALID_PRODUCT_TAG', 'tag must be 2–40 alphanumeric, dash, or underscore characters.', 400);
    }
    return {
      actionType: ACTION_PRODUCT_VISIBILITY,
      storeId: body.store_id,
      productId: body.product_id,
      mode,
      tag: mode === 'add_stockout_tag' ? tag : null,
      idempotencyKey: body.idempotency_key,
    };
  }
  if (body.action_type === ACTION_SHOP_POLICY_PUBLISH) {
    const policyType = String(body.policy_type || '').trim().toUpperCase();
    if (!POLICY_TYPES.includes(policyType)) {
      throw new CommerceActionError('INVALID_POLICY_TYPE', `policy_type must be one of: ${POLICY_TYPES.join(', ')}.`, 400);
    }
    if (typeof body.body !== 'string' || !body.body.trim() || body.body.length > MAX_POLICY_BODY_LENGTH || body.body.includes('\u0000')) {
      throw new CommerceActionError('INVALID_POLICY_BODY', `body must be non-empty text of at most ${MAX_POLICY_BODY_LENGTH} characters without null bytes.`, 400);
    }
    return {
      actionType: ACTION_SHOP_POLICY_PUBLISH,
      storeId: body.store_id,
      policyType,
      body: body.body,
      idempotencyKey: body.idempotency_key,
    };
  }

  if (!DISCOUNT_GID_RE.test(String(body.discount_id || ''))) {
    throw new CommerceActionError('INVALID_DISCOUNT_ID', 'discount_id must be a Shopify DiscountCodeNode GID.', 400);
  }
  if (body.action_type === ACTION_DISCOUNT_CODE_DEACTIVATE) {
    return {
      actionType: ACTION_DISCOUNT_CODE_DEACTIVATE,
      storeId: body.store_id,
      discountId: body.discount_id,
      idempotencyKey: body.idempotency_key,
    };
  }

  // ACTION_DISCOUNT_CODE_HARDEN: validates combines_with, ends_at, usage_limit, applies_once_per_customer
  const guardrails = {};
  if (body.combines_with !== undefined) {
    if (!body.combines_with || typeof body.combines_with !== 'object' || Array.isArray(body.combines_with)) {
      throw new CommerceActionError('INVALID_DISCOUNT_GUARDRAILS', 'combines_with must be an object with boolean stacking flags.', 400);
    }
    guardrails.combinesWith = {
      orderDiscounts: Boolean(body.combines_with.orderDiscounts),
      productDiscounts: Boolean(body.combines_with.productDiscounts),
      shippingDiscounts: Boolean(body.combines_with.shippingDiscounts),
    };
  }
  if (body.ends_at !== undefined) {
    if (body.ends_at === null || body.ends_at === '') {
      guardrails.endsAt = null;
    } else {
      const parsed = new Date(body.ends_at);
      if (Number.isNaN(parsed.getTime())) {
        throw new CommerceActionError('INVALID_DISCOUNT_GUARDRAILS', 'ends_at must be a valid ISO-8601 timestamp or null.', 400);
      }
      guardrails.endsAt = parsed.toISOString();
    }
  }
  if (body.usage_limit !== undefined) {
    if (body.usage_limit === null || body.usage_limit === '') {
      guardrails.usageLimit = null;
    } else {
      const limit = Number(body.usage_limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 1_000_000) {
        throw new CommerceActionError('INVALID_DISCOUNT_GUARDRAILS', 'usage_limit must be a positive integer up to 1,000,000 or null.', 400);
      }
      guardrails.usageLimit = limit;
    }
  }
  if (body.applies_once_per_customer !== undefined) {
    guardrails.appliesOncePerCustomer = Boolean(body.applies_once_per_customer);
  }
  if (Object.keys(guardrails).length === 0) {
    throw new CommerceActionError(
      'INVALID_DISCOUNT_GUARDRAILS',
      'Provide at least one guardrail change (combines_with, ends_at, usage_limit, or applies_once_per_customer).',
      400,
    );
  }
  return {
    actionType: ACTION_DISCOUNT_CODE_HARDEN,
    storeId: body.store_id,
    discountId: body.discount_id,
    guardrails,
    idempotencyKey: body.idempotency_key,
  };
}

function actionRequestHash(input) {
  const actionType = input.actionType || ACTION_PRODUCT_DESCRIPTION;
  if (actionType === ACTION_PRODUCT_DESCRIPTION) {
    return crypto.createHash('sha256').update(JSON.stringify({
      action_type: ACTION_PRODUCT_DESCRIPTION,
      store_id: input.storeId,
      product_id: input.productId,
      description: input.description,
    })).digest('hex');
  }
  if (actionType === ACTION_URL_REDIRECT_CREATE) {
    return crypto.createHash('sha256').update(JSON.stringify({
      action_type: ACTION_URL_REDIRECT_CREATE,
      store_id: input.storeId,
      path: input.path,
      target: input.target,
    })).digest('hex');
  }
  if (actionType === ACTION_DISCOUNT_CODE_HARDEN) {
    return crypto.createHash('sha256').update(JSON.stringify({
      action_type: ACTION_DISCOUNT_CODE_HARDEN,
      store_id: input.storeId,
      discount_id: input.discountId,
      guardrails: input.guardrails,
    })).digest('hex');
  }
  if (actionType === ACTION_CHECKOUT_RECOVERY_TRIGGER) {
    return crypto.createHash('sha256').update(JSON.stringify({
      action_type: ACTION_CHECKOUT_RECOVERY_TRIGGER,
      store_id: input.storeId,
      delivery_mode: input.deliveryMode,
      cart_ids: input.cartIds || null,
      destination_url: input.destinationUrl || null,
      flow_event_name: input.flowEventName,
      discount_pct: input.discountPct || 0,
    })).digest('hex');
  }
  if (actionType === ACTION_PRODUCT_VISIBILITY) {
    return crypto.createHash('sha256').update(JSON.stringify({
      action_type: ACTION_PRODUCT_VISIBILITY,
      store_id: input.storeId,
      product_id: input.productId,
      mode: input.mode,
      tag: input.tag || null,
    })).digest('hex');
  }
  if (actionType === ACTION_SHOP_POLICY_PUBLISH) {
    return crypto.createHash('sha256').update(JSON.stringify({
      action_type: ACTION_SHOP_POLICY_PUBLISH,
      store_id: input.storeId,
      policy_type: input.policyType,
      body: input.body,
    })).digest('hex');
  }
  return crypto.createHash('sha256').update(JSON.stringify({
    action_type: ACTION_DISCOUNT_CODE_DEACTIVATE,
    store_id: input.storeId,
    discount_id: input.discountId,
  })).digest('hex');
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

function assertConfirmation(row, confirmationHash) {
  if (!row) throw new CommerceActionError('ACTION_NOT_FOUND', 'Commerce action not found.', 404);
  if (!safeEqual(confirmationHash, row.request_hash)) throw new CommerceActionError('CONFIRMATION_HASH_MISMATCH', 'The confirmation does not match the exact preview.', 400);
  if (row.status !== 'awaiting_confirmation') throw new CommerceActionError('ACTION_NOT_CONFIRMATION_READY', `Action status ${row.status} cannot be confirmed.`);
  if (!row.confirmation_expires_at || new Date(row.confirmation_expires_at).getTime() <= Date.now()) {
    throw new CommerceActionError('CONFIRMATION_EXPIRED', 'This preview expired. Create a fresh preview before continuing.');
  }
}

function assertCurrentDescription(product, expected, code = 'PRODUCT_CHANGED_SINCE_PREVIEW') {
  if (!product || String(product.description || '') !== String(expected || '')) {
    throw new CommerceActionError(code, 'The product changed after the action was prepared. Create a fresh preview; no mutation was attempted.');
  }
}

function publicAction(row) {
  if (!row) return null;
  return {
    id: row.id,
    store_id: row.store_id,
    action_type: row.action_type,
    resource_id: row.resource_id,
    idempotency_key: row.idempotency_key,
    confirmation_hash: row.request_hash,
    preview: row.preview_json,
    rollback_available: row.status === 'executed',
    status: row.status,
    confirmation_expires_at: row.confirmation_expires_at,
    confirmed_at: row.confirmed_at,
    executed_at: row.executed_at,
    rolled_back_at: row.rolled_back_at,
    error_code: row.error_code,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

module.exports = {
  ACTION_PRODUCT_DESCRIPTION,
  ACTION_URL_REDIRECT_CREATE,
  ACTION_DISCOUNT_CODE_DEACTIVATE,
  ACTION_DISCOUNT_CODE_HARDEN,
  ACTION_CHECKOUT_RECOVERY_TRIGGER,
  ACTION_PRODUCT_VISIBILITY,
  ACTION_SHOP_POLICY_PUBLISH,
  SUPPORTED_ACTIONS,
  POLICY_TYPES,
  RECOVERY_DELIVERY_MODES,
  VISIBILITY_MODES,
  PREVIEW_TTL_MS,
  MAX_DESCRIPTION_LENGTH,
  MAX_POLICY_BODY_LENGTH,
  CommerceActionError,
  assertActionInput,
  actionRequestHash,
  assertConfirmation,
  assertCurrentDescription,
  publicAction,
  safeEqual,
  isDisallowedHostname,
};
