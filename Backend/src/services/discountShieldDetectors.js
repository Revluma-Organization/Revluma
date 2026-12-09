'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const PROMO_ZOMBIE_RE = /(bfcm|black.?friday|cyber|holiday|xmas|christmas|winter|summer|spring|flash|launch|promo|welcome|vip|influencer|creator|ambassador|podcast|tiktok|meta|ig|youtube|partner|staff|employee|test|save\d+|off\d*)/i;

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function round2(v) {
  return Math.round((num(v) + Number.EPSILON) * 100) / 100;
}

function cleanCode(raw) {
  return String(raw || '').trim().toUpperCase().slice(0, 64);
}

function channelOfOrder(order) {
  const ch = String(order?.attribution_channel || order?.source_name || '').trim().toLowerCase();
  if (!ch || ch === 'web' || ch === 'online_store') return 'direct_or_unattributed';
  return ch;
}

function extractCodesFromNode(nodePayload) {
  const d = nodePayload?.discount || nodePayload || {};
  const list = Array.isArray(d?.codes?.nodes)
    ? d.codes.nodes.map((c) => cleanCode(c?.code)).filter(Boolean)
    : Array.isArray(d?.codes)
      ? d.codes.map((c) => cleanCode(c?.code || c)).filter(Boolean)
      : [];
  return [...new Set(list)];
}

function extractDiscountValueSummary(discount) {
  const typename = String(discount?.__typename || '');
  const val = discount?.customerGets?.value;
  if (val && Number.isFinite(Number(val.percentage))) {
    const pct = round2(Number(val.percentage) * 100);
    return { kind: 'percentage', percentage: pct, label: `${pct}% off` };
  }
  if (val && val.amount && Number.isFinite(Number(val.amount.amount))) {
    const amt = round2(Number(val.amount.amount));
    const cur = String(val.amount.currencyCode || '');
    return { kind: 'fixed_amount', amount: amt, currency: cur || null, label: `${cur ? `${cur} ` : ''}${amt} off` };
  }
  if (typename === 'DiscountCodeFreeShipping') {
    return { kind: 'free_shipping', label: 'Free shipping' };
  }
  if (typename === 'DiscountCodeBxgy') {
    return { kind: 'bxgy', label: 'Buy X Get Y' };
  }
  return { kind: 'code_discount', label: 'Code discount' };
}

function hasStackingEnabled(combinesWith) {
  if (!combinesWith || typeof combinesWith !== 'object') return false;
  return Boolean(
    combinesWith.orderDiscounts === true ||
    combinesWith.productDiscounts === true ||
    combinesWith.shippingDiscounts === true
  );
}

/**
 * Resolves unit COGS for an order when SKU/variant costs or default COGS % are provided.
 * Never fabricates SKU accuracy: explicitly tags whether margin uses verified SKU COGS or merchant default % fallback.
 */
