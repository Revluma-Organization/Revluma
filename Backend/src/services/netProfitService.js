'use strict';

/**
 * True Net Profit & Contribution Margin Lens (Move 5)
 *
 * Built strictly over Backend/src/services/financialIntegrity.js invariants:
 * - Cancelled, voided, failed, and test orders are excluded.
 * - Refunds (refunded_total) are subtracted monotonically from gross order total.
 * - Distinct currencies are NEVER added together (fails closed cleanly if mixed).
 * - Cost precedence per SKU / order line:
 *     1) Merchant manual SKU override (`margin_cogs_ledger.sku_costs`)
 *     2) Shopify native `InventoryItem.unitCost` (`shopify_unit_costs`)
 *     3) Merchant default COGS % (`margin_cogs_ledger.default_cogs_pct`)
 *     4) Unverified (explicitly marked null / excluded from verified COGS claim)
 */

const { randomUUID } = require('crypto');
const { parseAmount, normalizeCurrency } = require('./financialIntegrity');

function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const COGS_SETTINGS_GROUP = 'margin_cogs_ledger';
const SHOPIFY_UNIT_COSTS_GROUP = 'shopify_unit_costs';
const NET_PROFIT_COSTS_GROUP = 'net_profit_costs';

function getDefaultDb() {
  return require('../configs/database').prisma;
}

function normalizePeriodDays(raw) {
  const n = Number(raw);
  return [7, 14, 30, 60].includes(n) ? n : 30;
}

function isExcludedOrder(order) {
  if (!order) return true;
  if (order.test_flag === true) return true;
  if (order.cancel_reason) return true;
  const fin = String(order.financial_status || '').toUpperCase();
  return fin === 'VOIDED' || fin === 'CANCELLED' || fin === 'FAILED';
}

function sanitizeNetProfitCostsInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw Object.assign(new Error('Cost settings payload must be a JSON object.'), { status: 400, code: 'INVALID_NET_PROFIT_COSTS' });
  }
  const cleanNum = (val, field, max = 1_000_000) => {
    if (val === undefined || val === null || val === '') return null;
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0 || n > max) {
      throw Object.assign(new Error(`${field} must be between 0 and ${max}.`), { status: 400, code: 'INVALID_COST_VALUE' });
    }
    return roundMoney(n);
  };
  return {
    shipping_per_order: cleanNum(body.shipping_per_order, 'shipping_per_order', 10000),
    payment_fee_pct: cleanNum(body.payment_fee_pct, 'payment_fee_pct', 25),
    meta_ad_spend: cleanNum(body.meta_ad_spend, 'meta_ad_spend'),
    google_ad_spend: cleanNum(body.google_ad_spend, 'google_ad_spend'),
    other_ad_spend: cleanNum(body.other_ad_spend, 'other_ad_spend'),
    ad_spend_period_days: body.ad_spend_period_days ? normalizePeriodDays(body.ad_spend_period_days) : 30,
    updated_at: new Date().toISOString(),
  };
}

function defaultCostsConfig() {
  return {
    shipping_per_order: null,
    payment_fee_pct: null,
    meta_ad_spend: null,
    google_ad_spend: null,
    other_ad_spend: null,
    ad_spend_period_days: 30,
    updated_at: null,
  };
}

async function primaryStoreForOrg(db, organizationId) {
  if (!db?.stores?.findMany) return null;
  const stores = await db.stores.findMany({
    where: { organization_id: organizationId, status: { notIn: ['deleted', 'redacted'] } },
    select: { id: true, shop_domain: true, platform: true, status: true },
    orderBy: { created_at: 'desc' },
    take: 5,
  }).catch(() => []);
  return stores.find((s) => String(s.platform || '').toLowerCase() === 'shopify') || stores[0] || null;
}

