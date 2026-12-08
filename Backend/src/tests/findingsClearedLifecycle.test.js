'use strict';

// Findings whose condition is no longer present are closed as `cleared`, only
// when the condition was re-evaluated on fresh synchronized data, and reopen if
// the condition comes back. Merchant decisions (resolved, dismissed) are never
// touched.

const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateOrganizationFindings } = require('../services/intelligenceFindingsAggregator');
const { persistVerifiedFindings, clearUnobservedFindings } = require('../services/intelligenceFindingsRepository');
const { TRUSTED_SOURCE } = require('../services/intelligenceOrderCoverage');

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const STORE_ID = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-12-04T12:00:00.000Z');
const RECENT_SYNC = new Date('2026-12-04T11:30:00.000Z');
const OLD_SYNC = new Date('2026-11-27T08:54:00.000Z');
const key = type => `${type}:${STORE_ID}:current`;

function freshDomains(overrides = {}) {
  const names = ['store_domains', 'analytics.reports', 'orders', 'abandoned_checkouts', 'products', 'inventory', 'fulfillments', 'refunds'];
  const base = Object.fromEntries(names.map(domain => [domain, {
    domain, status: 'ok', capability_state: 'available', last_succeeded_at: RECENT_SYNC, pagination_complete: true,
  }]));
  for (const [domain, value] of Object.entries(overrides)) {
    if (value === null) delete base[domain];
    else base[domain] = { ...base[domain], domain, ...value };
  }
  return Object.values(base);
}

function openCart(overrides = {}) {
  return {
    status: 'abandoned', cart_value: 120, currency: 'USD', abandoned_at: new Date('2026-12-01T10:00:00Z'),
    source_resource: 'abandonedCheckouts', source_state: 'available', recovered_at: null, completed_at: null, ...overrides,
  };
}

function matches(row, where) {
  return Object.entries(where).every(([field, value]) => {
    if (value && typeof value === 'object' && Array.isArray(value.in)) return value.in.includes(row[field]);
    return row[field] === value;
  });
}

function makePrisma({
  primaryDomainHost = 'demo-store.myshopify.com',
  domains = [{ host: 'demo-store.myshopify.com', kind: 'myshopify', ssl_enabled: true, synced_at: RECENT_SYNC }],
  abandonedCarts = [],
  inventoryLevels = [{ inventory_item_external_id: 'ii-1', location_external_id: 'loc-1', quantities: { available: 12 }, synced_at: RECENT_SYNC }],
  variants = [{ external_id: 'v-1', product_external_id: 'p-1', inventory_item_external_id: 'ii-1', price: 20, available_for_sale: true, requires_shipping: true }],
  domainStates = freshDomains(),
  findings = [],
} = {}) {
  const rows = findings.map(row => ({ ...row }));
  return {
    rows,
    stores: {
      findMany: async () => [{ id: STORE_ID, status: 'active', last_synced_at: RECENT_SYNC, platform: 'shopify', shop_domain: 'demo-store.myshopify.com' }],
      findFirst: async () => ({ id: STORE_ID }),
    },
    webhook_registrations: { count: async () => 0 },
    store_sync_domain_states: { findMany: async () => domainStates, findFirst: async () => null },
    store_profiles: {
      findFirst: async () => ({ primary_domain_host: primaryDomainHost, myshopify_domain: 'demo-store.myshopify.com', primary_domain_ssl: true, currency_code: 'USD', synced_at: RECENT_SYNC }),
    },
    store_domains: { findMany: async () => domains },
    products: {
      count: async ({ where }) => (where && where.status === 'active' ? 15 : 17),
      findMany: async ({ where }) => [{ external_id: 'p-1', name: 'Demo product', status: 'active' }].filter(p =>
        (!where.status || p.status === where.status) && (!where.external_id || where.external_id.in.includes(p.external_id))),
    },
    product_variants: {
      findMany: async ({ where }) => variants.filter(v =>
        (where.price === undefined || (v.price !== null && Number(v.price) === Number(where.price))) &&
        (!where.inventory_item_external_id || where.inventory_item_external_id.in.includes(v.inventory_item_external_id))),
    },
    inventory_items: { findMany: async () => [{ external_id: 'ii-1', tracked: true, requires_shipping: true }] },
    locations: { findMany: async () => [{ external_id: 'loc-1', is_active: true }] },
    events: { count: async () => 0 },
    abandoned_carts: { findMany: async () => abandonedCarts },
    inventory_levels: { findMany: async () => inventoryLevels },
    intelligence_order_coverage: {
      findFirst: async () => ({ source: TRUSTED_SOURCE, source_run_id: 'run-1', certified_at: RECENT_SYNC, customer_lifetime_verified: false }),
    },
    order_transactions: { findMany: async () => [] },
    orders: { findMany: async () => [], findFirst: async () => null },
    intelligence_findings: {
      upsert: async ({ where, create, update }) => {
        const dedupe = where.organization_id_dedupe_key.dedupe_key;
        const existing = rows.find(row => row.organization_id === ORG_ID && row.dedupe_key === dedupe);
        if (existing) { Object.assign(existing, update); return existing; }
        const row = { id: `33333333-3333-4333-8333-${String(rows.length + 1).padStart(12, '0')}`, status: 'open', detected_at: NOW, updated_at: NOW, cleared_at: null, ...create };
        rows.push(row);
        return row;
      },
      updateMany: async ({ where, data }) => {
        const targets = rows.filter(row => matches(row, where));
        for (const row of targets) Object.assign(row, data);
        return { count: targets.length };
      },
    },
  };
}