function estimateOrderCogs(order, itemsForOrder, rawConfig = {}) {
  const skuCosts = rawConfig?.skuCosts || rawConfig?.sku_costs || {};
  const defaultCogsPct = rawConfig?.defaultCogsPct !== undefined
    ? rawConfig.defaultCogsPct
    : (rawConfig?.default_cogs_pct !== undefined ? rawConfig.default_cogs_pct : null);
  let verifiedCogs = 0;
  let verifiedItems = 0;
  let totalItems = 0;
  const skuMap = new Map(
    Object.entries(skuCosts || {}).map(([k, v]) => [String(k).trim().toLowerCase(), num(v, NaN)]),
  );

  for (const item of itemsForOrder || []) {
    const qty = Math.max(1, num(item?.quantity, 1));
    totalItems += qty;
    const skuKey = String(item?.sku || '').trim().toLowerCase();
    const variantKey = String(item?.external_variant_id || item?.variant_id || '').trim().toLowerCase();
    const unitCost =
      (skuKey && Number.isFinite(skuMap.get(skuKey)) ? skuMap.get(skuKey) : null) ??
      (variantKey && Number.isFinite(skuMap.get(variantKey)) ? skuMap.get(variantKey) : null) ??
      (Number.isFinite(Number(item?.unit_cost)) ? Number(item.unit_cost) : null);
    if (unitCost !== null && unitCost >= 0) {
      verifiedCogs += unitCost * qty;
      verifiedItems += qty;
    }
  }

  if (totalItems > 0 && verifiedItems === totalItems) {
    return { amount: round2(verifiedCogs), basis: 'verified_sku_cogs' };
  }

  const fallbackPct =
    defaultCogsPct !== null &&
    defaultCogsPct !== undefined &&
    defaultCogsPct !== '' &&
    Number.isFinite(Number(defaultCogsPct)) &&
    Number(defaultCogsPct) >= 0 &&
    Number(defaultCogsPct) <= 100
      ? Number(defaultCogsPct)
      : null;
  const subtotal = Math.max(0, num(order?.subtotal, num(order?.total, 0) + num(order?.discount_amount, 0)));

  if (verifiedItems > 0 && fallbackPct !== null) {
    const coveredFraction = verifiedItems / totalItems;
    const remainderEstimated = subtotal * (1 - coveredFraction) * (fallbackPct / 100);
    return { amount: round2(verifiedCogs + remainderEstimated), basis: 'mixed_sku_and_pct_cogs' };
  }

  if (fallbackPct !== null) {
    return { amount: round2(subtotal * (fallbackPct / 100)), basis: 'merchant_default_cogs_pct' };
  }

  if (verifiedItems > 0) {
    return { amount: round2(verifiedCogs), basis: 'partial_sku_cogs' };
  }

  // Industry standard DTC gross COGS fallback (45% of pre-discount subtotal) ONLY marked clearly as benchmark estimate
  return { amount: round2(subtotal * 0.45), basis: 'benchmark_45pct_estimate' };
}

/**
 * Pure Discount & Margin Leak Shield analyzer (Move 3).
 */
