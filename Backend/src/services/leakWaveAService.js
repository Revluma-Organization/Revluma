'use strict';

/**
 * Detector wave A orchestration (revenue-leak program, Phase 3). Loads the
 * store-scoped rows each detector needs, runs the pure analysis and detect
 * functions (leakWaveADetectors) and reports, per detector:
 *   findings   - conditions present now
 *   cleared    - types positively re-evaluated on fresh data and absent
 *   facts / samples - inputs for the detector data contracts, so a detector
 *                that could not look reports cannot_assess, never all-clear.
 * A failure in one detector never hides the others.
 */

const { compareProportions } = require('./funnelStats');
const d = require('./leakWaveADetectors');
const { LEAK_TYPES, RULES } = require('./leakDetectorContract');
const { analyzeDiscountMarginLeaks } = require('./discountShieldDetectors');

const DAY = 86400000;
const FRESH_MS = 48 * 3600000;
const IN_CHUNK = 500;
const PAYMENT_KINDS = ['SALE', 'AUTHORIZATION', 'sale', 'authorization'];

const modelReady = (prisma, model) => Boolean(prisma?.[model] && typeof prisma[model].findMany === 'function');

function syncState(row, now) {
  if (!row) return 'missing';
  const status = String(row.status || '').toLowerCase();
  if ((status === 'ok' || status === 'succeeded') && row.last_succeeded_at &&
      now.getTime() - new Date(row.last_succeeded_at).getTime() <= FRESH_MS) return 'fresh';
  return 'not_fresh';
}

async function findManyIn(prisma, model, field, values, args) {
  const rows = [];
  const unique = [...new Set(values.filter((v) => typeof v === 'string' && v))];
  for (let i = 0; i < unique.length; i += IN_CHUNK) {
    rows.push(...await prisma[model].findMany({ ...args, where: { ...args.where, [field]: { in: unique.slice(i, i + IN_CHUNK) } } }));
  }
  return rows;
}

async function resourcePayloads(prisma, storeId, resourceId, take = 10000) {
  if (!modelReady(prisma, 'commerce_resource_records')) return null;
  const rows = await prisma.commerce_resource_records.findMany({
    where: { store_id: storeId, resource_id: resourceId, active: true },
    select: { payload: true },
    orderBy: { synced_at: 'desc' },
    take,
  });
  return rows.map((row) => row.payload).filter((p) => p && typeof p === 'object');
}

/**
 * @param {object} prisma
 * Detectors that read order history (orders, transactions, fulfilments,
 * refunds, line items) run only when the store's order sync is certified
 * complete (`orderHistoryCertified`), like the engine's order detectors.
 *
 * @param {{ store, scope, now, domainByKey: Map, outOfStockVariantIds?: Set<string>|null, storeProfile?: object|null, orderHistoryCertified?: boolean }} input
 */
