'use strict';

/**
 * Order money definitions (revenue-leak program, Phase 1). One place for what
 * each stored amount means, so a detector cannot quietly use the wrong base.
 *
 * Stored on `orders` (Shopify Admin GraphQL source field in brackets):
 *   gross_total ........ order total before returns and refunds, incl. shipping,
 *                        tax and duties [totalPriceSet]
 *   total .............. NET order value after refunds and returns: the lower of
 *                        currentTotalPriceSet and gross_total - refunded_total
 *                        (shopifyOrderFinancials.shopifyGraphqlOrderTotals; the
 *                        webhook path stores total_price minus refunds)
 *   refunded_total ..... money refunded so far [totalRefundedSet]
 *   subtotal ........... line items AFTER line and order discounts, before
 *                        shipping, tax and duties; includes tax when
 *                        taxes_included [subtotalPriceSet]
 *   discount_amount .... all discounts before returns: merchandise AND shipping
 *                        discounts [totalDiscountsSet]
 *   shipping_amount .... shipping charged at checkout after shipping discounts,
 *                        before refunds: sum of shipping lines' discounted price
 *                        [shippingLines.discountedPriceSet]; 0 when the order
 *                        has no shipping line
 *   shipping_discount .. shipping lines' original minus discounted price
 *   tax_amount ......... total tax before returns [totalTaxSet]
 *   duties_amount ...... duties as charged when the order was created
 *                        [originalTotalDutiesSet]; 0 when none were charged
 *   total_received ..... money received before refunds [totalReceivedSet]
 *   discount_pct ....... MERCHANDISE discount as a share of the pre-discount
 *                        merchandise price (see merchandiseDiscountPct)
 *
 * Net revenue after refunds = gross_total - refunded_total, or `total` when
 * gross is unknown (netRevenue). Merchandise discount = discount_amount -
 * shipping_discount.
 */

const round2 = (n) => Math.round(n * 100) / 100;

function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(typeof value === 'object' && value !== null && typeof value.toString === 'function' ? value.toString() : value);
  return Number.isFinite(n) ? n : null;
}

/**
 * One line's pre-discount price and its discount, from either the sync's order
 * payload (original_total, discount_amount) or a REST webhook line item
 * (price × quantity, discount_allocations[].amount or total_discount).
 */
function lineMoney(item) {
  if (!item || typeof item !== 'object') return null;
  let original = num(item.original_total ?? item.original_line_total);
  if (original === null) {
    const price = num(item.price ?? item.unit_price);
    const quantity = num(item.quantity);
    if (price !== null && quantity !== null) original = price * quantity;
  }
  let discount = num(item.discount_amount);
  if (discount === null && Array.isArray(item.discount_allocations)) {
    discount = item.discount_allocations.reduce((sum, allocation) => sum + (num(allocation?.amount) ?? 0), 0);
  }
  if (discount === null) discount = num(item.total_discount);
  if (original === null) return null;
  return { original, discount: Math.max(0, discount ?? 0) };
}

/**
 * Merchandise discount %, 0–100.
 *
 * Primary: line discount allocations / line pre-discount totals. Shopify
 * allocates order-level discounts onto lines, so this covers both, and it
 * excludes shipping discounts (a free-shipping code is not "x% off").
 *
 * Fallback without usable lines: discount / (subtotal + discount). The subtotal
 * is already after discounts, so dividing by it alone overstates the share:
 * $40 off a $100 order has subtotal $60, and 40/60 reads "66.7% off". That was
 * the formula before Phase 1 and every discounted order carried it.
 */
function merchandiseDiscountPct({ lineItems = null, subtotal = null, discount = null } = {}) {
  const lines = Array.isArray(lineItems) ? lineItems.map(lineMoney) : [];
  if (lines.length && lines.every(Boolean)) {
    const original = lines.reduce((sum, line) => sum + line.original, 0);
    const discounted = lines.reduce((sum, line) => sum + line.discount, 0);
    if (original > 0) return Math.min(100, Math.max(0, (discounted / original) * 100));
    return 0;
  }
  const s = num(subtotal);
  const d = Math.max(0, num(discount) ?? 0);
  if (s === null || s + d <= 0) return 0;
  return Math.min(100, (d / (s + d)) * 100);
}

/**
 * Net revenue after refunds: gross minus refunded, never below zero. Uses the
 * after-returns total only when gross is unknown (orders synced before
 * gross_total existed), and says so.
 */
function netRevenue({ gross_total = null, total = null, refunded_total = null } = {}) {
  const gross = num(gross_total);
  const refunded = num(refunded_total) ?? 0;
  if (gross !== null) return { amount: round2(Math.max(0, gross - refunded)), basis: 'gross_minus_refunded' };
  const current = num(total);
  if (current === null) return { amount: null, basis: 'unknown' };
  return { amount: round2(Math.max(0, current)), basis: 'after_returns_total' };
}