function computeNetProfitFromData({
  store,
  orders = [],
  orderItems = [],
  variants = [],
  manualCogs = {},
  shopifyUnitCosts = {},
  costsConfig = {},
  profileCurrency = null,
  periodDays = 30,
} = {}) {
  const validOrders = (orders || []).filter((o) => !isExcludedOrder(o));
  const currencies = new Set();
  for (const o of validOrders) {
    const c = normalizeCurrency(o.currency);
    if (c) currencies.add(c);
  }
  const currency = currencies.size === 1
    ? [...currencies][0]
    : currencies.size === 0
      ? normalizeCurrency(profileCurrency)
      : null;

  if (currencies.size > 1) {
    return {
      has_store: Boolean(store),
      store: store ? { id: store.id, shop_domain: store.shop_domain } : null,
      period_days: periodDays,
      currency: null,
      mixed_currency: true,
      currencies: [...currencies].sort(),
      truth_status: 'withheld_mixed_currency',
      summary: null,
      sku_leaderboard: [],
      losing_money_skus: [],
      costs_config: { ...defaultCostsConfig(), ...costsConfig },
      cogs_metadata: {
        default_cogs_pct: manualCogs?.default_cogs_pct ?? null,
        shopify_unit_cost_items: Number(shopifyUnitCosts?.item_count || 0),
        shopify_unit_cost_skus: Number(shopifyUnitCosts?.sku_count || 0),
        shopify_unit_costs_synced_at: shopifyUnitCosts?.synced_at || null,
      },
    };
  }

  const orderById = new Map();
  let grossCollected = 0;
  let refundsTotal = 0;
  let netRevenue = 0;
  let discountsGiven = 0;
  let explicitOrderShipping = 0;
  let explicitShippingCount = 0;

  for (const o of validOrders) {
    const total = parseAmount(o.total) ?? 0;
    const refunded = Math.min(total, Math.max(0, parseAmount(o.refunded_total) ?? 0));
    const netOrder = roundMoney(Math.max(0, total - refunded));
    const discount = Math.max(0, parseAmount(o.discount_amount) ?? 0);
    const ship = parseAmount(o.shipping_amount);
    if (ship !== null && ship >= 0) {
      explicitOrderShipping = roundMoney(explicitOrderShipping + ship);
      explicitShippingCount += 1;
    }
    grossCollected = roundMoney(grossCollected + total);
    refundsTotal = roundMoney(refundsTotal + refunded);
    netRevenue = roundMoney(netRevenue + netOrder);
    discountsGiven = roundMoney(discountsGiven + discount);
    orderById.set(o.id, { total, refunded, netOrder, ratio: total > 0 ? netOrder / total : 1 });
  }

  const variantToInvId = new Map();
  for (const v of variants || []) {
    if (v?.external_id && v?.inventory_item_external_id) {
      variantToInvId.set(String(v.external_id), String(v.inventory_item_external_id));
    }
  }

  const manualSkuCosts = manualCogs?.sku_costs && typeof manualCogs.sku_costs === 'object' ? manualCogs.sku_costs : {};
  const shopifyBySku = shopifyUnitCosts?.by_sku && typeof shopifyUnitCosts.by_sku === 'object' ? shopifyUnitCosts.by_sku : {};
  const shopifyByInv = shopifyUnitCosts?.by_inventory_item_id && typeof shopifyUnitCosts.by_inventory_item_id === 'object'
    ? shopifyUnitCosts.by_inventory_item_id
    : {};
  const defaultCogsPct = Number.isFinite(Number(manualCogs?.default_cogs_pct))
    ? Number(manualCogs.default_cogs_pct)
    : null;

  let totalCogs = 0;
  let lineUnitsTotal = 0;
  let verifiedCogsUnits = 0;
  let shopifyUnitCostUnits = 0;
  let defaultPctUnits = 0;
  let uncoveredUnits = 0;
  const skuMap = new Map();

  for (const line of orderItems || []) {
    const ord = orderById.get(line.order_id);
    if (!ord) continue;
    const qty = Math.max(0, Number(line.quantity || 0));
    if (!qty) continue;
    const rawLineTotal = parseAmount(line.line_total) ?? 0;
    const lineNetRevenue = roundMoney(rawLineTotal * ord.ratio);
    const lineDiscount = Math.max(0, parseAmount(line.discount_amount) ?? 0);
    const skuKey = line.sku ? String(line.sku).trim() : '';
    const extVarId = line.external_variant_id ? String(line.external_variant_id) : '';
    const invItemId = extVarId ? variantToInvId.get(extVarId) : null;

    let unitCost = null;
    let costSource = 'unverified';
    if (skuKey && manualSkuCosts[skuKey] !== undefined) {
      unitCost = Number(manualSkuCosts[skuKey]);
      costSource = 'merchant_sku_override';
    } else if (extVarId && manualSkuCosts[extVarId] !== undefined) {
      unitCost = Number(manualSkuCosts[extVarId]);
      costSource = 'merchant_sku_override';
    } else if (invItemId && shopifyByInv[invItemId] && Number.isFinite(Number(shopifyByInv[invItemId].amount))) {
      unitCost = Number(shopifyByInv[invItemId].amount);
      costSource = 'shopify_unit_cost';
    } else if (skuKey && shopifyBySku[skuKey] !== undefined) {
      unitCost = Number(shopifyBySku[skuKey]);
      costSource = 'shopify_unit_cost';
    }

    let lineCogs = null;
    if (unitCost !== null && Number.isFinite(unitCost)) {
      lineCogs = roundMoney(unitCost * qty);
      verifiedCogsUnits += qty;
      if (costSource === 'shopify_unit_cost') shopifyUnitCostUnits += qty;
    } else if (defaultCogsPct !== null) {
      lineCogs = roundMoney(lineNetRevenue * (defaultCogsPct / 100));
      unitCost = qty > 0 ? roundMoney(lineCogs / qty) : null;
      costSource = 'merchant_default_pct';
      defaultPctUnits += qty;
    } else {
      uncoveredUnits += qty;
    }

    lineUnitsTotal += qty;
    if (lineCogs !== null) totalCogs = roundMoney(totalCogs + lineCogs);

    const groupKey = skuKey || (extVarId ? `variant:${extVarId}` : `product:${line.product_name || 'Unknown'}`);
    const prev = skuMap.get(groupKey) || {
      key: groupKey,
      sku: skuKey || null,
      title: line.product_name || skuKey || 'Unknown SKU',
      variant_title: line.variant_title || null,
      units_sold: 0,
      net_revenue: 0,
      discounts_given: 0,
      cogs_total: null,
      unit_cost: unitCost,
      unit_cost_source: costSource,
      contribution_margin: null,
      margin_pct: null,
      losing_money: false,
    };
    prev.units_sold += qty;
    prev.net_revenue = roundMoney(prev.net_revenue + lineNetRevenue);
    prev.discounts_given = roundMoney(prev.discounts_given + lineDiscount);
    if (lineCogs !== null) {
      prev.cogs_total = roundMoney((prev.cogs_total ?? 0) + lineCogs);
    }
    if (prev.unit_cost === null && unitCost !== null) {
      prev.unit_cost = unitCost;
      prev.unit_cost_source = costSource;
    }
    skuMap.set(groupKey, prev);
  }

  const skuLeaderboard = [...skuMap.values()]
    .map((entry) => {
      if (entry.cogs_total !== null) {
        const margin = roundMoney(entry.net_revenue - entry.cogs_total);
        const pct = entry.net_revenue > 0 ? Math.round((margin / entry.net_revenue) * 1000) / 10 : null;
        return {
          ...entry,
          contribution_margin: margin,
          margin_pct: pct,
          losing_money: margin < 0,
        };
      }
      return entry;
    })
    .sort((a, b) => (b.net_revenue - a.net_revenue));

  const losingMoneySkus = skuLeaderboard
    .filter((s) => s.losing_money || (s.margin_pct !== null && s.margin_pct < 10))
    .sort((a, b) => (a.contribution_margin ?? 0) - (b.contribution_margin ?? 0))
    .slice(0, 10);

  const ordersCount = validOrders.length;
  const configuredShippingPerOrder = Number.isFinite(Number(costsConfig?.shipping_per_order))
    ? Number(costsConfig.shipping_per_order)
    : null;
  const shippingCostTotal = configuredShippingPerOrder !== null
    ? roundMoney(configuredShippingPerOrder * ordersCount)
    : 0;
  const paymentFeePct = Number.isFinite(Number(costsConfig?.payment_fee_pct))
    ? Number(costsConfig.payment_fee_pct)
    : null;
  const paymentFeesTotal = paymentFeePct !== null
    ? roundMoney(netRevenue * (paymentFeePct / 100))
    : 0;

  const hasAnyAdSpend = [costsConfig?.meta_ad_spend, costsConfig?.google_ad_spend, costsConfig?.other_ad_spend]
    .some((v) => v !== null && v !== undefined && Number.isFinite(Number(v)));
  const spendBasePeriod = Math.max(1, Number(costsConfig?.ad_spend_period_days || 30));
  const spendScale = periodDays / spendBasePeriod;
  const rawAdSpend = hasAnyAdSpend
    ? (Number(costsConfig?.meta_ad_spend || 0) + Number(costsConfig?.google_ad_spend || 0) + Number(costsConfig?.other_ad_spend || 0))
    : null;
  const scaledAdSpend = rawAdSpend !== null ? roundMoney(rawAdSpend * spendScale) : null;

  const cogsCoveragePct = lineUnitsTotal > 0
    ? Math.round(((verifiedCogsUnits + defaultPctUnits) / lineUnitsTotal) * 1000) / 10
    : 0;
  const verifiedUnitCoveragePct = lineUnitsTotal > 0
    ? Math.round((verifiedCogsUnits / lineUnitsTotal) * 1000) / 10
    : 0;
  const hasAnyCogs = verifiedCogsUnits > 0 || defaultPctUnits > 0;

  const contributionMarginBeforeAds = hasAnyCogs
    ? roundMoney(netRevenue - totalCogs - shippingCostTotal - paymentFeesTotal)
    : null;
  const trueNetProfit = contributionMarginBeforeAds !== null
    ? roundMoney(contributionMarginBeforeAds - (scaledAdSpend || 0))
    : null;
  const netMarginPct = trueNetProfit !== null && netRevenue > 0
    ? Math.round((trueNetProfit / netRevenue) * 1000) / 10
    : null;

  return {
    has_store: Boolean(store),
    store: store ? { id: store.id, shop_domain: store.shop_domain } : null,
    period_days: periodDays,
    currency,
    mixed_currency: false,
    truth_status: verifiedUnitCoveragePct >= 80
      ? 'verified_shopify_unit_costs'
      : hasAnyCogs
        ? 'partial_cogs_configured'
        : 'awaiting_cogs',
    summary: {
      orders_count: ordersCount,
      gross_collected: grossCollected,
      refunds_total: refundsTotal,
      discounts_given: discountsGiven,
      net_revenue: netRevenue,
      cogs_total: hasAnyCogs ? totalCogs : null,
      cogs_coverage_pct: cogsCoveragePct,
      verified_unit_cogs_pct: verifiedUnitCoveragePct,
      shopify_unit_cost_units: shopifyUnitCostUnits,
      uncovered_units: uncoveredUnits,
      shipping_cost_total: configuredShippingPerOrder !== null ? shippingCostTotal : null,
      explicit_order_shipping_collected: explicitShippingCount > 0 ? explicitOrderShipping : null,
      payment_fees_total: paymentFeePct !== null ? paymentFeesTotal : null,
      contribution_margin_before_ads: contributionMarginBeforeAds,
      ad_spend_configured: hasAnyAdSpend,
      ad_spend_total: scaledAdSpend,
      true_net_profit: trueNetProfit,
      net_margin_pct: netMarginPct,
    },
    sku_leaderboard: skuLeaderboard.slice(0, 20),
    losing_money_skus: losingMoneySkus,
    costs_config: { ...defaultCostsConfig(), ...costsConfig },
    cogs_metadata: {
      default_cogs_pct: defaultCogsPct,
      manual_sku_count: Object.keys(manualSkuCosts).length,
      shopify_unit_cost_items: Number(shopifyUnitCosts?.item_count || Object.keys(shopifyByInv).length || 0),
      shopify_unit_cost_skus: Number(shopifyUnitCosts?.sku_count || Object.keys(shopifyBySku).length || 0),
      shopify_unit_costs_synced_at: shopifyUnitCosts?.synced_at || null,
    },
  };
}

