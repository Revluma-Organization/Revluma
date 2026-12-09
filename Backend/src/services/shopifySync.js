const crypto = require('crypto');
const { prisma } = require('../configs/database');
const { rfmSync } = require('./mlService');
const { shopifyGraphql } = require('./shopifyGraphql');
const { cancelOrder, upsertOrder, upsertAbandonedCart } = require('./commerceWebhookService');
const { reconcileShopifyWebhooks } = require('./shopifyWebhookService');
const logger = require('../utils/logger');
const coordination = require('./coordination');
const { shopifyGraphqlOrderTotals } = require('./shopifyOrderFinancials');
const { withOrderFieldFallback, graphqlOrderMoney } = require('./orderMoney');
const { FEATURE_FIELDS, runPredictionChain } = require('./featureWorkerService');
const { syncProducts, forEachLimited } = require('./productSync');
const { beginAttempt, recordSuccess, recordFailure, recordDegraded, recordProgress, mergeCheckpoint, domainForSetupStage } = require('./syncDomainState');

// Customers are independent idempotent upserts; write a few at a time.
const CUSTOMER_WRITE_CONCURRENCY = 4;

const PAGE_SIZE = 100;
const MAX_SYNC_PAGES = 100; // Explicit cap: never report a partial import as successful.
const OPTIONAL_PREDICTION_TIMEOUT_MS = 12_000;

// A non-critical ML evaluation must never indefinitely block Shopify ingestion.
async function evaluateCartWithDeadline(task, storeId, cartId, timeoutMs = OPTIONAL_PREDICTION_TIMEOUT_MS) {
  let timer;
  try {
    await Promise.race([
      Promise.resolve().then(task),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('prediction deadline exceeded'), { code: 'PREDICTION_TIMEOUT' })), timeoutMs);
      }),
    ]);
  } catch (error) {
    logger.warn('shopify_cart_recovery_evaluation_deferred', {
      store_id: storeId, cart_id: cartId,
      error_type: error.code || error.name || 'evaluation_error',
    });
  } finally {
    clearTimeout(timer);
  }
}


function externalId(gid) {
  return String(gid || '').split('/').pop();
}

function money(value) {
  const amount = value?.shopMoney?.amount;
  if (amount === null || amount === undefined || amount === '') return null;
  const parsed = Number(amount);
  return Number.isFinite(parsed) ? parsed : null;
}

function nextConnectionCursor(connection, previousCursor, rootName) {
  if (!Array.isArray(connection?.nodes) || !connection.pageInfo || typeof connection.pageInfo.hasNextPage !== 'boolean') {
    throw new Error(`shopify_${rootName}_pagination_invalid`);
  }
  if (connection.pageInfo.hasNextPage && (!connection.pageInfo.endCursor || connection.pageInfo.endCursor === previousCursor)) {
    throw new Error(`shopify_${rootName}_pagination_stalled`);
  }
  return connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null;
}

async function fetchConnection(store, query, rootName, fetchPage = shopifyGraphql, { onPage, variables = {} } = {}) {
  const nodes = [];
  const sourceIds = new Set();
  let cursor = null;
  let pages = 0;
  const seenCursors = new Set();
  do {
    if (++pages > MAX_SYNC_PAGES) {
      throw Object.assign(new Error(`shopify_${rootName}_pagination_limit_exceeded`), { code: 'SHOPIFY_PAGINATION_LIMIT_EXCEEDED' });
    }
    const data = await fetchPage(store, query, { first: PAGE_SIZE, after: cursor, ...variables });
    const connection = data[rootName];
    if (!connection) throw new Error(`shopify_${rootName}_response_missing`);
    const nextCursor = nextConnectionCursor(connection, cursor, rootName);
    if (nextCursor && seenCursors.has(nextCursor)) {
      throw new Error(`shopify_${rootName}_pagination_stalled`);
    }
    if (nextCursor) seenCursors.add(nextCursor);
    for (const node of connection.nodes) {
      const id = externalId(node?.id);
      if (!id) throw Object.assign(new Error(`shopify_${rootName}_identity_missing`), { code: 'SHOPIFY_SOURCE_IDENTITY_INVALID' });
      if (sourceIds.has(id)) {
        throw Object.assign(new Error(`shopify_${rootName}_duplicate_record`), { code: 'SHOPIFY_SOURCE_DUPLICATE_RECORD' });
      }
      sourceIds.add(id);
      nodes.push(node);
    }
    cursor = nextCursor;
    if (typeof onPage === 'function') {
      try { await onPage({ pages, discovered: nodes.length }); } catch { /* best effort */ }
    }
  } while (cursor);
  Object.defineProperty(nodes, 'pagesCompleted', { value: pages, enumerable: false });
  return nodes;
}

async function syncCustomers(store) {
  const query = `
    query Customers($first: Int!, $after: String) {
      customers(first: $first, after: $after) {
        nodes {
          id email firstName lastName phone state
          emailMarketingConsent { marketingState consentUpdatedAt }
          smsMarketingConsent { marketingState consentUpdatedAt }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  `;
  const customers = await fetchConnection(store, query, 'customers', shopifyGraphql, {
    onPage: ({ pages, discovered }) => recordProgress(store.id, 'customers', { discovered, pagesCompleted: pages }),
  });
  await forEachLimited(customers, CUSTOMER_WRITE_CONCURRENCY, async (customer) => {
    const id = externalId(customer.id);
    const consentEmail = customer.emailMarketingConsent?.marketingState === 'SUBSCRIBED';
    const consentSms = customer.smsMarketingConsent?.marketingState === 'SUBSCRIBED';
    await prisma.customers.upsert({
      where: { store_id_external_id: { store_id: store.id, external_id: id } },
      create: {
        store_id: store.id,
        external_id: id,
        email: customer.email || `${id}@redacted.invalid`,
        full_name: [customer.firstName, customer.lastName].filter(Boolean).join(' ') || null,
        phone: customer.phone || null,
        status: customer.state === 'DISABLED' ? 'inactive' : 'active',
        consent_email: consentEmail,
        consent_sms: consentSms,
        consent_updated_at: new Date(),
      },
      update: {
        email: customer.email || `${id}@redacted.invalid`,
        full_name: [customer.firstName, customer.lastName].filter(Boolean).join(' ') || null,
        phone: customer.phone || null,
        status: customer.state === 'DISABLED' ? 'inactive' : 'active',
        consent_email: consentEmail,
        consent_sms: consentSms,
        consent_updated_at: new Date(),
      },
    });
  });
  return customers.length;
}

// Expand a nested connection before writing any parent. A cursor is only
// meaningful for that parent, and each additional read must still refer to the
// same source version. An interrupted or changed snapshot fails closed.
async function completeLineItems(store, records, type, graphql = shopifyGraphql) {
  if (!['Order', 'AbandonedCheckout'].includes(type)) throw new Error('Unsupported Shopify parent type');
  const fields = type === 'Order'
    ? 'id name quantity unfulfilledQuantity currentQuantity sku variantTitle product { id title } variant { id title sku } originalUnitPriceSet { shopMoney { amount currencyCode } } discountedUnitPriceSet { shopMoney { amount currencyCode } } originalTotalSet { shopMoney { amount currencyCode } } discountedTotalSet { shopMoney { amount currencyCode } } discountAllocations { allocatedAmountSet { shopMoney { amount currencyCode } } }'
    : 'id title variantTitle sku quantity product { id } variant { id } originalUnitPriceSet { shopMoney { amount currencyCode } }';
  const query = `query RevlumaNestedLines($id: ID!, $first: Int!, $after: String!) {
    node(id: $id) { id ... on ${type} { updatedAt lineItems(first: $first, after: $after) {
      nodes { ${fields} } pageInfo { hasNextPage endCursor }
    } } }
  }`;
  for (const record of records) {
    const incomplete = () => Object.assign(new Error('Shopify line item connection is incomplete'), { code: 'SHOPIFY_LINE_ITEMS_INCOMPLETE' });
    let connection = record?.lineItems;
    if (!connection || !Array.isArray(connection.nodes) || typeof connection.pageInfo?.hasNextPage !== 'boolean') throw incomplete();
    const items = [...connection.nodes];
    const ids = new Set();
    const addIds = nodes => {
      for (const item of nodes) {
        if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id)) throw incomplete();
        ids.add(item.id);
      }
    };
    addIds(items);
    const cursors = new Set();
    let pages = 1;
    while (connection.pageInfo.hasNextPage) {
      const cursor = connection.pageInfo.endCursor;
      if (typeof record.id !== 'string' || !record.id || typeof record.updatedAt !== 'string' ||
          !Number.isFinite(Date.parse(record.updatedAt)) || typeof cursor !== 'string' || !cursor || cursors.has(cursor)) throw incomplete();
      if (++pages > MAX_SYNC_PAGES) throw incomplete();
      cursors.add(cursor);
      const data = await graphql(store, query, { id: record.id, first: 250, after: cursor });
      const node = data?.node;
      if (!node || node.id !== record.id || node.updatedAt !== record.updatedAt) throw incomplete();
      connection = node.lineItems;
      if (!connection || !Array.isArray(connection.nodes) || typeof connection.pageInfo?.hasNextPage !== 'boolean') throw incomplete();
      addIds(connection.nodes);
      items.push(...connection.nodes);
    }
    record.lineItems = { nodes: items, pageInfo: connection.pageInfo };
  }
}

