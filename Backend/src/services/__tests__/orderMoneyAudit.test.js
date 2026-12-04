'use strict';

// Phase 1 exit gates 1.1–1.2: the Admin re-read audit of stored order money.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// No network and no token handling in unit tests.
const graphqlPath = path.join(__dirname, '..', 'shopifyGraphql.js');
require.cache[graphqlPath] = { id: graphqlPath, filename: graphqlPath, loaded: true, exports: { shopifyGraphql: async () => { throw new Error('unexpected network call'); } } };

const { auditStore, runOrderMoneyAudits, compareOrder, spreadSample } = require('../leakProgram/orderMoneyAudit');

const money = (amount, currencyCode = 'EUR') => ({ shopMoney: { amount, currencyCode } });
const NOW = new Date('2026-12-05T12:00:00Z');

function shopifyOrder(id, overrides = {}) {
  return {
    id: `gid://shopify/Order/${id}`,
    currentTotalPriceSet: money('104.90'),
    totalPriceSet: money('104.90'),
    totalRefundedSet: money('0.00'),
    subtotalPriceSet: money('100.00'),
    totalDiscountsSet: money('0.00'),
    totalTipReceivedSet: money('0.00'),
    totalTaxSet: money('18.92'),
    totalReceivedSet: money('104.90'),
    originalTotalDutiesSet: null,
    taxesIncluded: true,
    dutiesIncluded: false,
    shippingAddress: { countryCodeV2: 'IT' },
    shippingLines: { nodes: [{ title: 'Standard', isRemoved: false, originalPriceSet: money('4.90'), discountedPriceSet: money('4.90') }], pageInfo: { hasNextPage: false } },
    ...overrides,
  };
}

function storedRow(id, overrides = {}) {
  return {
    id: `row-${id}`, external_order_id: String(id), ordered_at: new Date('2026-11-20T00:00:00Z'),
    gross_total: '104.90', total: '104.90', refunded_total: '0.00', subtotal: '100.00', discount_amount: '0.00',
    shipping_amount: '4.90', shipping_discount: '0.00', tax_amount: '18.92', duties_amount: '0.00',
    taxes_included: true, duties_included: false, ship_country: 'IT', currency: 'EUR',
    ...overrides,
  };
}

test('a stored row equal to Shopify to the cent matches and reconciles', () => {
  const result = compareOrder(storedRow(1), shopifyOrder(1));
  assert.deepEqual(result.mismatches, []);
  assert.equal(result.reconciles, true);
});

test('a null shipping amount (DI-01) and a one-cent drift are both reported', () => {
  const result = compareOrder(storedRow(1, { shipping_amount: null, tax_amount: '18.91' }), shopifyOrder(1));
  assert.deepEqual(result.mismatches.map((m) => m.field).sort(), ['shipping_amount', 'tax_amount']);
  const shipping = result.mismatches.find((m) => m.field === 'shipping_amount');
  assert.deepEqual(shipping, { field: 'shipping_amount', stored: null, shopify: 4.9 });
});

test('the identity check fails when Shopify parts do not add up with the mapped shipping', () => {
  // A total that includes a fee the mapping does not know about.
  const result = compareOrder(storedRow(1, { gross_total: '109.90', total: '109.90' }), shopifyOrder(1, { totalPriceSet: money('109.90'), currentTotalPriceSet: money('109.90') }));
  assert.equal(result.reconciles, false);
  assert.equal(result.difference, 5);
});

test('the sample is spread over the window, not the latest ten', () => {
  const rows = Array.from({ length: 30 }, (_, i) => i);
  assert.deepEqual(spreadSample(rows, 10), [0, 3, 6, 9, 12, 15, 18, 21, 24, 27]);
  assert.deepEqual(spreadSample([1, 2], 10), [1, 2]);
});

