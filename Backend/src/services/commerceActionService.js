'use strict';

const dns = require('dns').promises;
const axios = require('axios');
const defaultDb = require('../configs/database').prisma;
const shopify = require('./shopifyProductAction');
const { isPrivateIp } = require('./publicStorefrontScanService');
const { isEmailConfigured, sendMail } = require('../utils/mailer');
const { buildVerifiedValueLedger } = require('./verifiedValueLedgerService');
const {
  ACTION_PRODUCT_DESCRIPTION,
  ACTION_URL_REDIRECT_CREATE,
  ACTION_DISCOUNT_CODE_DEACTIVATE,
  ACTION_DISCOUNT_CODE_HARDEN,
  ACTION_CHECKOUT_RECOVERY_TRIGGER,
  ACTION_PRODUCT_VISIBILITY,
  ACTION_SHOP_POLICY_PUBLISH,
  PREVIEW_TTL_MS,
  CommerceActionError,
  assertActionInput,
  actionRequestHash,
  assertConfirmation,
  assertCurrentDescription,
  publicAction,
  safeEqual,
  isDisallowedHostname,
} = require('./commerceActionPolicy');

const SLUG_STOP_WORDS = new Set([
  'products', 'collections', 'collection', 'product', 'old', 'new', 'item',
  'archived', 'draft', 'copy', 'the', 'and', 'for', 'with', 'all', 'sale', 'shop',
]);

function extractTokens(textValue) {
  return String(textValue || '')
    .toLowerCase()
    .replace(/^\/?(products|collections)\//, '')
    .split(/[^a-z0-9]+/)
    .filter(token => token.length >= 2 && !SLUG_STOP_WORDS.has(token) && !/^\d+$/.test(token));
}

function normalizeProductRecord(p) {
  if (!p || typeof p !== 'object') return null;
  const externalId = p.external_id || p.external_product_id || null;
  if (!externalId) return null;
  return {
    id: p.id || null,
    external_id: String(externalId),
    name: String(p.name || p.title || ''),
    slug: String(p.slug || p.handle || ''),
    description: String(p.description ?? p.body_html ?? ''),
    status: String(p.status || 'active').toLowerCase(),
    stock_status: String(p.stock_status || 'instock').toLowerCase(),
    stock_quantity: p.stock_quantity === null || p.stock_quantity === undefined ? null : Number(p.stock_quantity),
    type: String(p.type || ''),
    total_sales: Number(p.total_sales || 0),
  };
}

function isInStockActiveProduct(p) {
  if (!p || !p.slug) return false;
  if (p.status !== 'active' && p.status !== 'publish') return false;
  if (p.stock_status === 'outofstock') return false;
  if (p.stock_quantity !== null && Number.isFinite(p.stock_quantity) && p.stock_quantity <= 0) return false;
  return true;
}

/**
 * Deterministic Smart Redirect matcher: prefers closest active, in-stock product
 * by slug/title/type token overlap, then closest non-empty synced collection,
 * falling back to /collections/all only when no specific catalog match exists.
 */
function findBestRedirectTarget({ brokenPath, activeProducts = [], products = [], collections = [] }) {
  const tokens = extractTokens(brokenPath);
  const candidates = [];

  const sourceProducts = activeProducts.length ? activeProducts : products;
  const inStockProducts = sourceProducts
    .map(normalizeProductRecord)
    .filter(isInStockActiveProduct);

  const scoredProducts = inStockProducts.map(prod => {
    const slugTokens = new Set(extractTokens(prod.slug));
    const titleTokens = new Set(extractTokens(`${prod.name} ${prod.type}`));
    let score = 0;
    for (const tok of tokens) {
      if (slugTokens.has(tok)) score += 10;
      else if (titleTokens.has(tok)) score += 6;
      else if ([...slugTokens, ...titleTokens].some(candidate => candidate.includes(tok) || tok.includes(candidate))) {
        score += 3;
      }
    }
    const salesBoost = Math.min(Math.max(0, prod.total_sales || 0), 100) * 0.02;
    return {
      path: `/products/${prod.slug}`,
      label: prod.name || prod.slug,
      kind: 'in_stock_product',
      score: score > 0 ? score + salesBoost : 0,
      rawScore: score,
    };
  }).filter(item => item.rawScore >= 3).sort((a, b) => b.score - a.score);

  for (const match of scoredProducts.slice(0, 2)) {
    candidates.push({
      path: match.path,
      target: match.path,
      label: match.label,
      title: match.label,
      kind: match.kind,
      score: match.score,
    });
  }

  const normalizedCollections = (collections || [])
    .map(rec => rec?.payload || rec)
    .filter(c => c && typeof c.handle === 'string' && c.handle.trim() && c.handle.trim().toLowerCase() !== 'all')
    .map(c => {
      const handle = String(c.handle).trim();
      const title = String(c.title || handle);
      const count = Number(c.productsCount?.count ?? c.product_count ?? 1);
      const colTokens = new Set(extractTokens(`${handle} ${title} ${c.description || ''}`));
      let score = 0;
      for (const tok of tokens) {
        if (colTokens.has(tok)) score += 8;
        else if ([...colTokens].some(ct => ct.includes(tok) || tok.includes(ct))) score += 3;
      }
      return {
        path: `/collections/${handle}`,
        label: title,
        kind: 'collection',
        count: Number.isFinite(count) ? count : 1,
        score,
      };
    })
    .filter(c => c.count > 0)
    .sort((a, b) => b.score - a.score || b.count - a.count);

  for (const col of normalizedCollections.slice(0, 2)) {
    if (!candidates.some(c => c.path === col.path)) {
      candidates.push({
        path: col.path,
        target: col.path,
        label: col.label,
        title: col.label,
        kind: col.kind,
        score: col.score,
      });
    }
  }

  if (!candidates.some(c => c.path === '/collections/all')) {
    candidates.push({
      path: '/collections/all',
      target: '/collections/all',
      label: 'All active products',
      title: 'All active products',
      kind: 'fallback_catalog',
      score: 0,
    });
  }

  const bestProduct = scoredProducts[0] || null;
  const bestCollectionMatch = normalizedCollections.find(c => c.score > 0) || null;
  const largestCollection = normalizedCollections[0] || null;

  if (bestProduct && (!bestCollectionMatch || bestProduct.rawScore >= bestCollectionMatch.score)) {
    return {
      target: bestProduct.path,
      matched_title: bestProduct.label,
      match_reason: 'Closest active in-stock product matching URL keywords.',
      candidates: candidates.slice(0, 4),
    };
  }
  if (bestCollectionMatch) {
    return {
      target: bestCollectionMatch.path,
      matched_title: bestCollectionMatch.label,
      match_reason: 'Closest active Shopify collection matching URL keywords.',
      candidates: candidates.slice(0, 4),
    };
  }
  if (largestCollection) {
    return {
      target: largestCollection.path,
      matched_title: largestCollection.label,
      match_reason: 'Largest populated store collection (no dead-end 404).',
      candidates: candidates.slice(0, 4),
    };
  }
  return {
    target: '/collections/all',
    matched_title: 'All active products',
    match_reason: 'Main active storefront catalog.',
    candidates: candidates.slice(0, 4),
  };
}

async function assertPublicWebhookUrl(url, lookupFn = dns.lookup) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || isDisallowedHostname(parsed.hostname)) {
    throw new CommerceActionError('INVALID_DESTINATION_URL', 'Webhook destination must use public HTTPS.', 400);
  }
  try {
    const resolved = await lookupFn(parsed.hostname, { all: true });
    const list = Array.isArray(resolved) ? resolved : [resolved];
    if (!list.length || list.some(item => isPrivateIp(item?.address))) {
      throw new CommerceActionError('INVALID_DESTINATION_URL', 'Webhook host resolves to a restricted private IP address.', 400);
    }
  } catch (err) {
    if (err instanceof CommerceActionError) throw err;
    throw new CommerceActionError('INVALID_DESTINATION_URL', 'Could not resolve public HTTPS webhook host.', 400);
  }
}

function extractDiscountGuardrailSnapshot(discount, guardrails) {
  const snap = {};
  if (Object.prototype.hasOwnProperty.call(guardrails, 'combinesWith')) {
    snap.combinesWith = discount.combinesWith ? {
      orderDiscounts: Boolean(discount.combinesWith.orderDiscounts),
      productDiscounts: Boolean(discount.combinesWith.productDiscounts),
      shippingDiscounts: Boolean(discount.combinesWith.shippingDiscounts),
    } : null;
  }
  if (Object.prototype.hasOwnProperty.call(guardrails, 'endsAt')) snap.endsAt = discount.endsAt || null;
  if (Object.prototype.hasOwnProperty.call(guardrails, 'usageLimit')) snap.usageLimit = discount.usageLimit ?? null;
  if (Object.prototype.hasOwnProperty.call(guardrails, 'appliesOncePerCustomer')) {
    snap.appliesOncePerCustomer = typeof discount.appliesOncePerCustomer === 'boolean' ? discount.appliesOncePerCustomer : null;
  }
  return snap;
}

function guardrailsEqual(a, b) {
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  for (const k of keys) {
    if (k === 'combinesWith') {
      const ca = a?.combinesWith;
      const cb = b?.combinesWith;
      if (!ca && !cb) continue;
      if (!ca || !cb) return false;
      if (
        Boolean(ca.orderDiscounts) !== Boolean(cb.orderDiscounts) ||
        Boolean(ca.productDiscounts) !== Boolean(cb.productDiscounts) ||
        Boolean(ca.shippingDiscounts) !== Boolean(cb.shippingDiscounts)
      ) return false;
    } else if (k === 'endsAt') {
      const ta = a?.endsAt ? new Date(a.endsAt).getTime() : null;
      const tb = b?.endsAt ? new Date(b.endsAt).getTime() : null;
      if (ta !== tb) return false;
    } else if ((a?.[k] ?? null) !== (b?.[k] ?? null)) {
      return false;
    }
  }
  return true;
}

function tagsEqual(a, b) {
  const left = [...new Set((Array.isArray(a) ? a : []).map(String))].sort();
  const right = [...new Set((Array.isArray(b) ? b : []).map(String))].sort();
  return left.length === right.length && left.every((val, idx) => val === right[idx]);
}

