'use strict';

process.env.SHOPIFY_API_KEY ||= 'test-shopify-api-key';
process.env.SHOPIFY_API_SECRET ||= 'test-shopify-api-secret';
process.env.SHOPIFY_TOKEN_ENCRYPTION_KEY ||= '0'.repeat(64);
process.env.JWT_SECRET ||= 'revluma-move5-test-jwt-secret-123456';
process.env.COOKIE_SECRET ||= 'revluma-move5-test-cookie-secret';
process.env.FRONTEND_URL ||= 'https://app.example.test';
process.env.BACKEND_URL ||= 'https://api.example.test';
process.env.SHOPIFY_REDIRECT_URI ||= 'https://api.example.test/api/v1/shopify/callback';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function stubModule(requestPath, exportsObj) {
  const id = require.resolve(requestPath);
  require.cache[id] = { id, filename: id, loaded: true, exports: exportsObj };
}

test('Move 5 Pillar 3: netProfitService computes true net profit from refunds, Shopify unitCost, manual overrides, shipping, fees & ad spend', () => {
  const { computeNetProfitFromData, sanitizeNetProfitCostsInput } = require('../services/netProfitService');
  const { mergeEffectiveCogsConfig } = require('../services/discountShieldService');

  const merged = mergeEffectiveCogsConfig(
    { default_cogs_pct: 40, sku_costs: { 'SKU-MAN': 12.5 } },
    { by_sku: { 'SKU-MAN': 99, 'SKU-SHOP': 18 }, item_count: 2, sku_count: 2, synced_at: '2026-12-01T00:00:00Z' },
  );
  assert.equal(merged.sku_costs['SKU-MAN'], 12.5, 'manual override must win over Shopify unitCost');
  assert.equal(merged.sku_costs['SKU-SHOP'], 18, 'Shopify unitCost fills un-overridden SKUs');

  const res = computeNetProfitFromData({
    store: { id: 'store-1', shop_domain: 'brand.myshopify.com' },
    periodDays: 30,
    orders: [
      { id: 'ord-1', total: '200.00', refunded_total: '50.00', discount_amount: '20.00', currency: 'USD', test_flag: false, cancel_reason: null, financial_status: 'PARTIALLY_REFUNDED' },
      { id: 'ord-2', total: '100.00', refunded_total: '0.00', discount_amount: '40.00', currency: 'USD', test_flag: false, cancel_reason: null, financial_status: 'PAID' },
      { id: 'ord-cancelled', total: '500.00', refunded_total: '0.00', currency: 'USD', cancel_reason: 'customer', financial_status: 'VOIDED' },
      { id: 'ord-test', total: '999.00', refunded_total: '0.00', currency: 'USD', test_flag: true, financial_status: 'PAID' },
    ],
    orderItems: [
      { order_id: 'ord-1', external_variant_id: 'var-1', sku: 'SKU-WIN', product_name: 'Hero Serum', quantity: 2, line_total: '200.00', discount_amount: '20.00' },
      { order_id: 'ord-2', external_variant_id: 'var-2', sku: 'SKU-BLEED', product_name: 'Promo Kit', quantity: 2, line_total: '100.00', discount_amount: '40.00' },
    ],
    variants: [
      { external_id: 'var-1', inventory_item_external_id: 'inv-1', sku: 'SKU-WIN' },
      { external_id: 'var-2', inventory_item_external_id: 'inv-2', sku: 'SKU-BLEED' },
    ],
    manualCogs: { default_cogs_pct: null, sku_costs: { 'SKU-WIN': 20 } },
    shopifyUnitCosts: {
      item_count: 2,
      sku_count: 2,
      by_inventory_item_id: { 'inv-2': { amount: 60, currency: 'USD', sku: 'SKU-BLEED' } },
      by_sku: { 'SKU-BLEED': 60 },
    },
    costsConfig: sanitizeNetProfitCostsInput({
      shipping_per_order: 5,
      payment_fee_pct: 2,
      meta_ad_spend: 30,
      google_ad_spend: 10,
      ad_spend_period_days: 30,
    }),
  });

  // Valid orders: ord-1 net = 150 (200 - 50), ord-2 net = 100 -> Net Revenue = 250
  assert.equal(res.currency, 'USD');
  assert.equal(res.summary.orders_count, 2);
  assert.equal(res.summary.net_revenue, 250);
  assert.equal(res.summary.refunds_total, 50);
  // COGS: Hero Serum = 2 * 20 = 40; Promo Kit (via Shopify unitCost inv-2) = 2 * 60 = 120 -> Total COGS = 160
  assert.equal(res.summary.cogs_total, 160);
  assert.equal(res.summary.shipping_cost_total, 10); // 2 orders * $5
  assert.equal(res.summary.payment_fees_total, 5); // 2% of $250
  // Contribution margin before ads = 250 - 160 - 10 - 5 = 75
  assert.equal(res.summary.contribution_margin_before_ads, 75);
  // Ad spend = 30 + 10 = 40 -> True net profit = 35
  assert.equal(res.summary.ad_spend_total, 40);
  assert.equal(res.summary.true_net_profit, 35);
  assert.equal(res.losing_money_skus.length, 1);
  assert.equal(res.losing_money_skus[0].sku, 'SKU-BLEED');
  assert.equal(res.losing_money_skus[0].losing_money, true);

  // Mixed currency fails closed cleanly
  const mixed = computeNetProfitFromData({
    store: { id: 'store-1', shop_domain: 'brand.myshopify.com' },
    orders: [
      { id: '1', total: '100', currency: 'USD', financial_status: 'PAID' },
      { id: '2', total: '100', currency: 'EUR', financial_status: 'PAID' },
    ],
  });
  assert.equal(mixed.mixed_currency, true);
  assert.equal(mixed.truth_status, 'withheld_mixed_currency');
  assert.equal(mixed.summary, null);
});