function fakePrisma(rows, audits = []) {
  return {
    audits,
    orders: { findMany: async (args) => { fakePrisma.lastWhere = args.where; return rows; } },
    stores: { findMany: async () => [{ id: 'store-1', platform: 'shopify' }] },
    order_money_audits: {
      findFirst: async () => null,
      create: async ({ data }) => { audits.push(data); return data; },
      deleteMany: async () => ({ count: 0 }),
    },
  };
}

test('auditStore re-reads the sampled orders by id and counts matches', async () => {
  const rows = [storedRow(11), storedRow(12, { shipping_amount: null }), storedRow(13)];
  let asked;
  const graphql = async (_store, query, variables) => {
    asked = variables.ids;
    assert.match(query, /nodes\(ids: \$ids\)/);
    return { nodes: [shopifyOrder(11), shopifyOrder(12), null] };
  };
  const result = await auditStore(fakePrisma(rows), { id: 'store-1' }, { now: NOW, graphql });
  assert.deepEqual(asked, ['gid://shopify/Order/11', 'gid://shopify/Order/12', 'gid://shopify/Order/13']);
  assert.equal(result.status, 'completed');
  assert.equal(result.sampled, 3);
  assert.equal(result.matched, 1);
  assert.equal(result.reconciled, 2);
  assert.deepEqual(result.details.field_mismatches, { shipping_amount: 1 });
  assert.deepEqual(result.details.coverage, { orders: 3, shipping_known: 2 });
  assert.equal(result.details.orders[2].missing_in_shopify, true);
  // Cancelled orders are out of the sample; the window is 90 days.
  assert.deepEqual(fakePrisma.lastWhere.OR, [{ recovery_status: null }, { recovery_status: { not: 'cancelled' } }]);
  assert.equal(fakePrisma.lastWhere.ordered_at.gte.toISOString(), '2026-09-06T12:00:00.000Z');
});

test('without address access the audit still runs and skips only the country check', async () => {
  const rows = [storedRow(21, { ship_country: 'IT' })];
  const graphql = async (_store, query) => {
    if (/shippingAddress/.test(query)) {
      throw Object.assign(new Error('denied'), { code: 'SHOPIFY_GRAPHQL_ERROR', retryable: false, shopifyErrors: [{ message: 'Access denied for shippingAddress field.' }] });
    }
    const { shippingAddress, ...node } = shopifyOrder(21);
    void shippingAddress;
    return { nodes: [node] };
  };
  const result = await auditStore(fakePrisma(rows), { id: 'store-1' }, { now: NOW, graphql });
  assert.equal(result.details.field_tier, 'no_address');
  assert.equal(result.details.field_rejections.length, 1);
  assert.equal(result.matched, 1);
});

test('no orders: skipped, without calling Shopify', async () => {
  const result = await auditStore(fakePrisma([]), { id: 'store-1' }, { now: NOW, graphql: async () => { throw new Error('no'); } });
  assert.equal(result.status, 'skipped');
});

test('a Shopify failure is recorded as a failed audit row, not thrown', async () => {
  const prisma = fakePrisma([storedRow(1)]);
  const error = Object.assign(new Error('x'), { code: 'SHOPIFY_GRAPHQL_ERROR', shopifyErrors: [{ message: 'Field does not exist' }] });
  const result = await runOrderMoneyAudits(prisma, { now: NOW, graphql: async () => { throw error; } });
  assert.deepEqual(result, { stores: 1, completed: 0, skipped: 0, failed: 1, pruned: 0 });
  assert.equal(prisma.audits[0].status, 'failed');
  assert.equal(prisma.audits[0].error_code, 'SHOPIFY_GRAPHQL_ERROR');
});

test('a store audited within 20 hours is skipped', async () => {
  const prisma = fakePrisma([storedRow(1)]);
  prisma.order_money_audits.findFirst = async () => ({ id: 'recent' });
  const result = await runOrderMoneyAudits(prisma, { now: NOW, graphql: async () => { throw new Error('no'); } });
  assert.equal(result.skipped, 1);
  assert.equal(prisma.audits.length, 0);
});
