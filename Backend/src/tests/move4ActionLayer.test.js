'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SHOPIFY_TOKEN_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const DB_PATH = require.resolve('../configs/database');
const mockPrisma = {};
require.cache[DB_PATH] = { id: DB_PATH, filename: DB_PATH, loaded: true, exports: { prisma: mockPrisma } };

const {
  assertActionInput,
  ACTION_CHECKOUT_RECOVERY_TRIGGER,
  ACTION_PRODUCT_VISIBILITY,
  ACTION_SHOP_POLICY_PUBLISH,
} = require('../services/commerceActionPolicy');
const {
  createPreview,
  confirmAction,
  rollbackAction,
  suggestActions,
  findBestRedirectTarget,
  assertPublicWebhookUrl,
} = require('../services/commerceActionService');
const { buildVerifiedValueLedger } = require('../services/verifiedValueLedgerService');
const { getCommandCenter } = require('../services/commandCenterService');
const { triggerCartRecoveryAction } = require('../controller/dashboardController');

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const STORE_ID = '33333333-3333-4333-8333-333333333333';
const CART_1 = '44444444-4444-4444-8444-444444444444';
const CART_2 = '55555555-5555-4555-8555-555555555555';
const PRODUCT_GID = 'gid://shopify/Product/9002';
const CTX = { organizationId: ORG_ID, userId: USER_ID };

const matchFilter = (val, filter) => {
  if (filter === undefined) return true;
  if (filter && typeof filter === 'object') {
    if (Array.isArray(filter.in)) return filter.in.includes(val);
    if (filter.not !== undefined) return val !== filter.not;
  }
  return val === filter;
};