test('Move 5 Pillar 3: inventorySync queries InventoryItem.unitCost, falls back if denied, and persists shopify_unit_costs', async () => {
  const storeSettingsRows = [];
  const state = { items: [], levels: [], ledger: new Map(), settings: storeSettingsRows };
  const fakeDb = {
    inventory_items: {
      findMany: async () => [],
      upsert: async ({ create }) => { state.items.push(create); return create; },
      deleteMany: async () => ({ count: 0 }),
    },
    inventory_levels: {
      findMany: async () => [],
      upsert: async ({ create }) => { state.levels.push(create); return create; },
      deleteMany: async () => ({ count: 0 }),
    },
    store_settings: {
      findFirst: async ({ where }) => storeSettingsRows.find((r) => r.store_id === where.store_id && r.settings_group === where.settings_group) || null,
      create: async ({ data }) => { storeSettingsRows.push(data); return data; },
      update: async ({ where, data }) => {
        const idx = storeSettingsRows.findIndex((r) => r.id === where.id);
        if (idx >= 0) storeSettingsRows[idx] = { ...storeSettingsRows[idx], ...data };
      },
    },
    store_sync_domain_states: {
      findUnique: async () => null,
      upsert: async () => ({}),
    },
  };

  stubModule('../configs/database', { prisma: fakeDb });
  stubModule('../services/syncDomainState', {
    beginAttempt: async () => ({}),
    recordSuccess: async (storeId, domain, report) => state.ledger.set(`${storeId}|${domain}`, report),
    recordFailure: async () => ({}),
    recordDegraded: async () => ({}),
  });
  let graphqlCalls = 0;
  stubModule('../services/shopifyGraphql', {
    shopifyGraphql: async (_store, query) => {
      graphqlCalls += 1;
      if (graphqlCalls === 1) {
        assert.match(query, /unitCost \{ amount currencyCode \}/);
        const err = new Error('Access denied for unitCost field');
        err.code = 'SHOPIFY_GRAPHQL_ERROR';
        err.shopifyErrors = [{ message: 'Access denied for unitCost field', codes: ['ACCESS_DENIED'] }];
        throw err;
      }
      assert.doesNotMatch(query, /unitCost/);
      return {
        inventoryItems: {
          nodes: [{
            id: 'gid://shopify/InventoryItem/501',
            sku: 'SKU-501',
            tracked: true,
            requiresShipping: true,
            measurement: { weight: { value: 0.4, unit: 'KILOGRAMS' } },
            createdAt: '2026-10-01T00:00:00Z',
            updatedAt: '2026-10-02T00:00:00Z',
            inventoryLevels: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
          }],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      };
    },
  });

  delete require.cache[require.resolve('../services/inventorySync')];
  const { syncInventory, _internal } = require('../services/inventorySync');
  const fallbackRes = await syncInventory({ id: 'store-cost-1' }, fakeDb);
  assert.equal(fallbackRes.items, 1);

  const unitCostRec = _internal.extractUnitCostRecord({
    sku: 'SKU-900',
    unitCost: { amount: '14.25', currencyCode: 'USD' },
  }, '900');
  assert.deepEqual(unitCostRec, {
    inventory_item_external_id: '900',
    sku: 'SKU-900',
    amount: 14.25,
    currency: 'USD',
  });
  await _internal.persistShopifyUnitCosts(fakeDb, 'store-cost-1', [unitCostRec]);
  assert.equal(storeSettingsRows[0].settings_group, 'shopify_unit_costs');
  assert.equal(storeSettingsRows[0].settings.by_sku['SKU-900'], 14.25);
});

test('Move 5 Pillar 2: Works with Shopify Flow triggers, templates, and inbound action receiver', async () => {
  const settingsMap = new Map();
  const findingsUpdates = [];
  const fakeDb = {
    stores: {
      findMany: async () => [{
        id: 'store-flow-1',
        organization_id: 'org-flow-1',
        shop_domain: 'flow-brand.myshopify.com',
        platform: 'shopify',
        access_token: 'enc',
        granted_scopes: 'read_orders,write_flow_triggers',
      }],
    },
    store_settings: {
      findFirst: async ({ where }) => settingsMap.has(`${where.store_id}|${where.settings_group}`)
        ? { id: `${where.store_id}|${where.settings_group}`, settings: settingsMap.get(`${where.store_id}|${where.settings_group}`) }
        : null,
      create: async ({ data }) => { settingsMap.set(`${data.store_id}|${data.settings_group}`, data.settings); return data; },
      update: async ({ where, data }) => { settingsMap.set(where.id, data.settings); return data; },
    },
    intelligence_findings: {
      updateMany: async (args) => { findingsUpdates.push(args); return { count: 1 }; },
    },
  };

  stubModule('../configs/database', { prisma: fakeDb });
  delete require.cache[require.resolve('../services/shopifyFlowService')];
  const flow = require('../services/shopifyFlowService');

  const statusInitial = await flow.getOrganizationFlowStatus('org-flow-1', { db: fakeDb });
  assert.equal(statusInitial.triggers_catalog.length, 3);
  assert.equal(statusInitial.templates.length, 3);
  assert.equal(statusInitial.flow_scope_granted, true);

  await flow.updateOrganizationFlowConfig('org-flow-1', {
    enabled: true,
    high_value_cart_threshold: 200,
    triggers: { revenue_leak_detected: true, checkout_error_spike: true, high_value_cart_unrecovered: true },
  }, { db: fakeDb });

  const sentMutations = [];
  const emitRes = await flow.emitFlowTrigger(
    { id: 'store-flow-1', shop_domain: 'flow-brand.myshopify.com', access_token: 'enc' },
    'checkout_error_spike',
    { incident_id: 'inc-99', severity: 'critical', title: 'Stripe gateway spike', error_rate_pct: 6.4 },
    {
      db: fakeDb,
      graphql: async (_store, mutation, vars) => {
        sentMutations.push({ mutation, vars });
        return { flowTriggerReceive: { userErrors: [] } };
      },
    },
  );
  assert.equal(emitRes.delivered, true);
  assert.equal(sentMutations[0].vars.handle, 'revluma-checkout-error-spike');
  assert.equal(sentMutations[0].vars.payload.error_rate_pct, 6.4);

  const inbound = await flow.handleInboundFlowAction(
    { action: 'acknowledge_finding', finding_id: 'find-42' },
    { store: { id: 'store-flow-1' }, db: fakeDb },
  );
  assert.equal(inbound.status, 'executed');
  assert.equal(findingsUpdates[0].where.id, 'find-42');
});

test('Move 5 Pillar 1 & 2: First Leak Receipt builds verified snapshot, launchShopify routes embedded=1 to /embedded/overview, and Embedded + Flow manifests exist', async () => {
  const settingsMap = new Map();
  const fakeDb = {
    stores: {
      findMany: async () => [{ id: 'store-1', shop_domain: 'fast-shop.myshopify.com', platform: 'shopify', status: 'active' }],
      findFirst: async () => ({ id: 'store-1', shop_domain: 'fast-shop.myshopify.com', access_token: 'enc', status: 'active', integration_state: 'connected' }),
    },
    orders: {
      findMany: async () => [
        { id: 'o1', total: '120.00', refunded_total: '20.00', discount_amount: '10.00', currency: 'USD', test_flag: false, cancel_reason: null, financial_status: 'PARTIALLY_REFUNDED' },
      ],
    },
    order_items: { findMany: async () => [] },
    product_variants: { findMany: async () => [] },
    abandoned_carts: {
      findMany: async () => [{ id: 'c1', total: '85.00', currency: 'USD' }],
    },
    intelligence_findings: {
      findMany: async () => [{
        id: 'find-1',
        type: 'abandoned_checkouts_open',
        title: 'Unrecovered checkouts sitting open',
        severity: 'high',
        summary: '1 cart over $85 waiting.',
        evidence: { impact_amount: 85, currency: 'USD' },
        detected_at: new Date(),
      }],
    },
    store_pixel_connections: { findUnique: async () => ({ status: 'awaiting_events', enabled_at: new Date(), last_event_at: null }) },
    store_settings: {
      findMany: async () => [],
      findFirst: async ({ where }) => settingsMap.get(where.settings_group) ? { id: where.settings_group, settings: settingsMap.get(where.settings_group) } : null,
      create: async ({ data }) => { settingsMap.set(data.settings_group, data.settings); return data; },
      update: async ({ where, data }) => { settingsMap.set(where.id, data.settings); return data; },
    },
    store_profiles: { findFirst: async () => ({ currency_code: 'USD', shop_name: 'Fast Shop', primary_domain_host: 'fastshop.com' }) },
  };

  stubModule('../configs/database', { prisma: fakeDb });
  delete require.cache[require.resolve('../services/firstLeakReceiptService')];
  const { buildFirstLeakReceipt } = require('../services/firstLeakReceiptService');

  const receipt = await buildFirstLeakReceipt(fakeDb, 'org-1', { id: 'store-1', shop_domain: 'fast-shop.myshopify.com' }, {
    phase: 'fast_pass_ready',
    fastPassDurationMs: 4200,
    backfillPendingDomains: ['customers', 'historical_orders'],
    persist: true,
  });

  assert.equal(receipt.phase, 'fast_pass_ready');
  assert.equal(receipt.fast_pass_duration_ms, 4200);
  assert.equal(receipt.pixel_status, 'awaiting_events');
  assert.equal(receipt.window_60d.net_sales, 100);
  assert.equal(receipt.window_60d.abandoned_carts_value, 85);
  assert.equal(receipt.top_leaks[0].id, 'find-1');
  assert.equal(settingsMap.get('first_leak_receipt').phase, 'fast_pass_ready');

  // Verify embedded launch routing keeps standalone intact while routing embedded=1 cleanly
  stubModule('../services/shopifyGraphql', { shopifyGraphql: async () => ({ shop: { id: '1' } }) });
  delete require.cache[require.resolve('../controller/shopifyController')];
  const { launchShopify } = require('../controller/shopifyController');
  const query = { shop: 'fast-shop.myshopify.com', timestamp: String(Math.floor(Date.now() / 1000)), embedded: '1', host: 'YWRtaW4uc2hvcGlmeS5jb20=' };
  const msg = Object.keys(query).sort().map((k) => `${k}=${query[k]}`).join('&');
  query.hmac = crypto.createHmac('sha256', process.env.SHOPIFY_API_SECRET).update(msg).digest('hex');

  let redirected = null;
  await launchShopify(
    { query, headers: {}, cookies: {} },
    { redirect(url) { redirected = url; return this; }, status() { return { json() { return this; } }; } },
    (err) => { throw err; },
  );
  const parsed = new URL(redirected);
  assert.equal(parsed.pathname, '/embedded/overview');
  assert.equal(parsed.searchParams.get('embedded'), '1');
  assert.equal(parsed.searchParams.get('host'), 'YWRtaW4uc2hvcGlmeS5jb20=');

  // Verify Vercel embedded CSP & Shopify CLI embedded + Flow trigger TOMLs
  const repoRoot = path.resolve(__dirname, '../../..');
  const vercelCfg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'vercel.json'), 'utf8'));
  const embeddedHdr = vercelCfg.headers.find((h) => h.source === '/embedded/:path*');
  assert.ok(embeddedHdr, '/embedded/:path* header block must exist in vercel.json');
  assert.ok(embeddedHdr.headers.some((h) => h.key === 'Content-Security-Policy' && h.value.includes('admin.shopify.com')));
  assert.ok(fs.existsSync(path.join(repoRoot, 'shopify-app/shopify.app.embedded.toml')));
  const flowToml = fs.readFileSync(path.join(repoRoot, 'shopify-app/extensions/revluma-flow-triggers/shopify.extension.toml'), 'utf8');
  assert.match(flowToml, /revluma-revenue-leak-detected/);
  assert.match(flowToml, /revluma-checkout-error-spike/);
  assert.match(flowToml, /revluma-high-value-cart-unrecovered/);
});