function analyzeDiscountMarginLeaks({
  store = {},
  discountNodes = [],
  liveNodes = null,
  orders = [],
  orderItems = [],
  pixelEvents = [],
  cogsConfig = {},
  currency = null,
  now = new Date(),
} = {}) {
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const since24h = nowMs - 24 * HOUR_MS;
  const since7d = nowMs - 7 * DAY_MS;
  const since30d = nowMs - 30 * DAY_MS;
  const since63d = nowMs - 63 * DAY_MS;

  const liveById = new Map();
  for (const ln of liveNodes || []) {
    if (ln?.id) liveById.set(String(ln.id), ln);
  }

  const catalogByCode = new Map();
  const nodesNormalized = [];

  for (const row of discountNodes || []) {
    const rawId = String(row?.id || row?.source_id || row?.payload?.id || '');
    const live = rawId ? liveById.get(rawId) : null;
    const d = live?.discount || row?.payload?.discount || row?.discount || row || {};
    const status = String(live?.status || d.status || row?.status || 'ACTIVE').toUpperCase();
    const typename = String(live?.typename || d.__typename || 'DiscountCodeBasic');
    if (typename.startsWith('DiscountAutomatic')) continue;

    const codes = live?.codes?.length ? live.codes : extractCodesFromNode({ discount: d });
    const nodeSummary = {
      id: rawId || null,
      title: String(live?.title || d.title || codes[0] || 'Code discount'),
      status,
      typename,
      starts_at: live?.startsAt ?? d.startsAt ?? null,
      ends_at: live?.endsAt ?? d.endsAt ?? null,
      usage_limit: live?.usageLimit ?? d.usageLimit ?? null,
      applies_once_per_customer:
        typeof (live?.appliesOncePerCustomer ?? d.appliesOncePerCustomer) === 'boolean'
          ? (live?.appliesOncePerCustomer ?? d.appliesOncePerCustomer)
          : null,
      async_usage_count: Number.isFinite(Number(live?.asyncUsageCount ?? d.asyncUsageCount))
        ? Number(live?.asyncUsageCount ?? d.asyncUsageCount)
        : null,
      combines_with: live?.combinesWith || d.combinesWith || null,
      value_summary: extractDiscountValueSummary(live?.rawDiscount || d),
      codes: codes.length ? codes : [cleanCode(d.title)].filter(Boolean),
    };
    nodesNormalized.push(nodeSummary);
    for (const c of nodeSummary.codes) {
      if (!catalogByCode.has(c) || status === 'ACTIVE') catalogByCode.set(c, nodeSummary);
    }
  }

  for (const live of liveById.values()) {
    const already = nodesNormalized.some((n) => n.id && n.id === live.id);
    if (already) continue;
    const d = live.discount || live;
    const status = String(live.status || d.status || 'ACTIVE').toUpperCase();
    const typename = String(live.typename || d.__typename || 'DiscountCodeBasic');
    if (typename.startsWith('DiscountAutomatic')) continue;
    const codes = live.codes?.length ? live.codes : extractCodesFromNode({ discount: d });
    const nodeSummary = {
      id: live.id,
      title: String(live.title || d.title || codes[0] || 'Code discount'),
      status,
      typename,
      starts_at: live.startsAt ?? null,
      ends_at: live.endsAt ?? null,
      usage_limit: live.usageLimit ?? null,
      applies_once_per_customer: typeof live.appliesOncePerCustomer === 'boolean' ? live.appliesOncePerCustomer : null,
      async_usage_count: Number.isFinite(Number(live.asyncUsageCount)) ? Number(live.asyncUsageCount) : null,
      combines_with: live.combinesWith || null,
      value_summary: extractDiscountValueSummary(live.rawDiscount || d),
      codes: codes.length ? codes : [cleanCode(live.title)].filter(Boolean),
    };
    nodesNormalized.push(nodeSummary);
    for (const c of nodeSummary.codes) {
      if (!catalogByCode.has(c) || status === 'ACTIVE') catalogByCode.set(c, nodeSummary);
    }
  }

  // Group order items by external_order_id or order_id
  const itemsByOrder = new Map();
  for (const item of orderItems || []) {
    const key = String(item?.order_id || item?.external_order_id || '');
    if (!key) continue;
    if (!itemsByOrder.has(key)) itemsByOrder.set(key, []);
    itemsByOrder.get(key).push(item);
  }

  // Pixel checkout discount rejections & coupon-probing activity (7d)
  const pixelRejectionsByCode = new Map();
  let unknownCodeProbing7d = 0;
  for (const ev of pixelEvents || []) {
    const ts = new Date(ev?.created_at || ev?.occurred_at || 0).getTime();
    if (!Number.isFinite(ts) || ts < since7d || ts > nowMs + 60_000) continue;
    const p = ev?.payload && typeof ev.payload === 'object' ? ev.payload : {};
    const codesInPayload = [
      ...(p.discount_code ? [p.discount_code] : []),
      ...(Array.isArray(p.discountCodes) ? p.discountCodes : []),
    ];
    const isDiscountError =
      String(p.alert_type || '').toUpperCase() === 'DISCOUNT_ERROR' ||
      String(ev?.event_type || '').toUpperCase() === 'CHECKOUT_ALERT' ||
      codesInPayload.length > 0 ||
      p.discount_code_known === false;
    if (!isDiscountError) continue;
    if (p.discount_code_known === false) unknownCodeProbing7d += 1;
    for (const raw of codesInPayload) {
      const code = cleanCode(raw);
      if (code) pixelRejectionsByCode.set(code, (pixelRejectionsByCode.get(code) || 0) + 1);
    }
  }

  const orderStatsByCode = new Map();
  const ensureCodeBucket = (code) => {
    if (!orderStatsByCode.has(code)) {
      orderStatsByCode.set(code, {
        code,
        orders_24h: 0,
        orders_7d: 0,
        prior_8w_orders: 0,
        orders_30d: 0,
        discount_bleed_30d: 0,
        net_revenue_30d: 0,
        cogs_30d: 0,
        shipping_30d: 0,
        true_margin_after_discount_30d: 0,
        negative_margin_orders_30d: 0,
        channels: new Set(),
        utms: new Set(),
        last_used_at: null,
        cogs_bases: new Set(),
      });
    }
    return orderStatsByCode.get(code);
  };

  let storeCurrency = currency || null;
  let totalDiscountGiven30d = 0;
  let totalOrders30d = 0;
  let discountedOrders30d = 0;

  for (const o of orders || []) {
    if (o?.test_flag === true || o?.cancel_reason) continue;
    const recStatus = String(o?.recovery_status || '').toLowerCase();
    if (['cancelled', 'canceled', 'voided', 'deleted'].includes(recStatus)) continue;
    const ordAt = o?.ordered_at ? new Date(o.ordered_at).getTime() : NaN;
    if (!Number.isFinite(ordAt) || ordAt > nowMs + 60_000) continue;
    if (!storeCurrency && o?.currency) storeCurrency = String(o.currency);

    const discAmt = Math.max(0, num(o?.discount_amount, 0));
    const netTotal = Math.max(0, num(o?.total, 0));
    if (ordAt >= since30d) {
      totalOrders30d += 1;
      if (discAmt > 0) {
        discountedOrders30d += 1;
        totalDiscountGiven30d += discAmt;
      }
    }

    const code = cleanCode(o?.coupon_code);
    if (!code || discAmt <= 0 || ordAt < since63d) continue;

    const bucket = ensureCodeBucket(code);
    if (ordAt >= since24h) bucket.orders_24h += 1;
    if (ordAt >= since7d) bucket.orders_7d += 1;
    else bucket.prior_8w_orders += 1;

    if (ordAt >= since30d) {
      bucket.orders_30d += 1;
      bucket.discount_bleed_30d += discAmt;
      bucket.net_revenue_30d += netTotal;
      const shipCost = Math.max(0, num(o?.shipping_amount, 0));
      bucket.shipping_30d += shipCost;

      const items = itemsByOrder.get(String(o?.id || '')) || itemsByOrder.get(String(o?.external_order_id || '')) || [];
      const cogsRes = estimateOrderCogs(o, items, cogsConfig);
      bucket.cogs_30d += cogsRes.amount;
      bucket.cogs_bases.add(cogsRes.basis);

      const orderMargin = netTotal - cogsRes.amount - shipCost;
      bucket.true_margin_after_discount_30d += orderMargin;
      if (orderMargin < 0) bucket.negative_margin_orders_30d += 1;

      bucket.channels.add(channelOfOrder(o));
      if (o?.attribution_channel) bucket.utms.add(String(o.attribution_channel).trim().toLowerCase());
      if (!bucket.last_used_at || ordAt > new Date(bucket.last_used_at).getTime()) {
        bucket.last_used_at = new Date(ordAt).toISOString();
      }
    }
  }

  // Merge catalog nodes & order-observed codes into unified audit list
  const allCodes = new Set([...catalogByCode.keys(), ...orderStatsByCode.keys()]);
  const auditedCodes = [];

  for (const code of allCodes) {
    const node = catalogByCode.get(code) || null;
    const stats = orderStatsByCode.get(code) || null;
    const status = node ? node.status : 'OBSERVED_IN_ORDERS';
    const isActiveOrObserved = status === 'ACTIVE' || status === 'OBSERVED_IN_ORDERS';
    if (!isActiveOrObserved && (!stats || stats.orders_30d === 0)) continue;

    const endsAtNull = node ? node.ends_at === null : false;
    const startsAgeDays = node?.starts_at ? (nowMs - new Date(node.starts_at).getTime()) / DAY_MS : null;
    const matchesSeasonalZombieName = PROMO_ZOMBIE_RE.test(code) || PROMO_ZOMBIE_RE.test(node?.title || '');
    const isZombieNoExpiry = Boolean(
      node &&
      status === 'ACTIVE' &&
      endsAtNull &&
      (matchesSeasonalZombieName || (startsAgeDays !== null && startsAgeDays >= 14) || (stats && stats.orders_30d > 0)),
    );

    const combinesWith = node?.combines_with || null;
    const dangerousStacking = Boolean(
      node &&
      status === 'ACTIVE' &&
      hasStackingEnabled(combinesWith) &&
      (
        (node.value_summary?.percentage && node.value_summary.percentage >= 10 && combinesWith.shippingDiscounts) ||
        combinesWith.orderDiscounts === true ||
        combinesWith.productDiscounts === true ||
        (stats && stats.negative_margin_orders_30d > 0)
      ),
    );

    const priorWeeklyAvg = stats ? stats.prior_8w_orders / 8 : 0;
    const orders7d = stats ? stats.orders_7d : 0;
    const orders24h = stats ? stats.orders_24h : 0;
    const extensionSpike = Boolean(
      orders7d >= 5 && orders7d >= 2.5 * Math.max(priorWeeklyAvg, 1) ||
      (orders24h >= 5 && priorWeeklyAvg < 2),
    );

    const channels = stats ? [...stats.channels].filter((c) => c !== 'direct_or_unattributed') : [];
    const crossChannelLeak = Boolean(channels.length >= 2 && stats && stats.orders_30d >= 3);
    const unconstrainedStatic = Boolean(
      node &&
      status === 'ACTIVE' &&
      endsAtNull &&
      node.usage_limit === null &&
      node.applies_once_per_customer === false,
    );

    const rejections7d = pixelRejectionsByCode.get(code) || 0;
    const negOrders = stats ? stats.negative_margin_orders_30d : 0;
    const bleed30d = round2(stats ? stats.discount_bleed_30d : 0);
    const netRev30d = round2(stats ? stats.net_revenue_30d : 0);
    const cogs30d = round2(stats ? stats.cogs_30d : 0);
    const shipping30d = round2(stats ? stats.shipping_30d : 0);
    const grossWithoutDiscount = round2(netRev30d + bleed30d);
    const baselineMargin30d = round2(grossWithoutDiscount - cogs30d - shipping30d);
    const postDiscountMargin30d = round2(netRev30d - cogs30d - shipping30d);
    const netMarginPct = netRev30d > 0 ? round2((postDiscountMargin30d / netRev30d) * 100) : null;

    const signals = [];
    if (extensionSpike) signals.push('extension_velocity_spike');
    if (crossChannelLeak) signals.push('static_cross_channel_leak');
    if (isZombieNoExpiry) signals.push('zombie_no_expiry');
    if (dangerousStacking) signals.push('dangerous_stacking');
    if (negOrders > 0) signals.push('negative_margin_orders');
    if (unconstrainedStatic && !isZombieNoExpiry) signals.push('unconstrained_static_code');
    if (rejections7d >= 3) signals.push('checkout_probing_spike');

    if (signals.length === 0 && bleed30d <= 0) continue;

    let riskScore = 0;
    if (extensionSpike) riskScore += 32;
    if (crossChannelLeak) riskScore += 24;
    if (dangerousStacking) riskScore += 26;
    if (isZombieNoExpiry) riskScore += 20;
    if (negOrders > 0) riskScore += 22;
    if (unconstrainedStatic) riskScore += 10;
    if (rejections7d >= 3) riskScore += 10;
    if (bleed30d >= 500) riskScore += 10;
    riskScore = Math.min(100, riskScore);

    const severity =
      riskScore >= 60 || negOrders > 0 || (extensionSpike && dangerousStacking)
        ? 'critical'
        : riskScore >= 35
          ? 'high'
          : signals.length > 0
            ? 'medium'
            : 'low';

    const storeId = store?.id || null;
    const defaultHardenEndsAt = new Date(nowMs + 24 * HOUR_MS).toISOString();
    const recommendedActions = [];
    if (node?.id && status === 'ACTIVE') {
      if (isZombieNoExpiry || extensionSpike) {
        recommendedActions.push({
          action_type: 'discount_code_deactivate',
          label: `Pause ${code} now`,
          rationale: 'Deactivates leaked or zombie promo code immediately in Shopify (reversible in 1 click).',
          preview_payload: {
            action_type: 'discount_code_deactivate',
            store_id: storeId,
            discount_id: node.id,
          },
        });
      }
      if (dangerousStacking || unconstrainedStatic || endsAtNull) {
        recommendedActions.push({
          action_type: 'discount_code_harden',
          label: dangerousStacking ? `Cap stacking & expiry on ${code}` : `Lock expiry & usage limit on ${code}`,
          rationale: 'Disables discount stacking (combinesWith=false), caps usage per customer, and sets an expiry guardrail in Shopify.',
          preview_payload: {
            action_type: 'discount_code_harden',
            store_id: storeId,
            discount_id: node.id,
            combines_with: { orderDiscounts: false, productDiscounts: false, shippingDiscounts: false },
            ends_at: node.ends_at || defaultHardenEndsAt,
            applies_once_per_customer: true,
            ...(node.usage_limit === null ? { usage_limit: Math.max(25, (stats?.orders_30d || 0) + 15) } : {}),
          },
        });
      }
    }

    const cogsBases = stats ? [...stats.cogs_bases] : [];
    const cogsBasis = cogsBases.includes('verified_sku_cogs') && cogsBases.length === 1
      ? 'verified_sku_cogs'
      : cogsBases.find((b) => b !== 'benchmark_45pct_estimate') || 'benchmark_45pct_estimate';

    auditedCodes.push({
      id: node?.id || null,
      code,
      title: node?.title || code,
      status,
      typename: node?.typename || 'DiscountCodeBasic',
      starts_at: node?.starts_at || null,
      ends_at: node?.ends_at || null,
      usage_limit: node?.usage_limit ?? null,
      applies_once_per_customer: node?.applies_once_per_customer ?? null,
      async_usage_count: node?.async_usage_count ?? null,
      combines_with: combinesWith,
      value_summary: node?.value_summary || { kind: 'code_discount', label: 'Code discount' },
      orders_24h: orders24h,
      orders_7d: orders7d,
      prior_weekly_avg: round2(priorWeeklyAvg),
      orders_30d: stats?.orders_30d || 0,
      channels,
      distinct_channels: channels.length,
      discount_bleed_30d: bleed30d,
      net_revenue_30d: netRev30d,
      cogs_30d: cogs30d,
      shipping_30d: shipping30d,
      baseline_margin_30d: baselineMargin30d,
      true_margin_after_discount_30d: postDiscountMargin30d,
      net_margin_pct: netMarginPct,
      negative_margin_orders_30d: negOrders,
      cogs_basis: cogsBasis,
      pixel_rejections_7d: rejections7d,
      extension_risk_score: riskScore,
      severity,
      leak_signals: signals,
      last_used_at: stats?.last_used_at || null,
      recommended_actions: recommendedActions,
    });
  }

  auditedCodes.sort((a, b) =>
    b.extension_risk_score - a.extension_risk_score ||
    b.discount_bleed_30d - a.discount_bleed_30d ||
    (a.code < b.code ? -1 : 1),
  );

  const leakingCodes = auditedCodes.filter((c) => c.leak_signals.length > 0);
  const zombieCodes = auditedCodes.filter((c) => c.leak_signals.includes('zombie_no_expiry'));
  const stackingCodes = auditedCodes.filter((c) => c.leak_signals.includes('dangerous_stacking'));
  const extensionSpikes = auditedCodes.filter((c) => c.leak_signals.includes('extension_velocity_spike'));
  const negativeMarginOrdersTotal = auditedCodes.reduce((sum, c) => sum + c.negative_margin_orders_30d, 0);
  const flaggedBleed30d = round2(leakingCodes.reduce((sum, c) => sum + c.discount_bleed_30d, 0));
  const totalCogs30d = round2(auditedCodes.reduce((sum, c) => sum + c.cogs_30d, 0));
  const postDiscountMarginAll = round2(auditedCodes.reduce((sum, c) => sum + c.true_margin_after_discount_30d, 0));
  const postDiscountMarginLeaking = round2(leakingCodes.reduce((sum, c) => sum + c.true_margin_after_discount_30d, 0));
  const cogsBasesAll = new Set(auditedCodes.map((c) => c.cogs_basis).filter(Boolean));
  const cogsMode =
    cogsBasesAll.size === 1 && cogsBasesAll.has('verified_sku_cogs')
      ? 'verified_sku_cogs'
      : cogsBasesAll.has('mixed_sku_and_pct_cogs')
        ? 'mixed_sku_and_pct_cogs'
        : cogsBasesAll.has('merchant_default_cogs_pct')
          ? 'merchant_default_cogs_pct'
          : cogsBasesAll.has('partial_sku_cogs')
            ? 'partial_sku_cogs'
            : 'benchmark_45pct_estimate';

  const signalsSummary = [];
  for (const codeEntry of leakingCodes.slice(0, 6)) {
    const primarySignal = codeEntry.leak_signals[0];
    signalsSummary.push({
      id: primarySignal,
      severity: codeEntry.severity,
      code: codeEntry.code,
      discount_id: codeEntry.id,
      title: primarySignal === 'extension_velocity_spike'
        ? `${codeEntry.code} usage surged (${codeEntry.orders_7d} uses in 7d)`
        : primarySignal === 'dangerous_stacking'
          ? `${codeEntry.code} allows discount stacking (${codeEntry.negative_margin_orders_30d} negative-margin orders)`
          : `${codeEntry.code} flagged for ${primarySignal.replaceAll('_', ' ')}`,
      summary: `Bleed: ${storeCurrency || 'USD'} ${codeEntry.discount_bleed_30d.toFixed(2)} across ${codeEntry.orders_30d} orders (${codeEntry.distinct_channels} channels). Net post-COGS margin: ${storeCurrency || 'USD'} ${codeEntry.true_margin_after_discount_30d.toFixed(2)}.`,
      discount_given: codeEntry.discount_bleed_30d,
      net_profit: codeEntry.true_margin_after_discount_30d,
      distinct_channels: codeEntry.distinct_channels,
    });
  }

  return {
    checked_at: new Date(nowMs).toISOString(),
    currency: storeCurrency || 'USD',
    cogs_mode: cogsMode,
    summary: {
      total_active_codes: nodesNormalized.filter((n) => n.status === 'ACTIVE').length,
      total_audited_codes: auditedCodes.length,
      leaking_codes_count: leakingCodes.length,
      zombie_no_expiry_count: zombieCodes.length,
      dangerous_stacking_count: stackingCodes.length,
      extension_spike_count: extensionSpikes.length,
      negative_margin_orders_count: negativeMarginOrdersTotal,
      unknown_extension_probes_7d: unknownCodeProbing7d,
      total_orders_30d: totalOrders30d,
      discounted_orders_30d: discountedOrders30d,
      gross_discount_given_30d: round2(totalDiscountGiven30d),
      leaking_discount_bleed_30d: flaggedBleed30d,
      true_margin_after_leaks_30d: leakingCodes.length ? postDiscountMarginLeaking : postDiscountMarginAll,
      net_profit_total: postDiscountMarginAll,
      cogs_30d: totalCogs30d,
      cogs_mode: cogsMode,
      estimated_monthly_savings: round2(flaggedBleed30d * 0.65),
    },
    signals: signalsSummary,
    leaking_codes: leakingCodes,
    codes: auditedCodes.slice(0, 30),
  };
}