async function evaluateWaveAFindings(prisma, { store, scope, now = new Date(), domainByKey = new Map(), outOfStockVariantIds = null, storeProfile = null,
  orderHistoryCertified = false }) {
  const findings = [];
  const cleared = [];
  const diagnostics = [];
  const facts = {};
  const samples = {};
  const observedAt = now.toISOString();
  const states = (...domains) => domains.map((domain) => syncState(domainByKey.get(domain), now));
  // Runs when no domain is known to be failed or stale; clears only on
  // positively fresh data for every domain it read.
  const allowed = (...domains) => states(...domains).every((s) => s !== 'not_fresh');
  const fresh = (...domains) => states(...domains).every((s) => s === 'fresh');
  const emit = (item) => { if (item) findings.push(item); return Boolean(item); };
  const settle = (type, present, domains) => { if (!present && fresh(...domains)) cleared.push(type); };

  const run = async (name, fn) => {
    try { await fn(); } catch (error) {
      diagnostics.push({ storeId: store.id, status: 'wave_a_detector_failed', detector: name, error_code: String(error?.code || error?.name || 'error').slice(0, 60) });
    }
  };

  // Shared catalogue and redirect state (read once).
  let catalog = null;
  const loadCatalog = async () => {
    if (catalog) return catalog;
    const products = modelReady(prisma, 'products')
      ? await prisma.products.findMany({ where: { store_id: store.id }, select: { external_id: true, slug: true, status: true } })
      : [];
    const activeHandles = new Set();
    const knownHandles = new Map();
    for (const p of products) {
      const handle = typeof p.slug === 'string' ? p.slug.toLowerCase() : null;
      if (!handle) continue;
      const status = String(p.status || 'unknown').toLowerCase();
      if (status === 'active') activeHandles.add(handle);
      if (!knownHandles.has(handle) || status === 'active') knownHandles.set(handle, status);
    }
    catalog = { products, activeHandles, knownHandles, activeIds: new Set(products.filter((p) => String(p.status).toLowerCase() === 'active').map((p) => p.external_id)) };
    return catalog;
  };
  let redirects = null;
  const loadRedirects = async () => {
    if (redirects) return redirects;
    const payloads = await resourcePayloads(prisma, store.id, 'content.redirects', 20000);
    redirects = payloads === null ? null : {
      rows: payloads.map((p) => ({ path: p.path, target: p.target })),
      exactPaths: new Set(payloads.map((p) => String(p.path || '').toLowerCase()).filter(Boolean)),
    };
    return redirects;
  };
  const storeHosts = async () => {
    const hosts = new Set([store.shop_domain, storeProfile?.primary_domain_host, storeProfile?.myshopify_domain].filter(Boolean).map(String));
    if (modelReady(prisma, 'store_domains')) {
      const rows = await prisma.store_domains.findMany({ where: { store_id: store.id }, select: { host: true } }).catch(() => []);
      for (const row of rows || []) if (row?.host) hosts.add(String(row.host));
    }
    return [...hosts];
  };

  // ---------------------------------------------------------------- 1. checkout recovery
  await run('checkout_recovery', async () => {
    if (!orderHistoryCertified || !allowed('abandoned_checkouts', 'orders') || !modelReady(prisma, 'abandoned_carts') || !modelReady(prisma, 'orders')) return;
    const since = new Date(now.getTime() - RULES.recovery.windowDays * DAY);
    const checkouts = await prisma.abandoned_carts.findMany({
      where: { store_id: store.id, source_resource: 'abandonedCheckouts', abandoned_at: { gte: since, lt: now } },
      select: { customer_id: true, cart_value: true, currency: true, abandoned_at: true, source_resource: true, completed_at: true, recovered_at: true,
        source_checkout_token: true, source_checkout_id: true },
    });
    const orders = await prisma.orders.findMany({
      where: { store_id: store.id, ordered_at: { gte: since, lt: now } },
      select: { customer_id: true, ordered_at: true, source_checkout_token: true, source_checkout_id: true },
    });
    const evidence = d.analyzeCheckoutRecovery(checkouts, orders, { now });
    facts.abandoned_checkout_history_read = true;
    samples.known_customer_checkouts = evidence.knownCustomerCheckoutsCount;
    const present = emit(d.detectCheckoutRecoveryGap({ scope, evidence, observedAt }));
    settle(LEAK_TYPES.CHECKOUT_RECOVERY_GAP, present, ['abandoned_checkouts', 'orders']);
  });

  // ---------------------------------------------------------------- 2. payment declines
  await run('payment_declines', async () => {
    if (!orderHistoryCertified || !allowed('transactions') || !modelReady(prisma, 'order_transactions')) return;
    const transactions = await prisma.order_transactions.findMany({
      where: { store_id: store.id, kind: { in: PAYMENT_KINDS }, processed_at: { gte: new Date(now.getTime() - RULES.payment.windowDays * DAY), lt: now } },
      select: { kind: true, status: true, gateway: true, error_code: true, external_order_id: true, processed_at: true },
    });
    const evidence = d.analyzePaymentAttempts(transactions, { now });
    samples.payment_attempts = evidence.paymentAttemptsCount;
    const present = emit(d.detectPaymentDeclines({ scope, evidence, observedAt }));
    settle(LEAK_TYPES.PAYMENT_DECLINES, present, ['transactions']);
  });

  // ---------------------------------------------------------------- 3. discounts
  await run('discounts', async () => {
    if (!orderHistoryCertified || !allowed('orders') || !modelReady(prisma, 'orders')) return;
    const lookback = Math.max(RULES.discount.windowDays, RULES.discountSpike.windowDays + RULES.discountSpike.priorWeeks * 7);
    const since = new Date(now.getTime() - lookback * DAY);
    const orders = await prisma.orders.findMany({
      where: { store_id: store.id, ordered_at: { gte: since, lt: now } },
      select: {
        id: true,
        total: true,
        subtotal: true,
        shipping_amount: true,
        discount_amount: true,
        coupon_code: true,
        currency: true,
        attribution_channel: true,
        source_name: true,
        ordered_at: true,
        test_flag: true,
        cancel_reason: true,
        recovery_status: true,
      },
    });

    // Optional Discount & Margin Leak Shield enrichment (non-fatal if optional tables absent)
    let shieldOverlay = null;
    try {
      const [discountRows, orderItemRows, settingsRows] = await Promise.all([
        modelReady(prisma, 'commerce_resource_records')
          ? prisma.commerce_resource_records.findMany({
              where: { store_id: store.id, resource_id: 'discount-nodes', active: true },
              select: { source_id: true, payload: true },
              take: 200,
            }).catch(() => [])
          : [],
        modelReady(prisma, 'order_items')
          ? prisma.order_items.findMany({
              where: { store_id: store.id, ordered_at: { gte: since, lt: now } },
              select: { order_id: true, external_variant_id: true, sku: true, quantity: true, line_total: true },
              take: 8000,
            }).catch(() => [])
          : [],
        modelReady(prisma, 'store_settings')
          ? prisma.store_settings.findMany({
              where: { store_id: store.id, settings_group: { in: ['margin_cogs_ledger', 'discount_shield_state'] } },
              select: { settings_group: true, settings: true },
            }).catch(() => [])
          : [],
      ]);
      const settingsMap = new Map((settingsRows || []).map((r) => [r.settings_group, r.settings]));
      const shield = analyzeDiscountMarginLeaks({
        store,
        discountNodes: discountRows,
        liveNodes: settingsMap.get('discount_shield_state')?.live_nodes || null,
        orders,
        orderItems: orderItemRows,
        cogsConfig: settingsMap.get('margin_cogs_ledger') || {},
        now,
      });
      shieldOverlay = {
        shieldSignals: (shield.signals || []).map((s) => s.id),
        leakingCodes: (shield.leaking_codes || []).slice(0, 5),
        cogsMode: shield.cogs_mode,
        estimatedMarginHit: shield.summary ? {
          discountTotal: shield.summary.gross_discount_given_30d,
          netProfitTotal: shield.summary.net_profit_total,
          negativeMarginOrdersCount: shield.summary.negative_margin_orders_count,
        } : null,
      };
    } catch (_) {
      shieldOverlay = null;
    }

    const { dependence, spike } = d.analyzeDiscounts(orders, { now });
    const enrichedDependence = shieldOverlay ? { ...dependence, ...shieldOverlay } : dependence;
    const enrichedSpike = spike && shieldOverlay ? { ...spike, ...shieldOverlay } : spike;
    facts.discount_history_read = true;
    samples.orders_60d = dependence.ordersCount;
    const dependent = emit(d.detectDiscountDependence({ scope, evidence: enrichedDependence, observedAt }));
    settle(LEAK_TYPES.DISCOUNT_DEPENDENCE, dependent, ['orders']);
    const spiking = enrichedSpike ? emit(d.detectDiscountCodeSpike({ scope, evidence: enrichedSpike, observedAt })) : false;
    settle(LEAK_TYPES.DISCOUNT_CODE_SPIKE, spiking, ['orders']);
  });

  // ---------------------------------------------------------------- 4. policies (+ promise for 9)
  let shippingPolicy = null;
  await run('policies', async () => {
    if (!allowed('shop.policies', 'products')) return;
    const policies = await resourcePayloads(prisma, store.id, 'shop.policies', 50);
    if (policies === null || !modelReady(prisma, 'product_variants')) return;
    const { activeIds } = await loadCatalog();
    const variants = await findManyIn(prisma, 'product_variants', 'product_external_id', [...activeIds], {
      where: { store_id: store.id }, select: { product_external_id: true, requires_shipping: true, inventory_item_external_id: true },
    });
    const missingFlag = variants.filter((v) => typeof v.requires_shipping !== 'boolean' && v.inventory_item_external_id).map((v) => v.inventory_item_external_id);
    const items = missingFlag.length && modelReady(prisma, 'inventory_items')
      ? await findManyIn(prisma, 'inventory_items', 'external_id', missingFlag, { where: { store_id: store.id }, select: { external_id: true, requires_shipping: true } })
      : [];
    const itemFlag = new Map(items.map((i) => [i.external_id, i.requires_shipping]));
    const flagged = variants.map((v) => ({ requires_shipping: typeof v.requires_shipping === 'boolean' ? v.requires_shipping : itemFlag.get(v.inventory_item_external_id) ?? null }));
    const result = d.analyzePolicies(policies.map((p) => ({ type: p.type, body: p.body })), flagged);
    shippingPolicy = result.shippingPolicy;
    facts.policies_read = true;
    facts.refund_policy_present = result.refundPolicyPresent;
    samples.shipping_flag_variants = result.mismatch.activeVariantsWithShippingFlag;
    const missing = emit(d.detectPoliciesMissing({ scope, evidence: result.missing, observedAt }));
    settle(LEAK_TYPES.POLICIES_MISSING, missing, ['shop.policies', 'products']);
    if (result.refundPolicyPresent) {
      const mismatch = emit(d.detectPolicyCatalogueMismatch({ scope, evidence: result.mismatch, observedAt }));
      settle(LEAK_TYPES.POLICY_CATALOGUE_MISMATCH, mismatch, ['shop.policies', 'products']);
    }
  });

  // ---------------------------------------------------------------- 5. landing on unavailable products
  await run('landing_unavailable', async () => {
    if (!allowed('analytics.reports', 'products', 'content.redirects') || !modelReady(prisma, 'funnel_daily_snapshots')) return;
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const latest = await prisma.funnel_daily_snapshots.findFirst({
      where: { store_id: store.id, dimension: 'total', day: { lt: new Date(today) } },
      orderBy: { day: 'desc' }, select: { day: true },
    });
    if (!latest?.day) return;
    const windowEnd = new Date(latest.day).getTime() + DAY;
    const windowStart = windowEnd - RULES.landing.windowDays * DAY;
    const rows = await prisma.funnel_daily_snapshots.findMany({
      where: { store_id: store.id, dimension: 'landing_page_path', day: { gte: new Date(windowStart), lt: new Date(windowEnd) } },
      select: { day: true, dimension_value: true, sessions: true },
    });
    const { activeHandles, knownHandles } = await loadCatalog();
    const redirectState = await loadRedirects();
    if (!redirectState) return;
    const evidence = d.analyzeLandingPages(rows, { activeHandles, knownHandles, redirectPaths: redirectState.exactPaths, windowStart, windowEnd });
    samples.landing_days = evidence.landingDaysCovered;
    const present = emit(d.detectTrafficToUnavailable({ scope, evidence, observedAt }));
    if (evidence.landingDaysCovered >= RULES.landing.minDaysCovered) settle(LEAK_TYPES.TRAFFIC_TO_UNAVAILABLE, present, ['analytics.reports', 'products', 'content.redirects']);
  });

  // ---------------------------------------------------------------- 6. redirects and content links
  await run('broken_links', async () => {
    if (!allowed('content.redirects', 'products', 'content.pages', 'content.blogs', 'collections')) return;
    const redirectState = await loadRedirects();
    if (!redirectState) return;
    const { activeHandles, knownHandles } = await loadCatalog();
    const hosts = await storeHosts();
    const pages = await resourcePayloads(prisma, store.id, 'content.pages', 500) || [];
    const blogs = await resourcePayloads(prisma, store.id, 'content.blogs', 100) || [];
    const collections = await resourcePayloads(prisma, store.id, 'collections', 5000) || [];
    const livePaths = d.liveContentPaths({ collections, pages, blogs });
    const redirectEvidence = d.analyzeRedirects(redirectState.rows, { activeHandles, knownHandles, storeHosts: hosts, livePaths });
    const contentEvidence = d.analyzeContentLinks(pages, blogs, { activeHandles, redirectPaths: redirectState.exactPaths, storeHosts: hosts });
    facts.redirects_read = true;
    const present = emit(d.detectBrokenInternalLinks({ scope, evidence: { ...redirectEvidence, ...contentEvidence }, observedAt }));
    settle(LEAK_TYPES.BROKEN_LINKS, present, ['content.redirects', 'products', 'content.pages', 'content.blogs', 'collections']);
  });

  // ---------------------------------------------------------------- 7. late fulfilment against the promise
  await run('late_fulfillment', async () => {
    if (!allowed('fulfillments', 'orders', 'shop.policies') || !modelReady(prisma, 'order_fulfillments')) return;
    const promised = shippingPolicy ? d.parseProcessingPromise(shippingPolicy) : null;
    facts.shipping_promise_known = Number.isInteger(promised);
    if (!Number.isInteger(promised) || !orderHistoryCertified) return;
    const since = new Date(now.getTime() - RULES.fulfillment.windowDays * DAY);
    const orders = await prisma.orders.findMany({
      where: { store_id: store.id, ordered_at: { gte: since, lt: now } },
      select: { external_order_id: true, ordered_at: true, display_fulfillment_status: true, test_flag: true, cancel_reason: true, recovery_status: true },
    });
    const fulfillments = await prisma.order_fulfillments.findMany({
      where: { store_id: store.id, created_at: { gte: since } },
      select: { external_order_id: true, created_at: true, status: true },
    });
    const evidence = d.analyzeFulfillment(orders, fulfillments, { now, promisedBusinessDays: promised });
    samples.fulfilled_orders_60d = evidence.fulfilledOrdersCount;
    const present = emit(d.detectLateFulfillment({ scope, evidence, observedAt }));
    if (evidence.fulfilledOrdersCount >= RULES.fulfillment.minFulfilled) settle(LEAK_TYPES.LATE_FULFILLMENT, present, ['fulfillments', 'orders', 'shop.policies']);
  });

  // ---------------------------------------------------------------- 8. high-risk orders fulfilled
  await run('high_risk', async () => {
    if (!orderHistoryCertified || !allowed('order.risk', 'orders') || !modelReady(prisma, 'orders')) return;
    const payloads = await resourcePayloads(prisma, store.id, 'order.risk', 5000);
    if (payloads === null) return;
    const orders = await prisma.orders.findMany({
      where: { store_id: store.id, ordered_at: { gte: new Date(now.getTime() - RULES.risk.windowDays * DAY), lt: now } },
      select: { external_order_id: true, ordered_at: true, total: true, currency: true, display_fulfillment_status: true, test_flag: true, cancel_reason: true, recovery_status: true },
    });
    const evidence = d.analyzeRisk(payloads, orders, { now });
    // No recent orders: nothing to assess yet is a valid "nothing found".
    facts.risk_assessments_read = evidence.ordersAssessedCount > 0 || orders.length === 0;
    const present = emit(d.detectHighRiskFulfilled({ scope, evidence, observedAt }));
    if (facts.risk_assessments_read) settle(LEAK_TYPES.HIGH_RISK_FULFILLED, present, ['order.risk', 'orders']);
  });

  // ---------------------------------------------------------------- 9. refunds by product
  await run('product_refunds', async () => {
    if (!orderHistoryCertified || !allowed('refunds', 'orders') || !modelReady(prisma, 'order_refunds') || !modelReady(prisma, 'order_items')) return;
    const since = new Date(now.getTime() - RULES.productRefunds.windowDays * DAY);
    const refunds = await prisma.order_refunds.findMany({
      where: { store_id: store.id, created_at: { gte: since, lt: now } },
      select: { refund_line_items: true },
    });
    const items = await prisma.order_items.findMany({
      where: { store_id: store.id, ordered_at: { gte: since, lt: now } },
      select: { external_line_item_id: true, external_product_id: true, product_name: true, quantity: true, ordered_at: true },
    });
    const evidence = d.analyzeProductRefunds(refunds, items, { now });
    facts.refund_lines_read = true;
    const present = emit(d.detectProductRefunds({ scope, evidence, observedAt }));
    settle(LEAK_TYPES.PRODUCT_REFUNDS, present, ['refunds', 'orders']);
  });

  // ---------------------------------------------------------------- 10. demand-weighted stockouts
  await run('demand_stockouts', async () => {
    facts.stock_state_known = outOfStockVariantIds instanceof Set;
    if (!(outOfStockVariantIds instanceof Set) || !orderHistoryCertified || !allowed('inventory', 'orders') || !modelReady(prisma, 'order_items')) return;
    const items = outOfStockVariantIds.size
      ? await findManyIn(prisma, 'order_items', 'external_variant_id', [...outOfStockVariantIds], {
        where: { store_id: store.id, ordered_at: { gte: new Date(now.getTime() - RULES.stockDemand.windowDays * DAY), lt: now } },
        select: { external_variant_id: true, product_name: true, variant_title: true, quantity: true, line_total: true, currency: true, ordered_at: true },
      })
      : [];
    const evidence = d.analyzeStockDemand(items, outOfStockVariantIds, { now });
    const present = emit(d.detectDemandStockouts({ scope, evidence, observedAt }));
    settle(LEAK_TYPES.DEMAND_STOCKOUTS, present, ['inventory', 'orders']);
  });

  // ---------------------------------------------------------------- 11. theme change and conversion
  await run('theme_change', async () => {
    if (!allowed('themes', 'analytics.reports') || !modelReady(prisma, 'funnel_daily_snapshots')) return;
    const themes = await resourcePayloads(prisma, store.id, 'themes', 50);
    if (themes === null) return;
    const main = themes.find((t) => String(t.role || '').toUpperCase() === 'MAIN');
    const changedAt = main ? Date.parse(main.updatedAt) : NaN;
    const recentWindow = (RULES.theme.maxAfterDays + 21) * DAY;
    if (!Number.isFinite(changedAt) || now.getTime() - changedAt > recentWindow) {
      // No recent live-theme change: nothing to compare is a valid "nothing found".
      facts.theme_comparison_possible = Boolean(main);
      if (main) settle(LEAK_TYPES.THEME_CHANGE_DROP, false, ['themes', 'analytics.reports']);
      return;
    }
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const rows = await prisma.funnel_daily_snapshots.findMany({
      where: { store_id: store.id, dimension: 'total', day: { gte: new Date(changedAt - (RULES.theme.beforeDays + 1) * DAY), lt: new Date(today) } },
      select: { day: true, sessions: true, completed_sessions: true },
    });
    const latestDay = rows.reduce((max, r) => Math.max(max, new Date(r.day).getTime()), -Infinity);
    const evidence = d.analyzeThemeChange(rows, { changedAt, themeName: main.name, latestDay });
    const possible = Boolean(evidence) && evidence.afterDays >= RULES.theme.minAfterDays &&
      evidence.beforeSessions >= RULES.theme.minSessions && evidence.afterSessions >= RULES.theme.minSessions;
    facts.theme_comparison_possible = possible;
    if (!possible) return;
    const comparison = compareProportions(evidence.beforeCompleted, evidence.beforeSessions, evidence.afterCompleted, evidence.afterSessions);
    const present = emit(d.detectThemeChangeDrop({ scope, evidence, comparison, observedAt }));
    settle(LEAK_TYPES.THEME_CHANGE_DROP, present, ['themes', 'analytics.reports']);
  });

  return { findings, cleared, diagnostics, contract: { facts, samples } };
}

module.exports = { evaluateWaveAFindings, syncState };