function buildPolicyDraft(policyType, { shopDomain, existingRefundBody = null, isDigitalMismatch = false }) {
  const domainLabel = shopDomain || 'our store';
  if (isDigitalMismatch && policyType === 'REFUND_POLICY' && existingRefundBody) {
    return `${existingRefundBody.trim()}\n\n<h3>Digital & Downloadable Products</h3>\n<p>Digital downloads, software licenses, and electronic files sold on ${domainLabel} are delivered immediately upon purchase and are eligible for refund only when the file is corrupted, inaccessible, or materially different from its product description within 14 days of purchase.</p>`;
  }
  if (policyType === 'REFUND_POLICY') {
    return `<h2>Refund & Return Policy — ${domainLabel}</h2>\n<p>We accept returns within 30 days of delivery for unused items in original packaging. To initiate a return or report damaged goods, contact support via our storefront with your order number.</p>\n<p>Approved refunds are issued back to the original payment method within 5–10 business days of inspection. Digital or downloadable items are refundable only if defective or undeliverable.</p>`;
  }
  if (policyType === 'SHIPPING_POLICY') {
    return `<h2>Shipping Policy — ${domainLabel}</h2>\n<p>Orders placed on ${domainLabel} are processed within 1–2 business days (excluding weekends and holidays). Tracking numbers are emailed automatically upon fulfillment.</p>\n<p>Standard delivery estimates are displayed at checkout. If a carrier delay or lost shipment occurs, contact our team with your order reference for immediate assistance.</p>`;
  }
  if (policyType === 'PRIVACY_POLICY') {
    return `<h2>Privacy Policy — ${domainLabel}</h2>\n<p>${domainLabel} collects only the customer, shipping, payment, and storefront interaction data required to fulfill orders, verify checkout security, and provide requested support. We never sell personal customer information.</p>`;
  }
  return `<h2>Terms of Service — ${domainLabel}</h2>\n<p>By visiting or purchasing from ${domainLabel}, you agree to our listed product pricing, order verification checks, and store policies. All prices and availability are subject to change prior to order confirmation.</p>`;
}

const STALE_EXECUTION_MS = 5 * 60 * 1000;
function actionsEnabled(env = process.env) { return env.COMMERCE_ACTIONS_ENABLED === 'true'; }
function safeErrorCode(error) { return String(error?.code || error?.name || 'commerce_action_failed').slice(0, 100); }

async function storeForOrganization(db, storeId, organizationId) {
  const store = await db.stores.findFirst({ where: { id: storeId, organization_id: organizationId, platform: 'shopify', access_token: { not: null } } });
  if (!store) throw new CommerceActionError('SHOPIFY_STORE_NOT_FOUND', 'Connected Shopify store not found for this organization.', 404);
  return store;
}

async function actionForOrganization(db, id, organizationId) {
  const row = await db.commerce_action_requests.findFirst({ where: { id, organization_id: organizationId } });
  if (!row) throw new CommerceActionError('ACTION_NOT_FOUND', 'Commerce action not found.', 404);
  return row;
}

async function audit(tx, row, action, context = {}) {
  await tx.audit_logs.create({ data: {
    organization_id: row.organization_id, user_id: row.requested_by_user_id,
    entity_type: 'commerce_action_request', entity_id: row.id, action,
    context: { action_type: row.action_type, resource_id: row.resource_id, ...context },
  } });
}

async function transition(db, row, fromStatus, toStatus, fields = {}, auditAction = `commerce_action_${toStatus}`) {
  return db.$transaction(async tx => {
    const claimed = await tx.commerce_action_requests.updateMany({
      where: { id: row.id, organization_id: row.organization_id, status: fromStatus },
      data: { status: toStatus, updated_at: new Date(), ...fields },
    });
    if (claimed.count !== 1) throw new CommerceActionError('ACTION_STATE_CONFLICT', 'The action changed in another request. Reload it before continuing.');
    await audit(tx, row, auditAction, { from_status: fromStatus, to_status: toStatus, error_code: fields.error_code || null });
    return tx.commerce_action_requests.findUnique({ where: { id: row.id } });
  });
}

async function loadOpenCartsForRecovery(db, storeId, cartIds = null) {
  if (!db?.abandoned_carts || typeof db.abandoned_carts.findMany !== 'function') return [];
  const where = {
    store_id: storeId,
    recovered_at: null,
    status: { in: ['abandoned', 'pending', 'in_sequence'] },
    ...(Array.isArray(cartIds) && cartIds.length ? { id: { in: cartIds } } : {}),
  };
  const rows = await db.abandoned_carts.findMany({
    where,
    orderBy: { abandoned_at: 'desc' },
    take: 100,
    select: {
      id: true,
      store_id: true,
      customer_id: true,
      status: true,
      cart_value: true,
      currency: true,
      recovery_url: true,
      recovery_sequence_id: true,
      source_checkout_id: true,
      source_checkout_token: true,
      abandoned_at: true,
      recovered_at: true,
      customers: { select: { id: true, email: true, full_name: true, consent_email: true } },
    },
  });
  return Array.isArray(rows) ? rows : [];
}