async function getOrganizationNetProfit(organizationId, options = {}, deps = {}) {
  const db = deps.db || getDefaultDb();
  const now = deps.now instanceof Date ? deps.now : new Date();
  const periodDays = normalizePeriodDays(options.periodDays);
  const store = deps.store || await primaryStoreForOrg(db, organizationId);

  if (!store) {
    return computeNetProfitFromData({ store: null, periodDays });
  }

  const since = new Date(now.getTime() - periodDays * DAY_MS);
  const [orders, orderItems, variants, settingsRows, profileRow] = await Promise.all([
    db.orders?.findMany
      ? db.orders.findMany({
          where: { store_id: store.id, ordered_at: { gte: since, lte: now } },
          select: {
            id: true,
            total: true,
            refunded_total: true,
            discount_amount: true,
            shipping_amount: true,
            currency: true,
            cancel_reason: true,
            test_flag: true,
            financial_status: true,
            ordered_at: true,
          },
          orderBy: { ordered_at: 'desc' },
          take: 5000,
        }).catch(() => [])
      : [],
    db.order_items?.findMany
      ? db.order_items.findMany({
          where: { store_id: store.id, ordered_at: { gte: since, lte: now } },
          select: {
            order_id: true,
            external_variant_id: true,
            sku: true,
            product_name: true,
            variant_title: true,
            quantity: true,
            line_total: true,
            discount_amount: true,
          },
          take: 15000,
        }).catch(() => [])
      : [],
    db.product_variants?.findMany
      ? db.product_variants.findMany({
          where: { store_id: store.id },
          select: { external_id: true, inventory_item_external_id: true, sku: true },
          take: 10000,
        }).catch(() => [])
      : [],
    db.store_settings?.findMany
      ? db.store_settings.findMany({
          where: {
            store_id: store.id,
            settings_group: { in: [COGS_SETTINGS_GROUP, SHOPIFY_UNIT_COSTS_GROUP, NET_PROFIT_COSTS_GROUP] },
          },
          select: { settings_group: true, settings: true },
        }).catch(() => [])
      : [],
    db.store_profiles?.findFirst
      ? db.store_profiles.findFirst({
          where: { store_id: store.id },
          select: { currency_code: true },
        }).catch(() => null)
      : null,
  ]);

  const map = new Map((settingsRows || []).map((r) => [r.settings_group, r.settings]));
  return computeNetProfitFromData({
    store,
    orders,
    orderItems,
    variants,
    manualCogs: map.get(COGS_SETTINGS_GROUP) || {},
    shopifyUnitCosts: map.get(SHOPIFY_UNIT_COSTS_GROUP) || {},
    costsConfig: map.get(NET_PROFIT_COSTS_GROUP) || {},
    profileCurrency: profileRow?.currency_code || null,
    periodDays,
  });
}

