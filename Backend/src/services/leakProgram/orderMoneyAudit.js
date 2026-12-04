'use strict';

/**
 * Order money audit (revenue-leak program, Phase 1, exit gates 1.1–1.2).
 *
 * Once a day per connected Shopify store: take an evenly spread sample of the
 * store's orders from the last 90 days, re-read them from the Shopify Admin
 * API, and compare each stored money column with Shopify's value to the cent.
 * Independently, check Shopify's own identity
 *     totalPriceSet = subtotal + shipping + tax (unless included)
 *                     + duties (unless included) + tip
 * with the shipping amount as mapped, so a wrong shipping field or a wrong
 * sign cannot pass by agreeing with itself.
 *
 * One order_money_audits row per store and run: counts plus, per order, the
 * Shopify order id and the fields that differ. No customer data.
 */

const { shopifyGraphql: defaultGraphql } = require('../shopifyGraphql');
const { shopifyGraphqlOrderTotals } = require('../shopifyOrderFinancials');
const { withOrderFieldFallback, graphqlOrderMoney, orderMoneyColumns, reconcileOrder } = require('../orderMoney');
const { scheduledStoreFilter } = require('./replayJob');

const SAMPLE_SIZE = 10;
const WINDOW_DAYS = 90;
const MIN_GAP_MS = 20 * 60 * 60 * 1000;
const RETENTION_DAYS = 180;

// Columns compared to the cent, and the boolean/text columns compared exactly.
const MONEY_FIELDS = ['gross_total', 'total', 'refunded_total', 'subtotal', 'discount_amount',
  'shipping_amount', 'shipping_discount', 'tax_amount', 'duties_amount'];
const EXACT_FIELDS = ['taxes_included', 'duties_included', 'ship_country', 'currency'];

// `selection` is one of orderMoney.ORDER_FIELD_TIERS.
const auditQuery = (selection) => `query RevlumaOrderMoneyAudit($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on Order {
      id
      currentTotalPriceSet { shopMoney { amount currencyCode } }
      totalPriceSet { shopMoney { amount currencyCode } }
      totalRefundedSet { shopMoney { amount currencyCode } }
      subtotalPriceSet { shopMoney { amount currencyCode } }
      totalDiscountsSet { shopMoney { amount currencyCode } }
      totalTipReceivedSet { shopMoney { amount currencyCode } }${selection}
    }
  }
}`;

const cents = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(typeof value === 'object' ? value.toString() : value);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
};
const amount = (bag) => (bag?.shopMoney?.amount === undefined || bag?.shopMoney?.amount === null ? null : Number(bag.shopMoney.amount));

/** Evenly spread pick of `size` items from a list ordered by time. */
function spreadSample(rows, size = SAMPLE_SIZE) {
  if (rows.length <= size) return rows.slice();
  const out = [];
  for (let i = 0; i < size; i += 1) out.push(rows[Math.floor((i * rows.length) / size)]);
  return out;
}

/** What the stored row should hold, given Shopify's order right now. */
function expectedColumns(node) {
  const totals = shopifyGraphqlOrderTotals(node);
  const mapped = orderMoneyColumns({ gross_total_price: totals.gross, ...graphqlOrderMoney(node) });
  return {
    ...mapped,
    total: totals.net,
    refunded_total: totals.refunded,
    subtotal: amount(node.subtotalPriceSet),
    discount_amount: amount(node.totalDiscountsSet),
    currency: totals.currency,
  };
}

/** Field-by-field differences between a stored row and Shopify's values. */
function compareOrder(stored, node, { exactFields = EXACT_FIELDS } = {}) {
  const expected = expectedColumns(node);
  const mismatches = [];
  for (const field of MONEY_FIELDS) {
    const want = cents(expected[field]);
    const have = cents(stored[field]);
    if (want === null && have === null) continue;
    if (want !== have) mismatches.push({ field, stored: have === null ? null : have / 100, shopify: want === null ? null : want / 100 });
  }
  for (const field of exactFields) {
    const want = expected[field] ?? null;
    const have = stored[field] ?? null;
    if (want !== have) mismatches.push({ field, stored: have, shopify: want });
  }
  const identity = reconcileOrder({
    gross_total: amount(node.totalPriceSet),
    subtotal: amount(node.subtotalPriceSet),
    shipping_amount: expected.shipping_amount ?? null,
    tax_amount: expected.tax_amount ?? 0,
    duties_amount: expected.duties_amount ?? 0,
    tip_amount: amount(node.totalTipReceivedSet) ?? 0,
    taxes_included: expected.taxes_included === true,
    duties_included: expected.duties_included === true,
  });
  return { mismatches, reconciles: identity.reconciles, difference: identity.difference };
}