async function createPreview(body, context, deps = {}) {
  const db = deps.db || defaultDb;
  const input = assertActionInput(body);
  const actionType = input.actionType || ACTION_PRODUCT_DESCRIPTION;
  const requestHash = actionRequestHash(input);
  const existing = await db.commerce_action_requests.findFirst({ where: { organization_id: context.organizationId, idempotency_key: input.idempotencyKey } });
  if (existing) {
    if (existing.request_hash !== requestHash) throw new CommerceActionError('IDEMPOTENCY_KEY_REUSED', 'This idempotency key already belongs to a different action request.');
    return publicAction(existing);
  }
  const store = await storeForOrganization(db, input.storeId, context.organizationId);
  const now = new Date();

  let data;
  if (actionType === ACTION_PRODUCT_DESCRIPTION) {
    await shopify.requireLiveScope(store, 'read_products', deps.graphql);
    const product = await shopify.readProduct(store, input.productId, deps.graphql);
    if (product.description === input.description) throw new CommerceActionError('ACTION_ALREADY_APPLIED', 'The product already has this description; no update is necessary.');
    data = {
      organization_id: context.organizationId, store_id: store.id, requested_by_user_id: context.userId,
      action_type: ACTION_PRODUCT_DESCRIPTION, resource_id: input.productId,
      idempotency_key: input.idempotencyKey, request_hash: requestHash,
      input_json: { product_id: input.productId, description: input.description },
      preview_json: { title: product.title, before: { description: product.description }, after: { description: input.description }, read_at: now.toISOString() },
      rollback_json: { description: product.description }, status: 'awaiting_confirmation',
      confirmation_expires_at: new Date(now.getTime() + PREVIEW_TTL_MS), created_at: now, updated_at: now,
    };
  } else if (actionType === ACTION_URL_REDIRECT_CREATE) {
    await shopify.requireLiveScope(store, 'read_online_store_navigation', deps.graphql);
    const existingRedirect = await shopify.findUrlRedirectByPath(store, input.path, deps.graphql);
    if (existingRedirect && existingRedirect.target === input.target) {
      throw new CommerceActionError('ACTION_ALREADY_APPLIED', `A redirect from ${input.path} to ${input.target} already exists.`);
    }
    data = {
      organization_id: context.organizationId, store_id: store.id, requested_by_user_id: context.userId,
      action_type: ACTION_URL_REDIRECT_CREATE, resource_id: input.path,
      idempotency_key: input.idempotencyKey, request_hash: requestHash,
      input_json: { path: input.path, target: input.target },
      preview_json: {
        title: `Redirect ${input.path} -> ${input.target}`,
        before: { path: input.path, target: existingRedirect ? existingRedirect.target : '404 / Not Found' },
        after: { path: input.path, target: input.target },
        read_at: now.toISOString(),
      },
      rollback_json: { existing_redirect_id: existingRedirect?.id || null, path: input.path },
      status: 'awaiting_confirmation',
      confirmation_expires_at: new Date(now.getTime() + PREVIEW_TTL_MS),
      created_at: now,
      updated_at: now,
    };
  } else if (actionType === ACTION_DISCOUNT_CODE_DEACTIVATE) {
    await shopify.requireLiveScope(store, 'read_discounts', deps.graphql);
    const discount = await shopify.readDiscountNode(store, input.discountId, deps.graphql);
    if (discount.status !== 'ACTIVE') {
      throw new CommerceActionError('ACTION_ALREADY_APPLIED', `Discount "${discount.title}" is already ${discount.status.toLowerCase()}.`);
    }
    data = {
      organization_id: context.organizationId, store_id: store.id, requested_by_user_id: context.userId,
      action_type: ACTION_DISCOUNT_CODE_DEACTIVATE, resource_id: input.discountId,
      idempotency_key: input.idempotencyKey, request_hash: requestHash,
      input_json: { discount_id: input.discountId },
      preview_json: {
        title: `Deactivate code "${discount.title}"${discount.codes.length ? ` (${discount.codes[0]})` : ''}`,
        before: { status: discount.status, title: discount.title, ends_at: discount.endsAt },
        after: { status: 'EXPIRED', title: discount.title },
        read_at: now.toISOString(),
      },
      rollback_json: { status: discount.status, discount_id: input.discountId },
      status: 'awaiting_confirmation',
      confirmation_expires_at: new Date(now.getTime() + PREVIEW_TTL_MS),
      created_at: now,
      updated_at: now,
    };
  } else if (actionType === ACTION_DISCOUNT_CODE_HARDEN) {
    await shopify.requireLiveScope(store, 'read_discounts', deps.graphql);
    const discount = await shopify.readDiscountNode(store, input.discountId, deps.graphql);
    const beforeSnapshot = extractDiscountGuardrailSnapshot(discount, input.guardrails);
    const afterSnapshot = { ...input.guardrails };
    if (discount.typename === 'DiscountCodeBxgy') delete afterSnapshot.appliesOncePerCustomer;
    if (guardrailsEqual(beforeSnapshot, afterSnapshot)) {
      throw new CommerceActionError('ACTION_ALREADY_APPLIED', `Discount "${discount.title}" already enforces these guardrails.`);
    }
    data = {
      organization_id: context.organizationId, store_id: store.id, requested_by_user_id: context.userId,
      action_type: ACTION_DISCOUNT_CODE_HARDEN, resource_id: input.discountId,
      idempotency_key: input.idempotencyKey, request_hash: requestHash,
      input_json: { discount_id: input.discountId, typename: discount.typename, guardrails: afterSnapshot },
      preview_json: {
        title: `Harden guardrails on "${discount.title}"${discount.codes.length ? ` (${discount.codes[0]})` : ''}`,
        before: { title: discount.title, status: discount.status, ...beforeSnapshot },
        after: { title: discount.title, status: discount.status, ...afterSnapshot },
        read_at: now.toISOString(),
      },
      rollback_json: { discount_id: input.discountId, typename: discount.typename, guardrails: beforeSnapshot },
      status: 'awaiting_confirmation',
      confirmation_expires_at: new Date(now.getTime() + PREVIEW_TTL_MS),
      created_at: now,
      updated_at: now,
    };
  } else if (actionType === ACTION_CHECKOUT_RECOVERY_TRIGGER) {
    if (input.destinationUrl && !deps.skipDnsCheck) {
      await assertPublicWebhookUrl(input.destinationUrl, deps.lookup);
    }
    const openCarts = await loadOpenCartsForRecovery(db, store.id, input.cartIds);
    const eligible = openCarts.filter(c => c.status !== 'in_sequence' || input.cartIds?.includes(c.id));
    if (!eligible.length) {
      throw new CommerceActionError('ACTION_ALREADY_APPLIED', 'No unrecovered open abandoned checkouts matched this recovery request.');
    }
    const consentedCount = eligible.filter(c => c.customers?.email && c.customers?.consent_email === true).length;
    const withUrlCount = eligible.filter(c => Boolean(c.recovery_url)).length;
    const currencies = [...new Set(eligible.map(c => String(c.currency || '').toUpperCase()).filter(Boolean))];
    const totalValue = Number(eligible.reduce((sum, c) => sum + Number(c.cart_value || 0), 0).toFixed(2));
    const existingSeq = db?.sequences && typeof db.sequences.findFirst === 'function'
      ? await db.sequences.findFirst({ where: { store_id: store.id, channel: 'email' }, orderBy: { created_at: 'asc' } }).catch(() => null)
      : null;

    data = {
      organization_id: context.organizationId,
      store_id: store.id,
      requested_by_user_id: context.userId,
      action_type: ACTION_CHECKOUT_RECOVERY_TRIGGER,
      resource_id: store.id,
      idempotency_key: input.idempotencyKey,
      request_hash: requestHash,
      input_json: {
        delivery_mode: input.deliveryMode,
        cart_ids: eligible.map(c => c.id),
        destination_url: input.destinationUrl || null,
        flow_event_name: input.flowEventName,
        discount_pct: input.discountPct,
      },
      preview_json: {
        title: `Recover ${eligible.length} open abandoned ${eligible.length === 1 ? 'checkout' : 'checkouts'} via ${input.deliveryMode.replaceAll('_', ' ')}`,
        before: {
          pending_carts_count: eligible.length,
          consented_email_count: consentedCount,
          recovery_url_count: withUrlCount,
          total_cart_value: totalValue,
          currency: currencies.length === 1 ? currencies[0] : null,
          sequence_status: existingSeq?.status || 'inactive',
        },
        after: {
          delivery_mode: input.deliveryMode,
          queued_carts_count: eligible.length,
          consented_email_count: consentedCount,
          sequence_status: 'active',
          flow_event_name: input.flowEventName,
        },
        read_at: now.toISOString(),
      },
      rollback_json: {
        delivery_mode: input.deliveryMode,
        previous_sequence_id: existingSeq?.id || null,
        previous_sequence_status: existingSeq?.status || null,
        previous_cart_states: eligible.map(c => ({
          id: c.id,
          status: c.status || 'abandoned',
          recovery_sequence_id: c.recovery_sequence_id || null,
        })),
      },
      status: 'awaiting_confirmation',
      confirmation_expires_at: new Date(now.getTime() + PREVIEW_TTL_MS),
      created_at: now,
      updated_at: now,
    };
  } else if (actionType === ACTION_PRODUCT_VISIBILITY) {
    await shopify.requireLiveScope(store, 'read_products', deps.graphql);
    const product = await shopify.readProductVisibility(store, input.productId, deps.graphql);
    if (input.mode === 'set_draft' && product.status === 'DRAFT') {
      throw new CommerceActionError('ACTION_ALREADY_APPLIED', `Product "${product.title}" is already set to DRAFT.`);
    }
    if (input.mode === 'add_stockout_tag' && product.tags.includes(input.tag)) {
      throw new CommerceActionError('ACTION_ALREADY_APPLIED', `Product "${product.title}" already carries tag "${input.tag}".`);
    }
    const afterStatus = input.mode === 'set_draft' ? 'DRAFT' : product.status;
    const afterTags = input.mode === 'add_stockout_tag' ? [...product.tags, input.tag] : product.tags;
    data = {
      organization_id: context.organizationId,
      store_id: store.id,
      requested_by_user_id: context.userId,
      action_type: ACTION_PRODUCT_VISIBILITY,
      resource_id: input.productId,
      idempotency_key: input.idempotencyKey,
      request_hash: requestHash,
      input_json: {
        product_id: input.productId,
        mode: input.mode,
        tag: input.tag,
        after_status: afterStatus,
        after_tags: afterTags,
      },
      preview_json: {
        title: input.mode === 'set_draft'
          ? `Set out-of-stock "${product.title}" to DRAFT`
          : `Tag out-of-stock "${product.title}" with "${input.tag}"`,
        before: { status: product.status, tags: product.tags, total_inventory: product.totalInventory },
        after: { status: afterStatus, tags: afterTags },
        read_at: now.toISOString(),
      },
      rollback_json: {
        mode: input.mode,
        tag: input.tag,
        status: product.status,
        tags: product.tags,
      },
      status: 'awaiting_confirmation',
      confirmation_expires_at: new Date(now.getTime() + PREVIEW_TTL_MS),
      created_at: now,
      updated_at: now,
    };
  } else if (actionType === ACTION_SHOP_POLICY_PUBLISH) {
    await shopify.requireLiveScope(store, 'read_legal_policies', deps.graphql);
    const policies = await shopify.readShopPolicies(store, deps.graphql);
    const current = policies.find(p => p.type === input.policyType) || { type: input.policyType, body: '', title: input.policyType };
    const beforeBody = String(current.body || '');
    if (beforeBody.trim() === input.body.trim()) {
      throw new CommerceActionError('ACTION_ALREADY_APPLIED', `${input.policyType} already matches this exact policy text.`);
    }
    data = {
      organization_id: context.organizationId,
      store_id: store.id,
      requested_by_user_id: context.userId,
      action_type: ACTION_SHOP_POLICY_PUBLISH,
      resource_id: input.policyType,
      idempotency_key: input.idempotencyKey,
      request_hash: requestHash,
      input_json: {
        policy_type: input.policyType,
        body: input.body,
      },
      preview_json: {
        title: `Publish ${input.policyType.toLowerCase().replaceAll('_', ' ')}`,
        before: { policy_type: input.policyType, body: beforeBody, length: beforeBody.length },
        after: { policy_type: input.policyType, body: input.body, length: input.body.length },
        read_at: now.toISOString(),
      },
      rollback_json: {
        policy_type: input.policyType,
        body: beforeBody,
      },
      status: 'awaiting_confirmation',
      confirmation_expires_at: new Date(now.getTime() + PREVIEW_TTL_MS),
      created_at: now,
      updated_at: now,
    };
  }

  try {
    return await db.$transaction(async tx => {
      const row = await tx.commerce_action_requests.create({ data });
      await audit(tx, row, 'commerce_action_preview_created', { confirmation_expires_at: data.confirmation_expires_at });
      return publicAction(row);
    });
  } catch (error) {
    if (error?.code === 'P2002') {
      const raced = await db.commerce_action_requests.findFirst({ where: { organization_id: context.organizationId, idempotency_key: input.idempotencyKey } });
      if (raced?.request_hash === requestHash) return publicAction(raced);
      if (raced) throw new CommerceActionError('IDEMPOTENCY_KEY_REUSED', 'This idempotency key already belongs to a different action request.');
    }
    throw error;
  }
}

function requireMutationGate(deps) {
  if (!actionsEnabled(deps.env)) throw new CommerceActionError('COMMERCE_ACTIONS_DISABLED', 'Shopify mutations are disabled by the production action gate.', 503);
}