/** Shipping charged and shipping discount from Shopify shipping lines. */
function shippingFromLines(lines) {
  if (!Array.isArray(lines)) return { charged: null, discount: null };
  let charged = 0;
  let original = 0;
  for (const line of lines) {
    if (line?.is_removed) continue;
    const d = num(line?.discounted_price);
    const o = num(line?.original_price);
    if (d === null) return { charged: null, discount: null };
    charged += d;
    original += o ?? d;
  }
  return { charged: round2(charged), discount: round2(Math.max(0, original - charged)) };
}

/**
 * Do the stored parts add up to the stored gross, to the cent?
 *   gross = subtotal + shipping + tax (unless included) + duties (unless included)
 * plus a tip when the caller passes tip_amount (not stored; the Admin audit reads it).
 */
function reconcileOrder(order = {}) {
  const gross = num(order.gross_total);
  const subtotal = num(order.subtotal);
  const shipping = num(order.shipping_amount);
  const tax = num(order.tax_amount) ?? 0;
  const duties = num(order.duties_amount) ?? 0;
  const tip = num(order.tip_amount) ?? 0;
  if (gross === null || subtotal === null || shipping === null) {
    return { reconciles: null, expected: null, difference: null, missing: ['gross_total', 'subtotal', 'shipping_amount'].filter((k) => num(order[k]) === null) };
  }
  const expected = round2(subtotal + shipping + (order.taxes_included ? 0 : tax) + (order.duties_included ? 0 : duties) + tip);
  const difference = round2(gross - expected);
  return { reconciles: Math.abs(difference) < 0.005, expected, difference, missing: [] };
}

/**
 * The Admin GraphQL Order fields behind the money columns. Shared by the order
 * sync and the per-order enrichment so both read the same fields, and checked
 * against the Admin schema by shopifyQueryFields.test.js: one unknown field
 * fails the whole query (Order.totalDutiesSet did, until Phase 1).
 */
const ORDER_MONEY_SELECTION = `
          presentmentCurrencyCode sourceName test tags taxesIncluded dutiesIncluded
          totalTaxSet { shopMoney { amount currencyCode } }
          totalReceivedSet { shopMoney { amount currencyCode } }
          originalTotalDutiesSet { shopMoney { amount currencyCode } }
          shippingLines(first: 5) {
            nodes {
              title code source carrierIdentifier isRemoved
              originalPriceSet { shopMoney { amount currencyCode } }
              discountedPriceSet { shopMoney { amount currencyCode } }
            }
            pageInfo { hasNextPage }
          }`;

// The ship-to address is protected customer data: a shop or app without
// address access gets an access error for it, which fails the whole query.
const ORDER_ADDRESS_SELECTION = `
          shippingAddress { countryCodeV2 }`;

// Field tiers, richest first. A query that Shopify rejects for a field is
// retried one tier down, so missing access can never stop the order sync;
// the rejection is logged as an error and the money audit records it.
const ORDER_FIELD_TIERS = [
  { tier: 'full', selection: ORDER_MONEY_SELECTION + ORDER_ADDRESS_SELECTION },
  { tier: 'no_address', selection: ORDER_MONEY_SELECTION },
  { tier: 'base', selection: '' },
];

function isFieldRejection(error) {
  return error?.code === 'SHOPIFY_GRAPHQL_ERROR' && !error.retryable;
}

/**
 * Run `run(selection)` with the richest tier Shopify accepts. Resolves to
 * { result, tier, rejections }. Errors other than a GraphQL rejection (HTTP,
 * throttling, pagination) are thrown unchanged.
 */
async function withOrderFieldFallback(run, { logger = null, storeId = null, context = 'order_query' } = {}) {
  const rejections = [];
  for (let index = 0; index < ORDER_FIELD_TIERS.length; index += 1) {
    const { tier, selection } = ORDER_FIELD_TIERS[index];
    try {
      const result = await run(selection);
      return { result, tier, rejections };
    } catch (error) {
      if (!isFieldRejection(error) || index === ORDER_FIELD_TIERS.length - 1) throw error;
      rejections.push({ tier, shopify_errors: error.shopifyErrors || [] });
      logger?.error?.('shopify_order_money_fields_rejected', {
        store_id: storeId, context, rejected_tier: tier, next_tier: ORDER_FIELD_TIERS[index + 1].tier,
        shopify_errors: error.shopifyErrors || [],
      });
    }
  }
  /* istanbul ignore next */
  throw new Error('unreachable');
}

function shopAmount(bag) {
  const amount = bag?.shopMoney?.amount ?? bag?.shop_money?.amount;
  return num(amount);
}

/**
 * Admin GraphQL order -> the REST-shaped money keys a Shopify order webhook
 * already carries, so one mapper (orderMoneyColumns) serves both paths. A
 * truncated shipping-line page yields `shipping_lines: null` (unknown), never
 * a partial sum.
 */