function existingFinding(type, overrides = {}) {
  return {
    id: `44444444-4444-4444-8444-${String(type.length).padStart(12, '0')}`,
    organization_id: ORG_ID, store_id: STORE_ID, type, severity: 'high', status: 'open',
    title: 'old', description: 'old', evidence: { verified: true, observed_at: OLD_SYNC.toISOString() },
    dedupe_key: key(type), detected_at: new Date('2026-11-24T13:06:18Z'), updated_at: OLD_SYNC,
    acknowledged_at: null, resolved_at: null, dismissed_at: null, cleared_at: null, ...overrides,
  };
}

async function runPass(prisma) {
  const evaluated = await evaluateOrganizationFindings(prisma, ORG_ID, { now: NOW });
  const persisted = await persistVerifiedFindings(prisma, ORG_ID, evaluated.findings);
  const cleared = await clearUnobservedFindings(prisma, ORG_ID, evaluated);
  return { evaluated, persisted, cleared };
}

const row = (prisma, type) => prisma.rows.find(item => item.dedupe_key === key(type));

test('abandoned checkouts that aged out of the window clear the open finding (production case)', async () => {
  const prisma = makePrisma({ abandonedCarts: [], findings: [existingFinding('abandoned_checkouts_open')] });
  const { evaluated, cleared } = await runPass(prisma);

  assert.ok(evaluated.cleared.some(item => item.type === 'abandoned_checkouts_open'));
  assert.ok(!evaluated.findings.some(item => item.type === 'abandoned_checkouts_open'));
  assert.equal(cleared, 1);
  const finding = row(prisma, 'abandoned_checkouts_open');
  assert.equal(finding.status, 'cleared');
  assert.ok(finding.cleared_at instanceof Date);
  assert.equal(finding.resolved_at, null, 'clearing is not a merchant resolution');
});

test('a stale checkout sync never clears the finding', async () => {
  const prisma = makePrisma({
    domainStates: freshDomains({ abandoned_checkouts: { last_succeeded_at: OLD_SYNC } }),
    findings: [existingFinding('abandoned_checkouts_open')],
  });
  const { evaluated, cleared } = await runPass(prisma);
  assert.ok(!evaluated.cleared.some(item => item.type === 'abandoned_checkouts_open'));
  assert.equal(cleared, 0);
  assert.equal(row(prisma, 'abandoned_checkouts_open').status, 'open');
});

test('a failed or missing checkout sync row never clears the finding', async () => {
  for (const override of [{ status: 'failed', error_code: 'THROTTLED' }, null]) {
    const prisma = makePrisma({
      domainStates: freshDomains({ abandoned_checkouts: override }),
      findings: [existingFinding('abandoned_checkouts_open')],
    });
    const { cleared } = await runPass(prisma);
    assert.equal(cleared, 0);
    assert.equal(row(prisma, 'abandoned_checkouts_open').status, 'open');
  }
});