async function confirmAction(id, body, context, deps = {}) {
  const db = deps.db || defaultDb;
  const row = await actionForOrganization(db, id, context.organizationId);
  if (['executed', 'execution_uncertain'].includes(row.status) && safeEqual(body?.confirmation_hash, row.request_hash)) return publicAction(row);
  assertConfirmation(row, body?.confirmation_hash);
  requireMutationGate(deps);
  const store = await storeForOrganization(db, row.store_id, context.organizationId);

  if (row.action_type === ACTION_PRODUCT_DESCRIPTION) {
    await shopify.requireLiveScope(store, 'write_products', deps.graphql);
    const before = await shopify.readProduct(store, row.resource_id, deps.graphql);
    assertCurrentDescription(before, row.rollback_json?.description);
    const executing = await transition(db, row, 'awaiting_confirmation', 'executing', { confirmed_at: new Date() }, 'commerce_action_confirmed');
    try {
      const product = await shopify.updateProductDescription(store, row.resource_id, row.input_json.description, deps.graphql);
      return publicAction(await transition(db, executing, 'executing', 'executed', {
        executed_at: new Date(), provider_result: { product_id: product.id, provider: 'shopify', verified_response: true }, error_code: null,
      }));
    } catch (error) {
      const rejected = error instanceof CommerceActionError && error.code === 'SHOPIFY_PRODUCT_UPDATE_REJECTED';
      return publicAction(await transition(db, executing, 'executing', rejected ? 'failed' : 'execution_uncertain', { error_code: safeErrorCode(error) }));
    }
  }

  if (row.action_type === ACTION_URL_REDIRECT_CREATE) {
    await shopify.requireLiveScope(store, 'write_online_store_navigation', deps.graphql);
    const executing = await transition(db, row, 'awaiting_confirmation', 'executing', { confirmed_at: new Date() }, 'commerce_action_confirmed');
    try {
      const created = await shopify.createUrlRedirect(store, row.input_json.path, row.input_json.target, deps.graphql);
      return publicAction(await transition(db, executing, 'executing', 'executed', {
        executed_at: new Date(),
        rollback_json: { ...(row.rollback_json || {}), redirect_id: created.id },
        provider_result: { redirect_id: created.id, path: created.path, target: created.target, provider: 'shopify', verified_response: true },
        error_code: null,
      }));
    } catch (error) {
      const rejected = error instanceof CommerceActionError && error.code === 'SHOPIFY_REDIRECT_CREATE_REJECTED';
      return publicAction(await transition(db, executing, 'executing', rejected ? 'failed' : 'execution_uncertain', { error_code: safeErrorCode(error) }));
    }
  }

  if (row.action_type === ACTION_DISCOUNT_CODE_DEACTIVATE) {
    await shopify.requireLiveScope(store, 'write_discounts', deps.graphql);
    const current = await shopify.readDiscountNode(store, row.resource_id, deps.graphql);
    if (current.status !== 'ACTIVE') {
      throw new CommerceActionError('DISCOUNT_CHANGED_SINCE_PREVIEW', 'The discount state changed after the preview was created.', 409);
    }
    const executing = await transition(db, row, 'awaiting_confirmation', 'executing', { confirmed_at: new Date() }, 'commerce_action_confirmed');
    try {
      const deactivated = await shopify.deactivateDiscountCode(store, row.resource_id, deps.graphql);
      return publicAction(await transition(db, executing, 'executing', 'executed', {
        executed_at: new Date(),
        provider_result: { discount_id: deactivated.id, provider: 'shopify', verified_response: true },
        error_code: null,
      }));
    } catch (error) {
      const rejected = error instanceof CommerceActionError && error.code === 'SHOPIFY_DISCOUNT_UPDATE_REJECTED';
      return publicAction(await transition(db, executing, 'executing', rejected ? 'failed' : 'execution_uncertain', { error_code: safeErrorCode(error) }));
    }
  }

  if (row.action_type === ACTION_DISCOUNT_CODE_HARDEN) {
    await shopify.requireLiveScope(store, 'write_discounts', deps.graphql);
    const current = await shopify.readDiscountNode(store, row.resource_id, deps.graphql);
    const desiredGuardrails = row.input_json?.guardrails || {};
    const expectedBefore = row.rollback_json?.guardrails || {};
    if (!guardrailsEqual(extractDiscountGuardrailSnapshot(current, desiredGuardrails), expectedBefore)) {
      throw new CommerceActionError('DISCOUNT_CHANGED_SINCE_PREVIEW', 'The discount guardrails changed after the preview was created. Create a fresh preview.', 409);
    }
    const executing = await transition(db, row, 'awaiting_confirmation', 'executing', { confirmed_at: new Date() }, 'commerce_action_confirmed');
    try {
      const updated = await shopify.updateDiscountCodeGuardrails(
        store,
        row.resource_id,
        row.input_json?.typename || current.typename,
        desiredGuardrails,
        deps.graphql,
      );
      return publicAction(await transition(db, executing, 'executing', 'executed', {
        executed_at: new Date(),
        provider_result: {
          discount_id: updated.id || row.resource_id,
          guardrails: desiredGuardrails,
          provider: 'shopify',
          verified_response: true,
        },
        error_code: null,
      }));
    } catch (error) {
      const rejected = error instanceof CommerceActionError && error.code === 'SHOPIFY_DISCOUNT_UPDATE_REJECTED';
      return publicAction(await transition(db, executing, 'executing', rejected ? 'failed' : 'execution_uncertain', { error_code: safeErrorCode(error) }));
    }
  }

  if (row.action_type === ACTION_CHECKOUT_RECOVERY_TRIGGER) {
    const prevStates = Array.isArray(row.rollback_json?.previous_cart_states) ? row.rollback_json.previous_cart_states : [];
    const targetCartIds = prevStates.map(s => s.id);
    const currentCarts = await loadOpenCartsForRecovery(db, store.id, targetCartIds);
    const unrecovered = currentCarts.filter(c => c.recovered_at === null && c.status !== 'recovered');
    if (!unrecovered.length) {
      throw new CommerceActionError('CHECKOUT_RECOVERY_CHANGED_SINCE_PREVIEW', 'Targeted checkouts already recovered or changed after preview.', 409);
    }
    const deliveryMode = row.input_json?.delivery_mode || 'revluma_sequence';
    if ((deliveryMode === 'klaviyo_webhook' || deliveryMode === 'shopify_flow') && row.input_json?.destination_url && !deps.skipDnsCheck) {
      await assertPublicWebhookUrl(row.input_json.destination_url, deps.lookup);
    }

    const executing = await transition(db, row, 'awaiting_confirmation', 'executing', { confirmed_at: new Date() }, 'commerce_action_confirmed');
    try {
      let sequenceId = row.rollback_json?.previous_sequence_id || null;
      let createdSequence = false;
      const createdSendIds = [];
      let emailsDispatched = 0;
      let webhookDispatched = false;

      if (deliveryMode === 'revluma_sequence') {
        if (db?.sequences && typeof db.sequences.findFirst === 'function') {
          let seq = sequenceId
            ? await db.sequences.findFirst({ where: { id: sequenceId, store_id: store.id } }).catch(() => null)
            : await db.sequences.findFirst({ where: { store_id: store.id, channel: 'email' }, orderBy: { created_at: 'asc' } }).catch(() => null);
          if (!seq && typeof db.sequences.create === 'function') {
            seq = await db.sequences.create({
              data: { store_id: store.id, name: '1-Click Checkout Recovery', channel: 'email', status: 'active', delay_mins: 15 },
            });
            createdSequence = true;
          } else if (seq && seq.status !== 'active' && typeof db.sequences.update === 'function') {
            await db.sequences.update({ where: { id: seq.id }, data: { status: 'active', updated_at: new Date() } }).catch(() => {});
          }
          sequenceId = seq?.id || sequenceId;
        }
      } else if (row.input_json?.destination_url) {
        const httpPost = deps.httpPost || ((url, payload) => axios.post(url, payload, { timeout: 10000, maxRedirects: 0 }));
        await httpPost(row.input_json.destination_url, {
          event: row.input_json.flow_event_name || 'revluma_checkout_recovery_triggered',
          source: 'revluma',
          delivery_mode: deliveryMode,
          store_id: store.id,
          shop_domain: store.shop_domain,
          action_request_id: row.id,
          discount_pct: row.input_json.discount_pct || 0,
          checkouts: unrecovered.map(c => ({
            cart_id: c.id,
            checkout_id: c.source_checkout_id || null,
            checkout_token: c.source_checkout_token || null,
            recovery_url: c.recovery_url || null,
            cart_value: Number(c.cart_value || 0),
            currency: c.currency || null,
            customer_email: c.customers?.consent_email === true ? c.customers.email : null,
            customer_name: c.customers?.consent_email === true ? c.customers.full_name : null,
          })),
        });
        webhookDispatched = true;
      }

      const mailReady = typeof deps.isEmailConfigured === 'function' ? deps.isEmailConfigured() : isEmailConfigured();
      const sendMailFn = deps.sendMail || sendMail;

      for (const cart of unrecovered) {
        if (db?.abandoned_carts && typeof db.abandoned_carts.update === 'function') {
          await db.abandoned_carts.update({
            where: { id: cart.id },
            data: {
              status: 'in_sequence',
              ...(sequenceId ? { recovery_sequence_id: sequenceId } : {}),
              updated_at: new Date(),
            },
          });
        }
        if (deliveryMode === 'revluma_sequence' && sequenceId && db?.sequence_sends && typeof db.sequence_sends.create === 'function') {
          let sendStatus = 'queued';
          let sentAt = null;
          if (mailReady && cart.customers?.email && cart.customers?.consent_email === true && cart.recovery_url) {
            try {
              await sendMailFn({
                to: cart.customers.email,
                subject: `Your cart at ${store.shop_domain || 'our store'} is waiting`,
                text: `Hi ${cart.customers.full_name || 'there'}, complete your checkout here: ${cart.recovery_url}`,
              });
              sendStatus = 'sent';
              sentAt = new Date();
              emailsDispatched += 1;
            } catch {
              sendStatus = 'queued';
            }
          }
          const sendRow = await db.sequence_sends.create({
            data: {
              sequence_id: sequenceId,
              store_id: store.id,
              customer_id: cart.customer_id || null,
              external_message_id: `rev-action:${row.id}:${cart.id}`,
              channel: 'email',
              status: sendStatus,
              sent_at: sentAt,
              metadata: {
                action_request_id: row.id,
                abandoned_cart_id: cart.id,
                checkout_token: cart.source_checkout_token || null,
              },
            },
          }).catch(() => null);
          if (sendRow?.id) createdSendIds.push(sendRow.id);
        }
      }

      return publicAction(await transition(db, executing, 'executing', 'executed', {
        executed_at: new Date(),
        rollback_json: {
          ...(row.rollback_json || {}),
          created_sequence_id: createdSequence ? sequenceId : null,
          sequence_id: sequenceId,
          created_send_ids: createdSendIds,
        },
        provider_result: {
          delivery_mode: deliveryMode,
          sequence_id: sequenceId,
          queued_cart_ids: unrecovered.map(c => c.id),
          created_send_ids: createdSendIds,
          emails_dispatched: emailsDispatched,
          webhook_dispatched: webhookDispatched,
          provider: deliveryMode === 'revluma_sequence' ? 'revluma' : deliveryMode,
          verified_response: true,
        },
        error_code: null,
      }));
    } catch (error) {
      return publicAction(await transition(db, executing, 'executing', 'failed', { error_code: safeErrorCode(error) }));
    }
  }

  if (row.action_type === ACTION_PRODUCT_VISIBILITY) {
    await shopify.requireLiveScope(store, 'write_products', deps.graphql);
    const current = await shopify.readProductVisibility(store, row.resource_id, deps.graphql);
    const expectedStatus = row.rollback_json?.status;
    const expectedTags = row.rollback_json?.tags || [];
    if (current.status !== expectedStatus || !tagsEqual(current.tags, expectedTags)) {
      throw new CommerceActionError('PRODUCT_CHANGED_SINCE_PREVIEW', 'The product status or tags changed after preview. Refresh preview before applying.', 409);
    }
    const executing = await transition(db, row, 'awaiting_confirmation', 'executing', { confirmed_at: new Date() }, 'commerce_action_confirmed');
    try {
      const patch = row.input_json.mode === 'set_draft'
        ? { status: 'DRAFT' }
        : { tags: row.input_json.after_tags };
      const updated = await shopify.updateProductVisibility(store, row.resource_id, patch, deps.graphql);
      return publicAction(await transition(db, executing, 'executing', 'executed', {
        executed_at: new Date(),
        provider_result: {
          product_id: updated.id,
          status: updated.status,
          tags: updated.tags,
          provider: 'shopify',
          verified_response: true,
        },
        error_code: null,
      }));
    } catch (error) {
      const rejected = error instanceof CommerceActionError && error.code === 'SHOPIFY_PRODUCT_UPDATE_REJECTED';
      return publicAction(await transition(db, executing, 'executing', rejected ? 'failed' : 'execution_uncertain', { error_code: safeErrorCode(error) }));
    }
  }

  if (row.action_type === ACTION_SHOP_POLICY_PUBLISH) {
    await shopify.requireLiveScope(store, 'write_legal_policies', deps.graphql);
    const policies = await shopify.readShopPolicies(store, deps.graphql);
    const current = policies.find(p => p.type === row.resource_id) || { body: '' };
    if (String(current.body || '') !== String(row.rollback_json?.body || '')) {
      throw new CommerceActionError('POLICY_CHANGED_SINCE_PREVIEW', 'This Shopify legal policy changed after preview. Refresh preview before publishing.', 409);
    }
    const executing = await transition(db, row, 'awaiting_confirmation', 'executing', { confirmed_at: new Date() }, 'commerce_action_confirmed');
    try {
      const updated = await shopify.updateShopPolicy(store, row.resource_id, row.input_json.body, deps.graphql);
      return publicAction(await transition(db, executing, 'executing', 'executed', {
        executed_at: new Date(),
        provider_result: {
          policy_type: updated.type,
          url: updated.url || null,
          length: updated.body.length,
          provider: 'shopify',
          verified_response: true,
        },
        error_code: null,
      }));
    } catch (error) {
      const rejected = error instanceof CommerceActionError && error.code === 'SHOPIFY_POLICY_UPDATE_REJECTED';
      return publicAction(await transition(db, executing, 'executing', rejected ? 'failed' : 'execution_uncertain', { error_code: safeErrorCode(error) }));
    }
  }

  throw new CommerceActionError('UNSUPPORTED_ACTION_TYPE', 'This action cannot be executed.', 400);
}