function orderPayload(order) {
  // Money semantics (Shopify Admin GraphQL):
  //   totalPriceSet ........ total before returns/refunds
  //   currentTotalPriceSet . total after returns/refunds (authoritative net)
  //   totalRefundedSet ..... amount refunded so far
  // `orders.total` stores the net value, so a refunded order (e.g. #1004:
  // $1,025 gross, $1,025 refunded) is persisted at $0 and contributes nothing
  // to recorded revenue. The refunded amount is carried separately so gross can
  // be reconstructed (net + refunded) without guessing.
  const totals = shopifyGraphqlOrderTotals(order);
  return {
    id: externalId(order.id),
    name: order.name || null,
    checkout_token: order.checkoutToken || null,
    cart_token: order.cartToken || null,
    created_at: order.createdAt,
    updated_at: order.updatedAt || null,
    processed_at: order.processedAt || null,
    closed_at: order.closedAt || null,
    cancelled_at: order.cancelledAt,
    cancel_reason: order.cancelReason || null,
    financial_status: order.displayFinancialStatus,
    fulfillment_status: order.displayFulfillmentStatus || null,
    total_price: totals.net,
    total_refunded: totals.refunded,
    // currentTotalPriceSet is already refund-adjusted, so the webhook normaliser
    // must not subtract the same refunds again.
    refunds: [],
    subtotal_price: money(order.subtotalPriceSet),
    total_discounts: money(order.totalDiscountsSet),
    // `total_price` above is net; the pre-refund total travels separately.
    gross_total_price: totals.gross,
    // Shipping lines, tax, duties, ship-to country, source, tags: the same
    // REST-shaped keys a Shopify order webhook carries (orderMoney.js).
    ...graphqlOrderMoney(order),
    // No silent USD: a missing currency fails closed during ingestion.
    currency: totals.currency,
    customer: order.customer ? {
      id: externalId(order.customer.id),
      email: order.customer.email,
      first_name: order.customer.firstName,
      last_name: order.customer.lastName,
      phone: order.customer.phone,
    } : null,
    discount_codes: (order.discountCodes || []).map((code) => ({ code })),
    line_items: (order.lineItems?.nodes || []).map((item) => ({
      id: externalId(item.id),
      product_id: externalId(item.product?.id),
      variant_id: externalId(item.variant?.id),
      title: item.name,
      variant_title: item.variantTitle || item.variant?.title || null,
      sku: item.sku || item.variant?.sku || null,
      quantity: item.quantity,
      fulfilled_quantity: Number.isInteger(item.quantity) && Number.isInteger(item.unfulfilledQuantity)
        ? Math.max(0, item.quantity - item.unfulfilledQuantity) : null,
      remaining_quantity: Number.isInteger(item.unfulfilledQuantity) ? item.unfulfilledQuantity : null,
      price: money(item.originalUnitPriceSet),
      discounted_price: money(item.discountedUnitPriceSet),
      original_total: money(item.originalTotalSet),
      discounted_total: money(item.discountedTotalSet),
      discount_amount: (item.discountAllocations || []).reduce((sum, allocation) => {
        const amount = money(allocation.allocatedAmountSet);
        return amount === null ? sum : sum + amount;
      }, 0),
      currency: item.originalUnitPriceSet?.shopMoney?.currencyCode || null,
    })),
  };
}

function grantedOrderScopes(data) {
  const scopes = data?.currentAppInstallation?.accessScopes;
  if (!Array.isArray(scopes)) throw Object.assign(new Error('Shopify did not return granted access scopes'), { code: 'SHOPIFY_SCOPES_UNVERIFIED' });
  return new Set(scopes.map(item => item?.handle).filter(Boolean));
}

async function verifyOrderReadScope(store, graphql = shopifyGraphql) {
  const data = await graphql(store, 'query RevlumaGrantedScopes { currentAppInstallation { accessScopes { handle } } }');
  const scopes = grantedOrderScopes(data);
  const persistedScopes = new Set(String(store.granted_scopes || '').split(',').map(scope => scope.trim()).filter(Boolean));
  // Log only capability booleans; never log access tokens or complete permission lists.
  logger.info('shopify_order_scope_comparison', {
    store_id: store.id,
    oauth_recorded_read_orders: persistedScopes.has('read_orders'),
    shopify_current_read_orders: scopes.has('read_orders'),
    oauth_scopes_recorded: persistedScopes.size > 0,
    shopify_scopes_returned: scopes.size > 0,
    mismatch: persistedScopes.has('read_orders') !== scopes.has('read_orders'),
  });
  if (!scopes.has('read_orders')) {
    // Only log the missing capability, never the access token or other granted scopes.
    // This distinguishes an OAuth authorization failure from a GraphQL/network failure.
    logger.warn('shopify_order_scope_missing', {
      store_id: store.id,
      required_scope: 'read_orders',
      resolution: 'merchant_reauthorization_required',
    });
    throw Object.assign(new Error('Shopify has not granted read_orders; merchant reauthorization is required'), {
      code: 'SHOPIFY_READ_ORDERS_NOT_GRANTED',
      setupStage: 'order_sync',
      requiresReauthorization: true,
    });
  }
  return { readOrders: true, readAllOrders: scopes.has('read_all_orders') };
}

// `selection` is one of orderMoney.ORDER_FIELD_TIERS (money, tax, duties,
// shipping lines, ship-to country).
function ordersQuery(selection, { withFilter = false } = {}) {
  const baseQuery = `
    query Orders($first: Int!, $after: String) {
      orders(first: $first, after: $after, sortKey: CREATED_AT, reverse: true) {
        nodes {
          id name checkoutToken cartToken createdAt updatedAt processedAt closedAt cancelledAt cancelReason
          displayFinancialStatus displayFulfillmentStatus discountCodes
          currentTotalPriceSet { shopMoney { amount currencyCode } }
          totalPriceSet { shopMoney { amount currencyCode } }
          totalRefundedSet { shopMoney { amount currencyCode } }
          subtotalPriceSet { shopMoney { amount currencyCode } }
          totalDiscountsSet { shopMoney { amount currencyCode } }${selection}
          customer { id email firstName lastName phone }
          lineItems(first: 250) {
            nodes {
              id name quantity unfulfilledQuantity currentQuantity sku variantTitle
              product { id title } variant { id title sku }
              originalUnitPriceSet { shopMoney { amount currencyCode } }
              discountedUnitPriceSet { shopMoney { amount currencyCode } }
              originalTotalSet { shopMoney { amount currencyCode } }
              discountedTotalSet { shopMoney { amount currencyCode } }
              discountAllocations { allocatedAmountSet { shopMoney { amount currencyCode } } }
            }
            pageInfo { hasNextPage endCursor }
          }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  `;
  if (!withFilter) return baseQuery;
  return baseQuery
    .replace('query Orders($first: Int!, $after: String)', 'query Orders($first: Int!, $after: String, $query: String)')
    .replace(
      'orders(first: $first, after: $after, sortKey: CREATED_AT, reverse: true)',
      'orders(first: $first, after: $after, query: $query, sortKey: CREATED_AT, reverse: true)',
    );
}