function makeMove4Harness(opts = {}) {
  let actionSeq = 0;
  let sendSeq = 0;
  let seqIdCounter = 0;
  const actionRows = [];
  const auditLogs = [];
  const sequences = [];
  const sequenceSends = [];
  const carts = opts.carts || [
    {
      id: CART_1,
      store_id: STORE_ID,
      source_checkout_id: 'chk_id_1',
      source_checkout_token: 'chk_abc123',
      customer_id: 'cust-1',
      status: 'pending',
      recovered_at: null,
      recovery_sequence_id: null,
      cart_value: 148.5,
      currency: 'USD',
      recovery_url: 'https://demo.myshopify.com/checkouts/chk_abc123/recover',
      abandoned_at: new Date('2026-12-01T10:00:00Z'),
      customers: { id: 'cust-1', email: 'buyer@example.com', full_name: 'Buyer One', consent_email: true },
    },
    {
      id: CART_2,
      store_id: STORE_ID,
      source_checkout_id: 'chk_id_2',
      source_checkout_token: 'chk_no_consent',
      customer_id: 'cust-2',
      status: 'pending',
      recovered_at: null,
      recovery_sequence_id: null,
      cart_value: 82.0,
      currency: 'USD',
      recovery_url: 'https://demo.myshopify.com/checkouts/chk_no_consent/recover',
      abandoned_at: new Date('2026-12-01T11:00:00Z'),
      customers: { id: 'cust-2', email: 'optout@example.com', full_name: 'Buyer Two', consent_email: false },
    },
  ];
  const findings = opts.findings || [
    {
      id: 'finding-broken',
      organization_id: ORG_ID,
      store_id: STORE_ID,
      type: 'traffic_to_unavailable_products',
      title: 'Unavailable product pages receiving visits',
      status: 'open',
      detected_at: new Date('2026-12-01T09:00:00Z'),
      evidence: {
        topBrokenTarget: '/products/classic-leather-boot-2024',
        paths: ['/products/classic-leather-boot-2024'],
      },
      action: { step: 'Redirect unavailable path to active catalog product.' },
    },
  ];
  const products = opts.products || [
    {
      id: 'prod-db-1',
      store_id: STORE_ID,
      external_id: '9001',
      name: 'Classic Leather Boot',
      slug: 'classic-leather-boot',
      description: 'Handcrafted leather ankle boot.',
      status: 'active',
      stock_status: 'instock',
      stock_quantity: 14,
      updated_at: new Date('2026-12-01T08:00:00Z'),
    },
    {
      id: 'prod-db-2',
      store_id: STORE_ID,
      external_id: '9002',
      name: 'Sold Out Tote',
      slug: 'sold-out-tote',
      description: 'Canvas everyday tote.',
      status: 'active',
      stock_status: 'outofstock',
      stock_quantity: 0,
      updated_at: new Date('2026-12-01T08:00:00Z'),
    },
  ];
  const resourceRecords = opts.resourceRecords || [
    {
      store_id: STORE_ID,
      resource_id: 'collections',
      source_id: 'gid://shopify/Collection/1',
      active: true,
      payload: { title: 'Leather Boots', handle: 'leather-boots', productsCount: { count: 4 } },
    },
    {
      store_id: STORE_ID,
      resource_id: 'shop.policies',
      source_id: 'gid://shopify/ShopPolicy/1',
      active: true,
      payload: { type: 'REFUND_POLICY', body: '', url: null },
    },
  ];

  const state = {
    shopifyProduct: {
      id: PRODUCT_GID,
      title: 'Sold Out Tote',
      handle: 'sold-out-tote',
      status: 'ACTIVE',
      tags: ['everyday', 'canvas'],
      updatedAt: '2026-12-01T08:00:00Z',
    },
    shopifyPolicies: [
      { id: 'gid://shopify/ShopPolicy/1', type: 'REFUND_POLICY', title: 'Refund policy', body: '', url: null },
    ],
    webhookCalls: [],
    sentMails: [],
    liveScopes: opts.liveScopes || [
      'read_products',
      'write_products',
      'read_orders',
      'read_inventory',
      'read_checkouts',
      'read_legal_policies',
      'write_legal_policies',
    ],
  };

  const prisma = {
    stores: {
      async findFirst({ where }) {
        if (where?.id === STORE_ID && where?.organization_id === ORG_ID) {
          return {
            id: STORE_ID,
            organization_id: ORG_ID,
            shop_domain: 'demo.myshopify.com',
            platform: 'shopify',
            access_token: 'tok-enc',
            status: 'connected',
            granted_scopes: state.liveScopes.join(','),
            currency: 'USD',
          };
        }
        return null;
      },
      async findMany({ where }) {
        if (where?.organization_id === ORG_ID) {
          return [{
            id: STORE_ID,
            organization_id: ORG_ID,
            shop_domain: 'demo.myshopify.com',
            platform: 'shopify',
            access_token: 'tok-enc',
            status: 'connected',
            granted_scopes: state.liveScopes.join(','),
            currency: 'USD',
            last_synced_at: new Date('2026-12-02T12:00:00Z'),
            sync_completed_at: new Date('2026-12-02T12:00:00Z'),
          }];
        }
        return [];
      },
    },
    commerce_action_requests: {
      async findFirst({ where }) {
        return actionRows.find((r) => (
          matchFilter(r.id, where?.id) &&
          matchFilter(r.organization_id, where?.organization_id) &&
          matchFilter(r.store_id, where?.store_id) &&
          matchFilter(r.idempotency_key, where?.idempotency_key)
        )) || null;
      },
      async findUnique({ where }) {
        return actionRows.find((r) => r.id === where?.id) || null;
      },
      async findMany({ where }) {
        return actionRows.filter((r) => (
          matchFilter(r.organization_id, where?.organization_id) &&
          matchFilter(r.store_id, where?.store_id)
        ));
      },
      async create({ data }) {
        const row = {
          ...data,
          id: `act-${++actionSeq}`,
          created_at: data.created_at || new Date(),
          updated_at: data.updated_at || new Date(),
        };
        actionRows.push(row);
        return row;
      },
      async update({ where, data }) {
        const row = actionRows.find((r) => r.id === where.id);
        Object.assign(row, data, { updated_at: new Date() });
        return row;
      },
      async updateMany({ where, data }) {
        let count = 0;
        for (const r of actionRows) {
          if (!matchFilter(r.id, where?.id)) continue;
          if (!matchFilter(r.organization_id, where?.organization_id)) continue;
          if (!matchFilter(r.status, where?.status)) continue;
          Object.assign(r, data, { updated_at: new Date() });
          count += 1;
        }
        return { count };
      },
    },
    abandoned_carts: {
      async findMany({ where }) {
        return carts.filter((c) => (
          matchFilter(c.store_id, where?.store_id) &&
          matchFilter(c.id, where?.id) &&
          matchFilter(c.status, where?.status)
        ));
      },
      async update({ where, data }) {
        const c = carts.find((item) => item.id === where.id);
        if (c) Object.assign(c, data);
        return c || null;
      },
      async updateMany({ where, data }) {
        let count = 0;
        for (const c of carts) {
          if (!matchFilter(c.id, where?.id)) continue;
          if (!matchFilter(c.store_id, where?.store_id)) continue;
          if (!matchFilter(c.status, where?.status)) continue;
          Object.assign(c, data);
          count += 1;
        }
        return { count };
      },
    },
    sequences: {
      async findFirst({ where }) {
        return sequences.find((s) => (!where?.store_id || s.store_id === where.store_id) && (!where?.id || s.id === where.id)) || null;
      },
      async create({ data }) {
        const row = { id: `seq-${++seqIdCounter}`, ...data, created_at: new Date() };
        sequences.push(row);
        return row;
      },
      async update({ where, data }) {
        const s = sequences.find((item) => item.id === where.id);
        if (s) Object.assign(s, data);
        return s || null;
      },
    },
    sequence_sends: {
      async create({ data }) {
        const row = { id: `send-${++sendSeq}`, ...data, created_at: new Date() };
        sequenceSends.push(row);
        return row;
      },
      async updateMany({ where, data }) {
        let count = 0;
        for (const s of sequenceSends) {
          if (!matchFilter(s.id, where?.id)) continue;
          if (!matchFilter(s.status, where?.status)) continue;
          Object.assign(s, data);
          count += 1;
        }
        return { count };
      },
    },
    products: {
      async findMany({ where }) {
        return products.filter((p) => matchFilter(p.store_id, where?.store_id));
      },
    },
    commerce_resource_records: {
      async findMany({ where }) {
        return resourceRecords.filter((r) => (
          matchFilter(r.store_id, where?.store_id) &&
          matchFilter(r.resource_id, where?.resource_id) &&
          (where?.active === undefined || r.active === where.active)
        ));
      },
    },
    intelligence_findings: {
      async findMany({ where }) {
        return findings.filter((f) => (
          matchFilter(f.organization_id, where?.organization_id) &&
          matchFilter(f.store_id, where?.store_id) &&
          matchFilter(f.id, where?.id) &&
          matchFilter(f.status, where?.status)
        ));
      },
      async count({ where }) {
        return findings.filter((f) => (
          matchFilter(f.organization_id, where?.organization_id) &&
          matchFilter(f.store_id, where?.store_id) &&
          matchFilter(f.status, where?.status)
        )).length;
      },
    },
    funnel_daily_snapshots: {
      async findMany() {
        return opts.funnelRows || [];
      },
    },
    orders: {
      async findMany() {
        return opts.orders || [];
      },
    },
    store_profiles: {
      async findMany() {
        return [{ currency_code: 'USD' }];
      },
    },
    audit_logs: {
      async create({ data }) {
        auditLogs.push(data);
        return data;
      },
    },
    store_settings: {
      async findFirst() {
        return { value_json: { enabled: true } };
      },
      async findUnique() {
        return null;
      },
    },
    $transaction: async (fn) => fn(prisma),
  };

  const graphql = async (_store, query, variables = {}) => {
    if (query.includes('currentAppInstallation')) {
      return { currentAppInstallation: { accessScopes: state.liveScopes.map((handle) => ({ handle })) } };
    }
    if (query.includes('product(id:') && !query.includes('productUpdate')) {
      return { product: { ...state.shopifyProduct, tags: [...state.shopifyProduct.tags] } };
    }
    if (query.includes('productUpdate')) {
      const input = variables.input || variables.product || {};
      if (input.status !== undefined) state.shopifyProduct.status = input.status;
      if (input.tags !== undefined) state.shopifyProduct.tags = [...input.tags];
      state.shopifyProduct.updatedAt = new Date().toISOString();
      return { productUpdate: { product: { ...state.shopifyProduct, tags: [...state.shopifyProduct.tags] }, userErrors: [] } };
    }
    if (query.includes('shop {') && query.includes('shopPolicies')) {
      return { shop: { shopPolicies: state.shopifyPolicies.map((p) => ({ ...p })) } };
    }
    if (query.includes('shopPolicyUpdate')) {
      const polInput = variables.shopPolicy || {};
      const target = state.shopifyPolicies.find((p) => p.type === polInput.type);
      if (target) {
        target.body = polInput.body;
        target.url = 'https://demo.myshopify.com/policies/refund-policy';
      }
      return { shopPolicyUpdate: { shopPolicy: { ...target }, userErrors: [] } };
    }
    throw new Error(`Unexpected GraphQL query in test mock: ${query.slice(0, 80)}`);
  };

  const deps = {
    db: prisma,
    env: { COMMERCE_ACTIONS_ENABLED: 'true' },
    graphql,
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    httpPost: async (url, payload) => {
      state.webhookCalls.push({ url, payload });
      return { status: 202 };
    },
    isEmailConfigured: () => true,
    sendMail: async (msg) => { state.sentMails.push(msg); return {}; },
  };

  return { prisma, deps, state, actionRows, carts, sequenceSends, auditLogs };
}

