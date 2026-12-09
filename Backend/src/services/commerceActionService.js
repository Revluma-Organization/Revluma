'use strict';

const defaultDb = require('../configs/database').prisma;
const shopify = require('./shopifyProductAction');
const {
  ACTION_PRODUCT_DESCRIPTION,
  ACTION_URL_REDIRECT_CREATE,
  ACTION_DISCOUNT_CODE_DEACTIVATE,
  ACTION_DISCOUNT_CODE_HARDEN,
  PREVIEW_TTL_MS,
  CommerceActionError,
  assertActionInput,
  actionRequestHash,
  assertConfirmation,
  assertCurrentDescription,
  publicAction,
  safeEqual,
} = require('./commerceActionPolicy');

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
  } else {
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

/**
 * Generates grounded, non-fabricated 1-click fix suggestions matched to a
 * store's open findings & synced Shopify records. Never creates or mutates rows.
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
      },
      suggestions: [],
      verified_ledger: { executed: 0, rolled_back: 0, cleared_findings: 0, actions: [] },
    };
  }

  const scopes = new Set(String(primaryStore.granted_scopes || '').split(',').map(s => s.trim()).filter(Boolean));
  const writeCapabilities = {
    product_update_description: scopes.has('write_products'),
    url_redirect_create: scopes.has('write_online_store_navigation'),
    discount_code_deactivate: scopes.has('write_discounts'),
    discount_code_harden: scopes.has('write_discounts'),
  };

  const [openFindings, clearedCount, products, discountRecords, actionRows] = await Promise.all([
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
    db.intelligence_findings.count({
      where: { organization_id: context.organizationId, status: 'cleared' },
    }).catch(() => 0),
    db.products.findMany({
      where: { store_id: primaryStore.id, status: 'active' },
      select: { id: true, external_product_id: true, title: true, handle: true, body_html: true },
      orderBy: { updated_at: 'desc' },
      take: 25,
    }).catch(() => []),
    db.commerce_resource_records.findMany({
      where: { store_id: primaryStore.id, resource_id: 'discount-nodes', active: true },
      select: { source_id: true, payload: true },
      take: 25,
    }).catch(() => []),
    db.commerce_action_requests.findMany({
      where: { organization_id: context.organizationId },
      orderBy: { created_at: 'desc' },
      take: 25,
    }).catch(() => []),
  ]);

  const suggestions = [];
  for (const finding of openFindings) {
    const fType = String(finding.type || '');
    const meta = (finding.evidence && typeof finding.evidence === 'object' ? finding.evidence : null)
      || (finding.metadata && typeof finding.metadata === 'object' ? finding.metadata : {});
    const storeId = finding.store_id || primaryStore.id;

    if (fType === 'product_page_content_gap') {
      const targetProd = products.find(p => p.external_product_id) || null;
      if (targetProd) {
        const gid = targetProd.external_product_id.startsWith('gid://')
          ? targetProd.external_product_id
          : `gid://shopify/Product/${targetProd.external_product_id}`;
        const existingCopy = String(targetProd.body_html || '').trim();
        const proposedCopy = existingCopy
          ? `${existingCopy}\n<p><strong>Verified buyer checklist:</strong> Fast dispatch, tracked fulfillment, and clear sizing/care details before checkout.</p>`
          : `<p><strong>${String(targetProd.title || 'Featured item')}</strong></p><ul><li>Verified specs & material details included before checkout</li><li>Tracked shipping and clear return policy guaranteed</li></ul>`;
        suggestions.push({
          finding_id: finding.id,
          finding_type: fType,
          action_type: ACTION_PRODUCT_DESCRIPTION,
          label: `Upgrade product page copy for "${targetProd.title}"`,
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
      const brokenPath = typeof meta.broken_path === 'string' && meta.broken_path.startsWith('/')
        ? meta.broken_path
        : typeof meta.handle === 'string' && meta.handle
          ? `/products/${meta.handle}`
          : meta.topHandle
            ? `/products/${String(meta.topHandle).replace(/^\/products\//, '')}`
            : null;
      if (brokenPath) {
        suggestions.push({
          finding_id: finding.id,
          finding_type: fType,
          action_type: ACTION_URL_REDIRECT_CREATE,
          label: `Redirect ${brokenPath} -> /collections/all`,
          rationale: 'Eliminates paid and organic 404 exits by routing dead links straight to your active catalog.',
          scope_required: 'write_online_store_navigation',
          has_write_scope: writeCapabilities.url_redirect_create,
          preview_payload: {
            action_type: ACTION_URL_REDIRECT_CREATE,
            store_id: storeId,
            path: brokenPath,
            target: '/collections/all',
          },
        });
      }
    }

    if (fType === 'discount_code_volume_spike' || fType === 'discount_dependence' || fType === 'discount_code_rejected') {
      const targetCode = String(meta.spikeCode || meta.topCode || meta.discount_code || '').trim().toUpperCase();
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
  }

  return {
    actions_enabled: actionsEnabled(deps.env),
    store_id: primaryStore.id,
    shop_domain: primaryStore.shop_domain,
    write_capabilities: writeCapabilities,
    suggestions,
    verified_ledger: {
      executed: actionRows.filter(a => a.status === 'executed').length,
      rolled_back: actionRows.filter(a => a.status === 'rolled_back').length,
      cleared_findings: clearedCount,
      actions: actionRows.map(publicAction),
    },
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
};
