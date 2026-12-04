'use strict';

// Revenue-leak program, Phase 1: money definitions pinned by tests.
// What "subtotal", "discount", "shipping" and "net" mean is decided once in
// orderMoney.js; these tests make the old "66% off" reading impossible.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  merchandiseDiscountPct, netRevenue, shippingFromLines, reconcileOrder,
  graphqlOrderMoney, orderMoneyColumns, ORDER_FIELD_TIERS, withOrderFieldFallback,
} = require('../orderMoney');
const { shopifyGraphqlOrderTotals } = require('../shopifyOrderFinancials');

const money = (amount, currencyCode = 'EUR') => ({ shopMoney: { amount, currencyCode } });
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('$40 off a $100 order is 40%, never 66.7%', () => {
  // subtotal is after discounts: $60. The old formula was 40 / 60.
  close(merchandiseDiscountPct({ subtotal: 60, discount: 40 }), 40);
  close(merchandiseDiscountPct({ lineItems: [{ original_total: 100, discount_amount: 40 }], subtotal: 60, discount: 40 }), 40);
  assert.notEqual(Math.round(merchandiseDiscountPct({ subtotal: 60, discount: 40 })), 67);
});

test('a 100% discount is 100%, and no discount is 0%', () => {
  close(merchandiseDiscountPct({ subtotal: 0, discount: 25 }), 100);
  close(merchandiseDiscountPct({ lineItems: [{ original_total: 25, discount_amount: 25 }], subtotal: 0, discount: 25 }), 100);
  close(merchandiseDiscountPct({ subtotal: 80, discount: 0 }), 0);
  close(merchandiseDiscountPct({ subtotal: 0, discount: 0 }), 0);
  close(merchandiseDiscountPct({}), 0);
});

test('line allocations decide the share and exclude a shipping discount', () => {
  // Free-shipping code worth 7.42 on a 43.98 basket: nothing off merchandise.
  const lines = [{ original_total: '21.99', discount_amount: '0' }, { original_total: '21.99', discount_amount: '0' }];
  close(merchandiseDiscountPct({ lineItems: lines, subtotal: 43.98, discount: 7.42 }), 0);
});

test('per-line allocation: an order-level code spread over lines and a line-level code', () => {
  const lines = [
    { original_total: 50, discount_amount: 10 }, // order-level 10% allocated
    { original_total: 30, discount_amount: 3 + 15 }, // 10% + a line-level 15 off
  ];
  close(merchandiseDiscountPct({ lineItems: lines, subtotal: 52, discount: 28 }), 35);
});

test('REST webhook lines: price x quantity and discount_allocations', () => {
  const lines = [
    { price: '20.00', quantity: 2, discount_allocations: [{ amount: '4.00' }, { amount: '2.00' }] },
    { price: '10.00', quantity: 1, discount_allocations: [] },
  ];
  close(merchandiseDiscountPct({ lineItems: lines, subtotal: 44, discount: 6 }), 12);
});

test('incomplete lines fall back to the order-level base, not to the subtotal', () => {
  const lines = [{ original_total: 100, discount_amount: 40 }, { title: 'no price' }];
  close(merchandiseDiscountPct({ lineItems: lines, subtotal: 60, discount: 40 }), 40);
});

test('no stored discount percentage can exceed 100 or go below 0', () => {
  close(merchandiseDiscountPct({ lineItems: [{ original_total: 10, discount_amount: 15 }] }), 100);
  close(merchandiseDiscountPct({ subtotal: 10, discount: -5 }), 0);
});

test('net revenue after refunds is gross minus refunded, never negative', () => {
  assert.deepEqual(netRevenue({ gross_total: '100.00', refunded_total: '30.00', total: '100.00' }), { amount: 70, basis: 'gross_minus_refunded' });
  assert.deepEqual(netRevenue({ gross_total: 100, refunded_total: 120 }), { amount: 0, basis: 'gross_minus_refunded' });
  assert.deepEqual(netRevenue({ gross_total: 100 }), { amount: 100, basis: 'gross_minus_refunded' });
  assert.deepEqual(netRevenue({ total: 55.5 }), { amount: 55.5, basis: 'after_returns_total' });
  assert.deepEqual(netRevenue({}), { amount: null, basis: 'unknown' });
});

