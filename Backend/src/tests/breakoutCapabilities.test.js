'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SHOPIFY_TOKEN_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const DB_PATH = require.resolve('../configs/database');
require.cache[DB_PATH] = { id: DB_PATH, filename: DB_PATH, loaded: true, exports: { prisma: {} } };

const service = require('../services/commerceActionService');
const {
  ACTION_URL_REDIRECT_CREATE,
  ACTION_DISCOUNT_CODE_DEACTIVATE,
  assertActionInput,
  CommerceActionError,
} = require('../services/commerceActionPolicy');
const {
  REDIRECTS_LOOKUP_QUERY,
  REDIRECT_CREATE_MUTATION,
  REDIRECT_DELETE_MUTATION,
  DISCOUNT_NODE_QUERY,
  DISCOUNT_DEACTIVATE_MUTATION,
  DISCOUNT_ACTIVATE_MUTATION,
  SCOPES_QUERY,
} = require('../services/shopifyProductAction');
const {
  normalizeStoreDomain,
  isPrivateIp,
  scanPublicStorefront,
} = require('../services/publicStorefrontScanService');
const { getOrganizationWatchdog } = require('../services/watchdogService');

const ORG = '11111111-1111-4111-8111-111111111111';
const STORE = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const DISCOUNT_ID = 'gid://shopify/DiscountCodeNode/9001';
const context = { organizationId: ORG, userId: USER };