async function auditStore(prisma, store, { now = new Date(), graphql = defaultGraphql, logger = null } = {}) {
  const since = new Date(now.getTime() - WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const rows = await prisma.orders.findMany({
    // Cancelled orders keep their row but are out of revenue and not re-synced.
    where: {
      store_id: store.id, ordered_at: { gte: since, lte: now },
      OR: [{ recovery_status: null }, { recovery_status: { not: 'cancelled' } }],
    },
    orderBy: [{ ordered_at: 'desc' }, { id: 'asc' }],
    select: {
      id: true, external_order_id: true, ordered_at: true,
      ...Object.fromEntries([...MONEY_FIELDS, ...EXACT_FIELDS].map((field) => [field, true])),
    },
    take: 2000,
  });
  // Shipping coverage over the window (gate 1.1), from the same read.
  const coverage = { orders: rows.length, shipping_known: rows.filter((row) => row.shipping_amount !== null).length };
  const sample = spreadSample(rows.filter((row) => /^\d+$/.test(String(row.external_order_id))));
  if (!sample.length) {
    return { status: 'skipped', sampled: 0, matched: 0, reconciled: 0, details: { reason: 'no_orders_in_window', window_days: WINDOW_DAYS, coverage } };
  }
  const ids = sample.map((row) => `gid://shopify/Order/${row.external_order_id}`);
  const { result: data, tier, rejections } = await withOrderFieldFallback(
    (selection) => graphql(store, auditQuery(selection), { ids }),
    { logger, storeId: store.id, context: 'order_money_audit' },
  );
  // Without address access the ship-to country cannot be checked.
  const exactFields = tier === 'full' ? EXACT_FIELDS : EXACT_FIELDS.filter((field) => field !== 'ship_country');
  const byId = new Map((data?.nodes || []).filter(Boolean).map((node) => [String(node.id).split('/').pop(), node]));
  const orders = [];
  const fieldMismatches = {};
  let matched = 0;
  let reconciled = 0;
  for (const row of sample) {
    const node = byId.get(String(row.external_order_id));
    if (!node) { orders.push({ external_order_id: row.external_order_id, missing_in_shopify: true }); continue; }
    const result = compareOrder(row, node, { exactFields });
    if (!result.mismatches.length) matched += 1;
    if (result.reconciles) reconciled += 1;
    for (const m of result.mismatches) fieldMismatches[m.field] = (fieldMismatches[m.field] || 0) + 1;
    orders.push({ external_order_id: row.external_order_id, mismatches: result.mismatches, reconciles: result.reconciles, reconcile_difference: result.difference });
  }
  return {
    status: 'completed', sampled: sample.length, matched, reconciled,
    details: { window_days: WINDOW_DAYS, field_tier: tier, field_rejections: rejections, coverage, field_mismatches: fieldMismatches, orders },
  };
}

async function runOrderMoneyAudits(prisma, { now = new Date(), logger = null, graphql = defaultGraphql } = {}) {
  const stores = await prisma.stores.findMany({
    where: { AND: [scheduledStoreFilter(), { platform: 'shopify' }] },
    orderBy: { id: 'asc' },
    take: 200,
  });
  const result = { stores: stores.length, completed: 0, skipped: 0, failed: 0, pruned: 0 };
  for (const store of stores) {
    const recent = await prisma.order_money_audits.findFirst({
      where: { store_id: store.id, status: { in: ['completed', 'skipped'] }, created_at: { gte: new Date(now.getTime() - MIN_GAP_MS) } },
      select: { id: true },
    });
    if (recent) { result.skipped += 1; continue; }
    let row;
    try {
      row = await auditStore(prisma, store, { now, graphql, logger });
    } catch (error) {
      row = { status: 'failed', sampled: 0, matched: 0, reconciled: 0, details: { shopify_errors: error?.shopifyErrors || [] }, error_code: String(error?.code || error?.name || 'audit_failed').slice(0, 80) };
      logger?.warn?.('order_money_audit_failed', { store_id: store.id, error_type: row.error_code });
    }
    await prisma.order_money_audits.create({ data: { store_id: store.id, ...row } });
    result[row.status === 'failed' ? 'failed' : row.status === 'skipped' ? 'skipped' : 'completed'] += 1;
  }
  const pruned = await prisma.order_money_audits.deleteMany({
    where: { created_at: { lt: new Date(now.getTime() - RETENTION_DAYS * 24 * 60 * 60 * 1000) } },
  });
  result.pruned = pruned?.count || 0;
  return result;
}

module.exports = { runOrderMoneyAudits, auditStore, compareOrder, expectedColumns, spreadSample, auditQuery, MONEY_FIELDS, EXACT_FIELDS };
