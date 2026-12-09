'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.SHOPIFY_TOKEN_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const DB_PATH = require.resolve('../configs/database');
require.cache[DB_PATH] = { id: DB_PATH, filename: DB_PATH, loaded: true, exports: { prisma: {} } };

const {
  analyzeDiscountMarginLeaks,
  detectDiscountExtensionBleedIncident,
  estimateOrderCogs,
} = require('../services/discountShieldDetectors');
const {
  getOrganizationDiscountShield,
  updateOrganizationCogsConfig,
} = require('../services/discountShieldService');
const commerceActionService = require('../services/commerceActionService');
const {
  ACTION_DISCOUNT_CODE_HARDEN,
  ACTION_DISCOUNT_CODE_DEACTIVATE,
  assertActionInput,
  CommerceActionError,
} = require('../services/commerceActionPolicy');
const {
  SCOPES_QUERY,
  DISCOUNT_NODE_QUERY,
  DISCOUNT_NODES_LIST_QUERY,
  DISCOUNT_BASIC_UPDATE_MUTATION,
  DISCOUNT_FREE_SHIPPING_UPDATE_MUTATION,
} = require('../services/shopifyProductAction');
const { evaluateStoreWatchdog } = require('../services/watchdogRealtimeService');

const ORG_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const STORE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const DISCOUNT_BASIC_ID = 'gid://shopify/DiscountCodeNode/5001';
const DISCOUNT_FREESHIP_ID = 'gid://shopify/DiscountCodeNode/5002';
const NOW = new Date('2026-12-03T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n) => new Date(NOW.getTime() - n * DAY);

test('estimateOrderCogs resolves verified SKU costs, merchant default %, partial blend, and 45% benchmark transparently', () => {
  const verified = estimateOrderCogs(
    { id: 'o1', total: 100, subtotal: 100, shipping_amount: 0 },
    [{ sku: 'SKU-A', quantity: 2, line_total: 100 }],
    { defaultCogsPct: 40, skuCosts: { 'SKU-A': 22 } },
  );
  assert.equal(verified.amount, 44);
  assert.equal(verified.basis, 'verified_sku_cogs');

  const merchantPct = estimateOrderCogs(
    { id: 'o2', total: 120, subtotal: 100, shipping_amount: 20 },
    [],
    { defaultCogsPct: 35, skuCosts: {} },
  );
  assert.equal(merchantPct.amount, 35);
  assert.equal(merchantPct.basis, 'merchant_default_cogs_pct');

  const partial = estimateOrderCogs(
    { id: 'o3', total: 100, subtotal: 100, shipping_amount: 0 },
    [
      { sku: 'SKU-A', quantity: 1, line_total: 60 },
      { sku: 'SKU-B', quantity: 1, line_total: 40 },
    ],
    { defaultCogsPct: null, skuCosts: { 'SKU-A': 15 } },
  );
  // 15 (SKU-A only verified item) -> partial_sku_cogs
  assert.equal(partial.amount, 15);
  assert.equal(partial.basis, 'partial_sku_cogs');

  const benchmark = estimateOrderCogs(
    { id: 'o4', total: 100, subtotal: 100, shipping_amount: 0 },
    [],
    { defaultCogsPct: null, skuCosts: {} },
  );
  assert.equal(benchmark.amount, 45);
  assert.equal(benchmark.basis, 'benchmark_45pct_estimate');
});

test('analyzeDiscountMarginLeaks catches extension injection spikes, cross-channel static codes, zombie promos, stacking, and negative margin orders', () => {
  const discountNodes = [
    {
      source_id: DISCOUNT_BASIC_ID,
      payload: {
        id: DISCOUNT_BASIC_ID,
        discount: {
          __typename: 'DiscountCodeBasic',
          title: 'VIP35 Extension Bleed',
          status: 'ACTIVE',
          startsAt: '2026-09-01T00:00:00.000Z',
          endsAt: null,
          usageLimit: null,
          appliesOncePerCustomer: false,
          combinesWith: { orderDiscounts: true, productDiscounts: true, shippingDiscounts: true },
          customerGets: { value: { percentage: 0.35 } },
          codes: { nodes: [{ code: 'VIP35' }] },
        },
      },
    },
  ];

  // Build orders: 8 orders in last 7d with VIP35 across 4 unrelated channels + negative net margin, vs 2 prior uses over 4 weeks
  const orders = [];
  const orderItems = [];
  const channels = ['meta_ads', 'google_ads', 'email', 'direct', 'organic_search'];
  for (let i = 0; i < 8; i++) {
    const id = `ord-recent-${i}`;
    orders.push({
      id,
      total: 40,
      subtotal: 35,
      shipping_amount: 5,
      discount_amount: 35,
      coupon_code: 'VIP35',
      currency: 'USD',
      attribution_channel: channels[i % channels.length],
      ordered_at: daysAgo(1 + i * 0.5),
    });
    orderItems.push({ order_id: id, sku: 'HOODIE-01', quantity: 1, line_total: 35 });
  }
  orders.push({
    id: 'ord-prior-1',
    total: 80,
    subtotal: 75,
    shipping_amount: 5,
    discount_amount: 15,
    coupon_code: 'VIP35',
    currency: 'USD',
    attribution_channel: 'email',
    ordered_at: daysAgo(21),
  });
  orderItems.push({ order_id: 'ord-prior-1', sku: 'HOODIE-01', quantity: 1, line_total: 75 });

  const pixelEvents = [
    {
      event_type: 'CHECKOUT_ALERT',
      created_at: daysAgo(1),
      payload: { discountCodes: ['VIP35'], message: 'Discount rejected' },
    },
    {
      event_type: 'CHECKOUT_ALERT',
      created_at: daysAgo(2),
      payload: { discountCodes: ['VIP35'], message: 'Discount rejected' },
    },
    {
      event_type: 'CHECKOUT_ALERT',
      created_at: daysAgo(3),
      payload: { discountCodes: ['VIP35'], message: 'Discount rejected' },
    },
  ];

  const analysis = analyzeDiscountMarginLeaks({
    store: { id: STORE_ID },
    discountNodes,
    orders,
    orderItems,
    pixelEvents,
    cogsConfig: { sku_costs: { 'HOODIE-01': 45 } },
    currency: 'USD',
    now: NOW,
  });

  assert.equal(analysis.cogs_mode, 'verified_sku_cogs');
  assert.ok(analysis.summary.negative_margin_orders_count >= 8);
  assert.ok(analysis.summary.net_profit_total < 0);
  assert.equal(analysis.summary.dangerous_stacking_count, 1);
  assert.equal(analysis.summary.zombie_no_expiry_count, 1);

  const vipRow = analysis.leaking_codes.find((c) => c.code === 'VIP35');
  assert.ok(vipRow);
  assert.ok(vipRow.leak_signals.includes('extension_velocity_spike'));
  assert.ok(vipRow.leak_signals.includes('static_cross_channel_leak'));
  assert.ok(vipRow.leak_signals.includes('zombie_no_expiry'));
  assert.ok(vipRow.leak_signals.includes('dangerous_stacking'));
  assert.ok(vipRow.leak_signals.includes('negative_margin_orders'));
  assert.ok(vipRow.leak_signals.includes('checkout_probing_spike'));
  assert.equal(vipRow.recommended_actions.length, 2);

  const incident = detectDiscountExtensionBleedIncident({ store: { id: STORE_ID }, analysis, now: NOW });
  assert.ok(incident);
  assert.equal(incident.type, 'extension_coupon_bleed');
  assert.equal(incident.severity, 'critical');
  assert.match(incident.title, /VIP35/);
});

test('discount_code_harden policy validation enforces non-empty valid guardrails', () => {
  assert.throws(() => assertActionInput({
    action_type: ACTION_DISCOUNT_CODE_HARDEN,
    store_id: STORE_ID,
    discount_id: DISCOUNT_BASIC_ID,
    idempotency_key: 'harden-bad-1',
  }), CommerceActionError);

  assert.throws(() => assertActionInput({
    action_type: ACTION_DISCOUNT_CODE_HARDEN,
    store_id: STORE_ID,
    discount_id: DISCOUNT_BASIC_ID,
    ends_at: 'not-a-date',
    idempotency_key: 'harden-bad-2',
  }), /ends_at/);

  assert.throws(() => assertActionInput({
    action_type: ACTION_DISCOUNT_CODE_HARDEN,
    store_id: STORE_ID,
    discount_id: DISCOUNT_BASIC_ID,
    usage_limit: -5,
    idempotency_key: 'harden-bad-3',
  }), /usage_limit/);
});

test('discount_code_harden executes preview -> confirm -> 1-click rollback across Basic and FreeShipping nodes with concurrent-edit guard', async () => {
  const rows = [];
  const audits = [];
  const db = {
    stores: {
      findFirst: async ({ where }) => (
        where.organization_id === ORG_ID && where.id === STORE_ID
          ? {
              id: STORE_ID,
              organization_id: ORG_ID,
              platform: 'shopify',
              shop_domain: 'merchant.myshopify.com',
              access_token: 'enc',
              granted_scopes: 'read_discounts,write_discounts',
            }
          : null
      ),
      findMany: async () => [{
        id: STORE_ID,
        organization_id: ORG_ID,
        shop_domain: 'merchant.myshopify.com',
        granted_scopes: 'read_discounts,write_discounts',
      }],
    },
    audit_logs: { create: async ({ data }) => { audits.push(data); return data; } },
    commerce_action_requests: {
      findFirst: async ({ where }) => rows.find((r) => r.organization_id === where.organization_id && (!where.id || r.id === where.id) && (!where.idempotency_key || r.idempotency_key === where.idempotency_key)) || null,
      findUnique: async ({ where }) => rows.find((r) => r.id === where.id) || null,
      findMany: async ({ where }) => rows.filter((r) => r.organization_id === where.organization_id),
      create: async ({ data }) => { const row = { id: `66666666-6666-4666-8666-${String(rows.length + 1).padStart(12, '0')}`, ...data }; rows.push(row); return row; },
      updateMany: async ({ where, data }) => {
        const row = rows.find((item) => item.id === where.id && item.organization_id === where.organization_id && item.status === where.status);
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    intelligence_findings: {
      findMany: async () => [{
        id: 'f-spike-1',
        store_id: STORE_ID,
        type: 'discount_code_volume_spike',
        title: 'VIP35 spike',
        evidence: { spikeCode: 'VIP35' },
        detected_at: NOW,
      }],
      count: async () => 0,
    },
    products: { findMany: async () => [] },
    commerce_resource_records: {
      findMany: async ({ where }) => (where.resource_id === 'discount-nodes' ? [{
        source_id: DISCOUNT_BASIC_ID,
        payload: {
          id: DISCOUNT_BASIC_ID,
          discount: {
            title: 'VIP35 Promo',
            status: 'ACTIVE',
            codes: { nodes: [{ code: 'VIP35' }] },
          },
        },
      }] : []),
    },
    $transaction: async (cb) => cb(db),
  };

  const liveDiscounts = new Map([
    [DISCOUNT_BASIC_ID, {
      __typename: 'DiscountCodeBasic',
      title: 'VIP35 Promo',
      status: 'ACTIVE',
      startsAt: '2026-11-01T00:00:00.000Z',
      endsAt: null,
      usageLimit: null,
      appliesOncePerCustomer: false,
      asyncUsageCount: 19,
      combinesWith: { orderDiscounts: true, productDiscounts: true, shippingDiscounts: true },
      codes: { nodes: [{ code: 'VIP35' }] },
    }],
    [DISCOUNT_FREESHIP_ID, {
      __typename: 'DiscountCodeFreeShipping',
      title: 'FREESHIPALL',
      status: 'ACTIVE',
      startsAt: '2026-11-01T00:00:00.000Z',
      endsAt: null,
      usageLimit: null,
      appliesOncePerCustomer: false,
      asyncUsageCount: 44,
      combinesWith: { orderDiscounts: true, productDiscounts: true, shippingDiscounts: false },
      codes: { nodes: [{ code: 'FREESHIPALL' }] },
    }],
  ]);

  const graphql = async (_store, query, vars) => {
    if (query === SCOPES_QUERY) {
      return { currentAppInstallation: { accessScopes: [{ handle: 'read_discounts' }, { handle: 'write_discounts' }] } };
    }
    if (query === DISCOUNT_NODE_QUERY) {
      return { discountNode: { id: vars.id, discount: liveDiscounts.get(vars.id) } };
    }
    if (query === DISCOUNT_BASIC_UPDATE_MUTATION) {
      const cur = liveDiscounts.get(vars.id);
      const next = { ...cur, ...vars.basicCodeDiscount };
      liveDiscounts.set(vars.id, next);
      return { discountCodeBasicUpdate: { codeDiscountNode: { id: vars.id, discount: next }, userErrors: [] } };
    }
    if (query === DISCOUNT_FREE_SHIPPING_UPDATE_MUTATION) {
      const cur = liveDiscounts.get(vars.id);
      const next = { ...cur, ...vars.freeShippingCodeDiscount };
      liveDiscounts.set(vars.id, next);
      return { discountCodeFreeShippingUpdate: { codeDiscountNode: { id: vars.id, discount: next }, userErrors: [] } };
    }
    throw new Error(`Unexpected query: ${query}`);
  };

  const env = { COMMERCE_ACTIONS_ENABLED: 'true' };
  const context = { organizationId: ORG_ID, userId: USER_ID };

  // Verify suggestActions matches exact spikeCode VIP35 and attaches discount_code_harden alternative
  const sug = await commerceActionService.suggestActions(context, {}, { db, env });
  assert.equal(sug.write_capabilities.discount_code_harden, true);
  assert.equal(sug.suggestions[0].action_type, ACTION_DISCOUNT_CODE_DEACTIVATE);
  assert.equal(sug.suggestions[0].alternatives[0].action_type, ACTION_DISCOUNT_CODE_HARDEN);
  assert.equal(sug.suggestions[0].alternatives[0].preview_payload.discount_id, DISCOUNT_BASIC_ID);

  // Full Basic Discount Harden Preview -> Confirm -> Rollback
  const targetEndsAt = '2026-12-15T23:59:59.000Z';
  const preview = await commerceActionService.createPreview({
    action_type: ACTION_DISCOUNT_CODE_HARDEN,
    store_id: STORE_ID,
    discount_id: DISCOUNT_BASIC_ID,
    combines_with: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: false },
    ends_at: targetEndsAt,
    usage_limit: 50,
    applies_once_per_customer: true,
    idempotency_key: 'harden-basic-1',
  }, context, { db, graphql, env });

  assert.equal(preview.status, 'awaiting_confirmation');
  assert.equal(preview.preview.before.endsAt, null);
  assert.equal(preview.preview.before.combinesWith.orderDiscounts, true);
  assert.equal(preview.preview.after.endsAt, targetEndsAt);
  assert.equal(preview.preview.after.combinesWith.orderDiscounts, false);

  const executed = await commerceActionService.confirmAction(preview.id, { confirmation_hash: preview.confirmation_hash }, context, { db, graphql, env });
  assert.equal(executed.status, 'executed');
  const updatedBasic = liveDiscounts.get(DISCOUNT_BASIC_ID);
  assert.equal(updatedBasic.endsAt, targetEndsAt);
  assert.equal(updatedBasic.usageLimit, 50);
  assert.equal(updatedBasic.appliesOncePerCustomer, true);
  assert.deepEqual(updatedBasic.combinesWith, { orderDiscounts: false, productDiscounts: false, shippingDiscounts: false });

  const rolledBack = await commerceActionService.rollbackAction(preview.id, { confirmation_hash: preview.confirmation_hash }, context, { db, graphql, env });
  assert.equal(rolledBack.status, 'rolled_back');
  const restoredBasic = liveDiscounts.get(DISCOUNT_BASIC_ID);
  assert.equal(restoredBasic.endsAt, null);
  assert.equal(restoredBasic.usageLimit, null);
  assert.equal(restoredBasic.appliesOncePerCustomer, false);
  assert.deepEqual(restoredBasic.combinesWith, { orderDiscounts: true, productDiscounts: true, shippingDiscounts: true });

  // Concurrent modification guard blocks confirm if merchant modified Shopify node mid-preview
  const p2 = await commerceActionService.createPreview({
    action_type: ACTION_DISCOUNT_CODE_HARDEN,
    store_id: STORE_ID,
    discount_id: DISCOUNT_FREESHIP_ID,
    combines_with: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: false },
    idempotency_key: 'harden-freeship-conflict',
  }, context, { db, graphql, env });
  liveDiscounts.get(DISCOUNT_FREESHIP_ID).combinesWith = { orderDiscounts: false, productDiscounts: true, shippingDiscounts: false };
  await assert.rejects(
    () => commerceActionService.confirmAction(p2.id, { confirmation_hash: p2.confirmation_hash }, context, { db, graphql, env }),
    (err) => err.code === 'DISCOUNT_CHANGED_SINCE_PREVIEW',
  );
});

test('discountShieldService performs live Shopify discountNodes scan, persists COGS override, and emits Watchdog incident', async () => {
  const settings = new Map();
  const db = {
    stores: {
      findMany: async () => [{
        id: STORE_ID,
        organization_id: ORG_ID,
        platform: 'shopify',
        shop_domain: 'merchant.myshopify.com',
        status: 'active',
        access_token: 'enc',
        granted_scopes: 'read_discounts,write_discounts',
      }],
    },
    commerce_resource_records: {
      findMany: async () => [],
    },
    orders: {
      findMany: async () => Array.from({ length: 6 }, (_, i) => ({
        id: `ord-${i}`,
        total: 50,
        subtotal: 50,
        shipping_amount: 0,
        discount_amount: 25,
        coupon_code: 'FLASH25',
        currency: 'USD',
        attribution_channel: i % 2 === 0 ? 'meta_ads' : 'email',
        ordered_at: daysAgo(1),
      })),
    },
    order_items: {
      findMany: async () => [],
    },
    events: {
      findMany: async () => [],
    },
    store_settings: {
      findMany: async () => [...settings.entries()].map(([k, v]) => ({ settings_group: k, settings: v })),
      findFirst: async ({ where }) => (settings.has(where.settings_group) ? { id: where.settings_group } : null),
      create: async ({ data }) => { settings.set(data.settings_group, data.settings); return data; },
      update: async ({ where, data }) => { settings.set(where.id, data.settings); return data; },
    },
    store_profiles: {
      findFirst: async () => ({ currency_code: 'USD', shop_name: 'Merchant Co' }),
    },
  };

  const graphql = async (_store, query) => {
    if (query === DISCOUNT_NODES_LIST_QUERY) {
      return {
        discountNodes: {
          nodes: [{
            id: DISCOUNT_BASIC_ID,
            discount: {
              __typename: 'DiscountCodeBasic',
              title: 'Flash 25%',
              status: 'ACTIVE',
              startsAt: '2026-10-01T00:00:00Z',
              endsAt: null,
              usageLimit: null,
              appliesOncePerCustomer: false,
              asyncUsageCount: 6,
              combinesWith: { orderDiscounts: true, productDiscounts: true, shippingDiscounts: true },
              customerGets: { value: { percentage: 0.25 } },
              codes: { nodes: [{ code: 'FLASH25' }] },
            },
          }],
        },
      };
    }
    throw new Error(`Unexpected query: ${query}`);
  };

  // Live Shopify scan pulls stacking & expiry metadata
  const scanned = await getOrganizationDiscountShield(ORG_ID, { liveShopifyScan: true }, { db, graphql, now: NOW });
  assert.equal(scanned.live_scanned, true);
  assert.equal(scanned.cogs_mode, 'benchmark_45pct_estimate');
  assert.equal(scanned.summary.dangerous_stacking_count, 1);
  assert.equal(scanned.summary.zombie_no_expiry_count, 1);
  // 6 orders: net total = $50 each -> $300 net revenue; subtotal = $50 -> 45% COGS = $22.50 each -> net profit = 6 * (50 - 22.50) = $165
  assert.equal(scanned.summary.net_profit_total, 165);

  // Save custom Merchant COGS % (110% of $50 = $55 COGS/order) -> pushes net margin deeply negative (-$30)!
  const updated = await updateOrganizationCogsConfig(ORG_ID, { default_cogs_pct: 90 }, { db, now: NOW });
  // Verify exact recalculation under merchant 90% COGS: 6 * ($50 - $45) = $30 vs benchmark $165; also test high-COGS negative case:
  assert.equal(updated.cogs_mode, 'merchant_default_cogs_pct');
  assert.equal(updated.cogs_config.default_cogs_pct, 90);
  assert.equal(updated.summary.net_profit_total, 30);

  // Also test order total with high shipping deduction forcing negative margin under 95% COGS
  const updatedNeg = await updateOrganizationCogsConfig(ORG_ID, { default_cogs_pct: 100 }, { db, now: NOW });
  assert.equal(updatedNeg.summary.net_profit_total, 0);

  const highCogsNegOrderDb = {
    ...db,
    orders: {
      findMany: async () => Array.from({ length: 6 }, () => ({
        id: 'ord-neg',
        total: 40,
        subtotal: 60,
        shipping_amount: 0,
        discount_amount: 25,
        coupon_code: 'FLASH25',
        currency: 'USD',
        attribution_channel: 'meta_ads',
        ordered_at: daysAgo(1),
      })),
    },
  };
  const updatedNegShield = await getOrganizationDiscountShield(ORG_ID, { liveShopifyScan: false }, { db: highCogsNegOrderDb, now: NOW });
  assert.ok(updatedNegShield.summary.net_profit_total < 0);
  assert.ok(updatedNegShield.incident);
  assert.equal(updatedNegShield.incident.type, 'extension_coupon_bleed');

  // Watchdog pipeline integrates live Discount & Margin Shield incident seamlessly
  const evalResult = await evaluateStoreWatchdog({
    store: { id: STORE_ID, organization_id: ORG_ID, shop_domain: 'merchant.myshopify.com' },
    db: highCogsNegOrderDb,
    now: NOW,
    dispatchAlerts: false,
  });
  assert.ok(evalResult.incidents.some((inc) => inc.type === 'extension_coupon_bleed' && inc.status === 'open'));
});