test('Move 4 policy validation enforces SSRF, discount %, product visibility, and shop policy constraints', () => {
  assert.throws(
    () => assertActionInput({
      action_type: ACTION_CHECKOUT_RECOVERY_TRIGGER,
      store_id: STORE_ID,
      cart_ids: [CART_1],
      delivery_mode: 'klaviyo_webhook',
      destination_url: 'https://127.0.0.1/hook',
      idempotency_key: 'policy-test-key-001',
    }),
    (err) => err.code === 'INVALID_DESTINATION_URL',
  );

  assert.throws(
    () => assertActionInput({
      action_type: ACTION_CHECKOUT_RECOVERY_TRIGGER,
      store_id: STORE_ID,
      cart_ids: [CART_1],
      delivery_mode: 'revluma_sequence',
      discount_pct: 50,
      idempotency_key: 'policy-test-key-002',
    }),
    (err) => err.code === 'INVALID_DISCOUNT_PCT',
  );

  const goodRecovery = assertActionInput({
    action_type: ACTION_CHECKOUT_RECOVERY_TRIGGER,
    store_id: STORE_ID,
    cart_ids: [CART_1],
    delivery_mode: 'shopify_flow',
    destination_url: 'https://hooks.shopify.example.com/flow/trigger',
    discount_pct: 10,
    idempotency_key: 'policy-test-key-003',
  });
  assert.equal(goodRecovery.actionType, ACTION_CHECKOUT_RECOVERY_TRIGGER);
  assert.equal(goodRecovery.discountPct, 10);

  const goodVisibility = assertActionInput({
    action_type: ACTION_PRODUCT_VISIBILITY,
    store_id: STORE_ID,
    product_id: PRODUCT_GID,
    mode: 'add_stockout_tag',
    tag: 'revluma-stockout',
    idempotency_key: 'policy-test-key-004',
  });
  assert.equal(goodVisibility.productId, PRODUCT_GID);

  const goodPolicy = assertActionInput({
    action_type: ACTION_SHOP_POLICY_PUBLISH,
    store_id: STORE_ID,
    policy_type: 'REFUND_POLICY',
    body: 'Returns accepted within 30 days in original packaging.',
    idempotency_key: 'policy-test-key-005',
  });
  assert.equal(goodPolicy.policyType, 'REFUND_POLICY');
});