test('Move 5 Pillar 1: Two-phase syncShopifyStore bounds Phase 1 orders to 60d, skips customers, auto-connects Web Pixel, and runs Deep Backfill', async () => {
  const settingsMap = new Map();
  const seenQueries = [];
  let pixelConnectCalls = 0;
  let rfmCalls = 0;
  let customerCalls = 0;

  const fakeDb = {
    stores: {
      findUnique: async () => ({ status: 'active', updated_at: new Date(), last_synced_at: null }),
      findMany: async () => [{ id: 'store-tp-1', organization_id: 'org-tp-1', shop_domain: 'tp.myshopify.com', platform: 'shopify', status: 'active' }],
      update: async () => ({}),
      updateMany: async () => ({ count: 1 }),
    },
    intelligence_order_coverage: { deleteMany: async () => ({ count: 0 }) },
    store_sync_domain_states: { findMany: async () => [], findUnique: async () => null, upsert: async () => ({}) },
    orders: { findMany: async () => [] },
    order_items: { findMany: async () => [] },
    product_variants: { findMany: async () => [] },
    abandoned_carts: { findMany: async () => [], updateMany: async () => ({ count: 0 }) },
    intelligence_findings: { findMany: async () => [] },
    store_pixel_connections: { findUnique: async () => null },
    store_profiles: { findFirst: async () => ({ currency_code: 'USD', shop_name: 'TwoPhase Shop' }) },
    store_settings: {
      findMany: async () => [],
      findFirst: async ({ where }) => settingsMap.get(where.settings_group) ? { id: where.settings_group, settings: settingsMap.get(where.settings_group) } : null,
      create: async ({ data }) => { settingsMap.set(data.settings_group, data.settings); return data; },
      update: async ({ where, data }) => { settingsMap.set(where.id, data.settings); return data; },
    },
    customers: { upsert: async () => { customerCalls += 1; return {}; } },
  };

  stubModule('../configs/database', { prisma: fakeDb });
  stubModule('../services/coordination', {
    acquireLease: async (key) => ({ key, owner: 'owner-1' }),
    startHeartbeat: () => () => {},
    releaseLease: async () => true,
  });
  stubModule('../services/syncSupervisor', { recordSyncOutcome: async () => ({}) });
  stubModule('../services/syncDomainState', {
    beginAttempt: async () => ({}),
    recordProgress: async () => ({}),
    recordSuccess: async () => ({}),
    recordDegraded: async () => ({}),
    recordFailure: async () => ({}),
    mergeCheckpoint: async () => ({}),
    snapshot: async () => [],
  });
  stubModule('../services/storeProfileSync', { syncStoreProfile: async () => ({}) });
  stubModule('../services/productSync', {
    syncProducts: async () => 5,
    forEachLimited: async (items, _c, fn) => { for (const i of items) await fn(i); },
    WRITE_CONCURRENCY: 2,
  });
  stubModule('../services/inventorySync', { syncInventoryAndLocations: async () => ({ inventory: { items: 2, levels: 2 }, locations: { count: 1 } }) });
  stubModule('../services/authorizedDataService', {
    FAST_PASS_AUTHORIZED_RESOURCE_IDS: ['shop.policies', 'discount-nodes', 'themes'],
    syncAuthorizedResources: async () => ({ succeeded: 1, failed: 0, missing_scope: 0, unsupported: 0, backoff: 0, results: [] }),
  });
  stubModule('../services/authorizedResourceCatalog', { authorizedResourceIds: () => ['shop.policies', 'discount-nodes', 'themes', 'collections'] });
  stubModule('../services/pixelConnectionService', {
    pixelStatus: async () => ({ state: 'not_installed', can_connect: true }),
    connectPixel: async () => { pixelConnectCalls += 1; return { status: 'connected' }; },
  });
  stubModule('../services/funnelSnapshotService', { syncStoreFunnel: async () => ({}) });
  stubModule('../services/intelligenceFindingsAggregator', { evaluateOrganizationFindings: async () => ({ findings: [] }) });
  stubModule('../services/intelligenceFindingsRepository', {
    persistVerifiedFindings: async () => 0,
    clearUnobservedFindings: async () => 0,
  });
  stubModule('../services/intelligenceShopifyCoverageProducer', { certifyAndRecord: async () => ({ certified: true }) });
  stubModule('../services/integrationRetry', { finalizeSyncRetry: async () => ({}) });
  stubModule('../services/mlService', { rfmSync: async () => { rfmCalls += 1; return { success: true }; } });
  stubModule('../services/shopifyGraphql', {
    shopifyGraphql: async (_store, query, vars) => {
      if (query.includes('RevlumaGrantedScopes')) {
        return { currentAppInstallation: { accessScopes: [{ handle: 'read_orders' }] } };
      }
      if (query.includes('orders(')) {
        seenQueries.push(vars?.query || 'ALL');
        return { orders: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } };
      }
      if (query.includes('abandonedCheckouts(')) {
        return { abandonedCheckouts: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } };
      }
      if (query.includes('customers(')) {
        return { customers: { nodes: [{ id: 'gid://shopify/Customer/1', email: 'c@example.com' }], pageInfo: { hasNextPage: false, endCursor: null } } };
      }
      return {};
    },
  });

  delete require.cache[require.resolve('../services/shopifySync')];
  const { syncShopifyStore, runBackgroundDeepBackfill } = require('../services/shopifySync');

  const prevFlag = process.env.AUTHORIZED_RESOURCE_SYNC_ENABLED;
  process.env.AUTHORIZED_RESOURCE_SYNC_ENABLED = 'true';
  try {
    const storeObj = { id: 'store-tp-1', organization_id: 'org-tp-1', shop_domain: 'tp.myshopify.com', platform: 'shopify', granted_scopes: 'read_orders,write_pixels' };
    const phase1 = await syncShopifyStore(storeObj, { reconcileWebhooks: false, twoPhase: true });

    assert.equal(phase1.success, true);
    assert.equal(phase1.phase, 'fast_pass_ready');
    assert.equal(phase1.deepBackfillScheduled, true);
    assert.equal(pixelConnectCalls, 1, 'Web Pixel must auto-activate during Fast Pass when write_pixels is granted');
    assert.equal(customerCalls, 0, 'Customer sync must NOT block Phase 1 Fast Pass');
    assert.equal(rfmCalls, 0, 'RFM must NOT block Phase 1 Fast Pass');
    assert.ok(seenQueries[0].includes("created_at:>='"), 'Phase 1 orders query must be 60d-bounded');
    assert.equal(settingsMap.get('first_leak_receipt').phase, 'fast_pass_ready');

    // Now invoke Phase 2 Deep Backfill explicitly and verify completion
    const cutoff = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();
    const phase2 = await runBackgroundDeepBackfill(storeObj, { cutoffIso: cutoff, fastPassDurationMs: 1200, skipCustomers: true });
    assert.equal(phase2.completed, true);
    assert.equal(customerCalls, 1, 'Deep Backfill must sync customers');
    assert.equal(rfmCalls, 1, 'Deep Backfill must run rfmSync');
    assert.ok(seenQueries[1].includes("created_at:<'"), 'Deep Backfill must sync historical <60d orders');
    assert.equal(settingsMap.get('first_leak_receipt').phase, 'complete');
  } finally {
    if (prevFlag === undefined) delete process.env.AUTHORIZED_RESOURCE_SYNC_ENABLED;
    else process.env.AUTHORIZED_RESOURCE_SYNC_ENABLED = prevFlag;
  }
});