async function updateOrganizationNetProfitCosts(organizationId, body, deps = {}) {
  const db = deps.db || getDefaultDb();
  const store = deps.store || await primaryStoreForOrg(db, organizationId);
  if (!store) {
    throw Object.assign(new Error('No connected store found.'), { status: 404, code: 'STORE_NOT_FOUND' });
  }
  const clean = sanitizeNetProfitCostsInput(body);
  if (db?.store_settings?.findFirst) {
    const existing = await db.store_settings.findFirst({
      where: { store_id: store.id, settings_group: NET_PROFIT_COSTS_GROUP },
      select: { id: true },
    }).catch(() => null);
    const now = new Date();
    if (existing?.id && db.store_settings.update) {
      await db.store_settings.update({
        where: { id: existing.id },
        data: { settings: clean, updated_at: now },
      });
    } else if (db.store_settings.create) {
      await db.store_settings.create({
        data: {
          id: randomUUID(),
          store_id: store.id,
          settings_group: NET_PROFIT_COSTS_GROUP,
          settings: clean,
          created_at: now,
          updated_at: now,
        },
      });
    }
  }
  return getOrganizationNetProfit(organizationId, { periodDays: body.period_days }, { ...deps, db, store });
}

function resolveMarginProfile(netProfitData) {
  if (!netProfitData || typeof netProfitData !== 'object') {
    return {
      status: 'awaiting_cogs',
      truth_status: 'awaiting_cogs',
      currency: null,
      gross_margin_pct: null,
      gross_margin_ratio: null,
      contribution_margin_pct: null,
      contribution_margin_ratio: null,
      cogs_coverage_pct: 0,
      sku_margin_by_sku: new Map(),
    };
  }
  const summary = netProfitData.summary || {};
  const netRevenue = Number(summary.net_revenue);
  const cogsTotal = summary.cogs_total === null || summary.cogs_total === undefined ? null : Number(summary.cogs_total);
  const cogsCoveragePct = Number(summary.cogs_coverage_pct || 0);
  const contributionMargin = summary.contribution_margin_before_ads === null || summary.contribution_margin_before_ads === undefined
    ? null
    : Number(summary.contribution_margin_before_ads);
  const truthStatus = netProfitData.truth_status || 'awaiting_cogs';
  const currency = netProfitData.currency || null;

  const skuMarginBySku = new Map();
  if (Array.isArray(netProfitData.sku_leaderboard)) {
    for (const row of netProfitData.sku_leaderboard) {
      if (row?.sku && row.margin_pct !== null && row.margin_pct !== undefined && Number.isFinite(Number(row.margin_pct))) {
        const clampedPct = Math.max(0, Math.min(100, Number(row.margin_pct)));
        skuMarginBySku.set(String(row.sku).trim().toUpperCase(), {
          gross_margin_pct: Math.round(Number(row.margin_pct) * 10) / 10,
          ratio: clampedPct / 100,
        });
      }
    }
  }

  if (cogsTotal === null || !Number.isFinite(cogsTotal) || !Number.isFinite(netRevenue) || netRevenue <= 0 || netProfitData.mixed_currency) {
    return {
      status: 'awaiting_cogs',
      truth_status: 'awaiting_cogs',
      currency,
      gross_margin_pct: null,
      gross_margin_ratio: null,
      contribution_margin_pct: null,
      contribution_margin_ratio: null,
      cogs_coverage_pct: cogsCoveragePct,
      sku_margin_by_sku: skuMarginBySku,
    };
  }

  const grossProfit = roundMoney(netRevenue - cogsTotal);
  const rawGrossRatio = grossProfit / netRevenue;
  const grossMarginRatio = Math.max(0, Math.min(1, rawGrossRatio));
  const grossMarginPct = Math.round(rawGrossRatio * 1000) / 10;

  let contributionMarginPct = null;
  let contributionMarginRatio = null;
  if (contributionMargin !== null && Number.isFinite(contributionMargin)) {
    const rawContribRatio = contributionMargin / netRevenue;
    contributionMarginPct = Math.round(rawContribRatio * 1000) / 10;
    contributionMarginRatio = Math.max(0, Math.min(1, rawContribRatio));
  }

  return {
    status: truthStatus === 'verified_shopify_unit_costs' ? 'verified' : 'partial_cogs',
    truth_status: truthStatus,
    currency,
    gross_margin_pct: grossMarginPct,
    gross_margin_ratio: grossMarginRatio,
    contribution_margin_pct: contributionMarginPct,
    contribution_margin_ratio: contributionMarginRatio,
    cogs_coverage_pct: cogsCoveragePct,
    sku_margin_by_sku: skuMarginBySku,
  };
}