test('SSRF guard blocks private DNS resolution targets on checkout recovery webhooks', async () => {
  await assert.rejects(
    () => assertPublicWebhookUrl('https://internal-webhook.example.com/hook', async () => [{ address: '169.254.169.254', family: 4 }]),
    (err) => err.code === 'INVALID_DESTINATION_URL',
  );

  await assert.doesNotReject(
    () => assertPublicWebhookUrl('https://hooks.example.org/recovery', async () => [{ address: '93.184.216.34', family: 4 }]),
  );
});

test('Smart Redirect Engine ranks closest in-stock product over collections and surfaces target_candidates', async () => {
  const { deps } = makeMove4Harness();
  const match = findBestRedirectTarget({
    brokenPath: '/products/classic-leather-boot-2024',
    activeProducts: [
      { id: 'prod-1', external_id: '9001', name: 'Classic Leather Boot', slug: 'classic-leather-boot', status: 'active', stock_status: 'instock', stock_quantity: 14 },
      { id: 'prod-2', external_id: '9002', name: 'Sold Out Tote', slug: 'sold-out-tote', status: 'active', stock_status: 'outofstock', stock_quantity: 0 },
    ],
    collections: [
      { title: 'Leather Boots', handle: 'leather-boots', productsCount: { count: 4 } },
    ],
  });
  assert.equal(match.target, '/products/classic-leather-boot');
  assert.ok(match.candidates.length >= 2);
  assert.match(match.match_reason, /in-stock/i);

  const res = await suggestActions(CTX, { findingId: 'finding-broken' }, deps);

  assert.equal(res.suggestions.length, 1);
  assert.equal(res.suggestions[0].action_type, 'url_redirect_create');
  assert.equal(res.suggestions[0].preview_payload.target, '/products/classic-leather-boot');
  assert.ok(Array.isArray(res.suggestions[0].target_candidates));
});