async function rollbackAction(id, body, context, deps = {}) {
  const db = deps.db || defaultDb;
  const row = await actionForOrganization(db, id, context.organizationId);
  if (!safeEqual(body?.confirmation_hash, row.request_hash)) throw new CommerceActionError('CONFIRMATION_HASH_MISMATCH', 'The rollback confirmation does not match this action.', 400);
  if (['rolled_back', 'rollback_uncertain'].includes(row.status)) return publicAction(row);
  if (!['executed', 'rollback_failed'].includes(row.status)) throw new CommerceActionError('ACTION_NOT_ROLLBACKABLE', 'Only a successfully executed action with a verified current state can be rolled back.');
  requireMutationGate(deps);
  const store = await storeForOrganization(db, row.store_id, context.organizationId);

  if (row.action_type === ACTION_PRODUCT_DESCRIPTION) {
    await shopify.requireLiveScope(store, 'write_products', deps.graphql);
    const current = await shopify.readProduct(store, row.resource_id, deps.graphql);
    assertCurrentDescription(current, row.input_json?.description, 'PRODUCT_CHANGED_SINCE_EXECUTION');
    const rollingBack = await transition(db, row, row.status, 'rolling_back', {}, 'commerce_action_rollback_started');
    try {
      const product = await shopify.updateProductDescription(store, row.resource_id, row.rollback_json.description, deps.graphql);
      return publicAction(await transition(db, rollingBack, 'rolling_back', 'rolled_back', {
        rolled_back_at: new Date(), provider_result: { product_id: product.id, provider: 'shopify', verified_response: true, rolled_back: true }, error_code: null,
      }));
    } catch (error) {
      const rejected = error instanceof CommerceActionError && error.code === 'SHOPIFY_PRODUCT_UPDATE_REJECTED';
      return publicAction(await transition(db, rollingBack, 'rolling_back', rejected ? 'rollback_failed' : 'rollback_uncertain', { error_code: safeErrorCode(error) }));
    }
  }

  if (row.action_type === ACTION_URL_REDIRECT_CREATE) {
    await shopify.requireLiveScope(store, 'write_online_store_navigation', deps.graphql);
    const redirectId = row.rollback_json?.redirect_id || row.provider_result?.redirect_id;
    if (!redirectId) throw new CommerceActionError('ACTION_NOT_ROLLBACKABLE', 'No created Shopify redirect ID is recorded for rollback.');
    const rollingBack = await transition(db, row, row.status, 'rolling_back', {}, 'commerce_action_rollback_started');
    try {
      const deleted = await shopify.deleteUrlRedirect(store, redirectId, deps.graphql);
      return publicAction(await transition(db, rollingBack, 'rolling_back', 'rolled_back', {
        rolled_back_at: new Date(),
        provider_result: { deleted_redirect_id: deleted.deletedUrlRedirectId, provider: 'shopify', verified_response: true, rolled_back: true },
        error_code: null,
      }));
    } catch (error) {
      const rejected = error instanceof CommerceActionError && error.code === 'SHOPIFY_REDIRECT_DELETE_REJECTED';
      return publicAction(await transition(db, rollingBack, 'rolling_back', rejected ? 'rollback_failed' : 'rollback_uncertain', { error_code: safeErrorCode(error) }));
    }
  }

  if (row.action_type === ACTION_DISCOUNT_CODE_DEACTIVATE) {
    await shopify.requireLiveScope(store, 'write_discounts', deps.graphql);
    const rollingBack = await transition(db, row, row.status, 'rolling_back', {}, 'commerce_action_rollback_started');
    try {
      const restored = await shopify.activateDiscountCode(store, row.resource_id, deps.graphql);
      return publicAction(await transition(db, rollingBack, 'rolling_back', 'rolled_back', {
        rolled_back_at: new Date(),
        provider_result: { discount_id: restored.id, provider: 'shopify', verified_response: true, rolled_back: true },
        error_code: null,
      }));
    } catch (error) {
      const rejected = error instanceof CommerceActionError && error.code === 'SHOPIFY_DISCOUNT_UPDATE_REJECTED';
      return publicAction(await transition(db, rollingBack, 'rolling_back', rejected ? 'rollback_failed' : 'rollback_uncertain', { error_code: safeErrorCode(error) }));
    }
  }

  if (row.action_type === ACTION_DISCOUNT_CODE_HARDEN) {
    await shopify.requireLiveScope(store, 'write_discounts', deps.graphql);
    const current = await shopify.readDiscountNode(store, row.resource_id, deps.graphql);
    const desiredGuardrails = row.input_json?.guardrails || {};
    const rollbackGuardrails = row.rollback_json?.guardrails || {};
    if (!guardrailsEqual(extractDiscountGuardrailSnapshot(current, desiredGuardrails), desiredGuardrails)) {
      throw new CommerceActionError('DISCOUNT_CHANGED_SINCE_EXECUTION', 'The discount guardrails were edited after execution. Review manually before rolling back.', 409);
    }
    const rollingBack = await transition(db, row, row.status, 'rolling_back', {}, 'commerce_action_rollback_started');
    try {
      const restored = await shopify.updateDiscountCodeGuardrails(
        store,
        row.resource_id,
        row.rollback_json?.typename || row.input_json?.typename || current.typename,
        rollbackGuardrails,
        deps.graphql,
      );
      return publicAction(await transition(db, rollingBack, 'rolling_back', 'rolled_back', {
        rolled_back_at: new Date(),
        provider_result: {
          discount_id: restored.id || row.resource_id,
          guardrails: rollbackGuardrails,
          provider: 'shopify',
          verified_response: true,
          rolled_back: true,
        },
        error_code: null,
      }));
    } catch (error) {
      const rejected = error instanceof CommerceActionError && error.code === 'SHOPIFY_DISCOUNT_UPDATE_REJECTED';
      return publicAction(await transition(db, rollingBack, 'rolling_back', rejected ? 'rollback_failed' : 'rollback_uncertain', { error_code: safeErrorCode(error) }));
    }
  }

  if (row.action_type === ACTION_CHECKOUT_RECOVERY_TRIGGER) {
    const rollingBack = await transition(db, row, row.status, 'rolling_back', {}, 'commerce_action_rollback_started');
    try {
      const prevStates = Array.isArray(row.rollback_json?.previous_cart_states) ? row.rollback_json.previous_cart_states : [];
      let restoredCount = 0;
      for (const prev of prevStates) {
        if (!db?.abandoned_carts || typeof db.abandoned_carts.updateMany !== 'function') break;
        const res = await db.abandoned_carts.updateMany({
          where: { id: prev.id, store_id: store.id, recovered_at: null, status: { not: 'recovered' } },
          data: { status: prev.status || 'abandoned', recovery_sequence_id: prev.recovery_sequence_id || null, updated_at: new Date() },
        });
        restoredCount += Number(res?.count || 0);
      }
      const sendIds = Array.isArray(row.rollback_json?.created_send_ids) ? row.rollback_json.created_send_ids : [];
      if (sendIds.length && db?.sequence_sends && typeof db.sequence_sends.updateMany === 'function') {
        await db.sequence_sends.updateMany({
          where: { id: { in: sendIds }, status: 'queued' },
          data: { status: 'cancelled', updated_at: new Date() },
        }).catch(() => {});
      }
      const seqId = row.rollback_json?.sequence_id || row.rollback_json?.created_sequence_id;
      if (seqId && db?.sequences && typeof db.sequences.update === 'function') {
        const revertStatus = row.rollback_json?.created_sequence_id
          ? 'paused'
          : (row.rollback_json?.previous_sequence_status || 'paused');
        await db.sequences.update({
          where: { id: seqId },
          data: { status: revertStatus, updated_at: new Date() },
        }).catch(() => {});
      }
      return publicAction(await transition(db, rollingBack, 'rolling_back', 'rolled_back', {
        rolled_back_at: new Date(),
        provider_result: { restored_carts_count: restoredCount, provider: 'revluma', verified_response: true, rolled_back: true },
        error_code: null,
      }));
    } catch (error) {
      return publicAction(await transition(db, rollingBack, 'rolling_back', 'rollback_failed', { error_code: safeErrorCode(error) }));
    }
  }

  if (row.action_type === ACTION_PRODUCT_VISIBILITY) {
    await shopify.requireLiveScope(store, 'write_products', deps.graphql);
    const current = await shopify.readProductVisibility(store, row.resource_id, deps.graphql);
    if (row.input_json.mode === 'set_draft' && current.status !== 'DRAFT') {
      throw new CommerceActionError('PRODUCT_CHANGED_SINCE_EXECUTION', 'Product status changed after execution. Review manually before rolling back.', 409);
    }
    if (row.input_json.mode === 'add_stockout_tag' && !tagsEqual(current.tags, row.input_json.after_tags)) {
      throw new CommerceActionError('PRODUCT_CHANGED_SINCE_EXECUTION', 'Product tags changed after execution. Review manually before rolling back.', 409);
    }
    const rollingBack = await transition(db, row, row.status, 'rolling_back', {}, 'commerce_action_rollback_started');
    try {
      const patch = row.rollback_json.mode === 'set_draft'
        ? { status: row.rollback_json.status }
        : { tags: row.rollback_json.tags };
      const restored = await shopify.updateProductVisibility(store, row.resource_id, patch, deps.graphql);
      return publicAction(await transition(db, rollingBack, 'rolling_back', 'rolled_back', {
        rolled_back_at: new Date(),
        provider_result: { product_id: restored.id, status: restored.status, tags: restored.tags, provider: 'shopify', verified_response: true, rolled_back: true },
        error_code: null,
      }));
    } catch (error) {
      const rejected = error instanceof CommerceActionError && error.code === 'SHOPIFY_PRODUCT_UPDATE_REJECTED';
      return publicAction(await transition(db, rollingBack, 'rolling_back', rejected ? 'rollback_failed' : 'rollback_uncertain', { error_code: safeErrorCode(error) }));
    }
  }

  if (row.action_type === ACTION_SHOP_POLICY_PUBLISH) {
    await shopify.requireLiveScope(store, 'write_legal_policies', deps.graphql);
    const policies = await shopify.readShopPolicies(store, deps.graphql);
    const current = policies.find(p => p.type === row.resource_id) || { body: '' };
    if (String(current.body || '') !== String(row.input_json?.body || '')) {
      throw new CommerceActionError('POLICY_CHANGED_SINCE_EXECUTION', 'This Shopify legal policy was edited after execution. Review manually before rolling back.', 409);
    }
    const rollingBack = await transition(db, row, row.status, 'rolling_back', {}, 'commerce_action_rollback_started');
    try {
      const restored = await shopify.updateShopPolicy(store, row.resource_id, String(row.rollback_json?.body || ''), deps.graphql);
      return publicAction(await transition(db, rollingBack, 'rolling_back', 'rolled_back', {
        rolled_back_at: new Date(),
        provider_result: { policy_type: restored.type, length: restored.body.length, provider: 'shopify', verified_response: true, rolled_back: true },
        error_code: null,
      }));
    } catch (error) {
      const rejected = error instanceof CommerceActionError && error.code === 'SHOPIFY_POLICY_UPDATE_REJECTED';
      return publicAction(await transition(db, rollingBack, 'rolling_back', rejected ? 'rollback_failed' : 'rollback_uncertain', { error_code: safeErrorCode(error) }));
    }
  }

  throw new CommerceActionError('UNSUPPORTED_ACTION_TYPE', 'This action cannot be rolled back.', 400);
}

