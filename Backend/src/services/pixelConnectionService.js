'use strict';

// Registers the Revluma Web Pixel on a store (webPixelCreate / webPixelUpdate)
// and tracks it in store_pixel_connections and the pixel_events ledger.
//
// The pixel is the only write Revluma makes to a store: it adds an analytics
// pixel that observes consented storefront and checkout events. It changes no
// products, prices, orders, themes or settings, and can be removed at any time.

const logger = require('../utils/logger');
const ledger = require('./syncDomainState');
const { shopifyGraphql } = require('./shopifyGraphql');
const { createStoreTrackingKey } = require('../controller/eventController');
const { REQUIRED_SCOPES, grantedScopes, missingScopes, pixelAccess } = require('./pixelAccess');

const DOMAIN = 'pixel_events';

const CREATE = `mutation RevlumaWebPixelCreate($webPixel: WebPixelInput!) {
  webPixelCreate(webPixel: $webPixel) { userErrors { field message code } webPixel { id } }
}`;
const UPDATE = `mutation RevlumaWebPixelUpdate($id: ID!, $webPixel: WebPixelInput!) {
  webPixelUpdate(id: $id, webPixel: $webPixel) { userErrors { field message code } webPixel { id } }
}`;
const READ = 'query RevlumaWebPixel { webPixel { id } }';
const DELETE = `mutation RevlumaWebPixelDelete($id: ID!) {
  webPixelDelete(id: $id) { userErrors { field message code } deletedWebPixelId }
}`;

function collectEndpoint(env = process.env) {
  const base = String(env.PIXEL_COLLECT_BASE_URL || env.BACKEND_URL || 'https://api.getrevluma.com').replace(/\/+$/, '');
  return `${base}/api/v1/pixel/collect`;
}

function pixelSettings(storeId, env = process.env) {
  // Field names must match extensions/revluma-pixel/shopify.extension.toml.
  return JSON.stringify({ trackingKey: createStoreTrackingKey(storeId), endpoint: collectEndpoint(env) });
}

function userErrorMessage(errors) {
  return (errors || []).map((error) => error?.message).filter(Boolean).join('; ').slice(0, 280) || null;
}

async function saveConnection(prisma, store, data) {
  const now = new Date();
  return prisma.store_pixel_connections.upsert({
    where: { store_id: store.id },
    create: { store_id: store.id, organization_id: store.organization_id, ...data, updated_at: now },
    update: { ...data, updated_at: now },
  });
}

/**
 * Create (or refresh the settings of) the Revluma pixel on a store.
 * Returns { status: 'connected'|'missing_scope'|'failed', ... }.
 */
async function connectPixel(prisma, store, { graphql = shopifyGraphql, env = process.env, recorder = ledger } = {}) {
  if (!store?.id || !store.organization_id) throw new Error('store required');
  const access = pixelAccess(store);
  if (!access.can_install) {
    const missing = access.missing_scopes;
    await saveConnection(prisma, store, { status: 'missing_scope', last_error: `Missing Shopify access: ${missing.join(', ')}` });
    await recorder.recordBlocked(store.id, DOMAIN, { kind: 'missing_scope', missingScopes: missing, reason: access.reason }, prisma);
    return { status: 'missing_scope', missing_scopes: missing, access_reason: access.reason ?? null };
  }
  const webPixel = { settings: pixelSettings(store.id, env) };
  try {
    const existing = await prisma.store_pixel_connections.findUnique({ where: { store_id: store.id }, select: { web_pixel_id: true } });
    let id = existing?.web_pixel_id || null;
    if (!id) {
      const read = await graphql(store, READ, {}).catch(() => null);
      id = read?.webPixel?.id || null;
    }
    let result;
    let updatedExisting = Boolean(id);
    if (id) {
      const data = await graphql(store, UPDATE, { id, webPixel });
      result = data?.webPixelUpdate;
      if (userErrorMessage(result?.userErrors) || !result?.webPixel?.id) {
        // After an uninstall/reinstall, Shopify deletes the prior webPixel ID while
        // store_pixel_connections may still hold the stale GID. Probe Shopify directly
        // and create a new pixel when none exists for this installation.
        const read = await graphql(store, READ, {}).catch(() => null);
        const liveId = read?.webPixel?.id || null;
        if (liveId && liveId !== id) {
          id = liveId;
          const retry = await graphql(store, UPDATE, { id, webPixel });
          result = retry?.webPixelUpdate;
        } else if (!liveId) {
          id = null;
          updatedExisting = false;
          const created = await graphql(store, CREATE, { webPixel });
          result = created?.webPixelCreate;
        }
      }
    } else {
      const data = await graphql(store, CREATE, { webPixel });
      result = data?.webPixelCreate;
    }
    const message = userErrorMessage(result?.userErrors);
    if (message || !result?.webPixel?.id) {
      await saveConnection(prisma, store, { status: 'failed', last_error: message || 'Shopify did not return a pixel id.' });
      await recorder.recordFailure(store.id, DOMAIN, Object.assign(new Error(message || 'webPixel mutation returned no id'), { code: 'WEB_PIXEL_USER_ERROR' }), {}, prisma);
      return { status: 'failed', error: message || 'no_pixel_id' };
    }
    await saveConnection(prisma, store, { status: 'awaiting_events', web_pixel_id: result.webPixel.id, last_error: null, enabled_at: new Date() });
    await recorder.recordSuccess(store.id, DOMAIN, { discovered: 1, inserted: updatedExisting ? 0 : 1, updated: updatedExisting ? 1 : 0, paginationComplete: true }, prisma);
    logger.info('web_pixel_connected', { store_id: store.id, updated: updatedExisting });
    return { status: 'connected', web_pixel_id: result.webPixel.id };
  } catch (error) {
    const reason = String(error?.message || 'Pixel registration failed').slice(0, 280);
    await saveConnection(prisma, store, { status: 'failed', last_error: reason }).catch(() => null);
    await recorder.recordFailure(store.id, DOMAIN, error, {}, prisma);
    logger.warn('web_pixel_connect_failed', { store_id: store.id, error_code: error?.code || 'unknown' });
    return { status: 'failed', error: reason };
  }
}