test('Step 4 COGS Margin Lens: findings and store money-at-risk upgrade from gross sales to true margin impact and fail closed when COGS is absent', () => {
  const { applyMarginImpactToFinding, summarizeStoreMarginAtRisk } = require('../services/netProfitService');

  const moneyFinding = {
    id: 'find-1',
    finding_contract: {
      kind: 'money',
      money: { low: 1000, likely: 1200, high: 1400, currency: 'USD', headline_amount: 1000 },
    },
    evidence: { references: [] },
  };

  // Verified 40% gross margin (net_revenue=1000, cogs_total=600 -> gross_profit=400 -> 40%)
  const netProfitVerified = {
    currency: 'USD',
    truth_status: 'verified_shopify_unit_costs',
    mixed_currency: false,
    summary: {
      net_revenue: 1000,
      cogs_total: 600,
      cogs_coverage_pct: 95,
      contribution_margin_before_ads: 350,
    },
    sku_leaderboard: [
      { sku: 'HERO-01', margin_pct: 25 },
    ],
  };

  const upgraded = applyMarginImpactToFinding(moneyFinding, netProfitVerified);
  assert.equal(upgraded.margin_impact.status, 'verified');
  assert.equal(upgraded.margin_impact.gross_sales_low, 1000);
  assert.equal(upgraded.margin_impact.margin_low, 400);
  assert.equal(upgraded.margin_impact.margin_likely, 480);
  assert.equal(upgraded.margin_impact.margin_high, 560);
  assert.equal(upgraded.margin_impact.contribution_margin_low, 350);
  assert.equal(upgraded.margin_impact.gross_margin_pct, 40);

  // SKU-specific override on matching SKU reference uses exact SKU margin
  const skuFinding = {
    ...moneyFinding,
    evidence: { references: [{ id: 'sku:1', source_type: 'sku', source_record_id: 'HERO-01' }] },
  };
  const skuUpgraded = applyMarginImpactToFinding(skuFinding, netProfitVerified);
  assert.equal(skuUpgraded.margin_impact.source, 'sku_unit_cost');
  assert.equal(skuUpgraded.margin_impact.margin_low, 250);

  // Store-wide summary converts deduplicated gross risk to true margin
  const storeMargin = summarizeStoreMarginAtRisk(
    { currencies: [{ currency: 'USD', low: 1000, likely: 1200, high: 1400 }] },
    netProfitVerified,
  );
  assert.equal(storeMargin.status, 'verified');
  assert.equal(storeMargin.currencies[0].margin_low, 400);

  // Missing COGS never fabricates a percentage
  const noCogs = applyMarginImpactToFinding(moneyFinding, {
    currency: 'USD',
    truth_status: 'awaiting_cogs',
    summary: { net_revenue: 1000, cogs_total: null, cogs_coverage_pct: 0 },
  });
  assert.equal(noCogs.margin_impact.status, 'awaiting_cogs');
  assert.equal(noCogs.margin_impact.margin_low, null);

  // Currency mismatch fails closed cleanly
  const mismatch = applyMarginImpactToFinding(moneyFinding, {
    currency: 'EUR',
    truth_status: 'verified_shopify_unit_costs',
    summary: { net_revenue: 1000, cogs_total: 600, cogs_coverage_pct: 95 },
  });
  assert.equal(mismatch.margin_impact.status, 'currency_mismatch');
  assert.equal(mismatch.margin_impact.margin_low, null);
});