async function syncOrders(store, { createdAfterIso = null, createdBeforeIso = null } = {}) {
  await verifyOrderReadScope(store);
  const filters = [];
  if (createdAfterIso) filters.push(`created_at:>='${createdAfterIso}'`);
  if (createdBeforeIso) filters.push(`created_at:<'${createdBeforeIso}'`);
  const queryFilter = filters.length ? filters.join(' ') : null;
  // A field Shopify rejects (e.g. no access to addresses) drops one tier
  // instead of failing the order sync; the rejection is logged as an error.
  const { result: orders } = await withOrderFieldFallback(
    (selection) => fetchConnection(
      store,
      ordersQuery(selection, { withFilter: Boolean(queryFilter) }),
      'orders',
      shopifyGraphql,
      queryFilter ? { variables: { query: queryFilter } } : {},
    ),
    { logger, storeId: store.id, context: 'order_sync' },
  );
  // Check all records before any writes, so a truncated child cannot produce a
  // successful sync or silently replace previously complete order items.
  await completeLineItems(store, orders, 'Order');
  let completed = 0;
  const failures = [];
  for (const order of orders) {
    const payload = orderPayload(order);
    try {
      if (payload.cancelled_at || ['CANCELLED', 'FAILED', 'VOIDED'].includes(payload.financial_status)) {
        await cancelOrder(store, payload);
      } else {
        await upsertOrder(store, 'shopify', payload);
      }
      completed += 1;
    } catch (error) {
      // Never persist an unverified monetary record as a valid sale. Keep
      // processing other orders, then fail the sync so freshness is not
      // reported as complete while records are missing.
      failures.push({ external_order_id: payload.id, code: error.code || error.name || 'ORDER_INGESTION_FAILED' });
      logger.warn('shopify_order_ingestion_failed', {
        store_id: store.id, external_order_id: payload.id,
        error_code: error.code || error.name || 'order_ingestion_failed',
      });
    }
  }
  if (failures.length) {
    const error = new Error('Shopify order ingestion was incomplete');
    error.code = 'SHOPIFY_ORDER_INGESTION_INCOMPLETE';
    error.failed_orders = failures.length;
    error.failure_codes = [...new Set(failures.map(failure => String(failure.code || 'ORDER_INGESTION_FAILED').replace(/[^A-Za-z0-9_:-]/g, '').slice(0, 120)))].slice(0, 10);
    error.message = `Shopify order ingestion was incomplete (${error.failure_codes.join(', ')})`;
    throw error;
  }
  // Base order persistence is complete for this run. Enrichment queries capture
  // the transactional/fulfilment graph as independently retryable domains —
  // a failure here never unwinds order persistence and never blocks checkouts.
  try {
    const { enrichOrders } = require('./orderEnrichment');
    await enrichOrders(store, orders);
  } catch (enrichmentError) {
    logger.warn('order_enrichment_deferred', { store_id: store.id, error_type: enrichmentError?.code || enrichmentError?.name || 'enrichment_error' });
  }
  return completed;
}

function abandonedPayload(checkout) {
  return {
    id: externalId(checkout.id),
    checkout_id: checkout.id || null,
    name: checkout.name || null,
    source_resource: 'abandonedCheckouts',
    source_abandoned: true,
    created_at: checkout.createdAt,
    updated_at: checkout.updatedAt,
    completed_at: checkout.completedAt,
    abandoned_checkout_url: checkout.abandonedCheckoutUrl,
    total_price: money(checkout.totalPriceSet),
    subtotal_price: money(checkout.subtotalPriceSet),
    // AbandonedCheckout's field is totalDiscountSet (singular); reading the
    // Order spelling left every checkout's discount null.
    discount_amount: money(checkout.totalDiscountSet),
    tax_amount: money(checkout.totalTaxSet),
    duties_amount: money(checkout.totalDutiesSet),
    shipping_amount: null, // Not exposed by Shopify's AbandonedCheckout object.
    taxes_included: typeof checkout.taxesIncluded === 'boolean' ? checkout.taxesIncluded : null,
    ship_country: checkout.shippingAddress?.countryCodeV2 || null,
    currency: checkout.totalPriceSet?.shopMoney?.currencyCode ?? null,
    customer: checkout.customer ? {
      id: externalId(checkout.customer.id),
      email: checkout.customer.email,
      first_name: checkout.customer.firstName,
      last_name: checkout.customer.lastName,
      phone: checkout.customer.phone,
    } : null,
    line_items: (checkout.lineItems?.nodes || []).map((item) => ({
      id: externalId(item.id),
      product_id: externalId(item.product?.id),
      variant_id: externalId(item.variant?.id),
      title: item.title || item.name || 'Unknown product',
      variant_title: item.variantTitle || null,
      sku: item.sku || null,
      quantity: item.quantity,
      price: money(item.originalUnitPriceSet),
      discounted_price: money(item.discountedUnitPriceSet),
      original_total: money(item.originalTotalPriceSet),
      discounted_total: money(item.discountedTotalPriceWithCodeDiscount),
      discount_amount: [money(item.originalTotalPriceSet), money(item.discountedTotalPriceWithCodeDiscount)].every(value => value !== null)
        ? Number((money(item.originalTotalPriceSet) - money(item.discountedTotalPriceWithCodeDiscount)).toFixed(2)) : null,
      currency: item.originalUnitPriceSet?.shopMoney?.currencyCode || null,
    })),
  };
}

async function syncAbandonedCheckouts(store, report = {}) {
  // Shopify's 2026-10 AbandonedCheckout object requires read_orders and the
  // merchant's manage_abandoned_checkouts permission, not a scope assumption.
  await verifyOrderReadScope(store);
  const query = `
    query AbandonedCheckouts($first: Int!, $after: String) {
      abandonedCheckouts(first: $first, after: $after, sortKey: CREATED_AT, reverse: true) {
        nodes {
          id name createdAt updatedAt completedAt abandonedCheckoutUrl taxesIncluded
          totalPriceSet { shopMoney { amount currencyCode } }
          subtotalPriceSet { shopMoney { amount currencyCode } }
          totalDiscountSet { shopMoney { amount currencyCode } }
          totalTaxSet { shopMoney { amount currencyCode } }
          totalDutiesSet { shopMoney { amount currencyCode } }
          shippingAddress { countryCodeV2 }
          customer { id email firstName lastName phone }
          lineItems(first: 250) {
            nodes {
              id title variantTitle sku quantity product { id } variant { id }
              originalUnitPriceSet { shopMoney { amount currencyCode } }
              discountedUnitPriceSet { shopMoney { amount currencyCode } }
              originalTotalPriceSet { shopMoney { amount currencyCode } }
              discountedTotalPriceWithCodeDiscount { shopMoney { amount currencyCode } }
            }
            pageInfo { hasNextPage endCursor }
          }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  `;
  const checkouts = await fetchConnection(store, query, 'abandonedCheckouts');
  await completeLineItems(store, checkouts, 'AbandonedCheckout');
  for (const checkout of checkouts) {
    logger.info('shopify_checkout_sync_processing', { store_id: store.id, checkout_id: externalId(checkout.id), stage: 'started' });
    const payload = abandonedPayload(checkout);
    const cart = await upsertAbandonedCart(store, payload);
    if (!cart) continue;
    logger.info('shopify_checkout_sync_processing', { store_id: store.id, checkout_id: externalId(checkout.id), stage: 'persisted' });
    if (cart.customer_id && cart.status === 'abandoned') {
      const snapshot = await prisma.ml_session_features.findFirst({
        where: {
          store_id: store.id,
          customer_id: cart.customer_id,
          created_at: { gte: new Date(cart.abandoned_at.getTime() - 4 * 60 * 60 * 1000) },
        },
        orderBy: { created_at: 'desc' },
      });
      if (snapshot) {
        const features = Object.fromEntries(FEATURE_FIELDS.map((field) => {
          const value = snapshot[field];
          return [field, value && typeof value.toNumber === 'function' ? value.toNumber() : value];
        }));
        await evaluateCartWithDeadline(() => runPredictionChain({
          envelope: {
            customer_id: cart.customer_id,
            session_id: snapshot.session_id,
            anonymous_id: snapshot.anonymous_id,
            features,
          },
          store,
          snapshot,
          cartOverride: cart,
        }), store.id, cart.id);
      }
    }
  }
  const sourceIds = checkouts.map(checkout => externalId(checkout.id));
  const unavailable = await prisma.abandoned_carts.updateMany({
    where: {
      store_id: store.id, source_resource: 'abandonedCheckouts',
      ...(sourceIds.length ? { external_cart_id: { notIn: sourceIds } } : {}),
    },
    data: { source_state: 'unavailable', retrieved_at: new Date() },
  });
  Object.assign(report, {
    pagesCompleted: checkouts.pagesCompleted,
    discovered: checkouts.length,
    unavailable: unavailable.count,
    oldestSourceCreatedAt: checkouts.length ? checkouts[checkouts.length - 1].createdAt : null,
    newestSourceCreatedAt: checkouts.length ? checkouts[0].createdAt : null,
    unfilteredRoot: true,
    nestedComplete: true,
    scopeVerified: true,
    reconciliationComplete: true,
  });
  logger.info('shopify_checkout_sync_batch_completed', { store_id: store.id, count: checkouts.length, source_unavailable: unavailable.count });
  return checkouts.length;
}