test('checkout_recovery_trigger executes preview -> Shopify Flow webhook confirm -> rollback safely', async () => {
  const { deps, state, carts } = makeMove4Harness();

  const preview = await createPreview({
    action_type: 'checkout_recovery_trigger',
    store_id: STORE_ID,
    cart_ids: [CART_1, CART_2],
    delivery_mode: 'shopify_flow',
    destination_url: 'https://hooks.example.org/flow/revluma',
    flow_event_name: 'revluma.checkout_recovery',
    discount_pct: 5,
    idempotency_key: 'rec-preview-1',
  }, CTX, deps);

  assert.equal(preview.status, 'awaiting_confirmation');
  assert.equal(preview.preview.before.pending_carts_count, 2);
  assert.equal(preview.preview.before.consented_email_count, 1);

  const confirmed = await confirmAction(
    preview.id,
    { confirmation_hash: preview.confirmation_hash },
    CTX,
    deps,
  );

  assert.equal(confirmed.status, 'executed');
  assert.equal(state.webhookCalls.length, 1);
  assert.equal(carts[0].status, 'in_sequence');

  const rolledBack = await rollbackAction(
    preview.id,
    { confirmation_hash: preview.confirmation_hash },
    CTX,
    deps,
  );

  assert.equal(rolledBack.status, 'rolled_back');
  assert.equal(carts[0].status, 'pending');
});