test('stored net: a refund without a return lowers it (sync and webhook agree)', () => {
  // Goodwill refund of 30 on a 100 order: Shopify keeps currentTotalPriceSet
  // at 100 because nothing was returned.
  const totals = shopifyGraphqlOrderTotals({
    currentTotalPriceSet: money('100.00'), totalPriceSet: money('100.00'), totalRefundedSet: money('30.00'),
  });
  assert.equal(totals.net, 70);
  // A return of a 40 item, refunded: both views agree on 60.
  assert.equal(shopifyGraphqlOrderTotals({
    currentTotalPriceSet: money('60.00'), totalPriceSet: money('100.00'), totalRefundedSet: money('40.00'),
  }).net, 60);
  // An unpaid order edited down: nothing refunded, the current total wins.
  assert.equal(shopifyGraphqlOrderTotals({
    currentTotalPriceSet: money('80.00'), totalPriceSet: money('100.00'), totalRefundedSet: money('0.00'),
  }).net, 80);
});

test('shipping: discounted price summed over lines, removed lines ignored', () => {
  assert.deepEqual(shippingFromLines([
    { original_price: 7.42, discounted_price: 0 },
    { original_price: 5, discounted_price: 5, is_removed: true },
  ]), { charged: 0, discount: 7.42 });
  assert.deepEqual(shippingFromLines([{ original_price: 4.9, discounted_price: 4.9 }]), { charged: 4.9, discount: 0 });
  assert.deepEqual(shippingFromLines([]), { charged: 0, discount: 0 });
  assert.deepEqual(shippingFromLines([{ original_price: 5 }]), { charged: null, discount: null });
  assert.deepEqual(shippingFromLines(null), { charged: null, discount: null });
});

test('reconcile: subtotal + shipping + tax + duties = gross, to the cent', () => {
  assert.equal(reconcileOrder({ gross_total: '124.40', subtotal: '100.00', shipping_amount: '4.90', tax_amount: '19.50', duties_amount: '0' }).reconciles, true);
  // Tax-inclusive store: tax is already inside subtotal and shipping.
  assert.equal(reconcileOrder({ gross_total: 104.9, subtotal: 100, shipping_amount: 4.9, tax_amount: 18.92, taxes_included: true }).reconciles, true);
  const off = reconcileOrder({ gross_total: 104.9, subtotal: 100, shipping_amount: 4.89, tax_amount: 0 });
  assert.equal(off.reconciles, false);
  assert.equal(off.difference, 0.01);
  assert.deepEqual(reconcileOrder({ gross_total: 10, subtotal: 10 }).missing, ['shipping_amount']);
});

test('GraphQL order maps to the same columns as the equivalent REST webhook', () => {
  const graphql = {
    totalTaxSet: money('3.40'),
    totalReceivedSet: money('24.90'),
    originalTotalDutiesSet: null,
    taxesIncluded: true,
    dutiesIncluded: false,
    shippingAddress: { countryCodeV2: 'it' },
    presentmentCurrencyCode: 'EUR',
    sourceName: 'web',
    test: false,
    tags: ['vip'],
    shippingLines: {
      nodes: [{ title: 'Standard', code: 'STD', source: 'shopify', carrierIdentifier: null, isRemoved: false, originalPriceSet: money('4.90'), discountedPriceSet: money('4.90') }],
      pageInfo: { hasNextPage: false },
    },
  };
  const rest = {
    total_price: '24.90',
    total_tax: '3.40',
    original_total_duties_set: null,
    taxes_included: true,
    duties_included: false,
    shipping_address: { country_code: 'IT' },
    presentment_currency: 'EUR',
    source_name: 'web',
    test: false,
    tags: 'vip',
    shipping_lines: [{ title: 'Standard', code: 'STD', source: 'shopify', carrier_identifier: null, price: '4.90', discounted_price: '4.90' }],
  };
  const fromSync = orderMoneyColumns({ gross_total_price: 24.9, ...graphqlOrderMoney(graphql) });
  const fromWebhook = orderMoneyColumns(rest);
  delete fromSync.total_received; // GraphQL only
  assert.deepEqual(fromSync, fromWebhook);
  assert.equal(fromWebhook.shipping_amount, 4.9);
  assert.equal(fromWebhook.duties_amount, 0);
  assert.equal(fromWebhook.ship_country, 'IT');
  assert.equal(fromWebhook.gross_total, 24.9);
});

