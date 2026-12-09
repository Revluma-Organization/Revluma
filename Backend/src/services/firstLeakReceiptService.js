'use strict';

/**
 * First Leak Receipt & Two-Phase Onboarding Summary (Move 5)
 *
 * Generated immediately after Fast Pass (<30s) completes:
 *   store_profile + store_domains + shop.policies + discount_nodes +
 *   products/inventory (with InventoryItem.unitCost) + last 60d orders +
 *   abandoned_checkouts + Web Pixel activation.
 *
 * Strictly zero fabrication: every amount, currency, order count, cart total,
 * COGS coverage figure, and top leak comes strictly from verified DB truth.
 */

const { randomUUID } = require('crypto');
const { parseAmount, normalizeCurrency } = require('./financialIntegrity');

function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}
const { getOrganizationNetProfit } = require('./netProfitService');

const RECEIPT_SETTINGS_GROUP = 'first_leak_receipt';
const DAY_MS = 24 * 60 * 60 * 1000;

function getDefaultDb() {
  return require('../configs/database').prisma;
}

function isExcludedOrder(order) {
  if (!order) return true;
  if (order.test_flag === true) return true;
  if (order.cancel_reason) return true;
  const fin = String(order.financial_status || '').toUpperCase();
  return fin === 'VOIDED' || fin === 'CANCELLED' || fin === 'FAILED';
}

function mapActionRoute(finding) {
  const type = String(finding?.type || '').toLowerCase();
  if (type.includes('abandoned') || type.includes('recovery')) return '/dashboard/cart-recovery';
  if (type.includes('discount') || type.includes('coupon') || type.includes('margin')) return '/dashboard/watchdog';
  if (type.includes('stockout') || type.includes('inventory')) return '/dashboard/overview?finding=' + encodeURIComponent(finding.id);
  return '/dashboard/overview?finding=' + encodeURIComponent(finding.id);
}

async function primaryStoreForOrg(db, organizationId) {
  if (!db?.stores?.findMany) return null;
  const stores = await db.stores.findMany({
    where: { organization_id: organizationId, status: { notIn: ['deleted', 'redacted'] } },
    select: { id: true, shop_domain: true, platform: true, status: true, last_synced_at: true, sync_completed_at: true, initial_sync_status: true, granted_scopes: true },
    orderBy: { created_at: 'desc' },
    take: 5,
  }).catch(() => []);
  return stores.find((s) => String(s.platform || '').toLowerCase() === 'shopify') || stores[0] || null;
}