function findFindingSkuOverride(finding, profile) {
  if (!finding || !profile?.sku_margin_by_sku?.size) return null;
  const refs = Array.isArray(finding.evidence?.references) ? finding.evidence.references : [];
  const observations = Array.isArray(finding.evidence?.observations) ? finding.evidence.observations : [];
  const candidates = [];
  for (const r of refs) {
    if (r?.source_record_id) candidates.push(String(r.source_record_id));
  }
  for (const obs of observations) {
    if (obs && typeof obs.value === 'string' && obs.label && /sku/i.test(obs.label)) {
      candidates.push(obs.value);
    }
  }
  for (const raw of candidates) {
    const match = profile.sku_margin_by_sku.get(String(raw).trim().toUpperCase());
    if (match) return match;
  }
  return null;
}

function applyMarginImpactToFinding(finding, netProfitData) {
  if (!finding || typeof finding !== 'object') return finding;
  const contract = finding.finding_contract;
  const money = contract?.kind === 'money' ? contract.money : null;
  if (!money || !Number.isFinite(Number(money.low)) || !money.currency) {
    return finding;
  }

  const profile = resolveMarginProfile(netProfitData);
  const grossLow = roundMoney(money.low);
  const grossLikely = roundMoney(money.likely ?? money.low);
  const grossHigh = roundMoney(money.high ?? money.likely ?? money.low);

  if (profile.currency && money.currency !== profile.currency) {
    return {
      ...finding,
      margin_impact: {
        status: 'currency_mismatch',
        source: 'none',
        truth_status: profile.truth_status,
        currency: money.currency,
        gross_sales_low: grossLow,
        gross_sales_likely: grossLikely,
        gross_sales_high: grossHigh,
        margin_low: null,
        margin_likely: null,
        margin_high: null,
        headline_amount: null,
        contribution_margin_low: null,
        gross_margin_pct: null,
        contribution_margin_pct: null,
        cogs_coverage_pct: profile.cogs_coverage_pct || 0,
        note: `Store margin ledger currency (${profile.currency}) differs from finding currency (${money.currency}).`,
      },
    };
  }

  const skuOverride = findFindingSkuOverride(finding, profile);
  const activeRatio = skuOverride ? skuOverride.ratio : profile.gross_margin_ratio;
  const activeMarginPct = skuOverride ? skuOverride.gross_margin_pct : profile.gross_margin_pct;
  const source = skuOverride
    ? 'sku_unit_cost'
    : profile.status === 'verified'
      ? 'shopify_unit_costs'
      : profile.status === 'partial_cogs'
        ? 'configured_cogs'
        : 'awaiting_cogs';

  if (activeRatio === null || !Number.isFinite(activeRatio)) {
    return {
      ...finding,
      margin_impact: {
        status: 'awaiting_cogs',
        source: 'awaiting_cogs',
        truth_status: 'awaiting_cogs',
        currency: money.currency,
        gross_sales_low: grossLow,
        gross_sales_likely: grossLikely,
        gross_sales_high: grossHigh,
        margin_low: null,
        margin_likely: null,
        margin_high: null,
        headline_amount: null,
        contribution_margin_low: null,
        gross_margin_pct: null,
        contribution_margin_pct: null,
        cogs_coverage_pct: profile.cogs_coverage_pct || 0,
        note: 'Add COGS or sync Shopify unitCost in Net Profit Lens to convert gross exposure into true margin impact.',
      },
    };
  }

  const marginLow = roundMoney(grossLow * activeRatio);
  const marginLikely = roundMoney(grossLikely * activeRatio);
  const marginHigh = roundMoney(grossHigh * activeRatio);
  const contribLow = profile.contribution_margin_ratio !== null
    ? roundMoney(grossLow * profile.contribution_margin_ratio)
    : null;

  return {
    ...finding,
    margin_impact: {
      status: profile.status,
      source,
      truth_status: profile.truth_status,
      currency: money.currency,
      gross_sales_low: grossLow,
      gross_sales_likely: grossLikely,
      gross_sales_high: grossHigh,
      margin_low: marginLow,
      margin_likely: marginLikely,
      margin_high: marginHigh,
      headline_amount: marginLow,
      contribution_margin_low: contribLow,
      gross_margin_pct: activeMarginPct,
      contribution_margin_pct: profile.contribution_margin_pct,
      cogs_coverage_pct: profile.cogs_coverage_pct,
      note: skuOverride
        ? `SKU-level COGS margin impact (${activeMarginPct}% gross margin) applied instead of gross sales.`
        : `Adjusted from gross sales using ${activeMarginPct}% store gross margin (${profile.cogs_coverage_pct}% COGS coverage).`,
    },
  };
}