/**
 * Emits a real-time Watchdog incident when extension injection or negative-margin
 * promo stacking creates active Day-1 margin bleed.
 */
function detectDiscountExtensionBleedIncident({ store, analysis, now = new Date() } = {}) {
  if (!analysis || !Array.isArray(analysis.codes)) return null;
  const criticalOrHigh = analysis.codes.filter((c) =>
    ['critical', 'high'].includes(c.severity) &&
    (c.orders_30d >= 3 || c.orders_24h >= 3 || c.negative_margin_orders_30d > 0 || (c.leak_signals.includes('zombie_no_expiry') && c.discount_bleed_30d >= 50)),
  );
  if (criticalOrHigh.length === 0) return null;

  const top = criticalOrHigh[0];
  const severity = criticalOrHigh.some((c) => c.severity === 'critical') ? 'critical' : 'high';
  const cur = analysis.currency || 'USD';
  const bleedTotal = round2(criticalOrHigh.reduce((s, c) => s + c.discount_bleed_30d, 0));
  const shopDomain = store?.shop_domain || '';
  const adminUrl = shopDomain ? `https://${shopDomain}/admin/discounts` : '/dashboard/watchdog';

  return {
    dedupe_key: `extension_coupon_bleed:${store?.id || 'store'}`,
    type: 'extension_coupon_bleed',
    category: 'margin_protection',
    severity,
    title: `Coupon bleed detected: ${top.code} (+${Math.max(0, criticalOrHigh.length - 1)} more) eroding ${cur} ${bleedTotal.toFixed(2)}`,
    summary:
      `Code ${top.code} triggered ${top.leak_signals.map((s) => s.replaceAll('_', ' ')).join(', ')} ` +
      `across ${top.orders_30d} order(s) (${top.negative_margin_orders_30d} negative-margin). Pause or cap stacking immediately.`,
    detected_at: (now instanceof Date ? now : new Date(now)).toISOString(),
    action_url: '/dashboard/watchdog',
    evidence: {
      top_code: top.code,
      leaking_codes_count: criticalOrHigh.length,
      leaking_discount_bleed_30d: bleedTotal,
      negative_margin_orders_30d: analysis.summary.negative_margin_orders_count,
      cogs_mode: analysis.summary.cogs_mode,
      signals: top.leak_signals,
    },
    recommended_actions: [
      { kind: 'watchdog_discount_shield', label: 'Open Discount Bleed Shield', url: '/dashboard/watchdog' },
      { kind: 'shopify_discounts', label: 'Inspect Discounts in Shopify Admin', url: adminUrl },
    ],
  };
}

module.exports = {
  PROMO_ZOMBIE_RE,
  extractCodesFromNode,
  hasStackingEnabled,
  estimateOrderCogs,
  analyzeDiscountMarginLeaks,
  detectDiscountExtensionBleedIncident,
};