test('product_visibility_update tags stockout product -> detects drift -> rolls back tags cleanly', async () => {
  const { deps, state } = makeMove4Harness();

  const preview = await createPreview({
    action_type: 'product_visibility_update',
    store_id: STORE_ID,
    product_id: PRODUCT_GID,
    mode: 'add_stockout_tag',
    tag: 'revluma-stockout',
    idempotency_key: 'vis-preview-1',
  }, CTX, deps);

  assert.equal(preview.status, 'awaiting_confirmation');
  assert.deepEqual(preview.preview.after.tags, ['everyday', 'canvas', 'revluma-stockout']);

  const confirmed = await confirmAction(
    preview.id,
    { confirmation_hash: preview.confirmation_hash },
    CTX,
    deps,
  );

  assert.equal(confirmed.status, 'executed');
  assert.ok(state.shopifyProduct.tags.includes('revluma-stockout'));

  const rolledBack = await rollbackAction(
    preview.id,
    { confirmation_hash: preview.confirmation_hash },
    CTX,
    deps,
  );

  assert.equal(rolledBack.status, 'rolled_back');
  assert.deepEqual(state.shopifyProduct.tags, ['everyday', 'canvas']);
});

test('shop_policy_publish previews with read_legal_policies, gates confirm on write_legal_policies, and publishes + rolls back', async () => {
  const missingWrite = makeMove4Harness({
    liveScopes: ['read_products', 'read_orders', 'read_inventory', 'read_checkouts', 'read_legal_policies'],
  });

  const previewOnly = await createPreview({
    action_type: 'shop_policy_publish',
    store_id: STORE_ID,
    policy_type: 'REFUND_POLICY',
    body: '30-day money-back return policy for unworn merchandise.',
    idempotency_key: 'pol-preview-1',
  }, CTX, missingWrite.deps);

  assert.equal(previewOnly.status, 'awaiting_confirmation');

  await assert.rejects(
    () => confirmAction(
      previewOnly.id,
      { confirmation_hash: previewOnly.confirmation_hash },
      CTX,
      missingWrite.deps,
    ),
    (err) => err.code === 'REQUIRED_SCOPE_NOT_GRANTED',
  );

  const grantedWrite = makeMove4Harness();
  const preview = await createPreview({
    action_type: 'shop_policy_publish',
    store_id: STORE_ID,
    policy_type: 'REFUND_POLICY',
    body: '30-day money-back return policy for unworn merchandise.',
    idempotency_key: 'pol-preview-2',
  }, CTX, grantedWrite.deps);

  const confirm = await confirmAction(
    preview.id,
    { confirmation_hash: preview.confirmation_hash },
    CTX,
    grantedWrite.deps,
  );

  assert.equal(confirm.status, 'executed');
  assert.equal(
    grantedWrite.state.shopifyPolicies[0].body,
    '30-day money-back return policy for unworn merchandise.',
  );

  const rollback = await rollbackAction(
    preview.id,
    { confirmation_hash: preview.confirmation_hash },
    CTX,
    grantedWrite.deps,
  );

  assert.equal(rollback.status, 'rolled_back');
  assert.equal(grantedWrite.state.shopifyPolicies[0].body, '');
});

