'use strict';

const crypto = require('crypto');

const ACTION_PRODUCT_DESCRIPTION = 'product_update_description';
const ACTION_URL_REDIRECT_CREATE = 'url_redirect_create';
const ACTION_DISCOUNT_CODE_DEACTIVATE = 'discount_code_deactivate';
const ACTION_DISCOUNT_CODE_HARDEN = 'discount_code_harden';
const SUPPORTED_ACTIONS = Object.freeze([
  ACTION_PRODUCT_DESCRIPTION,
  ACTION_URL_REDIRECT_CREATE,
  ACTION_DISCOUNT_CODE_DEACTIVATE,
  ACTION_DISCOUNT_CODE_HARDEN,
]);
const PREVIEW_TTL_MS = 10 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRODUCT_GID_RE = /^gid:\/\/shopify\/Product\/[1-9][0-9]*$/;
const DISCOUNT_GID_RE = /^gid:\/\/shopify\/DiscountCodeNode\/[1-9][0-9]*$/;
const KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const MAX_DESCRIPTION_LENGTH = 100000;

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
  SUPPORTED_ACTIONS,
  PREVIEW_TTL_MS,
  MAX_DESCRIPTION_LENGTH,
  CommerceActionError,
  assertActionInput,
  actionRequestHash,
  assertConfirmation,
  assertCurrentDescription,
  publicAction,
  safeEqual,
};