async function reconcileAction(id, context, deps = {}) {
  const db = deps.db || defaultDb;
  const row = await actionForOrganization(db, id, context.organizationId);
  const staleExecuting = ['executing', 'rolling_back'].includes(row.status) && new Date(row.updated_at).getTime() <= Date.now() - STALE_EXECUTION_MS;
  if (['executing', 'rolling_back'].includes(row.status) && !staleExecuting) {
    throw new CommerceActionError('ACTION_STILL_IN_PROGRESS', 'The action may still be running. Reconciliation is allowed after five minutes without a state update.');
  }
  if (!['execution_uncertain', 'rollback_uncertain'].includes(row.status) && !staleExecuting) return publicAction(row);
  const store = await storeForOrganization(db, row.store_id, context.organizationId);
  if (row.action_type === ACTION_URL_REDIRECT_CREATE) {
    await shopify.requireLiveScope(store, 'read_online_store_navigation', deps.graphql);
    const found = await shopify.findUrlRedirectByPath(store, row.input_json?.path, deps.graphql);
    const existsTargetMatch = found && found.target === row.input_json?.target;
    let nextStatus = 'reconciliation_conflict';
    if (['execution_uncertain', 'executing'].includes(row.status)) {
      nextStatus = existsTargetMatch ? 'executed' : (!found ? 'failed' : 'reconciliation_conflict');
    } else {
      nextStatus = !existsTargetMatch ? 'rolled_back' : 'executed';
    }
    if (nextStatus === 'reconciliation_conflict') throw new CommerceActionError('ACTION_RECONCILIATION_CONFLICT', 'The URL redirect state differs from the preview. Review manually.');
    return publicAction(await transition(db, row, row.status, nextStatus, {
      ...(nextStatus === 'executed' ? { executed_at: new Date(), rollback_json: { ...(row.rollback_json || {}), redirect_id: found?.id || row.rollback_json?.redirect_id } } : {}),
      ...(nextStatus === 'rolled_back' ? { rolled_back_at: new Date() } : {}),
      provider_result: { redirect_id: found?.id || null, provider: 'shopify', verified_by_reconciliation: true },
      error_code: null,
    }, 'commerce_action_reconciled'));
  }

  if (row.action_type === ACTION_DISCOUNT_CODE_HARDEN) {
    await shopify.requireLiveScope(store, 'read_discounts', deps.graphql);
    const current = await shopify.readDiscountNode(store, row.resource_id, deps.graphql);
    const desired = row.input_json?.guardrails || {};
    const original = row.rollback_json?.guardrails || {};
    const liveSnap = extractDiscountGuardrailSnapshot(current, desired);
    let nextStatus = 'reconciliation_conflict';
    if (['execution_uncertain', 'executing'].includes(row.status)) {
      if (guardrailsEqual(liveSnap, desired)) nextStatus = 'executed';
      else if (guardrailsEqual(liveSnap, original)) nextStatus = 'failed';
    } else {
      if (guardrailsEqual(liveSnap, original)) nextStatus = 'rolled_back';
      else if (guardrailsEqual(liveSnap, desired)) nextStatus = 'executed';
    }
    if (nextStatus === 'reconciliation_conflict') {
      throw new CommerceActionError('ACTION_RECONCILIATION_CONFLICT', 'The discount guardrails differ from both preview and prior state. Review manually.');
    }
    return publicAction(await transition(db, row, row.status, nextStatus, {
      ...(nextStatus === 'executed' ? { executed_at: new Date() } : {}),
      ...(nextStatus === 'rolled_back' ? { rolled_back_at: new Date() } : {}),
      provider_result: { discount_id: current.id, guardrails: liveSnap, provider: 'shopify', verified_by_reconciliation: true },
      error_code: null,
    }, 'commerce_action_reconciled'));
  }

  if (row.action_type === ACTION_DISCOUNT_CODE_DEACTIVATE) {
    await shopify.requireLiveScope(store, 'read_discounts', deps.graphql);
    const current = await shopify.readDiscountNode(store, row.resource_id, deps.graphql);
    let nextStatus = 'reconciliation_conflict';
    if (['execution_uncertain', 'executing'].includes(row.status)) {
      nextStatus = current.status !== 'ACTIVE' ? 'executed' : 'failed';
    } else {
      nextStatus = current.status === 'ACTIVE' ? 'rolled_back' : 'executed';
    }
    return publicAction(await transition(db, row, row.status, nextStatus, {
      ...(nextStatus === 'executed' ? { executed_at: new Date() } : {}),
      ...(nextStatus === 'rolled_back' ? { rolled_back_at: new Date() } : {}),
      provider_result: { discount_id: current.id, status: current.status, provider: 'shopify', verified_by_reconciliation: true },
      error_code: null,
    }, 'commerce_action_reconciled'));
  }

  if (row.action_type === ACTION_PRODUCT_VISIBILITY) {
    await shopify.requireLiveScope(store, 'read_products', deps.graphql);
    const current = await shopify.readProductVisibility(store, row.resource_id, deps.graphql);
    const matchesTarget = row.input_json.mode === 'set_draft'
      ? current.status === 'DRAFT'
      : tagsEqual(current.tags, row.input_json.after_tags);
    const matchesOriginal = row.input_json.mode === 'set_draft'
      ? current.status === row.rollback_json?.status
      : tagsEqual(current.tags, row.rollback_json?.tags);
    let nextStatus = 'reconciliation_conflict';
    if (['execution_uncertain', 'executing'].includes(row.status)) {
      nextStatus = matchesTarget ? 'executed' : (matchesOriginal ? 'failed' : 'reconciliation_conflict');
    } else {
      nextStatus = matchesOriginal ? 'rolled_back' : (matchesTarget ? 'executed' : 'reconciliation_conflict');
    }
    if (nextStatus === 'reconciliation_conflict') throw new CommerceActionError('ACTION_RECONCILIATION_CONFLICT', 'Product visibility state differs from preview and rollback state.');
    return publicAction(await transition(db, row, row.status, nextStatus, {
      ...(nextStatus === 'executed' ? { executed_at: new Date() } : {}),
      ...(nextStatus === 'rolled_back' ? { rolled_back_at: new Date() } : {}),
      provider_result: { product_id: current.id, status: current.status, tags: current.tags, provider: 'shopify', verified_by_reconciliation: true },
      error_code: null,
    }, 'commerce_action_reconciled'));
  }

  if (row.action_type === ACTION_SHOP_POLICY_PUBLISH) {
    await shopify.requireLiveScope(store, 'read_legal_policies', deps.graphql);
    const policies = await shopify.readShopPolicies(store, deps.graphql);
    const current = policies.find(p => p.type === row.resource_id) || { body: '' };
    const bodyNow = String(current.body || '');
    const desired = String(row.input_json?.body || '');
    const original = String(row.rollback_json?.body || '');
    let nextStatus = 'reconciliation_conflict';
    if (['execution_uncertain', 'executing'].includes(row.status)) {
      nextStatus = bodyNow === desired ? 'executed' : (bodyNow === original ? 'failed' : 'reconciliation_conflict');
    } else {
      nextStatus = bodyNow === original ? 'rolled_back' : (bodyNow === desired ? 'executed' : 'reconciliation_conflict');
    }
    if (nextStatus === 'reconciliation_conflict') throw new CommerceActionError('ACTION_RECONCILIATION_CONFLICT', 'Policy body differs from preview and prior text.');
    return publicAction(await transition(db, row, row.status, nextStatus, {
      ...(nextStatus === 'executed' ? { executed_at: new Date() } : {}),
      ...(nextStatus === 'rolled_back' ? { rolled_back_at: new Date() } : {}),
      provider_result: { policy_type: row.resource_id, length: bodyNow.length, provider: 'shopify', verified_by_reconciliation: true },
      error_code: null,
    }, 'commerce_action_reconciled'));
  }

  if (row.action_type === ACTION_CHECKOUT_RECOVERY_TRIGGER) {
    const prevStates = Array.isArray(row.rollback_json?.previous_cart_states) ? row.rollback_json.previous_cart_states : [];
    const cartsNow = await loadOpenCartsForRecovery(db, store.id, prevStates.map(p => p.id));
    const allQueued = prevStates.length > 0 && cartsNow.some(c => c.status === 'in_sequence');
    const nextStatus = ['execution_uncertain', 'executing'].includes(row.status)
      ? (allQueued ? 'executed' : 'failed')
      : (allQueued ? 'executed' : 'rolled_back');
    return publicAction(await transition(db, row, row.status, nextStatus, {
      ...(nextStatus === 'executed' ? { executed_at: new Date() } : {}),
      ...(nextStatus === 'rolled_back' ? { rolled_back_at: new Date() } : {}),
      provider_result: { verified_by_reconciliation: true, provider: 'revluma' },
      error_code: null,
    }, 'commerce_action_reconciled'));
  }

  await shopify.requireLiveScope(store, 'read_products', deps.graphql);
  const product = await shopify.readProduct(store, row.resource_id, deps.graphql);
  const desired = String(row.input_json?.description || '');
  const original = String(row.rollback_json?.description || '');
  const current = String(product.description || '');
  let nextStatus = 'reconciliation_conflict';
  if (['execution_uncertain', 'executing'].includes(row.status)) {
    if (current === desired) nextStatus = 'executed';
    else if (current === original) nextStatus = 'failed';
  } else {
    if (current === original) nextStatus = 'rolled_back';
    else if (current === desired) nextStatus = 'executed';
  }
  if (nextStatus === 'reconciliation_conflict') throw new CommerceActionError('ACTION_RECONCILIATION_CONFLICT', 'The product has an unexpected description. Review it manually; no automatic rollback was attempted.');
  return publicAction(await transition(db, row, row.status, nextStatus, {
    ...(nextStatus === 'executed' ? { executed_at: new Date() } : {}),
    ...(nextStatus === 'rolled_back' ? { rolled_back_at: new Date() } : {}),
    provider_result: { product_id: product.id, provider: 'shopify', verified_by_reconciliation: true }, error_code: null,
  }, 'commerce_action_reconciled'));
}