test('unknown stays unknown: a missing key never overwrites a stored value', () => {
  assert.deepEqual(orderMoneyColumns({}), {});
  // A truncated shipping-line page is unknown, not a partial sum.
  const truncated = graphqlOrderMoney({ shippingLines: { nodes: [{ discountedPriceSet: money('5.00') }], pageInfo: { hasNextPage: true } } });
  assert.equal(truncated.shipping_lines, null);
  assert.equal(orderMoneyColumns(truncated).shipping_amount, undefined);
  // An order with no shipping address is a known "none".
  assert.equal(orderMoneyColumns({ shipping_address: null }).ship_country, null);
  // No shipping lines at all: shipping charged is a known zero.
  assert.equal(orderMoneyColumns({ shipping_lines: [] }).shipping_amount, 0);
});

test('the sync payload gross wins over its net total_price', () => {
  assert.equal(orderMoneyColumns({ total_price: 70, gross_total_price: 100 }).gross_total, 100);
  assert.equal(orderMoneyColumns({ total_price: '100.00' }).gross_total, 100);
});

test('the full field tier names the money fields the columns need', () => {
  const full = ORDER_FIELD_TIERS[0].selection;
  for (const field of ['totalTaxSet', 'originalTotalDutiesSet', 'shippingLines', 'shippingAddress', 'taxesIncluded', 'totalReceivedSet']) {
    assert.match(full, new RegExp(`\\b${field}\\b`));
  }
  assert.doesNotMatch(full, /\btotalDutiesSet\b/);
  assert.deepEqual(ORDER_FIELD_TIERS.map((t) => t.tier), ['full', 'no_address', 'base']);
  assert.doesNotMatch(ORDER_FIELD_TIERS[1].selection, /shippingAddress/);
  assert.equal(ORDER_FIELD_TIERS[2].selection, '');
});

const rejection = (message) => Object.assign(new Error('shopify_graphql_request_failed'), {
  code: 'SHOPIFY_GRAPHQL_ERROR', retryable: false, shopifyErrors: [{ message, codes: ['ACCESS_DENIED'] }],
});

test('a rejected field drops one tier and is logged as an error, never silently', async () => {
  const logged = [];
  const logger = { error: (event, data) => logged.push([event, data]) };
  const seen = [];
  const { result, tier, rejections } = await withOrderFieldFallback(async (selection) => {
    seen.push(selection);
    if (/shippingAddress/.test(selection)) throw rejection('Access denied for shippingAddress field.');
    return 'orders';
  }, { logger, storeId: 's1', context: 'order_sync' });
  assert.equal(result, 'orders');
  assert.equal(tier, 'no_address');
  assert.equal(seen.length, 2);
  assert.equal(rejections.length, 1);
  assert.equal(logged[0][0], 'shopify_order_money_fields_rejected');
  assert.equal(logged[0][1].rejected_tier, 'full');
  assert.equal(logged[0][1].next_tier, 'no_address');
});

test('the base tier keeps the order sync alive; its own failure still throws', async () => {
  const { tier } = await withOrderFieldFallback(async (selection) => {
    if (selection) throw rejection('Field does not exist');
    return [];
  });
  assert.equal(tier, 'base');
  await assert.rejects(withOrderFieldFallback(async () => { throw rejection('broken'); }), /shopify_graphql_request_failed/);
});

test('throttling, HTTP and pagination errors are not mistaken for a field rejection', async () => {
  let calls = 0;
  const throttled = Object.assign(new Error('t'), { code: 'SHOPIFY_GRAPHQL_ERROR', retryable: true });
  await assert.rejects(withOrderFieldFallback(async () => { calls += 1; throw throttled; }));
  assert.equal(calls, 1);
  const http = Object.assign(new Error('h'), { code: 'SHOPIFY_GRAPHQL_HTTP_ERROR' });
  await assert.rejects(withOrderFieldFallback(async () => { throw http; }), /h/);
});