// Per-store sync lease. Postgres is the authority (see coordination.js): the
// previous Redis lock made every sync fail — or skip without a trace — whenever
// Redis was unavailable or rejecting commands. The lease is renewed while the
// run is alive, so a long sync never loses it, and a crashed run's lease
// expires instead of wedging the store. Completion is additionally fenced by
// current_sync_job_id, so a superseded run can never publish its result.
const SYNC_LEASE_TTL_SECONDS = 900;
const SYNC_LEASE_HEARTBEAT_MS = 5 * 60 * 1000;

function syncLeaseKey(storeId) {
  return `shopify:sync:${storeId}`;
}

// Leases held by syncs running in THIS process, so a graceful shutdown (a
// deploy sends SIGTERM) can hand them back at once. Without this, a restart
// leaves the store looking "Synchronizing" until the lease TTL runs out; with
// it, the stall reaper sees no live lease and recovers the run within minutes.
const activeSyncLeases = new Map();

async function releaseActiveSyncLeases({ reason = 'shutdown' } = {}) {
  const entries = [...activeSyncLeases.values()];
  activeSyncLeases.clear();
  const results = await Promise.allSettled(entries.map(async (entry) => {
    try { entry.stopHeartbeat(); } catch { /* already stopped */ }
    await coordination.releaseLease(entry.lease);
    logger.warn('shopify_sync_lease_released_on_shutdown', { store_id: entry.storeId, job_id: entry.jobId, reason });
  }));
  return { released: results.filter(r => r.status === 'fulfilled').length, total: entries.length };
}

async function runBackgroundDeepBackfill(store, { cutoffIso, fastPassDurationMs = null, skipCustomers = false } = {}) {
  const backfillKey = `shopify:backfill:${store.id}`;
  let backfillLease = null;
  try {
    backfillLease = await coordination.acquireLease(backfillKey, {
      ttlSeconds: SYNC_LEASE_TTL_SECONDS,
      purpose: 'store_backfill',
    });
  } catch {
    return { skipped: true, reason: 'coordination_unavailable' };
  }
  if (!backfillLease) return { skipped: true, reason: 'already_running' };
  const stopBackfillHeartbeat = coordination.startHeartbeat(backfillLease, {
    ttlSeconds: SYNC_LEASE_TTL_SECONDS,
    intervalMs: SYNC_LEASE_HEARTBEAT_MS,
  });

  try {
    if (skipCustomers) {
      try {
        await beginAttempt(store.id, 'customers');
        const customers = await syncCustomers(store);
        await recordSuccess(store.id, 'customers', { discovered: customers, inserted: customers, paginationComplete: true });
      } catch (err) {
        const deniedCustomers = err?.code === 'SHOPIFY_GRAPHQL_ERROR'
          && Array.isArray(err.shopifyErrors)
          && err.shopifyErrors.some((item) => Array.isArray(item.codes) && item.codes.includes('ACCESS_DENIED') && /customers field/i.test(String(item.message || '')));
        if (deniedCustomers) {
          await recordDegraded(store.id, 'customers', 'SHOPIFY_CUSTOMERS_ACCESS_DENIED').catch(() => null);
        } else {
          logger.warn('shopify_backfill_customers_failed', { store_id: store.id, error_type: err?.code || err?.name });
        }
      }
    }

    if (cutoffIso) {
      try {
        const olderOrders = await syncOrders(store, { createdBeforeIso: cutoffIso });
        logger.info('shopify_backfill_historical_orders_completed', { store_id: store.id, count: olderOrders });
      } catch (err) {
        logger.warn('shopify_backfill_historical_orders_failed', { store_id: store.id, error_type: err?.code || err?.name });
      }
    }

    if (process.env.AUTHORIZED_RESOURCE_SYNC_ENABLED !== 'false') {
      try {
        const { authorizedResourceIds } = require('./authorizedResourceCatalog');
        const { syncAuthorizedResources, FAST_PASS_AUTHORIZED_RESOURCE_IDS } = require('./authorizedDataService');
        const fastSet = new Set(FAST_PASS_AUTHORIZED_RESOURCE_IDS);
        const extendedIds = authorizedResourceIds().filter((id) => !fastSet.has(id));
        if (extendedIds.length) {
          await syncAuthorizedResources(store, { resourceIds: extendedIds, concurrency: 3 });
        }
      } catch (err) {
        logger.warn('shopify_backfill_extended_resources_failed', { store_id: store.id, error_type: err?.code || err?.name });
      }
    }

    await rfmSync({ storeId: store.id, correlationId: `shopify-backfill-${store.id}-${Date.now()}` }).catch(() => null);

    try {
      const { certifyAndRecord } = require('./intelligenceShopifyCoverageProducer');
      await certifyAndRecord(prisma, store).catch(() => null);
    } catch { /* non-fatal */ }

    if (store.organization_id) {
      try {
        const { evaluateOrganizationFindings } = require('./intelligenceFindingsAggregator');
        const { persistVerifiedFindings, clearUnobservedFindings } = require('./intelligenceFindingsRepository');
        const evaluated = await evaluateOrganizationFindings(prisma, store.organization_id);
        await persistVerifiedFindings(prisma, store.organization_id, evaluated.findings);
        await clearUnobservedFindings(prisma, store.organization_id, evaluated);
      } catch { /* non-fatal */ }

      try {
        const { buildFirstLeakReceipt } = require('./firstLeakReceiptService');
        await buildFirstLeakReceipt(prisma, store.organization_id, store, {
          phase: 'complete',
          fastPassDurationMs,
          backfillPendingDomains: [],
          persist: true,
        });
      } catch { /* non-fatal */ }
    }

    return { completed: true };
  } finally {
    stopBackfillHeartbeat();
    await coordination.releaseLease(backfillLease).catch(() => null);
  }
}