async function getAction(id, context, deps = {}) { return publicAction(await actionForOrganization(deps.db || defaultDb, id, context.organizationId)); }
async function listActions(context, deps = {}) {
  const rows = await (deps.db || defaultDb).commerce_action_requests.findMany({ where: { organization_id: context.organizationId }, orderBy: { created_at: 'desc' }, take: 50 });
  return rows.map(publicAction);
}

async function fetchNormalizedStoreProducts(db, storeId) {
  if (!db?.products || typeof db.products.findMany !== 'function') return [];
  let raw = [];
  try {
    raw = await db.products.findMany({
      where: { store_id: storeId },
      select: {
        id: true,
        external_id: true,
        name: true,
        slug: true,
        description: true,
        status: true,
        stock_status: true,
        stock_quantity: true,
        type: true,
        total_sales: true,
        updated_at: true,
      },
      orderBy: { updated_at: 'desc' },
      take: 100,
    });
  } catch {
    raw = await db.products.findMany({
      where: { store_id: storeId },
      take: 100,
    }).catch(() => []);
  }
  return (Array.isArray(raw) ? raw : []).map(normalizeProductRecord).filter(Boolean);
}

/**
 * Generates grounded, non-fabricated 1-click fix suggestions matched to a
 * store's open findings & synced Shopify records across all 5 deterministic
 * fix categories. Never creates or mutates rows.
 */