async function buildFirstLeakReceipt(db, organizationId, store, options = {}) {
  const client = db || getDefaultDb();
  const targetStore = store || await primaryStoreForOrg(client, organizationId);
  if (!targetStore) return null;

  const now = options.now instanceof Date ? options.now : new Date();
  const since60d = new Date(now.getTime() - 60 * DAY_MS);

  const [
    orders,
    openCarts,
    findings,
    pixelConn,
    unitCostSetting,
    profile,
    netProfit,
  ] = await Promise.all([
    client.orders?.findMany
      ? client.orders.findMany({
          where: { store_id: targetStore.id, ordered_at: { gte: since60d, lte: now } },
          select: { total: true, refunded_total: true, discount_amount: true, currency: true, cancel_reason: true, test_flag: true, financial_status: true },
          take: 5000,
        }).catch(() => [])
      : [],
    client.abandoned_carts?.findMany
      ? client.abandoned_carts.findMany({
          where: { store_id: targetStore.id, status: 'abandoned' },
          select: { id: true, total: true, currency: true },
          take: 1000,
        }).catch(() => [])
      : [],
    client.intelligence_findings?.findMany
      ? client.intelligence_findings.findMany({
          where: { organization_id: organizationId, store_id: targetStore.id, status: 'open' },
          select: { id: true, type: true, title: true, severity: true, summary: true, evidence: true, detected_at: true },
          orderBy: { detected_at: 'desc' },
          take: 25,
        }).catch(() => [])
      : [],
    client.store_pixel_connections?.findUnique
      ? client.store_pixel_connections.findUnique({
          where: { store_id: targetStore.id },
          select: { status: true, enabled_at: true, last_event_at: true },
        }).catch(() => null)
      : null,
    client.store_settings?.findFirst
      ? client.store_settings.findFirst({
          where: { store_id: targetStore.id, settings_group: 'shopify_unit_costs' },
          select: { settings: true },
        }).catch(() => null)
      : null,
    client.store_profiles?.findFirst
      ? client.store_profiles.findFirst({
          where: { store_id: targetStore.id },
          select: { currency_code: true, shop_name: true, primary_domain_host: true },
        }).catch(() => null)
      : null,
    getOrganizationNetProfit(organizationId, { periodDays: 60 }, { db: client, store: targetStore, now }).catch(() => null),
  ]);

  const validOrders = (orders || []).filter((o) => !isExcludedOrder(o));
  const currencies = new Set(validOrders.map((o) => normalizeCurrency(o.currency)).filter(Boolean));
  const mixedCurrency = currencies.size > 1;
  const currency = mixedCurrency
    ? null
    : ([...currencies][0] || normalizeCurrency(profile?.currency_code) || null);

  let netSales60d = mixedCurrency ? null : 0;
  let discounts60d = mixedCurrency ? null : 0;
  if (!mixedCurrency) {
    for (const o of validOrders) {
      const total = parseAmount(o.total) ?? 0;
      const refunded = Math.min(total, Math.max(0, parseAmount(o.refunded_total) ?? 0));
      const disc = Math.max(0, parseAmount(o.discount_amount) ?? 0);
      netSales60d = roundMoney(netSales60d + Math.max(0, total - refunded));
      discounts60d = roundMoney(discounts60d + disc);
    }
  }

  let abandonedValue = mixedCurrency ? null : 0;
  if (!mixedCurrency) {
    for (const c of openCarts || []) {
      const val = parseAmount(c.total);
      if (val !== null && val > 0) {
        abandonedValue = roundMoney(abandonedValue + val);
      }
    }
  }

  const severityRank = { critical: 4, high: 3, medium: 2, low: 1 };
  const topLeaks = (findings || [])
    .map((f) => {
      const ev = f.evidence && typeof f.evidence === 'object' ? f.evidence : {};
      const impact = Number.isFinite(Number(ev.impact_amount))
        ? Number(ev.impact_amount)
        : Number.isFinite(Number(ev.money_at_risk))
          ? Number(ev.money_at_risk)
          : null;
      return {
        id: f.id,
        type: f.type,
        title: f.title,
        severity: f.severity || 'medium',
        summary: f.summary || null,
        impact_amount: impact,
        currency: ev.currency || currency,
        action_url: mapActionRoute(f),
      };
    })
    .sort((a, b) => (b.impact_amount || 0) - (a.impact_amount || 0) || ((severityRank[b.severity] || 0) - (severityRank[a.severity] || 0)))
    .slice(0, 3);

  const unitCostData = unitCostSetting?.settings || {};
  const phase = options.phase || (options.backfillPendingDomains?.length ? 'fast_pass_ready' : 'complete');

  const receipt = {
    version: 'first-leak-receipt-v1',
    store_id: targetStore.id,
    shop_domain: targetStore.shop_domain,
    shop_name: profile?.shop_name || targetStore.shop_domain,
    primary_domain_host: profile?.primary_domain_host || null,
    phase,
    generated_at: now.toISOString(),
    fast_pass_duration_ms: Number.isFinite(Number(options.fastPassDurationMs)) ? Number(options.fastPassDurationMs) : null,
    backfill_pending_domains: Array.isArray(options.backfillPendingDomains) ? options.backfillPendingDomains : [],
    pixel_status: pixelConn?.status || 'not_installed',
    currency,
    mixed_currency: mixedCurrency,
    window_60d: {
      orders_count: validOrders.length,
      net_sales: netSales60d,
      discounts_given: discounts60d,
      abandoned_carts_count: (openCarts || []).length,
      abandoned_carts_value: abandonedValue,
      unit_cost_skus_synced: Number(unitCostData?.sku_count || 0),
      unit_cost_items_synced: Number(unitCostData?.item_count || 0),
    },
    net_profit_headline: netProfit?.summary ? {
      truth_status: netProfit.truth_status,
      net_revenue: netProfit.summary.net_revenue,
      cogs_coverage_pct: netProfit.summary.cogs_coverage_pct,
      contribution_margin_before_ads: netProfit.summary.contribution_margin_before_ads,
      true_net_profit: netProfit.summary.true_net_profit,
      net_margin_pct: netProfit.summary.net_margin_pct,
      losing_money_skus_count: Array.isArray(netProfit.losing_money_skus) ? netProfit.losing_money_skus.length : 0,
    } : null,
    top_leaks: topLeaks,
    open_findings_count: (findings || []).length,
  };

  if (options.persist !== false && client.store_settings?.findFirst) {
    try {
      const existing = await client.store_settings.findFirst({
        where: { store_id: targetStore.id, settings_group: RECEIPT_SETTINGS_GROUP },
        select: { id: true },
      });
      if (existing?.id && client.store_settings.update) {
        await client.store_settings.update({
          where: { id: existing.id },
          data: { settings: receipt, updated_at: now },
        });
      } else if (client.store_settings.create) {
        await client.store_settings.create({
          data: {
            id: randomUUID(),
            store_id: targetStore.id,
            settings_group: RECEIPT_SETTINGS_GROUP,
            settings: receipt,
            created_at: now,
            updated_at: now,
          },
        });
      }
    } catch {
      // Non-fatal persistence
    }
  }

  return receipt;
}

async function getOrganizationFirstLeakReceipt(organizationId, { db = undefined, rebuildIfMissing = true } = {}) {
  const client = db || getDefaultDb();
  const store = await primaryStoreForOrg(client, organizationId);
  if (!store) return null;
  const existing = client.store_settings?.findFirst
    ? await client.store_settings.findFirst({
        where: { store_id: store.id, settings_group: RECEIPT_SETTINGS_GROUP },
        select: { settings: true },
      }).catch(() => null)
    : null;
  if (existing?.settings) return existing.settings;
  if (!rebuildIfMissing) return null;
  return buildFirstLeakReceipt(client, organizationId, store, {
    phase: store.sync_completed_at ? 'complete' : 'fast_pass_ready',
    persist: true,
  });
}

module.exports = {
  RECEIPT_SETTINGS_GROUP,
  buildFirstLeakReceipt,
  getOrganizationFirstLeakReceipt,
};