test('an acknowledged finding clears too; merchant-resolved and dismissed findings are never touched', async () => {
  for (const [status, expected] of [['acknowledged', 'cleared'], ['resolved', 'resolved'], ['dismissed', 'dismissed']]) {
    const prisma = makePrisma({ findings: [existingFinding('abandoned_checkouts_open', { status })] });
    await runPass(prisma);
    assert.equal(row(prisma, 'abandoned_checkouts_open').status, expected, status);
  }
});

test('a cleared finding reopens as a new occurrence when the condition returns', async () => {
  const prisma = makePrisma({
    abandonedCarts: [openCart(), openCart({ cart_value: 80 })],
    findings: [existingFinding('abandoned_checkouts_open', { status: 'cleared', cleared_at: OLD_SYNC, acknowledged_at: OLD_SYNC })],
  });
  const { evaluated, cleared } = await runPass(prisma);

  assert.ok(!evaluated.cleared.some(item => item.type === 'abandoned_checkouts_open'));
  assert.equal(cleared, 0);
  const finding = row(prisma, 'abandoned_checkouts_open');
  assert.equal(finding.status, 'open');
  assert.equal(finding.cleared_at, null);
  assert.equal(finding.acknowledged_at, null);
  assert.ok(finding.detected_at.getTime() > Date.parse('2026-11-24T13:06:18Z'), 'detected_at marks the new occurrence');
  assert.equal(finding.evidence.openAbandonedCount, 2);
});

test('a resolved finding is not reopened by a returning condition', async () => {
  const prisma = makePrisma({
    abandonedCarts: [openCart()],
    findings: [existingFinding('abandoned_checkouts_open', { status: 'resolved', resolved_at: OLD_SYNC })],
  });
  await runPass(prisma);
  assert.equal(row(prisma, 'abandoned_checkouts_open').status, 'resolved');
});

test('a custom primary domain on fresh domain data clears the storefront-domain finding', async () => {
  const prisma = makePrisma({
    primaryDomainHost: 'shop.example.com',
    domains: [
      { host: 'demo-store.myshopify.com', kind: 'myshopify', ssl_enabled: true, synced_at: RECENT_SYNC },
      { host: 'shop.example.com', kind: 'custom', ssl_enabled: true, synced_at: RECENT_SYNC },
    ],
    findings: [existingFinding('storefront_domain_unconfigured')],
  });
  await runPass(prisma);
  assert.equal(row(prisma, 'storefront_domain_unconfigured').status, 'cleared');
});

test('a condition still present is refreshed, never cleared', async () => {
  const prisma = makePrisma({ findings: [existingFinding('storefront_domain_unconfigured')] });
  const { evaluated } = await runPass(prisma);
  assert.ok(!evaluated.cleared.some(item => item.type === 'storefront_domain_unconfigured'));
  const finding = row(prisma, 'storefront_domain_unconfigured');
  assert.equal(finding.status, 'open');
  assert.notEqual(finding.title, 'old');
});

test('restocked inventory clears the stockout finding only when inventory and products are fresh', async () => {
  const restocked = makePrisma({ findings: [existingFinding('inventory_stockouts')] });
  await runPass(restocked);
  assert.equal(row(restocked, 'inventory_stockouts').status, 'cleared');

  const staleInventory = makePrisma({
    domainStates: freshDomains({ inventory: { last_succeeded_at: OLD_SYNC } }),
    findings: [existingFinding('inventory_stockouts')],
  });
  await runPass(staleInventory);
  assert.equal(row(staleInventory, 'inventory_stockouts').status, 'open');
});

test('repriced variants clear the zero-price finding', async () => {
  const prisma = makePrisma({ findings: [existingFinding('active_products_zero_price')] });
  await runPass(prisma);
  assert.equal(row(prisma, 'active_products_zero_price').status, 'cleared');
});

test('the repository only clears allow-listed types it was told about, never a reported one', async () => {
  const prisma = makePrisma({ findings: [existingFinding('revenue_change'), existingFinding('abandoned_checkouts_open')] });
  const reported = { dedupe_key: key('abandoned_checkouts_open') };
  const cleared = await clearUnobservedFindings(prisma, ORG_ID, {
    findings: [reported],
    cleared: [
      { storeId: STORE_ID, type: 'revenue_change', dedupe_key: key('revenue_change') },
      { storeId: STORE_ID, type: 'abandoned_checkouts_open', dedupe_key: key('abandoned_checkouts_open') },
      { storeId: 'not-a-uuid', type: 'inventory_stockouts', dedupe_key: 'inventory_stockouts:not-a-uuid:current' },
    ],
  });
  assert.equal(cleared, 0);
  assert.equal(row(prisma, 'revenue_change').status, 'open');
  assert.equal(row(prisma, 'abandoned_checkouts_open').status, 'open');
});