function summarizeStoreMarginAtRisk(storeMoneyAtRisk, netProfitData) {
  const profile = resolveMarginProfile(netProfitData);
  const baseCurrencies = Array.isArray(storeMoneyAtRisk?.currencies) ? storeMoneyAtRisk.currencies : [];
  if (profile.gross_margin_ratio === null || !baseCurrencies.length) {
    return {
      status: baseCurrencies.length === 0 ? 'no_money_findings' : profile.status,
      truth_status: profile.truth_status,
      gross_margin_pct: profile.gross_margin_pct,
      contribution_margin_pct: profile.contribution_margin_pct,
      cogs_coverage_pct: profile.cogs_coverage_pct || 0,
      currencies: [],
      note: baseCurrencies.length === 0
        ? 'No monetized findings require COGS margin translation.'
        : 'Add COGS or sync Shopify unitCost to translate store-wide gross exposure into true margin impact.',
    };
  }

  const currencies = baseCurrencies
    .filter((entry) => entry?.currency && (!profile.currency || entry.currency === profile.currency))
    .map((entry) => ({
      currency: entry.currency,
      gross_low: roundMoney(entry.low),
      gross_likely: roundMoney(entry.likely ?? entry.low),
      gross_high: roundMoney(entry.high ?? entry.likely ?? entry.low),
      margin_low: roundMoney(Number(entry.low || 0) * profile.gross_margin_ratio),
      margin_likely: roundMoney(Number(entry.likely ?? entry.low ?? 0) * profile.gross_margin_ratio),
      margin_high: roundMoney(Number(entry.high ?? entry.likely ?? entry.low ?? 0) * profile.gross_margin_ratio),
      contribution_margin_low: profile.contribution_margin_ratio !== null
        ? roundMoney(Number(entry.low || 0) * profile.contribution_margin_ratio)
        : null,
    }));

  return {
    status: currencies.length ? profile.status : 'currency_mismatch',
    truth_status: profile.truth_status,
    gross_margin_pct: profile.gross_margin_pct,
    contribution_margin_pct: profile.contribution_margin_pct,
    cogs_coverage_pct: profile.cogs_coverage_pct,
    currencies,
    note: currencies.length
      ? `Store-wide conservative exposure adjusted by ${profile.gross_margin_pct}% gross margin (${profile.cogs_coverage_pct}% COGS coverage).`
      : 'Store COGS currency differs from active finding currency.',
  };
}

module.exports = {
  NET_PROFIT_COSTS_GROUP,
  SHOPIFY_UNIT_COSTS_GROUP,
  COGS_SETTINGS_GROUP,
  normalizePeriodDays,
  sanitizeNetProfitCostsInput,
  computeNetProfitFromData,
  getOrganizationNetProfit,
  updateOrganizationNetProfitCosts,
  resolveMarginProfile,
  applyMarginImpactToFinding,
  summarizeStoreMarginAtRisk,
};