async function disconnectPixel(prisma, store, { graphql = shopifyGraphql } = {}) {
  const existing = await prisma.store_pixel_connections.findUnique({ where: { store_id: store.id }, select: { web_pixel_id: true } });
  if (existing?.web_pixel_id) {
    const data = await graphql(store, DELETE, { id: existing.web_pixel_id });
    const message = userErrorMessage(data?.webPixelDelete?.userErrors);
    if (message) {
      const read = await graphql(store, READ, {}).catch(() => null);
      if (!read || read.webPixel?.id) {
        return { status: 'failed', error: message };
      }
    }
  }
  await saveConnection(prisma, store, { status: 'removed', web_pixel_id: null, last_error: null });
  return { status: 'removed' };
}

/**
 * Verify a previously-enabled pixel still exists on Shopify after OAuth
 * reconnect/reinstall (Shopify deletes web pixels on uninstall). Non-throwing
 * when GraphQL fails; resets stale active rows to `not_installed` only when
 * Shopify definitively returns `webPixel: null`.
 */
async function reconcilePixelState(prisma, store, { graphql = shopifyGraphql } = {}) {
  if (!store?.id || !store?.access_token || typeof prisma?.store_pixel_connections?.findUnique !== 'function') {
    return null;
  }
  const existing = await prisma.store_pixel_connections.findUnique({
    where: { store_id: store.id },
    select: { status: true, web_pixel_id: true },
  });
  if (!existing || !['active', 'awaiting_events', 'silent'].includes(existing.status)) {
    return existing || null;
  }
  const read = await graphql(store, READ, {}).catch(() => null);
  if (!read || !Object.prototype.hasOwnProperty.call(read, 'webPixel')) return existing;
  const liveId = read.webPixel?.id || null;
  if (!liveId) {
    return saveConnection(prisma, store, { status: 'not_installed', web_pixel_id: null, last_error: null });
  }
  if (liveId !== existing.web_pixel_id) {
    return saveConnection(prisma, store, { web_pixel_id: liveId, last_error: null });
  }
  return existing;
}

/** Merchant-facing state; never includes the tracking key. */
async function pixelStatus(prisma, store, now = new Date()) {
  const row = await prisma.store_pixel_connections.findUnique({
    where: { store_id: store.id },
    select: { status: true, last_error: true, enabled_at: true, last_event_at: true },
  });
  const access = pixelAccess(store);
  const lastEvent = row?.last_event_at ? new Date(row.last_event_at) : null;
  let state = row?.status || 'not_installed';
  if (state === 'active' && lastEvent && now.getTime() - lastEvent.getTime() > 3 * 86400000) state = 'silent';
  return {
    state,
    missing_scopes: access.missing_scopes,
    can_connect: access.can_install,
    // Set only when reconnecting cannot help, so the UI can name the operator
    // as the actor instead of offering a button that loops.
    access_reason: access.reconnect_helps ? null : access.reason ?? null,
    enabled_at: row?.enabled_at ? new Date(row.enabled_at).toISOString() : null,
    last_event_at: lastEvent ? lastEvent.toISOString() : null,
    last_error: row?.last_error || null,
  };
}

module.exports = {
  DOMAIN,
  REQUIRED_SCOPES,
  missingScopes,
  pixelAccess,
  collectEndpoint,
  pixelSettings,
  connectPixel,
  disconnectPixel,
  pixelStatus,
  reconcilePixelState,
};