test('Verified Value Ledger tracks executed fixes, cleared findings, redirect before/after telemetry, and strict token-matched orders', async () => {
  const harness = makeMove4Harness({
    findings: [
      {
        id: 'f-cleared-1',
        organization_id: ORG_ID,
        store_id: STORE_ID,
        type: 'broken_internal_links',
        title: 'Broken product URL fixed',
        status: 'cleared',
        detected_at: new Date('2026-12-01T08:00:00Z'),
        cleared_at: new Date('2026-12-02T10:00:00Z'),
        updated_at: new Date('2026-12-02T10:00:00Z'),
      },
    ],
    funnelRows: [
      {
        store_id: STORE_ID,
        dimension: 'landing_page_path',
        dimension_value: '/products/old-boot',
        day: new Date('2026-12-01T00:00:00Z'),
        sessions: 120,
      },
      {
        store_id: STORE_ID,
        dimension: 'landing_page_path',
        dimension_value: '/products/old-boot',
        day: new Date('2026-12-03T00:00:00Z'),
        sessions: 4,
      },
      {
        store_id: STORE_ID,
        dimension: 'landing_page_path',
        dimension_value: '/products/classic-leather-boot',
        day: new Date('2026-12-03T00:00:00Z'),
        sessions: 95,
      },
    ],
    orders: [
      {
        id: 'ord-1',
        store_id: STORE_ID,
        external_order_name: '#1042',
        source_checkout_token: 'chk_abc123',
        total: 148.5,
        refunded_total: 0,
        currency: 'USD',
        ordered_at: new Date('2026-12-02T14:00:00Z'),
      },
    ],
  });

  harness.actionRows.push({
    id: 'act-redirect-1',
    organization_id: ORG_ID,
    store_id: STORE_ID,
    action_type: 'url_redirect_create',
    status: 'executed',
    resource_id: '/products/old-boot',
    request_hash: 'hash-redirect-1',
    input_json: { path: '/products/old-boot', target: '/products/classic-leather-boot' },
    rollback_json: { redirect_id: 'gid://shopify/UrlRedirect/55', path: '/products/old-boot' },
    preview_json: {
      title: 'Create 404 Redirect',
      before: { path: '/products/old-boot', target: null },
      after: { path: '/products/old-boot', target: '/products/classic-leather-boot' },
    },
    created_at: new Date('2026-12-02T09:00:00Z'),
    executed_at: new Date('2026-12-02T09:05:00Z'),
  });

  harness.actionRows.push({
    id: 'act-recovery-1',
    organization_id: ORG_ID,
    store_id: STORE_ID,
    action_type: 'checkout_recovery_trigger',
    status: 'executed',
    resource_id: STORE_ID,
    request_hash: 'hash-rec-1',
    provider_result: { queued_cart_ids: [CART_1], delivery_mode: 'revluma_sequence' },
    rollback_json: { cart_ids: [CART_1], delivery_mode: 'revluma_sequence' },
    preview_json: {
      title: 'Trigger Checkout Recovery',
      before: { pending_carts_count: 1 },
      after: { opted_in_count: 1, delivery_mode: 'revluma_sequence' },
    },
    created_at: new Date('2026-12-02T09:10:00Z'),
    executed_at: new Date('2026-12-02T09:15:00Z'),
  });

  const ledger = await buildVerifiedValueLedger(harness.prisma, ORG_ID, {
    storeId: STORE_ID,
    currency: 'USD',
  });

  assert.equal(ledger.summary.executed_count, 2);
  assert.equal(ledger.summary.cleared_findings_count, 1);
  assert.equal(ledger.summary.verified_cleared_after_action_count, 1);
  assert.equal(ledger.summary.token_matched_recovered_orders_count, 1);
  assert.equal(ledger.summary.token_matched_recovered_revenue, 148.5);
  assert.equal(ledger.summary.post_fix_redirect_telemetry.before_broken_sessions, 120);
  assert.equal(ledger.summary.post_fix_redirect_telemetry.after_broken_sessions, 4);
  assert.equal(ledger.summary.post_fix_redirect_telemetry.after_target_sessions, 95);
  assert.ok(ledger.timeline.some((row) => row.action_id === 'act-redirect-1' && row.rollback_available === true));
  assert.ok(ledger.timeline.some((row) => row.kind === 'recovery_order_matched'));

  // Without token-matched orders, revenue remains strictly null (never fabricated)
  const emptyOrdersLedger = await buildVerifiedValueLedger(
    makeMove4Harness({ orders: [] }).prisma,
    ORG_ID,
    { storeId: STORE_ID, currency: 'USD' },
  );
  assert.equal(emptyOrdersLedger.summary.token_matched_recovered_revenue, null);
});