function graphqlOrderMoney(order) {
  if (!order || typeof order !== 'object') return {};
  const connection = order.shippingLines;
  let shippingLines;
  if (connection === undefined) shippingLines = undefined;
  else if (!connection || !Array.isArray(connection.nodes) || connection.pageInfo?.hasNextPage) shippingLines = null;
  else {
    shippingLines = connection.nodes.map((line) => ({
      title: line?.title ?? null,
      code: line?.code ?? null,
      source: line?.source ?? null,
      carrier_identifier: line?.carrierIdentifier ?? null,
      is_removed: line?.isRemoved === true,
      price: shopAmount(line?.originalPriceSet),
      discounted_price: shopAmount(line?.discountedPriceSet),
    }));
  }
  const out = {
    total_tax: order.totalTaxSet === undefined ? undefined : shopAmount(order.totalTaxSet),
    total_received: order.totalReceivedSet === undefined ? undefined : shopAmount(order.totalReceivedSet),
    taxes_included: typeof order.taxesIncluded === 'boolean' ? order.taxesIncluded : undefined,
    duties_included: typeof order.dutiesIncluded === 'boolean' ? order.dutiesIncluded : undefined,
    original_total_duties_set: order.originalTotalDutiesSet === undefined ? undefined
      : (order.originalTotalDutiesSet ? { shop_money: { amount: shopAmount(order.originalTotalDutiesSet) } } : null),
    shipping_lines: shippingLines,
    shipping_address: order.shippingAddress === undefined ? undefined
      : (order.shippingAddress ? { country_code: order.shippingAddress.countryCodeV2 ?? null } : null),
    presentment_currency: order.presentmentCurrencyCode ?? undefined,
    source_name: order.sourceName ?? undefined,
    test: typeof order.test === 'boolean' ? order.test : undefined,
    tags: Array.isArray(order.tags) ? order.tags : undefined,
  };
  return Object.fromEntries(Object.entries(out).filter(([, value]) => value !== undefined));
}

const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

/**
 * Money columns from a Shopify order payload (REST webhook, or the sync's
 * REST-shaped payload). A key the payload does not carry maps to undefined, so
 * an update never overwrites a known value with "unknown".
 *
 * Gross: the sync payload carries `gross_total_price` (its `total_price` is
 * already net); a REST webhook's `total_price` is the pre-refund total.
 */
function orderMoneyColumns(payload = {}) {
  const out = {};
  if (has(payload, 'gross_total_price')) out.gross_total = num(payload.gross_total_price) ?? undefined;
  else if (has(payload, 'total_price')) out.gross_total = num(payload.total_price) ?? undefined;
  if (has(payload, 'total_tax')) out.tax_amount = num(payload.total_tax) ?? undefined;
  if (has(payload, 'total_received')) out.total_received = num(payload.total_received) ?? undefined;
  if (has(payload, 'original_total_duties_set')) {
    // No duties set means no duties were charged.
    out.duties_amount = payload.original_total_duties_set ? (shopAmount(payload.original_total_duties_set) ?? undefined) : 0;
  }
  if (typeof payload.taxes_included === 'boolean') out.taxes_included = payload.taxes_included;
  if (typeof payload.duties_included === 'boolean') out.duties_included = payload.duties_included;
  if (has(payload, 'shipping_lines') && Array.isArray(payload.shipping_lines)) {
    const lines = payload.shipping_lines.map((line) => ({
      title: line?.title ? String(line.title).slice(0, 255) : null,
      code: line?.code ? String(line.code).slice(0, 255) : null,
      source: line?.source ? String(line.source).slice(0, 96) : null,
      carrier: line?.carrier_identifier ? String(line.carrier_identifier).slice(0, 96) : null,
      is_removed: line?.is_removed === true,
      original_price: num(line?.price),
      discounted_price: num(line?.discounted_price ?? line?.price),
    }));
    const { charged, discount } = shippingFromLines(lines);
    if (charged !== null) {
      out.shipping_amount = charged;
      out.shipping_discount = discount;
      out.shipping_lines = lines.slice(0, 20);
    }
  }
  if (has(payload, 'shipping_address')) {
    const code = payload.shipping_address?.country_code;
    // Null is a real answer: an order with no shipping address (digital, pickup).
    out.ship_country = typeof code === 'string' && /^[A-Za-z]{2}$/.test(code) ? code.toUpperCase() : null;
  }
  if (typeof payload.presentment_currency === 'string' && /^[A-Za-z]{3}$/.test(payload.presentment_currency)) {
    out.presentment_currency = payload.presentment_currency.toUpperCase();
  }
  if (typeof payload.source_name === 'string' && payload.source_name) out.source_name = payload.source_name.slice(0, 96);
  if (typeof payload.test === 'boolean') out.test_flag = payload.test;
  if (Array.isArray(payload.tags)) out.tags = payload.tags.map(String).slice(0, 100);
  else if (typeof payload.tags === 'string') out.tags = payload.tags.split(',').map((tag) => tag.trim()).filter(Boolean).slice(0, 100);
  return Object.fromEntries(Object.entries(out).filter(([, value]) => value !== undefined));
}

module.exports = {
  merchandiseDiscountPct, netRevenue, shippingFromLines, reconcileOrder, lineMoney,
  ORDER_MONEY_SELECTION, ORDER_ADDRESS_SELECTION, ORDER_FIELD_TIERS, withOrderFieldFallback, isFieldRejection,
  graphqlOrderMoney, orderMoneyColumns,
};