async function suggestActions(context, { findingId = null } = {}, deps = {}) {
  const db = deps.db || defaultDb;
  const stores = await db.stores.findMany({
    where: { organization_id: context.organizationId, platform: 'shopify', access_token: { not: null } },
    select: { id: true, shop_domain: true, granted_scopes: true },
    orderBy: { created_at: 'desc' },
    take: 5,
  }).catch(() => []);
  const primaryStore = stores[0] || null;
  if (!primaryStore) {
    return {
      actions_enabled: actionsEnabled(deps.env),
      store_id: null,
      write_capabilities: {
        product_update_description: false,
        url_redirect_create: false,
        discount_code_deactivate: false,
        discount_code_harden: false,
        checkout_recovery_trigger: false,
        product_visibility_update: false,
        shop_policy_publish: false,
      },
      suggestions: [],
      verified_ledger: await buildVerifiedValueLedger(db, context.organizationId, {}),
    };
  }

  const scopes = new Set(String(primaryStore.granted_scopes || '').split(',').map(s => s.trim()).filter(Boolean));
  const writeCapabilities = {
    product_update_description: scopes.has('write_products'),
    url_redirect_create: scopes.has('write_online_store_navigation'),
    discount_code_deactivate: scopes.has('write_discounts'),
    discount_code_harden: scopes.has('write_discounts'),
    checkout_recovery_trigger: true,
    product_visibility_update: scopes.has('write_products'),
    shop_policy_publish: scopes.has('write_legal_policies'),
  };

  const [openFindings, products, resourceRecords, openCarts, ledger] = await Promise.all([
    db.intelligence_findings.findMany({
      where: {
        organization_id: context.organizationId,
        status: 'open',
        ...(findingId ? { id: findingId } : {}),
      },
      orderBy: { detected_at: 'desc' },
      take: 25,
      select: { id: true, type: true, title: true, evidence: true, store_id: true },
    }).catch(() => []),
    fetchNormalizedStoreProducts(db, primaryStore.id),
    db?.commerce_resource_records && typeof db.commerce_resource_records.findMany === 'function'
      ? db.commerce_resource_records.findMany({
          where: {
            store_id: primaryStore.id,
            resource_id: { in: ['discount-nodes', 'collections', 'shop.policies'] },
            active: true,
          },
          select: { resource_id: true, source_id: true, payload: true },
          take: 150,
        }).catch(() => [])
      : [],
    loadOpenCartsForRecovery(db, primaryStore.id),
    buildVerifiedValueLedger(db, context.organizationId, { storeId: primaryStore.id }),
  ]);

  // Fallback for test mocks that ignore `{ in: [...] }` filter and filter on `where.resource_id === '...'`
  let discountRecords = (resourceRecords || []).filter(r => r.resource_id === 'discount-nodes' || (!r.resource_id && r.payload?.discount));
  let collectionRecords = (resourceRecords || []).filter(r => r.resource_id === 'collections');
  let policyRecords = (resourceRecords || []).filter(r => r.resource_id === 'shop.policies');

  if (!resourceRecords.length && db?.commerce_resource_records && typeof db.commerce_resource_records.findMany === 'function') {
    const [dRows, cRows, pRows] = await Promise.all([
      db.commerce_resource_records.findMany({ where: { store_id: primaryStore.id, resource_id: 'discount-nodes', active: true }, take: 50 }).catch(() => []),
      db.commerce_resource_records.findMany({ where: { store_id: primaryStore.id, resource_id: 'collections', active: true }, take: 50 }).catch(() => []),
      db.commerce_resource_records.findMany({ where: { store_id: primaryStore.id, resource_id: 'shop.policies', active: true }, take: 20 }).catch(() => []),
    ]);
    discountRecords = dRows || [];
    collectionRecords = cRows || [];
    policyRecords = pRows || [];
  }

  const activeProducts = products.filter(p => p.status === 'active' || p.status === 'publish');

  const suggestions = [];
  for (const finding of openFindings) {
    const fType = String(finding.type || '');
    const meta = (finding.evidence && typeof finding.evidence === 'object' ? finding.evidence : null)
      || (finding.metadata && typeof finding.metadata === 'object' ? finding.metadata : {});
    const storeId = finding.store_id || primaryStore.id;

    if (fType === 'product_page_content_gap') {
      const targetHandle = typeof meta.topThinProduct === 'string' ? meta.topThinProduct.toLowerCase() : null;
      const targetProd = (targetHandle ? activeProducts.find(p => p.slug.toLowerCase() === targetHandle) : null)
        || activeProducts.find(p => p.description.trim().length < 150)
        || activeProducts[0]
        || products[0]
        || null;
      if (targetProd) {
        const gid = targetProd.external_id.startsWith('gid://')
          ? targetProd.external_id
          : `gid://shopify/Product/${targetProd.external_id}`;
        const existingCopy = targetProd.description.trim();
        const proposedCopy = existingCopy
          ? `${existingCopy}\n<p><strong>Verified buyer checklist:</strong> Fast dispatch, tracked fulfillment, and clear sizing/care details before checkout.</p>`
          : `<p><strong>${targetProd.name || 'Featured item'}</strong></p><ul><li>Verified specs & material details included before checkout</li><li>Tracked shipping and clear return policy guaranteed</li></ul>`;
        suggestions.push({
          finding_id: finding.id,
          finding_type: fType,
          action_type: ACTION_PRODUCT_DESCRIPTION,
          label: `Upgrade product page copy for "${targetProd.name}"`,
          rationale: 'Adds clear buyer reassurance and structured specification points directly to the product description.',
          scope_required: 'write_products',
          has_write_scope: writeCapabilities.product_update_description,
          preview_payload: {
            action_type: ACTION_PRODUCT_DESCRIPTION,
            store_id: storeId,
            product_id: gid,
            description: proposedCopy,
          },
        });
      }
    }

    if (fType === 'traffic_to_unavailable_products' || fType === 'broken_internal_links') {
      const rawBroken = typeof meta.broken_path === 'string' && meta.broken_path.startsWith('/')
        ? meta.broken_path
        : typeof meta.handle === 'string' && meta.handle
          ? `/products/${meta.handle}`
          : meta.topHandle
            ? `/products/${String(meta.topHandle).replace(/^\/products\//, '')}`
            : meta.topBrokenTarget
              ? `/products/${String(meta.topBrokenTarget).replace(/^\/products\//, '')}`
              : null;
      if (rawBroken) {
        const match = findBestRedirectTarget({
          brokenPath: rawBroken,
          activeProducts,
          collections: collectionRecords,
        });
        suggestions.push({
          finding_id: finding.id,
          finding_type: fType,
          action_type: ACTION_URL_REDIRECT_CREATE,
          label: `Redirect ${rawBroken} -> ${match.target}`,
          rationale: `${match.match_reason} Eliminates dead-end 404 exits with instant rollback.`,
          scope_required: 'write_online_store_navigation',
          has_write_scope: writeCapabilities.url_redirect_create,
          target_candidates: match.candidates,
          match_reason: match.match_reason,
          preview_payload: {
            action_type: ACTION_URL_REDIRECT_CREATE,
            store_id: storeId,
            path: rawBroken,
            target: match.target,
          },
        });
      }
    }

    if (fType === 'discount_code_volume_spike' || fType === 'discount_dependence' || fType === 'discount_code_rejected') {
      const targetCode = String(meta.spikeCode || meta.topCode || meta.topRejectedCode || meta.discount_code || '').trim().toUpperCase();
      const matchedRecord = targetCode
        ? discountRecords.find((rec) => {
            const codes = rec.payload?.discount?.codes?.nodes || [];
            return String(rec.payload?.discount?.status || '').toUpperCase() === 'ACTIVE' &&
              (codes.some((c) => String(c?.code || '').toUpperCase() === targetCode) ||
               String(rec.payload?.discount?.title || '').toUpperCase() === targetCode);
          })
        : null;
      const activeDiscount = matchedRecord || discountRecords.find((rec) => rec.payload?.discount?.status === 'ACTIVE');
      const discountGid = activeDiscount?.payload?.id || (activeDiscount?.source_id?.startsWith('gid://') ? activeDiscount.source_id : null);
      if (discountGid && /^gid:\/\/shopify\/DiscountCodeNode\/[1-9][0-9]*$/.test(discountGid)) {
        const discountTitle = activeDiscount?.payload?.discount?.title || 'Active discount code';
        const hardenEndsAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        const hardenAlternative = {
          finding_id: finding.id,
          finding_type: fType,
          action_type: ACTION_DISCOUNT_CODE_HARDEN,
          label: `Cap stacking, expiry & usage on "${discountTitle}"`,
          rationale: 'Disables combinesWith stacking, sets a 24h expiry guardrail, and enforces one use per customer.',
          scope_required: 'write_discounts',
          has_write_scope: writeCapabilities.discount_code_harden,
          preview_payload: {
            action_type: ACTION_DISCOUNT_CODE_HARDEN,
            store_id: storeId,
            discount_id: discountGid,
            combines_with: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: false },
            ends_at: hardenEndsAt,
            usage_limit: 25,
            applies_once_per_customer: true,
          },
        };
        suggestions.push({
          finding_id: finding.id,
          finding_type: fType,
          action_type: ACTION_DISCOUNT_CODE_DEACTIVATE,
          label: `Pause leaking promo code "${discountTitle}"`,
          rationale: 'Immediately halts margin bleed from over-redeemed or extension-leaked static codes. Reversible in 1 click.',
          scope_required: 'write_discounts',
          has_write_scope: writeCapabilities.discount_code_deactivate,
          preview_payload: {
            action_type: ACTION_DISCOUNT_CODE_DEACTIVATE,
            store_id: storeId,
            discount_id: discountGid,
          },
          alternatives: [hardenAlternative],
        });
      }
    }

    if (fType === 'abandoned_checkout_recovery_gap' || fType === 'abandoned_checkouts_open') {
      const eligibleCarts = openCarts.filter(c => c.status !== 'in_sequence');
      const cartIds = eligibleCarts.slice(0, 50).map(c => c.id);
      const count = cartIds.length || Number(meta.knownCustomerCheckoutsCount || meta.openAbandonedCheckoutsCount || 0);
      if (count > 0) {
        suggestions.push({
          finding_id: finding.id,
          finding_type: fType,
          action_type: ACTION_CHECKOUT_RECOVERY_TRIGGER,
          label: `Trigger checkout recovery for ${eligibleCarts.length || count} open ${eligibleCarts.length === 1 ? 'checkout' : 'checkouts'}`,
          rationale: 'Queues opted-in shoppers into a verified Revluma recovery sequence or dispatches checkout links to Shopify Flow / Klaviyo.',
          scope_required: 'email_or_webhook',
          has_write_scope: true,
          preview_payload: {
            action_type: ACTION_CHECKOUT_RECOVERY_TRIGGER,
            store_id: storeId,
            delivery_mode: 'revluma_sequence',
            ...(cartIds.length ? { cart_ids: cartIds } : {}),
            flow_event_name: 'revluma_checkout_recovery_triggered',
            discount_pct: 0,
          },
        });
      }
    }

    if (fType === 'inventory_stockouts' || fType === 'demand_weighted_stockouts') {
      const topName = String(meta.topVariantName || '').split(' - ')[0].trim().toLowerCase();
      const stockoutProd = products.find(p =>
        (topName && p.name.toLowerCase().includes(topName)) ||
        ((p.status === 'active' || p.status === 'publish') && (p.stock_status === 'outofstock' || (p.stock_quantity !== null && p.stock_quantity <= 0))),
      ) || activeProducts[0] || products[0] || null;
      if (stockoutProd) {
        const gid = stockoutProd.external_id.startsWith('gid://')
          ? stockoutProd.external_id
          : `gid://shopify/Product/${stockoutProd.external_id}`;
        const draftAlt = {
          finding_id: finding.id,
          finding_type: fType,
          action_type: ACTION_PRODUCT_VISIBILITY,
          label: `Set "${stockoutProd.name}" status to DRAFT`,
          rationale: 'Unpublishes zero-stock listing cleanly while preserving prior ACTIVE status for 1-click rollback.',
          scope_required: 'write_products',
          has_write_scope: writeCapabilities.product_visibility_update,
          preview_payload: {
            action_type: ACTION_PRODUCT_VISIBILITY,
            store_id: storeId,
            product_id: gid,
            mode: 'set_draft',
          },
        };
        suggestions.push({
          finding_id: finding.id,
          finding_type: fType,
          action_type: ACTION_PRODUCT_VISIBILITY,
          label: `Tag out-of-stock "${stockoutProd.name}" with revluma-stockout-hidden`,
          rationale: 'Marks zero-stock product safely for storefront/Flow hiding without breaking existing SEO URLs.',
          scope_required: 'write_products',
          has_write_scope: writeCapabilities.product_visibility_update,
          preview_payload: {
            action_type: ACTION_PRODUCT_VISIBILITY,
            store_id: storeId,
            product_id: gid,
            mode: 'add_stockout_tag',
            tag: 'revluma-stockout-hidden',
          },
          alternatives: [draftAlt],
        });
      }
    }

    if (fType === 'store_policies_missing' || fType === 'policy_catalogue_mismatch') {
      const missingText = String(meta.missingPolicies || '').toUpperCase();
      const targetPolicyType = fType === 'policy_catalogue_mismatch'
        ? 'REFUND_POLICY'
        : missingText.includes('REFUND')
          ? 'REFUND_POLICY'
          : missingText.includes('SHIPPING')
            ? 'SHIPPING_POLICY'
            : missingText.includes('PRIVACY')
              ? 'PRIVACY_POLICY'
              : 'TERMS_OF_SERVICE';
      const existingPolicy = (policyRecords || [])
        .map(r => r?.payload || r)
        .find(p => String(p?.type || '').toUpperCase() === targetPolicyType);
      const draftBody = buildPolicyDraft(targetPolicyType, {
        shopDomain: primaryStore.shop_domain,
        existingRefundBody: existingPolicy?.body || null,
        isDigitalMismatch: fType === 'policy_catalogue_mismatch',
      });
      suggestions.push({
        finding_id: finding.id,
        finding_type: fType,
        action_type: ACTION_SHOP_POLICY_PUBLISH,
        label: fType === 'policy_catalogue_mismatch'
          ? 'Add digital-goods refund clause to Refund Policy'
          : `Publish ${targetPolicyType.toLowerCase().replaceAll('_', ' ')} draft`,
        rationale: 'Publishes editable trust policy directly to Shopify Settings > Policies with exact prior-body rollback.',
        scope_required: 'write_legal_policies',
        has_write_scope: writeCapabilities.shop_policy_publish,
        preview_payload: {
          action_type: ACTION_SHOP_POLICY_PUBLISH,
          store_id: storeId,
          policy_type: targetPolicyType,
          body: draftBody,
        },
      });
    }
  }

  return {
    actions_enabled: actionsEnabled(deps.env),
    store_id: primaryStore.id,
    shop_domain: primaryStore.shop_domain,
    write_capabilities: writeCapabilities,
    suggestions,
    verified_ledger: ledger,
  };
}

module.exports = {
  actionsEnabled,
  createPreview,
  confirmAction,
  rollbackAction,
  reconcileAction,
  getAction,
  listActions,
  suggestActions,
  findBestRedirectTarget,
  buildPolicyDraft,
  assertPublicWebhookUrl,
};