async function syncShopifyStore(store, { reconcileWebhooks = true, twoPhase = false } = {}) {
  const syncJobId = crypto.randomUUID();
  let lease;
  try {
    lease = await coordination.acquireLease(syncLeaseKey(store.id), {
      ttlSeconds: SYNC_LEASE_TTL_SECONDS, purpose: 'store_sync', metadata: { job_id: syncJobId },
    });
  } catch (leaseError) {
    const error = new Error('Shopify sync coordination is unavailable');
    error.code = 'SHOPIFY_SYNC_COORDINATION_UNAVAILABLE';
    error.cause = leaseError;
    logger.error('shopify_sync_lease_unavailable', { store_id: store.id, error_type: leaseError?.code || leaseError?.name });
    throw error;
  }
  if (!lease) {
    return { success: false, alreadyRunning: true };
  }
  const stopHeartbeat = coordination.startHeartbeat(lease, {
    ttlSeconds: SYNC_LEASE_TTL_SECONDS,
    intervalMs: SYNC_LEASE_HEARTBEAT_MS,
    onLost: (detail) => logger.warn('shopify_sync_lease_heartbeat_lost', { store_id: store.id, job_id: syncJobId, ...detail }),
  });
  activeSyncLeases.set(lease.owner, { lease, stopHeartbeat, storeId: store.id, jobId: syncJobId });
  const { recordSyncOutcome } = require('./syncSupervisor');
  let setupStage = 'marking_store_syncing';
  let productsError = null;
  let authorizedResources = null;
  // A new lock owner supersedes any interrupted previous run. Preserve the
  // previous success timestamp; never claim the interrupted run completed.
  const previousState = await prisma.stores.findUnique({
    where: { id: store.id }, select: { status: true, updated_at: true, last_synced_at: true },
  }).catch((error) => {
    logger.warn('shopify_previous_sync_state_unavailable', { store_id: store.id, error_type: error.code || error.name });
    return null;
  });
  if (previousState?.status === 'syncing') {
    logger.warn('shopify_interrupted_sync_detected', {
      store_id: store.id,
      previous_updated_at: previousState.updated_at,
      previous_success_at: previousState.last_synced_at,
    });
  }
  logger.info('shopify_setup_stage', { store_id: store.id, stage: setupStage, outcome: 'started' });
  try {
    // A fresh ingestion attempt invalidates any historical completeness attestation.
    // This generic Shopify sync cannot certify complete historical access, refunds,
    // or customer lifetime history. Never mint coverage here merely from pagination.
    await prisma.intelligence_order_coverage.deleteMany({ where: { store_id: store.id } });
    const syncStartedAt = new Date();
    await prisma.stores.update({
      where: { id: store.id },
      data: {
        status: 'syncing',
        initial_sync_status: 'running',
        current_sync_job_id: syncJobId,
        sync_started_at: syncStartedAt,
        sync_completed_at: null,
        sync_error_code: null,
        sync_attempt_count: { increment: 1 },
        recovery_status: 'recovering',
        updated_at: syncStartedAt,
      },
    });
    store.current_sync_job_id = syncJobId;
    setupStage = 'webhook_reconciliation';
    logger.info('shopify_setup_stage', { store_id: store.id, stage: setupStage, outcome: 'started' });
    // Webhook setup and read-only commerce ingestion are independent.
    // A failed subscription must remain visible but must not prevent a
    // merchant from receiving verified data via an authorized initial sync.
    // Even when a periodic/manual sync passes reconcileWebhooks: false, refresh
    // the webhooks domain ledger if it has never been recorded or is older than
    // half its 24h freshness window (when BACKEND_URL is configured).
    let webhookSetupError = null;
    let shouldReconcileWebhooks = Boolean(reconcileWebhooks);
    if (!shouldReconcileWebhooks && /^https:\/\//i.test(String(process.env.BACKEND_URL || ''))) {
      try {
        const webhookRow = prisma.store_sync_domain_states && typeof prisma.store_sync_domain_states.findUnique === 'function'
          ? await prisma.store_sync_domain_states.findUnique({
              where: { store_id_domain: { store_id: store.id, domain: 'webhooks' } },
              select: { status: true, last_succeeded_at: true },
            })
          : null;
        const lastOkMs = webhookRow?.last_succeeded_at ? new Date(webhookRow.last_succeeded_at).getTime() : 0;
        const webhookRefreshWindowMs = 12 * 3600 * 1000;
        if (!webhookRow || webhookRow.status !== 'ok' || !lastOkMs || (Date.now() - lastOkMs) >= webhookRefreshWindowMs) {
          shouldReconcileWebhooks = true;
        }
      } catch (checkError) {
        logger.warn('shopify_webhook_ledger_check_failed', {
          store_id: store.id,
          error_type: checkError?.code || checkError?.name || 'ledger_check_error',
        });
      }
    }
    if (shouldReconcileWebhooks) {
      try {
        const webhookResult = await reconcileShopifyWebhooks(store);
        logger.info('shopify_setup_stage', { store_id: store.id, stage: setupStage, outcome: 'completed', registered: webhookResult.required });
      } catch (error) {
        webhookSetupError = error;
        logger.warn('shopify_webhook_setup_incomplete', {
          store_id: store.id,
          error_type: error.code || error.name || 'webhook_setup_error',
          shopify_errors: error.shopifyErrors || [],
        });
      }
    } else {
      logger.info('shopify_setup_stage', { store_id: store.id, stage: setupStage, outcome: 'skipped_for_background_order_reconciliation' });
    }

    // Store identity first: cheap, informative, and its own independent domain.
    // A profile failure never blocks catalog/order ingestion.
    setupStage = 'store_profile_sync';
    try {
      const { syncStoreProfile } = require('./storeProfileSync');
      await syncStoreProfile(store);
    } catch (profileError) {
      logger.warn('shopify_store_profile_sync_failed', {
        store_id: store.id,
        error_type: profileError?.code || profileError?.name || 'store_profile_error',
      });
    }

    setupStage = 'product_sync';
    await beginAttempt(store.id, 'products');
    logger.info('shopify_setup_stage', { store_id: store.id, stage: setupStage, outcome: 'started' });
    try {
      const products = await syncProducts(store, undefined, {
        onProgress: ({ products: done, pages }) => recordProgress(store.id, 'products', { discovered: done, pagesCompleted: pages }),
      });
      await recordSuccess(store.id, 'products', { discovered: products, inserted: products, pagesCompleted: null, paginationComplete: true });
      logger.info('shopify_setup_stage', { store_id: store.id, stage: setupStage, outcome: 'completed', count: products });
    } catch (error) {
      // Catalogue access is optional until the merchant re-consents to the
      // read_products scope, and a catalogue failure must NEVER block the
      // unrelated customer, order and abandoned-checkout syncs — those are
      // independent data domains with their own failure semantics. The
      // explicit-access-denial case degrades to a warn (as before); any
      // other product failure is logged loudly with the sync counters and
      // recorded for the result, loudly but non-fatally. A failed catalogue
      // can never masquerade as a healthy one: `last_synced_at` advances only
      // for the stages that actually succeeded, and products are re-synced
      // from scratch next pass.
      const deniedProducts = error.code === 'SHOPIFY_GRAPHQL_ERROR' &&
        Array.isArray(error.shopifyErrors) &&
        error.shopifyErrors.some(item =>
          Array.isArray(item.codes) && item.codes.includes('ACCESS_DENIED') &&
          /products field/i.test(String(item.message || '')));
      productsError = deniedProducts
        ? Object.assign(error, { degraded: 'permission_denied' })
        : error;
      if (deniedProducts) {
        await recordDegraded(store.id, 'products', 'SHOPIFY_PRODUCTS_ACCESS_DENIED', { pagesCompleted: error.pages_completed });
        logger.warn('shopify_product_sync_permission_limited', {
          store_id: store.id, stage: setupStage, reason: 'SHOPIFY_PRODUCTS_ACCESS_DENIED',
        });
      } else {
        await recordFailure(store.id, 'products', error, { pagesCompleted: error.pages_completed, discovered: error.products_upserted });
        logger.error('shopify_product_sync_failed', {
          store_id: store.id, stage: setupStage,
          error_type: error?.code || error?.name || 'product_sync_error',
          pages_completed: Number.isFinite(error.pages_completed) ? error.pages_completed : null,
          products_upserted: Number.isFinite(error.products_upserted) ? error.products_upserted : null,
        });
      }
    }

    const fastPassWindowDays = 60;
    const sixtyDaysCutoffIso = twoPhase
      ? new Date(Date.now() - fastPassWindowDays * 24 * 60 * 60 * 1000).toISOString()
      : null;

    let customers = 0;
    let customerSyncLimited = false;
    if (!twoPhase) {
      setupStage = 'customer_sync';
      await beginAttempt(store.id, 'customers');
      logger.info('shopify_setup_stage', { store_id: store.id, stage: setupStage, outcome: 'started' });
      try {
        customers = await syncCustomers(store);
        await recordSuccess(store.id, 'customers', { discovered: customers, inserted: customers, paginationComplete: true });
        logger.info('shopify_setup_stage', { store_id: store.id, stage: setupStage, outcome: 'completed', count: customers });
      } catch (error) {
        // Customer access is optional for the observation-first MVP. Only an
        // explicit Shopify customers-field access denial can be downgraded;
        // network failures, malformed data and database failures remain fatal.
        const deniedCustomers = error.code === 'SHOPIFY_GRAPHQL_ERROR' &&
          Array.isArray(error.shopifyErrors) &&
          error.shopifyErrors.some(item =>
            Array.isArray(item.codes) && item.codes.includes('ACCESS_DENIED') &&
            /customers field/i.test(String(item.message || '')));
        if (!deniedCustomers) throw error;
        await recordDegraded(store.id, 'customers', 'SHOPIFY_CUSTOMERS_ACCESS_DENIED');
        customerSyncLimited = true;
        logger.warn('shopify_customer_sync_permission_limited', {
          store_id: store.id, stage: setupStage, reason: 'SHOPIFY_CUSTOMERS_ACCESS_DENIED',
        });
      }
    } else {
      logger.info('shopify_setup_stage', { store_id: store.id, stage: 'customer_sync', outcome: 'deferred_to_deep_backfill' });
    }

    setupStage = 'order_sync';
    logger.info('shopify_setup_stage', { store_id: store.id, stage: setupStage, outcome: 'started', fast_pass_60d: twoPhase });
    await beginAttempt(store.id, 'orders');
    const orders = await syncOrders(store, sixtyDaysCutoffIso ? { createdAfterIso: sixtyDaysCutoffIso } : {});
    await recordSuccess(store.id, 'orders', { discovered: orders, inserted: orders, paginationComplete: !twoPhase });
    if (twoPhase) {
      await mergeCheckpoint(store.id, 'orders', {
        fast_pass_60d: true,
        fast_pass_cutoff_iso: sixtyDaysCutoffIso,
        history_backfill_pending: true,
      }).catch(() => null);
    }
    logger.info('shopify_setup_stage', { store_id: store.id, stage: setupStage, outcome: 'completed', count: orders, fast_pass_60d: twoPhase });

    // Inventory & Locations first pass: non-fatal, ledgered, degraded on
    // ACCESS_DENIED (merchant must re-consent for newly-requested scopes).
    setupStage = 'inventory_sync';
    logger.info('shopify_setup_stage', { store_id: store.id, stage: setupStage, outcome: 'started' });
    try {
      const { syncInventoryAndLocations } = require('./inventorySync');
      const inventoryResult = await syncInventoryAndLocations(store);
      logger.info('shopify_setup_stage', { store_id: store.id, stage: setupStage, outcome: 'completed', items: inventoryResult?.inventory?.items ?? null, levels: inventoryResult?.inventory?.levels ?? null, locations: inventoryResult?.locations?.count ?? null });
    } catch (inventoryError) {
      logger.warn('shopify_inventory_sync_unhandled', { store_id: store.id, error_type: inventoryError?.code || inventoryError?.name || 'inventory_sync_error' });
    }

    setupStage = 'authorized_fast_pass';
    if (process.env.AUTHORIZED_RESOURCE_SYNC_ENABLED !== 'false') {
      try {
        const { syncAuthorizedResources, FAST_PASS_AUTHORIZED_RESOURCE_IDS } = require('./authorizedDataService');
        authorizedResources = await syncAuthorizedResources(store, {
          resourceIds: [...FAST_PASS_AUTHORIZED_RESOURCE_IDS],
          concurrency: 3,
        });
        logger.info('shopify_authorized_fast_pass_completed', { store_id: store.id, succeeded: authorizedResources.succeeded, failed: authorizedResources.failed, missing_scope: authorizedResources.missing_scope });
      } catch (resourceError) {
        logger.warn('shopify_authorized_fast_pass_interrupted', { store_id: store.id, error_type: resourceError.code || resourceError.name || 'resource_sync_error' });
      }
    }

    setupStage = 'abandoned_checkout_sync';
    logger.info('shopify_setup_stage', { store_id: store.id, stage: setupStage, outcome: 'started' });
    await beginAttempt(store.id, 'abandoned_checkouts');
    const checkoutReport = {};
    const abandoned = await syncAbandonedCheckouts(store, checkoutReport);
    await recordSuccess(store.id, 'abandoned_checkouts', {
      discovered: abandoned, inserted: abandoned, paginationComplete: true,
      pagesCompleted: checkoutReport.pagesCompleted,
    });
    await mergeCheckpoint(store.id, 'abandoned_checkouts', {
      source_resource: 'abandonedCheckouts', unfiltered_root: true,
      nested_complete: true, scope_verified: true, reconciliation_complete: true,
      oldest_source_created_at: checkoutReport.oldestSourceCreatedAt,
      newest_source_created_at: checkoutReport.newestSourceCreatedAt,
      source_unavailable: checkoutReport.unavailable,
    });
    logger.info('shopify_setup_stage', { store_id: store.id, stage: setupStage, outcome: 'completed', count: abandoned });

    // Best-effort automatic Web Pixel activation during Fast Pass / sync when
    // write_pixels is granted so storefront + checkout telemetry starts immediately.
    try {
      const { connectPixel, pixelStatus } = require('./pixelConnectionService');
      const currentPixel = await pixelStatus(prisma, store).catch(() => null);
      if (currentPixel && currentPixel.can_connect && !['active', 'awaiting_events'].includes(currentPixel.state)) {
        await connectPixel(prisma, store).catch(() => null);
      }
    } catch {
      // Non-fatal: Web Pixel remains toggleable on Integrations & Overview.
    }

    // Products, orders and abandoned checkouts are required by the current
    // onboarding contract. An explicit product permission limitation remains
    // partial; any other product failure prevents a completion claim.
    if (productsError && productsError.degraded !== 'permission_denied') throw productsError;
    const syncCompletedAt = new Date();
    const partialSync = Boolean(productsError) || customerSyncLimited;
    // Task 229 §5 (D4) — persist an HONEST terminal status. The engine must not
    // stamp a bare "completed" when the ledger shows terminally-failed/partial
    // domains (e.g. extended resources that failed on an earlier pass and were
    // not re-attempted here). Derive the canonical store status from the full
    // ledger exactly as the reaper does (syncStateContract.deriveStoreSyncStatus
    // over required + all domains), so the stored column is honest the moment the
    // sync completes and never depends on the reaper chasing it down later.
    // Fallback: if the ledger cannot be read or is empty, keep the legacy
    // partial/completed value so a telemetry failure never breaks completion or
    // under-reports worse than the pre-contract behavior.
    let terminalStatus = partialSync ? 'partial' : 'completed';
    try {
      const { snapshot: readLedger } = require('./syncDomainState');
      const { REQUIRED_INITIAL_RESOURCES } = require('./integrationDiagnostics');
      const C = require('./syncStateContract');
      const ledgerRows = await readLedger(store.id, prisma);
      const derived = C.deriveStoreStatusFromLedger(ledgerRows, 'completed', { requiredDomains: REQUIRED_INITIAL_RESOURCES });
      if (derived) terminalStatus = derived.status;
    } catch (terminalDerivationError) {
      logger.warn('shopify_terminal_status_derivation_failed', {
        store_id: store.id,
        error_type: terminalDerivationError?.code || terminalDerivationError?.name || 'derivation_error',
      });
    }
    const completion = await prisma.stores.updateMany({
      where: { id: store.id, current_sync_job_id: syncJobId, access_token: { not: null }, integration_state: { notIn: ['disconnected', 'authorization_required', 'authorization_expired', 'authorization_revoked'] } },
      data: {
        status: 'active',
        last_synced_at: syncCompletedAt,
        initial_sync_status: terminalStatus,
        sync_completed_at: syncCompletedAt,
        sync_error_code: productsError?.code || (customerSyncLimited ? 'SHOPIFY_CUSTOMERS_ACCESS_DENIED' : null),
        recovery_status: 'completed',
        updated_at: syncCompletedAt,
      },
    });
    if (completion.count !== 1) {
      logger.warn('shopify_stale_sync_completion_ignored', { store_id: store.id, job_id: syncJobId });
      return { success: false, stale: true, jobId: syncJobId };
    }
    await recordSyncOutcome(store, { ok: true, now: syncCompletedAt });
    // Task 215 — finalize any in-flight manual retry request for this store so
    // the request's status machine is truthful (never left dangling as running).
    // Best-effort: a finalize failure must never break an otherwise successful sync.
    try {
      const { finalizeSyncRetry } = require('./integrationRetry');
      await finalizeSyncRetry({
        db: prisma, storeId: store.id, status: partialSync ? 'partial' : 'completed',
        reasonCode: productsError?.code || (customerSyncLimited ? 'SHOPIFY_CUSTOMERS_ACCESS_DENIED' : null),
      });
    } catch (finalizeError) {
      logger.warn('shopify_sync_retry_finalize_failed', { store_id: store.id, error_type: finalizeError?.code || finalizeError?.name });
    }
    // Certification is best-effort and strictly fail-closed. A failed proof
    // must never block routine order reconciliation or fabricate findings.
    try {
      if (webhookSetupError) {
        throw Object.assign(new Error('Webhook reconciliation incomplete'), { code: 'ORDER_COVERAGE_WEBHOOK_SETUP_INCOMPLETE' });
      }
      const { certifyAndRecord } = require('./intelligenceShopifyCoverageProducer');
      const coverage = await certifyAndRecord(prisma, store);
      if (!coverage.certified) throw Object.assign(new Error('Order coverage unverified'), { code: coverage.reason });
      logger.info('shopify_order_coverage_certified', { store_id: store.id });
    } catch (coverageError) {
      logger.warn('shopify_order_coverage_unverified', {
        store_id: store.id,
        reason: coverageError.code || coverageError.name || 'verification_failed',
      });
    }
    // Best-effort post-sync findings evaluation so freshly synced stores
    // surface verified priorities promptly without waiting for the next cron pass.
    try {
      if (store.organization_id) {
        const { evaluateOrganizationFindings } = require('./intelligenceFindingsAggregator');
        const { persistVerifiedFindings, clearUnobservedFindings } = require('./intelligenceFindingsRepository');
        // Shopify session funnel (ShopifyQL; 6-hour guard). Never blocks findings.
        await require('./funnelSnapshotService').syncStoreFunnel(prisma, store).catch((funnelError) => {
          logger.warn('shopify_post_sync_funnel_deferred', { store_id: store.id, reason: funnelError?.code || funnelError?.name || 'funnel_deferred' });
        });
        const evaluated = await evaluateOrganizationFindings(prisma, store.organization_id);
        const persisted = await persistVerifiedFindings(prisma, store.organization_id, evaluated.findings);
        const cleared = await clearUnobservedFindings(prisma, store.organization_id, evaluated);
        logger.info('shopify_post_sync_findings_evaluated', {
          store_id: store.id,
          findings_persisted: persisted,
          findings_cleared: cleared,
        });
      }
    } catch (findingsError) {
      logger.warn('shopify_post_sync_findings_deferred', {
        store_id: store.id,
        reason: findingsError?.code || findingsError?.name || 'evaluation_deferred',
      });
    }

    const fastPassDurationMs = Math.max(0, Date.now() - syncStartedAt.getTime());
    if (store.organization_id) {
      try {
        const { buildFirstLeakReceipt } = require('./firstLeakReceiptService');
        const receipt = await buildFirstLeakReceipt(prisma, store.organization_id, store, {
          phase: twoPhase ? 'fast_pass_ready' : 'complete',
          fastPassDurationMs,
          backfillPendingDomains: twoPhase ? ['customers', 'historical_orders', 'extended_resources', 'rfm'] : [],
          persist: true,
        });
        if (receipt?.top_leaks?.length) {
          const { emitFlowTrigger } = require('./shopifyFlowService');
          const topLeak = receipt.top_leaks[0];
          if (['critical', 'high'].includes(topLeak.severity)) {
            await emitFlowTrigger(store, 'revenue_leak_detected', {
              finding_id: topLeak.id,
              leak_type: topLeak.type,
              severity: topLeak.severity,
              title: topLeak.title,
              exposed_amount: topLeak.impact_amount || 0,
              currency: topLeak.currency || receipt.currency || 'USD',
              action_url: `https://getrevluma.com${topLeak.action_url || '/dashboard/overview'}`,
            }, { db: prisma }).catch(() => null);
          }
        }
      } catch (receiptError) {
        logger.warn('shopify_first_leak_receipt_deferred', {
          store_id: store.id,
          reason: receiptError?.code || receiptError?.name || 'receipt_error',
        });
      }
    }

    if (twoPhase) {
      setImmediate(() => {
        runBackgroundDeepBackfill(store, {
          cutoffIso: sixtyDaysCutoffIso,
          fastPassDurationMs,
          skipCustomers: true,
        }).catch((err) => {
          logger.warn('shopify_background_deep_backfill_failed', {
            store_id: store.id,
            error_type: err?.code || err?.name || 'backfill_error',
          });
        });
      });
      logger.info('shopify_fast_pass_completed', {
        store_id: store.id,
        orders,
        abandoned,
        fast_pass_duration_ms: fastPassDurationMs,
        deep_backfill_scheduled: true,
      });
      return {
        success: true,
        phase: 'fast_pass_ready',
        fastPassDurationMs,
        deepBackfillScheduled: true,
        jobId: syncJobId,
        status: partialSync ? 'partial' : 'completed',
        customers: 0,
        orders,
        abandoned,
        rfm: false,
        customerSyncLimited,
        authorizedResources,
        webhookSetupComplete: !webhookSetupError,
        webhookSetupErrorCode: webhookSetupError?.code || null,
        products: productsError ? { status: productsError.degraded === 'permission_denied' ? 'degraded' : 'failed', error_type: productsError.code || productsError.name || 'product_sync_error' } : { status: 'ok' },
      };
    }

    const rfm = await rfmSync({ storeId: store.id, correlationId: `shopify-sync-${store.id}-${Date.now()}` });
    if (!rfm.success) logger.warn('shopify_rfm_sync_deferred', { store_id: store.id, code: rfm.error?.code });

    // Phase 2 — Extended store enrichment runs AFTER core findings and active
    // status are already published, turning a 10+ minute wait into <35 seconds
    // to first insight while preserving complete historical backfill.
    if (process.env.AUTHORIZED_RESOURCE_SYNC_ENABLED !== 'false') {
      setupStage = 'authorized_extended_enrichment';
      try {
        const { authorizedResourceIds } = require('./authorizedResourceCatalog');
        const { syncAuthorizedResources, FAST_PASS_AUTHORIZED_RESOURCE_IDS } = require('./authorizedDataService');
        const fastSet = new Set(FAST_PASS_AUTHORIZED_RESOURCE_IDS);
        const extendedIds = authorizedResourceIds().filter(id => !fastSet.has(id));
        if (extendedIds.length) {
          const extended = await syncAuthorizedResources(store, { resourceIds: extendedIds, concurrency: 3 });
          authorizedResources = {
            ...(authorizedResources || {}),
            succeeded: (authorizedResources?.succeeded || 0) + extended.succeeded,
            failed: (authorizedResources?.failed || 0) + extended.failed,
            missing_scope: (authorizedResources?.missing_scope || 0) + extended.missing_scope,
            unsupported: (authorizedResources?.unsupported || 0) + extended.unsupported,
            backoff: (authorizedResources?.backoff || 0) + extended.backoff,
            results: [...(authorizedResources?.results || []), ...extended.results],
          };
          logger.info('shopify_authorized_resource_sync_completed', {
            store_id: store.id, succeeded: authorizedResources.succeeded, failed: authorizedResources.failed,
            missing_scope: authorizedResources.missing_scope, unsupported: authorizedResources.unsupported, backoff: authorizedResources.backoff,
          });
          if (store.organization_id && extended.succeeded > 0) {
            const { evaluateOrganizationFindings } = require('./intelligenceFindingsAggregator');
            const { persistVerifiedFindings, clearUnobservedFindings } = require('./intelligenceFindingsRepository');
            const evaluated = await evaluateOrganizationFindings(prisma, store.organization_id);
            await persistVerifiedFindings(prisma, store.organization_id, evaluated.findings);
            await clearUnobservedFindings(prisma, store.organization_id, evaluated);
          }
          try {
            const { snapshot: readLedger } = require('./syncDomainState');
            const { REQUIRED_INITIAL_RESOURCES } = require('./integrationDiagnostics');
            const C = require('./syncStateContract');
            const ledgerRows = await readLedger(store.id, prisma);
            const updatedDerived = C.deriveStoreStatusFromLedger(ledgerRows, terminalStatus, { requiredDomains: REQUIRED_INITIAL_RESOURCES });
            if (updatedDerived) {
              await prisma.stores.updateMany({
                where: { id: store.id, current_sync_job_id: syncJobId, access_token: { not: null } },
                data: { initial_sync_status: updatedDerived.status, updated_at: new Date() },
              });
            }
          } catch { /* best-effort status refinement after extended pass */ }
        }
      } catch (extendedError) {
        logger.warn('shopify_authorized_extended_enrichment_interrupted', { store_id: store.id, error_type: extendedError?.code || extendedError?.name || 'extended_sync_error' });
      }
    }

    logger.info('shopify_sync_completed', { store_id: store.id, customers, orders, abandoned, webhook_setup_complete: !webhookSetupError, products_sync_failed: Boolean(productsError), products_error_type: productsError ? (productsError.degraded === 'permission_denied' ? 'permission_denied' : (productsError.code || productsError.name || 'product_sync_error')) : null });
    return { success: true, jobId: syncJobId, status: partialSync ? 'partial' : 'completed', customers, orders, abandoned, rfm: rfm.success, customerSyncLimited, authorizedResources, webhookSetupComplete: !webhookSetupError, webhookSetupErrorCode: webhookSetupError?.code || null, products: productsError ? { status: productsError.degraded === 'permission_denied' ? 'degraded' : 'failed', error_type: productsError.code || productsError.name || 'product_sync_error' } : { status: 'ok' } };
  } catch (error) {
    try {
      const { classifyShopifyError } = require('./integrationLifecycle');
      const providerStatus = Number(error?.status || error?.providerStatus || error?.response?.status || 0);
      const reasonCode = classifyShopifyError(error);
      if (providerStatus === 401 || error?.code === 'SHOPIFY_REFRESH_TOKEN_INVALID') {
        const { recordIntegrationEvent } = require('./integrationLifecycleStore');
        await recordIntegrationEvent({ storeId: store.id, type: 'authorization_revoked', reasonCode: 'AUTHORIZATION_REVOKED', source: 'shopify_sync', eventReference: `sync:${syncJobId}:authorization` });
      } else if (['AUTHORIZATION_REQUIRED', 'AUTHORIZATION_EXPIRED', 'PERMISSIONS_MISSING'].includes(reasonCode)) {
        const { recordIntegrationEvent } = require('./integrationLifecycleStore');
        const type = reasonCode === 'AUTHORIZATION_REQUIRED' ? 'authorization_required' : reasonCode === 'AUTHORIZATION_EXPIRED' ? 'authorization_expired' : 'permissions_missing';
        await recordIntegrationEvent({ storeId: store.id, type, reasonCode, source: 'shopify_sync', eventReference: `sync:${syncJobId}:authorization` });
      }
      // Throttling, provider outages and unknown failures deliberately do not
      // revoke or disconnect a previously verified installation.
    } catch (classificationError) {
      logger.warn('shopify_authorization_transition_failed', { store_id: store.id, error_type: classificationError.code || classificationError.name });
    }
    try {
      await prisma.stores.updateMany({
        where: { id: store.id, current_sync_job_id: syncJobId, access_token: { not: null } },
        // A setup failure must never revoke a successfully authorized OAuth connection
        // or overwrite a disconnected/newer synchronization state.
        data: {
          status: 'active',
          initial_sync_status: 'failed',
          sync_completed_at: new Date(),
          sync_error_code: String(error.code || error.name || 'sync_error').slice(0, 120),
          recovery_status: 'required',
          updated_at: new Date(),
        },
      });
    } catch (stateError) {
      logger.error('shopify_sync_failure_state_update_failed', {
        store_id: store.id,
        error_type: stateError.code || stateError.name || 'store_state_update_error',
      });
    }
    // Task 215 — finalize any in-flight manual retry request as failed so the
    // request's status machine reflects the authoritative outcome.
    try {
      const { finalizeSyncRetry } = require('./integrationRetry');
      await finalizeSyncRetry({
        db: prisma, storeId: store.id, status: 'failed',
        reasonCode: String(error.code || error.name || 'sync_error').slice(0, 80),
      });
    } catch (finalizeError) {
      logger.warn('shopify_sync_retry_finalize_failed', { store_id: store.id, error_type: finalizeError?.code || finalizeError?.name });
    }
    try {
      const failedStage = error.setupStage || error.sync_stage || setupStage;
      const failedDomain = domainForSetupStage(failedStage);
      if (failedDomain) {
        await recordFailure(store.id, failedDomain, error, {
          pagesCompleted: error.pages_completed,
          discovered: error.products_upserted,
        });
      }
    } catch (ledgerError) {
      logger.warn('shopify_sync_ledger_write_failed', { store_id: store.id, error_type: ledgerError?.code || ledgerError?.name });
    }
    await recordSyncOutcome(store, { ok: false, error });
    logger.error('shopify_sync_failed', {
      store_id: store.id,
      stage: error.setupStage || error.sync_stage || setupStage,
      error_type: error.code || error.name || 'sync_error',
      pages_completed: Number.isFinite(error.pages_completed) ? error.pages_completed : null,
      products_upserted: Number.isFinite(error.products_upserted) ? error.products_upserted : null,
      failed_orders: Number.isFinite(error.failed_orders) ? error.failed_orders : null,
      failure_codes: Array.isArray(error.failure_codes) ? error.failure_codes : [],
      http_status: error.status || error.response?.status || null,
      network_code: error.networkCode || error.code || null,
      shopify_errors: error.shopifyErrors || [],
    });
    throw error;
  } finally {
    stopHeartbeat();
    activeSyncLeases.delete(lease.owner);
    try {
      await coordination.releaseLease(lease);
    } catch (lockError) {
      // The lease expires on its own; log so a release failure is visible.
      logger.warn('shopify_sync_lease_release_failed', { store_id: store.id, error_type: lockError.code || lockError.name });
    }
  }
}

module.exports = {
  evaluateCartWithDeadline,
  grantedOrderScopes,
  verifyOrderReadScope,
  fetchConnection,
  nextConnectionCursor,
  completeLineItems,
  abandonedPayload,
  orderPayload,
  syncAbandonedCheckouts,
  syncCustomers,
  syncOrders,
  syncProducts,
  syncShopifyStore,
  runBackgroundDeepBackfill,
  syncLeaseKey,
  releaseActiveSyncLeases,
  SYNC_LEASE_TTL_SECONDS,
};