test('getCommandCenter attaches verified_value_ledger without breaking read-only contract', async () => {
  const baseStore = {
    id: STORE_ID,
    organization_id: ORG_ID,
    shop_domain: 'demo.myshopify.com',
    platform: 'shopify',
    status: 'connected',
    currency: 'USD',
    iana_timezone: 'America/New_York',
    last_synced_at: new Date('2026-12-03T10:00:00Z'),
    sync_completed_at: new Date('2026-12-03T10:00:00Z'),
  };
  const explicitModels = {
    organizations: {
      async findUnique() { return { id: ORG_ID, name: 'Demo', plan: 'pro' }; },
    },
    stores: {
      async findFirst() { return baseStore; },
      async findMany() { return [baseStore]; },
    },
    store_profiles: {
      async findFirst() { return { store_id: STORE_ID, currency_code: 'USD', shop_timezone: 'America/New_York' }; },
      async findMany() { return [{ store_id: STORE_ID, currency_code: 'USD', shop_timezone: 'America/New_York' }]; },
    },
    commerce_action_requests: {
      async findMany() {
        return [{
          id: 'act-1',
          organization_id: ORG_ID,
          store_id: STORE_ID,
          action_type: 'discount_code_harden',
          status: 'executed',
          resource_id: 'gid://shopify/DiscountCodeNode/1',
          request_hash: 'h-1',
          preview_json: { title: 'Harden Code Guardrails', before: {}, after: { usageLimit: 25 } },
          created_at: new Date('2026-12-03T09:00:00Z'),
          executed_at: new Date('2026-12-03T09:01:00Z'),
        }];
      },
    },
  };
  const noopModel = {
    findFirst: async () => null,
    findUnique: async () => null,
    findMany: async () => [],
    count: async () => 0,
    aggregate: async () => ({ _sum: {}, _count: { _all: 0 } }),
    groupBy: async () => [],
  };
  const ccPrisma = new Proxy(explicitModels, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return noopModel;
    },
  });

  const cc = await getCommandCenter({ prisma: ccPrisma, organizationId: ORG_ID });
  assert.equal(cc.contract_version, 'command-center-v1');
  assert.ok(cc.verified_value_ledger);
  assert.equal(cc.verified_value_ledger.summary.executed_count, 1);
});

test('triggerCartRecoveryAction supports req.body.action and returns queued/reason fields', async () => {
  const updatedCarts = [];
  Object.assign(mockPrisma, {
    organizations: { async findUnique() { return { id: ORG_ID }; } },
    organization_members: {
      async findMany() { return [{ id: 'mem-1', organization_id: ORG_ID, role: 'owner', status: 'active' }]; },
    },
    stores: { async findMany() { return [{ id: STORE_ID }]; } },
    abandoned_carts: {
      async findFirst() {
        return {
          id: CART_1,
          store_id: STORE_ID,
          status: 'pending',
          cart_value: 95,
          currency: 'USD',
          recovery_url: 'https://demo.myshopify.com/checkouts/chk_abc123/recover',
          customers: { email: 'buyer@example.com', full_name: 'Buyer One', consent_email: false },
          stores: { shop_domain: 'demo.myshopify.com' },
        };
      },
      async update({ where, data }) {
        updatedCarts.push({ where, data });
        return { id: where.id, ...data };
      },
    },
    audit_logs: { async create() { return {}; } },
  });

  let statusCode = null;
  let body = null;
  await triggerCartRecoveryAction(
    {
      params: { id: CART_1 },
      body: { action: 'queue_recovery' },
      user: { id: USER_ID, tenantId: ORG_ID },
    },
    {
      status(code) { statusCode = code; return this; },
      json(payload) { body = payload; return payload; },
    },
    (err) => { throw err; },
  );

  assert.equal(statusCode, 200);
  assert.equal(body.success, true);
  assert.equal(body.data.status, 'in_sequence');
  assert.equal(body.data.queued, true);
  assert.ok(typeof body.data.reason === 'string' && body.data.reason.length > 0);
  assert.equal(updatedCarts.length, 1);
});