test('Wave A/B/Funnel leak findings such as traffic_to_unavailable_products clear when evaluated absent', async () => {
  const prisma = makePrisma({
    findings: [existingFinding('traffic_to_unavailable_products'), existingFinding('pixel_tracking_gap')],
  });
  const cleared = await clearUnobservedFindings(prisma, ORG_ID, {
    findings: [],
    cleared: [
      { storeId: STORE_ID, type: 'traffic_to_unavailable_products', dedupe_key: key('traffic_to_unavailable_products') },
      { storeId: STORE_ID, type: 'pixel_tracking_gap', dedupe_key: key('pixel_tracking_gap') },
    ],
  });
  assert.equal(cleared, 2);
  assert.equal(row(prisma, 'traffic_to_unavailable_products').status, 'cleared');
  assert.equal(row(prisma, 'pixel_tracking_gap').status, 'cleared');
});

test('new completed orders, recorded traffic, and fulfilled backlog clear stale core findings', async () => {
  const prisma = makePrisma({
    findings: [
      existingFinding('no_recent_orders'),
      existingFinding('traffic_without_orders'),
      existingFinding('no_recorded_traffic'),
      existingFinding('unfulfilled_orders_backlog'),
    ],
  });
  prisma.orders.findMany = async () => [{
    customer_id: 'cust-1',
    total: 95,
    currency: 'USD',
    ordered_at: new Date('2026-12-04T09:00:00Z'),
    recovery_status: 'paid',
    refunded_total: 0,
    display_fulfillment_status: 'FULFILLED',
    test_flag: false,
    cancel_reason: null,
  }];
  prisma.funnel_daily_snapshots = {
    findMany: async () => Array.from({ length: 7 }, (_, i) => ({
      day: new Date(Date.UTC(2026, 10, 27 + i)),
      dimension: 'total',
      dimension_value: 'all',
      sessions: 12,
      cart_sessions: 3,
      checkout_sessions: 2,
      completed_sessions: 1,
    })),
  };
  const evaluated = await evaluateOrganizationFindings(prisma, ORG_ID, { now: NOW });
  await persistVerifiedFindings(prisma, ORG_ID, evaluated.findings);
  const clearedCount = await clearUnobservedFindings(prisma, ORG_ID, evaluated);
  assert.equal(clearedCount, 4);
  for (const t of ['no_recent_orders', 'traffic_without_orders', 'no_recorded_traffic', 'unfulfilled_orders_backlog']) {
    assert.equal(row(prisma, t).status, 'cleared', `${t} should clear when fresh evidence contradicts it`);
  }
});

test('clearing is scoped to the organization', async () => {
  const prisma = makePrisma({ findings: [existingFinding('abandoned_checkouts_open', { organization_id: '99999999-9999-4999-8999-999999999999' })] });
  const cleared = await clearUnobservedFindings(prisma, ORG_ID, {
    findings: [], cleared: [{ storeId: STORE_ID, type: 'abandoned_checkouts_open', dedupe_key: key('abandoned_checkouts_open') }],
  });
  assert.equal(cleared, 0);
  assert.equal(prisma.rows[0].status, 'open');
});

test('a detector that cannot assess never clears its open finding (Phase 1 data contract)', async () => {
  // Zero products synced: inventory_stockouts is below its minimum sample, so
  // "no stockout seen" is not evidence that the stockout went away.
  const prisma = makePrisma({ findings: [existingFinding('inventory_stockouts')] });
  prisma.products.count = async () => 0;
  const { evaluated, cleared } = await runPass(prisma);
  const assessment = evaluated.detector_assessments.find(item => item.type === 'inventory_stockouts');
  assert.equal(assessment.state, 'cannot_assess');
  assert.ok(assessment.reasons.some(reason => reason.code === 'sample_below_minimum' && reason.sample === 'products_total'));
  assert.ok(!evaluated.cleared.some(item => item.type === 'inventory_stockouts'));
  assert.equal(cleared, 0);
  assert.equal(row(prisma, 'inventory_stockouts').status, 'open');
});
