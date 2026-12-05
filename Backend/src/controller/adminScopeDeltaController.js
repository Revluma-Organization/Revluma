/**
 * Admin-only, read-only scope delta for one Shopify store.
 *
 *   GET /admin/shopify/stores/:storeId/scope-delta
 *
 * Answers the question the existing diagnostics could not: for each capability
 * the product can use, is the store missing a scope because the app version
 * never declared it, because the merchant has not consented, or for some other
 * reason entirely? The answer decides who has to act, so it must not guess.
 *
 * Read-only; no tokens, no customer data, no mutations. Cached for nobody:
 * operators read this while changing app versions and need the current truth.
 */
'use strict';

const { prisma } = require('../configs/database');
const { scopeDelta } = require('../services/scopeDelta');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The scopes an app version declares are not knowable from our own records:
 * Shopify exposes them on the Dev Dashboard, not to the app. There is no column
 * for them, and inventing one would mean a migration on the deploy path for a
 * value an operator already has on screen.
 *
 * So the caller supplies it: `?declared=read_orders,read_products,...`. Without
 * it the delta reports the cause as unknown instead of blaming the merchant,
 * which is the honest answer and the one the old UI got wrong.
 */
function declaredScopesFrom(query) {
  const raw = query?.declared;
  if (raw == null || raw === '') return null;
  const value = Array.isArray(raw) ? raw.join(',') : String(raw);
  return value.split(',').map((scope) => scope.trim()).filter(Boolean);
}

async function getShopifyStoreScopeDelta(req, res) {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  try {
    const { storeId } = req.params;
    if (!UUID_RE.test(String(storeId || ''))) {
      return res.status(400).json({ success: false, error: 'store_id_must_be_a_uuid' });
    }
    const store = await prisma.stores.findFirst({
      where: { id: storeId, platform: 'shopify' },
      select: {
        id: true,
        organization_id: true,
        shop_domain: true,
        status: true,
        granted_scopes: true,
      },
    });
    if (!store) return res.status(404).json({ success: false, error: 'store_not_found' });

    const delta = scopeDelta({
      grantedScopes: store.granted_scopes,
      declaredScopes: declaredScopesFrom(req.query),
    });

    return res.status(200).json({
      success: true,
      report: 'shopify_scope_delta_v1',
      declared_scopes_supplied: declaredScopesFrom(req.query) !== null,
      store: {
        id: store.id,
        organization_id: store.organization_id,
        shop_domain: store.shop_domain,
        platform_status: store.status,
      },
      delta,
      notes: [
        'Read-only. Nothing is mutated and no token is returned.',
        'version_capped means the app version never declared the scope: reconnecting cannot grant it.',
        'recoverable means the version declares it and the grant lacks it: reconnecting will grant it.',
        'Pass ?declared=<comma-separated scopes> with the scope list shown on the Dev Dashboard for the version this store runs. Without it the cause is reported as unknown rather than as the merchant\'s fault.',
      ],
    });
  } catch (error) {
    return res.status(500).json({ success: false, error: 'scope_delta_failed', error_code: error?.code || error?.name || 'scope_delta_error' });
  }
}

module.exports = { getShopifyStoreScopeDelta };
