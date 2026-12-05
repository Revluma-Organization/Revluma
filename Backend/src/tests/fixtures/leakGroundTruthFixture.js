'use strict';

// A synthetic store in which every ground-truth leak probe and every Revluma
// data-integrity probe should come back present. Used by
// leakReplay.integration.js against real PostgreSQL. All rows are synthetic
// test data: no real merchant, shopper or customer.
//
// Shape: { table: rows[] } in insert order. Ids are deterministic per store.

const DAY = 24 * 60 * 60 * 1000;

function utcDay(date, offsetDays) {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  return new Date(day.getTime() + offsetDays * DAY);
}

/**
 * @param {{ storeId: string, organizationId: string, customerIds: string[], asOf: Date }} input
 *   customerIds: at least 12 existing customer ids of the store.
 */
function buildLeakFixture({ storeId, organizationId, customerIds, asOf }) {
  if (!Array.isArray(customerIds) || customerIds.length < 12) throw new Error('need 12 customer ids');
  const at = (days) => new Date(asOf.getTime() - days * DAY);
  const synced = asOf;

  const domains = ['orders', 'products', 'variants', 'inventory', 'locations', 'transactions', 'fulfillments', 'refunds', 'abandoned_checkouts', 'analytics.reports', 'shop.policies'];
  const store_sync_domain_states = domains.map((domain) => ({
    store_id: storeId, domain, status: 'ok', records_discovered: domain === 'abandoned_checkouts' ? 12 : 10,
    pagination_complete: true, last_attempted_at: synced, last_succeeded_at: synced, last_checked_at: synced,
    // The sync bug reproduced: every checkout retrieved is marked unavailable.
    checkpoint: domain === 'abandoned_checkouts' ? { source_unavailable: 12 } : {},
  }));

  // 12 abandoned checkouts, 4 to 25 days old, known customer, never recovered.
  const abandoned_carts = Array.from({ length: 12 }, (_, i) => ({
    store_id: storeId, customer_id: customerIds[i], cart_value: '10.00', currency: 'USD',
    abandoned_at: at(4 + i * 1.75), source_resource: 'abandonedCheckouts', source_state: 'unavailable',
    source_checkout_id: `gid://shopify/AbandonedCheckout/${9000 + i}`, source_checkout_token: `tok-${storeId.slice(0, 8)}-${i}`,
  }));

  // ShopifyQL funnel: 28 current days and 28 previous days of 'total', plus splits.
  const funnel_daily_snapshots = [];
  const push = (day, dimension, value, sessions, carts, checkouts, completed, bounces = null) => funnel_daily_snapshots.push({
    store_id: storeId, day, dimension, dimension_value: value, sessions, cart_sessions: carts, checkout_sessions: checkouts,
    completed_sessions: completed, bounces, source: 'shopifyql',
  });
  for (let offset = 1; offset <= 56; offset += 1) {
    const day = utcDay(asOf, -offset);
    if (offset > 28) { push(day, 'total', 'all', 400, 8, 2, 0, 300); continue; }
    push(day, 'total', 'all', 200, 4, 1, 0, 150);
    push(day, 'session_country', 'China', 80, 0, 0, 0, 76);
    push(day, 'session_country', 'United States', 120, 4, 1, 0, 74);
    push(day, 'referrer_source', 'search', 60, 0, 0, 0, 50);
    push(day, 'referrer_source', 'direct', 140, 4, 1, 0, 100);
    push(day, 'session_device_type', 'mobile', 60, 0, 0, 0, 50);
    push(day, 'session_device_type', 'desktop', 140, 4, 1, 0, 100);
    push(day, 'landing_page_path', '/blogs/news/a-long-read', 20, 0, 0, 0, 18);
    push(day, 'landing_page_path', '/products/retired-title', 1, 0, 0, 0, 1);
    push(day, 'landing_page_path', '/products/title-1', 2, 0, 0, 0, 1);
    push(day, 'landing_page_path', '/', 177, 4, 1, 0, 130);
  }

  // Catalogue: 25 active titles with no description, one retired (draft)
  // title that still receives landing traffic. 10 digital, 15 physical.
  const products = [];
  const product_variants = [];
  const inventory_items = [];
  const inventory_levels = [];
  for (let i = 1; i <= 25; i += 1) {
    const digital = i <= 10;
    products.push({ store_id: storeId, external_id: `gid://shopify/Product/${i}`, name: `Title ${i}`, slug: `title-${i}`, type: 'Book', status: 'active', description: '' });
    product_variants.push({
      store_id: storeId, product_external_id: `gid://shopify/Product/${i}`, external_id: `gid://shopify/ProductVariant/${i}`,
      price: i === 25 ? '0.00' : '12.00', inventory_item_external_id: `gid://shopify/InventoryItem/${i}`, requires_shipping: !digital,
    });
    inventory_items.push({ store_id: storeId, external_id: `gid://shopify/InventoryItem/${i}`, tracked: !digital, requires_shipping: !digital });
    if (!digital) {
      inventory_levels.push({
        store_id: storeId, inventory_item_external_id: `gid://shopify/InventoryItem/${i}`, location_external_id: 'gid://shopify/Location/1',
        quantities: { available: i === 11 ? 0 : 5 },
      });
    }
  }
  products.push({ store_id: storeId, external_id: 'gid://shopify/Product/99', name: 'Retired title', slug: 'retired-title', type: 'Book', status: 'draft', description: 'Out of print.' });
  const locations = [{ store_id: storeId, external_id: 'gid://shopify/Location/1', name: 'Warehouse', is_active: true }];

  // 12 live orders over 50 days, 10 with a discount code, none with a
  // recorded shipping amount; one 5-day-old order still unfulfilled.
  const orders = Array.from({ length: 12 }, (_, i) => ({
    store_id: storeId, customer_id: customerIds[i], external_order_id: `gid://shopify/Order/${7000 + i}`,
    total: '30.00', subtotal: '30.00', discount_amount: i < 10 ? '5.00' : '0.00', coupon_code: i < 10 ? 'WELCOME10' : null,
    currency: 'USD', ordered_at: at(5 + i * 4), display_fulfillment_status: i === 0 ? 'UNFULFILLED' : 'FULFILLED',
    test_flag: false, shipping_amount: null,
  }));
  const order_transactions = [
    ...orders.map((o, i) => ({ store_id: storeId, external_order_id: o.external_order_id, external_id: `gid://shopify/OrderTransaction/${8000 + i}`, kind: 'SALE', status: 'SUCCESS', gateway: 'shopify_payments', amount: '30.00', currency: 'USD', processed_at: o.ordered_at })),
    { store_id: storeId, external_order_id: orders[1].external_order_id, external_id: 'gid://shopify/OrderTransaction/8100', kind: 'SALE', status: 'FAILURE', gateway: 'shopify_payments', amount: '30.00', currency: 'USD', processed_at: at(8.9), error_code: 'DO_NOT_HONOR' },
    { store_id: storeId, external_order_id: orders[2].external_order_id, external_id: 'gid://shopify/OrderTransaction/8101', kind: 'SALE', status: 'FAILURE', gateway: 'shopify_payments', amount: '30.00', currency: 'USD', processed_at: at(12.9), error_code: 'DO_NOT_HONOR' },
    // Stored the way the order sync writes it (upper case).
    { store_id: storeId, external_order_id: orders[3].external_order_id, external_id: 'gid://shopify/OrderTransaction/8200', kind: 'REFUND', status: 'SUCCESS', gateway: 'shopify_payments', amount: '40.00', currency: 'USD', processed_at: at(10) },
    // A legacy mixed-case row outside the 60-day refund window that the
    // refund detector cannot read: keeps the integrity probe present.
    { store_id: storeId, external_order_id: 'gid://shopify/Order/6999', external_id: 'gid://shopify/OrderTransaction/8201', kind: 'Refund', status: 'Success', gateway: 'manual', amount: '5.00', currency: 'USD', processed_at: at(100) },
  ];

  const commerce_resource_records = [{
    store_id: storeId, resource_id: 'shop.policies', source_id: 'REFUND_POLICY', sync_run_id: storeId,
    content_hash: 'f'.repeat(64), synced_at: synced, active: true,
    payload: { type: 'REFUND_POLICY', body: '<p>Items can be returned within 30 days if unworn, unwashed and with the tags attached.</p>' },
  }];

  // Pixel events (Phase 5 probes): 3 checkouts, each refused the same store
  // discount code and shown the same delivery error. The third alert pair
  // arrives without a checkout token, as Shopify can send it, and is counted
  // by its pixel session. No pixel connection row, so the pixel integrity
  // probe (last event per connection) stays present.
  const events = [];
  for (let i = 0; i < 3; i += 1) {
    const hash = `rc${String(i).padStart(30, '0')}`;
    const session = `rc-session-${i}`;
    const base = { store_id: storeId, session_id: session, anonymous_id: `rc-client-${i}`, source: 'web_pixel', received_at: at(2) };
    const alertCheckout = i < 2 ? { checkout_token_hash: hash } : {};
    events.push(
      { ...base, event_type: 'CHECKOUT_STARTED', source_event_id: `rc-start-${i}`, created_at: at(3 - i * 0.1),
        payload: { shopify_event: 'checkout_started', device: 'desktop', checkout_token_hash: hash, currency: 'USD', total: 40 } },
      { ...base, event_type: 'CHECKOUT_ALERT', source_event_id: `rc-discount-${i}`, created_at: at(3 - i * 0.1 - 0.01),
        payload: { shopify_event: 'alert_displayed', device: 'desktop', alert_type: 'DISCOUNT_ERROR', alert_message: 'Enter a valid discount code', discount_code: 'RCTEST10', discount_code_known: true, ...alertCheckout } },
      { ...base, event_type: 'CHECKOUT_ALERT', source_event_id: `rc-delivery-${i}`, created_at: at(3 - i * 0.1 - 0.02),
        payload: { shopify_event: 'alert_displayed', device: 'desktop', alert_type: 'DELIVERY_ERROR', alert_message: 'Shipping not available for your address', ...alertCheckout } },
    );
  }

  return {
    organizationId,
    tables: {
      store_sync_domain_states, abandoned_carts, funnel_daily_snapshots, products, product_variants, locations,
      inventory_items, inventory_levels, orders, order_transactions, commerce_resource_records, events,
    },
  };
}

module.exports = { buildLeakFixture };