function makeDb() {
  const rows = [];
  const audits = [];
  const db = {
    rows,
    audits,
    stores: {
      findFirst: async ({ where }) => (
        where.organization_id === ORG && where.id === STORE
          ? { id: STORE, organization_id: ORG, platform: 'shopify', shop_domain: 'merchant.myshopify.com', access_token: 'enc', granted_scopes: 'read_products,write_products,read_online_store_navigation,write_online_store_navigation,read_discounts,write_discounts' }
          : null
      ),
      findMany: async () => [{ id: STORE, organization_id: ORG, shop_domain: 'merchant.myshopify.com', status: 'active', granted_scopes: 'read_products,write_products,read_online_store_navigation,write_online_store_navigation,read_discounts,write_discounts' }],
    },
    audit_logs: { create: async ({ data }) => { audits.push(data); return data; } },
    commerce_action_requests: {
      findFirst: async ({ where }) => rows.find(row => row.organization_id === where.organization_id && (!where.id || row.id === where.id) && (!where.idempotency_key || row.idempotency_key === where.idempotency_key)) || null,
      findUnique: async ({ where }) => rows.find(row => row.id === where.id) || null,
      findMany: async ({ where }) => rows.filter(row => row.organization_id === where.organization_id),
      create: async ({ data }) => { const row = { id: `55555555-5555-4555-8555-${String(rows.length + 1).padStart(12, '0')}`, ...data }; rows.push(row); return row; },
      updateMany: async ({ where, data }) => {
        const row = rows.find(item => item.id === where.id && item.organization_id === where.organization_id && item.status === where.status);
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    intelligence_findings: {
      findMany: async () => [
        { id: 'f-1', store_id: STORE, type: 'traffic_to_unavailable_products', severity: 'critical', title: 'Dead links', metadata: { broken_path: '/products/archived-jacket' }, detected_at: new Date() },
        { id: 'f-2', store_id: STORE, type: 'discount_code_volume_spike', severity: 'high', title: 'Promo spike', metadata: {}, detected_at: new Date() },
      ],
      count: async () => 3,
    },
    products: { findMany: async () => [{ id: 'p-1', external_product_id: '123', title: 'Test Tee', handle: 'test-tee', body_html: '<p>Short</p>' }] },
    commerce_resource_records: {
      findMany: async ({ where }) => {
        if (where.resource_id === 'discount-nodes') {
          return [{ source_id: DISCOUNT_ID, payload: { id: DISCOUNT_ID, discount: { title: 'VIP20', status: 'ACTIVE', endsAt: null, codes: { nodes: [{ code: 'VIP20' }] } } } }];
        }
        if (where.resource_id === 'themes') {
          return [{ payload: { name: 'Horizon Pro', role: 'MAIN', updatedAt: new Date().toISOString() } }];
        }
        return [];
      },
    },
    store_pixel_connections: { findMany: async () => [{ store_id: STORE, status: 'active', last_event_at: new Date() }] },
    pixel_events: { findMany: async () => [{ event_name: 'ui_extension_errored', occurred_at: new Date(), page_url: '/checkouts/abc' }, { event_name: 'checkout_started', occurred_at: new Date(), page_url: '/checkouts/abc' }] },
    $transaction: async callback => callback(db),
  };
  return db;
}

test('url_redirect_create policy validation rejects invalid paths and identical target', () => {
  assert.throws(() => assertActionInput({
    action_type: ACTION_URL_REDIRECT_CREATE,
    store_id: STORE,
    path: 'no-slash',
    target: '/collections/all',
    idempotency_key: 'redir-key-0001',
  }), CommerceActionError);
  assert.throws(() => assertActionInput({
    action_type: ACTION_URL_REDIRECT_CREATE,
    store_id: STORE,
    path: '/products/gone',
    target: '/products/gone',
    idempotency_key: 'redir-key-0002',
  }), /identical/);
});

test('url_redirect_create executes preview -> confirm -> rollback cycle', async () => {
  const db = makeDb();
  const redirects = new Map();
  const graphql = async (_store, query, vars) => {
    if (query === SCOPES_QUERY) {
      return { currentAppInstallation: { accessScopes: [{ handle: 'read_online_store_navigation' }, { handle: 'write_online_store_navigation' }] } };
    }
    if (query === REDIRECTS_LOOKUP_QUERY) return { urlRedirects: { nodes: [...redirects.values()] } };
    if (query === REDIRECT_CREATE_MUTATION) {
      const node = { id: 'gid://shopify/UrlRedirect/777', ...vars.urlRedirect };
      redirects.set(node.id, node);
      return { urlRedirectCreate: { urlRedirect: node, userErrors: [] } };
    }
    if (query === REDIRECT_DELETE_MUTATION) {
      redirects.delete(vars.id);
      return { urlRedirectDelete: { deletedUrlRedirectId: vars.id, userErrors: [] } };
    }
    throw new Error('Unexpected GraphQL query');
  };
  const env = { COMMERCE_ACTIONS_ENABLED: 'true' };
  const preview = await service.createPreview({
    action_type: ACTION_URL_REDIRECT_CREATE,
    store_id: STORE,
    path: '/products/archived-jacket',
    target: '/collections/all',
    idempotency_key: 'redir-key-0003',
  }, context, { db, graphql, env });
  assert.equal(preview.status, 'awaiting_confirmation');

  const executed = await service.confirmAction(preview.id, { confirmation_hash: preview.confirmation_hash }, context, { db, graphql, env });
  assert.equal(executed.status, 'executed');
  assert.equal(redirects.size, 1);

  const rolledBack = await service.rollbackAction(preview.id, { confirmation_hash: preview.confirmation_hash }, context, { db, graphql, env });
  assert.equal(rolledBack.status, 'rolled_back');
  assert.equal(redirects.size, 0);
});

test('discount_code_deactivate executes preview -> confirm -> rollback cycle', async () => {
  const db = makeDb();
  const state = { status: 'ACTIVE' };
  const graphql = async (_store, query) => {
    if (query === SCOPES_QUERY) {
      return { currentAppInstallation: { accessScopes: [{ handle: 'read_discounts' }, { handle: 'write_discounts' }] } };
    }
    if (query === DISCOUNT_NODE_QUERY) {
      return { discountNode: { id: DISCOUNT_ID, discount: { __typename: 'DiscountCodeBasic', title: 'VIP20', status: state.status, endsAt: null, codes: { nodes: [{ code: 'VIP20' }] } } } };
    }
    if (query === DISCOUNT_DEACTIVATE_MUTATION) {
      state.status = 'EXPIRED';
      return { discountCodeDeactivate: { codeDiscountNode: { id: DISCOUNT_ID }, userErrors: [] } };
    }
    if (query === DISCOUNT_ACTIVATE_MUTATION) {
      state.status = 'ACTIVE';
      return { discountCodeActivate: { codeDiscountNode: { id: DISCOUNT_ID }, userErrors: [] } };
    }
    throw new Error('Unexpected GraphQL query');
  };
  const env = { COMMERCE_ACTIONS_ENABLED: 'true' };
  const preview = await service.createPreview({
    action_type: ACTION_DISCOUNT_CODE_DEACTIVATE,
    store_id: STORE,
    discount_id: DISCOUNT_ID,
    idempotency_key: 'disc-key-0001',
  }, context, { db, graphql, env });
  assert.equal(preview.preview.before.status, 'ACTIVE');
  assert.equal(preview.preview.after.status, 'EXPIRED');

  const executed = await service.confirmAction(preview.id, { confirmation_hash: preview.confirmation_hash }, context, { db, graphql, env });
  assert.equal(executed.status, 'executed');
  assert.equal(state.status, 'EXPIRED');

  const rolledBack = await service.rollbackAction(preview.id, { confirmation_hash: preview.confirmation_hash }, context, { db, graphql, env });
  assert.equal(rolledBack.status, 'rolled_back');
  assert.equal(state.status, 'ACTIVE');
});

test('suggestActions + getOrganizationWatchdog synthesize real findings and pixel/theme/discount protection telemetry', async () => {
  const db = makeDb();
  const suggestions = await service.suggestActions(context, {}, { db, env: { COMMERCE_ACTIONS_ENABLED: 'true' } });
  assert.equal(suggestions.actions_enabled, true);
  assert.equal(suggestions.suggestions.length, 2);
  assert.equal(suggestions.verified_ledger.cleared_findings, 3);

  const watchdog = await getOrganizationWatchdog(ORG, { db });
  assert.equal(watchdog.has_store, true);
  assert.equal(watchdog.pixel.checkout_errors_24h, 1);
  assert.equal(watchdog.theme_guard.active_theme_name, 'Horizon Pro');
  assert.equal(watchdog.discount_shield.unexpired_code_count, 1);
  assert.equal(watchdog.ad_burn_guard.open_alerts, 2);
});

test('publicStorefrontScanService blocks private IPs/SSRF and audits public Shopify storefronts', async () => {
  assert.equal(isPrivateIp('127.0.0.1'), true);
  assert.equal(isPrivateIp('169.254.169.254'), true);
  assert.equal(isPrivateIp('10.20.0.5'), true);
  assert.equal(isPrivateIp('93.184.216.34'), false);
  assert.throws(() => normalizeStoreDomain('http://127.0.0.1:8080/admin'), /standard public storefronts/i);
  assert.throws(() => normalizeStoreDomain('https://127.0.0.1/admin'), /public storefront domain/i);

  const mockLookup = async () => [{ address: '23.227.38.65', family: 4 }];
  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    const headers = new Map([['x-shopid', '999999']]);
    if (u === 'https://demo-shop.myshopify.com/') {
      return {
        ok: true,
        status: 200,
        headers,
        text: async () => '<html><head><meta name="viewport" content="width=device-width"><title>Demo Shop</title></head><body><script src="https://cdn.shopify.com/s/files/app.js"></script><a href="/products/broken-item">Broken</a></body></html>',
      };
    }
    if (u.includes('/products.json')) {
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        text: async () => JSON.stringify({
          products: [
            { title: 'Free Glitch Tee', handle: 'free-glitch', body_html: 'Hi', images: [], variants: [{ title: 'M', price: '0.00', available: true }] },
            { title: 'Solid Bag', handle: 'solid-bag', body_html: '<p>' + 'Durable full grain leather tote with reinforced stitching and warranty. '.repeat(2) + '</p>', images: [{ id: 1 }], variants: [{ title: 'OS', price: '120.00', available: true }] },
          ],
        }),
      };
    }
    if (u.includes('/policies/shipping-policy')) {
      return { ok: false, status: 404, headers: new Map(), text: async () => 'Not found' };
    }
    if (u.includes('/policies/')) {
      return { ok: true, status: 200, headers: new Map(), text: async () => 'p '.repeat(90) };
    }
    if (u.includes('/products/broken-item') && init.method === 'HEAD') {
      return { ok: false, status: 404, headers: new Map(), text: async () => '' };
    }
    return { ok: true, status: 200, headers: new Map(), text: async () => '' };
  };

  const report = await scanPublicStorefront('https://demo-shop.myshopify.com/collections/all', { fetchImpl: mockFetch, lookup: mockLookup });
  assert.equal(report.is_sample, false);
  assert.equal(report.store.domain, 'demo-shop.myshopify.com');
  assert.equal(report.store.scanned_products, 2);
  assert.ok(report.checks.some(c => c.id === 'zero_price_variants' && c.status === 'critical'));
  assert.ok(report.checks.some(c => c.id === 'broken_internal_links' && c.status === 'critical'));
  assert.ok(report.checks.some(c => c.id === 'missing_policies' && c.status === 'warning'));
  assert.ok(report.score < 80);
});
