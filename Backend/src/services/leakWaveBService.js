'use strict';

/**
 * Detector wave B orchestration (revenue-leak program, Phase 4). Loads the
 * store-scoped rows each detector needs, runs the pure analysis and detect
 * functions (leakWaveBDetectors) and reports, per detector:
 *   findings   - conditions present now
 *   cleared    - types positively re-evaluated on fresh data and absent
 *   facts / samples - inputs for the detector data contracts, so a detector
 *                that could not look reports cannot_assess, never all-clear.
 * A failure in one detector never hides the others.
 */

const d = require('./leakWaveBDetectors');
const { WAVE_B_TYPES: T, RULES } = require('./leakWaveBContract');
const trafficQuality = require('./leakProgram/trafficQuality');
const { syncState } = require('./leakWaveAService');

const DAY = 86400000;
const IN_CHUNK = 500;
const ORDER_LOOKBACK_DAYS = RULES.oneAndDone.matureDays + RULES.oneAndDone.cohortDays + 30;
const ORDER_ROW_CAP = 100000;

const modelReady = (prisma, model) => Boolean(prisma?.[model] && typeof prisma[model].findMany === 'function');

async function findManyIn(prisma, model, field, values, args) {
  const rows = [];
  const unique = [...new Set(values.filter((v) => typeof v === 'string' && v))];
  for (let i = 0; i < unique.length; i += IN_CHUNK) {
    rows.push(...await prisma[model].findMany({ ...args, where: { ...args.where, [field]: { in: unique.slice(i, i + IN_CHUNK) } } }));
  }
  return rows;
}

async function resourcePayloads(prisma, storeId, resourceId, take) {
  if (!modelReady(prisma, 'commerce_resource_records')) return null;
  const rows = await prisma.commerce_resource_records.findMany({
    where: { store_id: storeId, resource_id: resourceId, active: true },
    select: { payload: true }, orderBy: { synced_at: 'desc' }, take,
  });
  return rows.map((row) => row.payload).filter((p) => p && typeof p === 'object');
}

const LIVE_ORDER = (o) => !o.test_flag && !o.cancel_reason &&
  !['cancelled', 'canceled', 'voided', 'deleted'].includes(String(o.recovery_status || '').toLowerCase());

/**
 * @param {object} prisma
 * @param {{ store, scope, now, domainByKey: Map, storeProfile?: object|null, orderHistoryCertified?: boolean }} input
 * Retention detectors read order history only when the store's order sync is
 * certified complete, like the engine's order detectors.
 */
async function evaluateWaveBFindings(prisma, { store, scope, now = new Date(), domainByKey = new Map(), storeProfile = null, orderHistoryCertified = false }) {
  const findings = [];
  const cleared = [];
  const diagnostics = [];
  const facts = {};
  const samples = {};
  const observedAt = now.toISOString();
  const states = (...domains) => domains.map((domain) => syncState(domainByKey.get(domain), now));
  const allowed = (...domains) => states(...domains).every((s) => s !== 'not_fresh');
  const fresh = (...domains) => states(...domains).every((s) => s === 'fresh');
  const emit = (items) => {
    let any = false;
    for (const item of [].concat(items || [])) if (item) { findings.push(item); any = true; }
    return any;
  };
  const settle = (type, present, domains) => { if (!present && fresh(...domains)) cleared.push(type); };
  const run = async (name, fn) => {
    try { await fn(); } catch (error) {
      diagnostics.push({ storeId: store.id, status: 'wave_b_detector_failed', detector: name, error_code: String(error?.code || error?.name || 'error').slice(0, 60) });
    }
  };

  // Shared state, read once.
  let funnel = null;
  const loadFunnel = async () => {
    if (funnel) return funnel;
    if (!modelReady(prisma, 'funnel_daily_snapshots')) return null;
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const rows = await prisma.funnel_daily_snapshots.findMany({
      where: { store_id: store.id, day: { gte: new Date(today - (2 * RULES.window.days + 14) * DAY), lt: new Date(today) } },
      select: { day: true, dimension: true, dimension_value: true, sessions: true, cart_sessions: true, checkout_sessions: true,
        completed_sessions: true, bounces: true, avg_session_seconds: true },
    });
    const window = d.funnelWindows(rows);
    // Stale snapshots (no reported day in the last 5 days) are not a current read.
    if (!window || today - window.latest > 5 * DAY) { funnel = { rows: [], window: null }; return funnel; }
    const classification = trafficQuality.classifyTrafficSegments(rows);
    const exclusions = new Set(classification.status === 'ok' ? classification.exclusions.map(String) : []);
    funnel = { rows, window, classification, exclusions };
    return funnel;
  };
  let catalog = null;
  const loadCatalog = async () => {
    if (catalog) return catalog;
    const products = modelReady(prisma, 'products')
      ? await prisma.products.findMany({ where: { store_id: store.id },
        select: { external_id: true, parent_external_id: true, slug: true, status: true, name: true, type: true, description: true } })
      : [];
    catalog = { products, activeHandles: new Set(products.filter((p) => String(p.status).toLowerCase() === 'active' && p.slug).map((p) => p.slug.toLowerCase())) };
    return catalog;
  };
  let orders = null;
  const loadOrders = async () => {
    if (orders) return orders;
    const rows = await prisma.orders.findMany({
      where: { store_id: store.id, ordered_at: { gte: new Date(now.getTime() - ORDER_LOOKBACK_DAYS * DAY), lt: now } },
      select: { customer_id: true, ordered_at: true, total: true, currency: true, test_flag: true, cancel_reason: true, recovery_status: true },
      orderBy: { ordered_at: 'asc' }, take: ORDER_ROW_CAP,
    });
    orders = { rows: rows.filter(LIVE_ORDER), capped: rows.length >= ORDER_ROW_CAP };
    return orders;
  };
  const storeHosts = async () => {
    const hosts = new Set([store.shop_domain, storeProfile?.primary_domain_host, storeProfile?.myshopify_domain].filter(Boolean).map(String));
    if (modelReady(prisma, 'store_domains')) {
      const rows = await prisma.store_domains.findMany({ where: { store_id: store.id }, select: { host: true } }).catch(() => []);
      for (const row of rows || []) if (row?.host) hosts.add(String(row.host));
    }
    return [...hosts];
  };

  // ---------------------------------------------------------------- traffic (ShopifyQL)
  const funnelReady = async () => {
    if (!allowed('analytics.reports')) return null;
    const f = await loadFunnel();
    if (!f || !f.window) return null;
    facts.funnel_window_current = true;
    return f;
  };

  await run('non_buying_traffic', async () => {
    const f = await funnelReady();
    if (!f) return;
    const evidence = d.analyzeNonBuyingTraffic(f.rows, f.classification);
    if (!evidence) return;
    facts.traffic_classified = true;
    samples.funnel_days_28d = evidence.daysCovered;
    const present = emit(d.detectNonBuyingTraffic({ scope, evidence, observedAt }));
    if (evidence.daysCovered >= RULES.window.minDaysCovered) settle(T.NON_BUYING_TRAFFIC, present, ['analytics.reports']);
  });

  await run('traffic_decline', async () => {
    const f = await funnelReady();
    if (!f) return;
    const evidence = d.analyzeTrafficDecline(f.rows, { exclusions: f.exclusions });
    if (!evidence) return;
    samples.previous_sessions_28d = evidence.previousSessions;
    samples.decline_days_min = Math.min(evidence.currentDays, evidence.previousDays);
    const present = emit(d.detectTrafficDecline({ scope, evidence, observedAt }));
    if (evidence.currentDays >= RULES.decline.minDays && evidence.previousDays >= RULES.decline.minDays) settle(T.TRAFFIC_DECLINE, present, ['analytics.reports']);
  });

  await run('dead_end_sources', async () => {
    const f = await funnelReady();
    if (!f) return;
    const analysis = d.analyzeDeadEndSources(f.rows);
    samples.funnel_days_28d = analysis.daysCovered;
    const present = emit(d.detectDeadEndSources({ scope, analysis, observedAt }));
    if (analysis.daysCovered >= RULES.window.minDaysCovered) settle(T.DEAD_END_SOURCE, present, ['analytics.reports']);
  });

  await run('device_gap', async () => {
    const f = await funnelReady();
    if (!f) return;
    const analysis = d.analyzeDeviceGap(f.rows);
    if (!analysis) return;
    facts.device_split_consistent = true;
    samples.mobile_sessions_28d_b = analysis.evidence.mobileSessions;
    samples.desktop_carts_28d = analysis.evidence.desktopCartSessions;
    const present = emit(d.detectDeviceGap({ scope, analysis, observedAt }));
    if (analysis.evidence.daysCovered >= RULES.window.minDaysCovered) settle(T.DEVICE_GAP, present, ['analytics.reports']);
  });

  await run('stage_rates', async () => {
    const f = await funnelReady();
    if (!f) return;
    const analysis = d.analyzeStageRates(f.rows, { exclusions: f.exclusions });
    if (!analysis) return;
    samples.cart_sessions_28d = analysis.current.carts;
    samples.qualified_sessions_28d_b = analysis.current.sessions;
    samples.funnel_days_28d = analysis.current.days;
    const cart = emit(d.detectCartToCheckoutDrop({ scope, analysis, observedAt }));
    const conv = emit(d.detectStoreConversionLow({ scope, analysis, observedAt }));
    if (analysis.current.days >= RULES.window.minDaysCovered) {
      settle(T.CART_TO_CHECKOUT, cart, ['analytics.reports']);
      settle(T.STORE_CONVERSION_LOW, conv, ['analytics.reports']);
    }
  });

  // ---------------------------------------------------------------- content and product pages
  await run('content_commerce', async () => {
    if (!allowed('analytics.reports', 'content.blogs', 'products')) return;
    const f = await loadFunnel();
    if (!f || !f.window) return;
    const blogs = await resourcePayloads(prisma, store.id, 'content.blogs', 100);
    if (blogs === null) return;
    const { activeHandles } = await loadCatalog();
    const evidence = d.analyzeContentCommerce(f.rows, blogs, { activeHandles, storeHosts: await storeHosts() });
    if (!evidence) return;
    facts.content_links_read = true;
    samples.landing_days_28d = evidence.daysCovered;
    const present = emit(d.detectContentCommerceGap({ scope, evidence, observedAt }));
    if (evidence.daysCovered >= RULES.window.minDaysCovered) settle(T.CONTENT_GAP, present, ['analytics.reports', 'content.blogs', 'products']);
  });

  await run('product_content', async () => {
    if (!allowed('products', 'product.media')) return;
    const { products } = await loadCatalog();
    const media = await resourcePayloads(prisma, store.id, 'product.media', 20000);
    const f = allowed('analytics.reports') ? await loadFunnel() : null;
    const landing = f && f.window ? f.rows.filter((r) => r.dimension === 'landing_page_path' &&
      new Date(r.day).getTime() >= f.window.currentStartMs && new Date(r.day).getTime() <= f.window.latest) : [];
    const evidence = d.analyzeProductContent(products, media, landing);
    facts.product_descriptions_read = true;
    samples.active_products = evidence.activeProductsCount;
    const present = emit(d.detectProductContentGap({ scope, evidence, observedAt }));
    settle(T.PRODUCT_CONTENT_GAP, present, ['products', 'product.media']);
  });

  await run('price_anomalies', async () => {
    if (!allowed('products', 'variants') || !modelReady(prisma, 'product_variants')) return;
    const { products } = await loadCatalog();
    const activeIds = products.filter((p) => String(p.status).toLowerCase() === 'active').map((p) => p.external_id);
    const variants = await findManyIn(prisma, 'product_variants', 'product_external_id', activeIds, {
      where: { store_id: store.id }, select: { product_external_id: true, title: true, price: true, compare_at_price: true },
    });
    const evidence = d.analyzePrices(variants, products);
    facts.variant_prices_read = true;
    samples.priced_variants = evidence.variantsCheckedCount;
    const present = emit(d.detectPriceAnomalies({ scope, evidence, observedAt, currency: storeProfile?.currency_code || null }));
    settle(T.PRICE_ANOMALY, present, ['products', 'variants']);
  });

  // ---------------------------------------------------------------- retention (certified order history)
  await run('retention', async () => {
    if (!orderHistoryCertified || !allowed('orders') || !modelReady(prisma, 'orders')) return;
    const { rows, capped } = await loadOrders();
    if (capped) { diagnostics.push({ storeId: store.id, status: 'wave_b_order_rows_capped' }); return; }
    facts.customer_order_history_read = true;
    const oneAndDone = d.analyzeOneAndDone(rows, { now });
    samples.matured_buyers = oneAndDone.maturedBuyersCount;
    const one = emit(d.detectOneAndDone({ scope, evidence: oneAndDone, observedAt }));
    settle(T.ONE_AND_DONE, one, ['orders']);

    const lapsing = d.analyzeLapsingBuyers(rows, { now });
    samples.repeat_buyers = lapsing.repeatBuyersCount;
    const lapsed = emit(d.detectLapsingBuyers({ scope, evidence: lapsing, observedAt }));
    settle(T.LAPSING_BUYERS, lapsed, ['orders']);

    const cohorts = d.analyzeCohortRepeat(rows, { now });
    samples.cohort_buyers_min = Math.min(cohorts.evidence.latestCohortBuyers, cohorts.evidence.priorCohortBuyers);
    const declined = emit(d.detectCohortRepeatDecline({ scope, analysis: cohorts, observedAt }));
    settle(T.COHORT_DECLINE, declined, ['orders']);
  });

  return { findings, cleared, diagnostics, contract: { facts, samples } };
}

module.exports = { evaluateWaveBFindings };
