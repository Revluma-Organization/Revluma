'use strict';

const { formatMoney } = require('../utils/currencyFormat');
const { publicAction } = require('./commerceActionPolicy');

const ACTION_TO_FINDING_TYPES = Object.freeze({
  url_redirect_create: ['traffic_to_unavailable_products', 'broken_internal_links'],
  discount_code_deactivate: ['discount_code_volume_spike', 'discount_dependence', 'discount_code_rejected'],
  discount_code_harden: ['discount_code_volume_spike', 'discount_dependence', 'discount_code_rejected'],
  product_update_description: ['product_page_content_gap'],
  checkout_recovery_trigger: ['abandoned_checkout_recovery_gap', 'abandoned_checkouts_open'],
  product_visibility_update: ['inventory_stockouts', 'demand_weighted_stockouts'],
  shop_policy_publish: ['store_policies_missing', 'policy_catalogue_mismatch'],
});

const ACTION_LABELS = Object.freeze({
  url_redirect_create: 'Smart 404 Redirect',
  discount_code_deactivate: 'Discount Deactivation',
  discount_code_harden: 'Discount Guardrails',
  product_update_description: 'Product Copy Upgrade',
  checkout_recovery_trigger: 'Checkout Recovery Workflow',
  product_visibility_update: 'Stockout Visibility Guard',
  shop_policy_publish: 'Store Policy Publish',
});

const modelHas = (db, model, fn) => Boolean(db && db[model] && typeof db[model][fn] === 'function');

function utcDayMs(dateLike) {
  const d = new Date(dateLike);
  if (Number.isNaN(d.getTime())) return null;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function isoDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function safeMoney(amount, currency) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return null;
  return formatMoney(n, currency || null) || `${n.toFixed(2)}`;
}

function liveNonCancelledOrder(order) {
  if (!order || order.test_flag === true || order.cancel_reason) return false;
  const status = String(order.recovery_status || '').toLowerCase();
  return !['cancelled', 'canceled', 'voided', 'deleted'].includes(status);
}

/**
 * Builds the Verified Value Ledger & Fix Resolution Timeline strictly from
 * persisted state transitions, ShopifyQL landing snapshots, and checkout-token
 * matched orders. Never invents or extrapolates estimated attribution.
 */
async function buildVerifiedValueLedger(db, organizationId, { storeId = null, currency = null, limit = 15 } = {}) {
  const scopeWhere = {
    organization_id: organizationId,
    ...(storeId ? { store_id: storeId } : {}),
  };

  const [actionRows, settledFindings, clearedCountDirect, profiles] = await Promise.all([
    modelHas(db, 'commerce_action_requests', 'findMany')
      ? db.commerce_action_requests.findMany({
          where: scopeWhere,
          orderBy: { created_at: 'desc' },
          take: 50,
        }).catch(() => [])
      : [],
    modelHas(db, 'intelligence_findings', 'findMany')
      ? db.intelligence_findings.findMany({
          where: { ...scopeWhere, status: { in: ['cleared', 'resolved'] } },
          orderBy: { updated_at: 'desc' },
          take: 50,
          select: {
            id: true,
            store_id: true,
            type: true,
            title: true,
            status: true,
            cleared_at: true,
            resolved_at: true,
            detected_at: true,
            updated_at: true,
          },
        }).catch(() => [])
      : [],
    modelHas(db, 'intelligence_findings', 'count')
      ? db.intelligence_findings.count({
          where: { ...scopeWhere, status: 'cleared' },
        }).catch(() => 0)
      : 0,
    !currency && modelHas(db, 'store_profiles', 'findMany')
      ? db.store_profiles.findMany({
          where: storeId ? { store_id: storeId } : {},
          select: { currency_code: true },
          take: 5,
        }).catch(() => [])
      : [],
  ]);

  const actions = Array.isArray(actionRows) ? actionRows : [];
  const clearedOrResolved = Array.isArray(settledFindings) ? settledFindings : [];

  const profileCurrencies = [...new Set(
    (profiles || []).map(p => String(p?.currency_code || '').toUpperCase()).filter(Boolean),
  )];
  const verifiedCurrency = currency || (profileCurrencies.length === 1 ? profileCurrencies[0] : null);

  const executedActions = actions.filter(a => a.status === 'executed');
  const rolledBackActions = actions.filter(a => a.status === 'rolled_back');

  // 1. Collect redirect paths & targets for ShopifyQL before/after reality
  const redirectActions = executedActions.filter(a => a.action_type === 'url_redirect_create');
  const redirectPathSet = new Set();
  const redirectStoreIds = new Set();
  for (const act of redirectActions) {
    if (act.input_json?.path) redirectPathSet.add(String(act.input_json.path));
    if (act.input_json?.target) redirectPathSet.add(String(act.input_json.target));
    if (act.store_id) redirectStoreIds.add(act.store_id);
  }

  let landingSnapshots = [];
  if (redirectPathSet.size > 0 && modelHas(db, 'funnel_daily_snapshots', 'findMany')) {
    landingSnapshots = await db.funnel_daily_snapshots.findMany({
      where: {
        store_id: { in: [...redirectStoreIds] },
        dimension: 'landing_page_path',
        dimension_value: { in: [...redirectPathSet] },
      },
      select: { store_id: true, day: true, dimension_value: true, sessions: true, completed_sessions: true },
      take: 2000,
    }).catch(() => []);
  }

  // 2. Collect recovery actions + token-matched orders
  const recoveryActions = executedActions.filter(a => a.action_type === 'checkout_recovery_trigger');
  const discountActions = executedActions.filter(a =>
    a.action_type === 'discount_code_deactivate' || a.action_type === 'discount_code_harden',
  );

  let recoveredCarts = [];
  let recentOrders = [];
  if ((recoveryActions.length > 0 || discountActions.length > 0) && modelHas(db, 'abandoned_carts', 'findMany')) {
    const storeIdsForCarts = [...new Set(executedActions.map(a => a.store_id).filter(Boolean))];
    if (storeIdsForCarts.length > 0) {
      recoveredCarts = await db.abandoned_carts.findMany({
        where: { store_id: { in: storeIdsForCarts } },
        select: {
          id: true,
          store_id: true,
          status: true,
          source_checkout_id: true,
          source_checkout_token: true,
          cart_value: true,
          currency: true,
          recovered_at: true,
          recovery_sequence_id: true,
        },
        take: 500,
      }).catch(() => []);
    }
  }

  if ((recoveryActions.length > 0 || discountActions.length > 0) && modelHas(db, 'orders', 'findMany')) {
    const storeIdsForOrders = [...new Set(executedActions.map(a => a.store_id).filter(Boolean))];
    const earliestExec = executedActions
      .map(a => new Date(a.executed_at || a.created_at).getTime())
      .filter(Number.isFinite)
      .reduce((min, val) => Math.min(min, val), Date.now());
    const lookbackStart = new Date(earliestExec - 14 * 86400_000);
    if (storeIdsForOrders.length > 0) {
      recentOrders = await db.orders.findMany({
        where: { store_id: { in: storeIdsForOrders }, ordered_at: { gte: lookbackStart } },
        select: {
          id: true,
          store_id: true,
          external_order_name: true,
          total: true,
          refunded_total: true,
          discount_amount: true,
          coupon_code: true,
          currency: true,
          recovery_status: true,
          attribution_sequence_id: true,
          abandoned_cart_id: true,
          source_checkout_id: true,
          source_checkout_token: true,
          ordered_at: true,
          test_flag: true,
          cancel_reason: true,
        },
        take: 1000,
      }).catch(() => []);
    }
  }

  const liveOrders = recentOrders.filter(liveNonCancelledOrder);
  const cartById = new Map(recoveredCarts.map(c => [c.id, c]));
  const cartByToken = new Map(recoveredCarts.filter(c => c.source_checkout_token).map(c => [c.source_checkout_token, c]));
  const cartByCheckoutId = new Map(recoveredCarts.filter(c => c.source_checkout_id).map(c => [c.source_checkout_id, c]));

  // Match strictly by checkout token / checkout ID / abandoned_cart_id / attribution_sequence_id
  const tokenMatchedOrders = [];
  const matchedOrderIds = new Set();
  for (const act of recoveryActions) {
    const execMs = new Date(act.executed_at || act.created_at).getTime();
    const targetCartIds = new Set(Array.isArray(act.provider_result?.queued_cart_ids) ? act.provider_result.queued_cart_ids : []);
    const seqId = act.provider_result?.sequence_id || null;

    for (const order of liveOrders) {
      if (order.store_id !== act.store_id) continue;
      const ordMs = new Date(order.ordered_at).getTime();
      if (!Number.isFinite(ordMs) || ordMs < execMs) continue;

      const linkedCart =
        (order.abandoned_cart_id ? cartById.get(order.abandoned_cart_id) : null) ||
        (order.source_checkout_token ? cartByToken.get(order.source_checkout_token) : null) ||
        (order.source_checkout_id ? cartByCheckoutId.get(order.source_checkout_id) : null);

      const matchesActionCart = linkedCart && targetCartIds.has(linkedCart.id);
      const matchesActionSeq = seqId && (order.attribution_sequence_id === seqId || linkedCart?.recovery_sequence_id === seqId);
      const explicitTokenMatch = Boolean(
        (order.source_checkout_token && cartByToken.has(order.source_checkout_token)) ||
        (order.source_checkout_id && cartByCheckoutId.has(order.source_checkout_id)) ||
        (order.abandoned_cart_id && cartById.has(order.abandoned_cart_id)),
      );

      if ((matchesActionCart || matchesActionSeq || (targetCartIds.size === 0 && explicitTokenMatch)) && !matchedOrderIds.has(order.id)) {
        matchedOrderIds.add(order.id);
        const netTotal = Math.max(0, Number(order.total || 0) - Number(order.refunded_total || 0));
        tokenMatchedOrders.push({
          ...order,
          net_total: netTotal,
          matched_action_id: act.id,
          match_basis: order.source_checkout_token
            ? 'checkout_token'
            : order.source_checkout_id
              ? 'checkout_id'
              : order.abandoned_cart_id
                ? 'abandoned_cart_id'
                : 'attribution_sequence_id',
        });
      }
    }
  }

  const matchedCurrencies = [...new Set(tokenMatchedOrders.map(o => String(o.currency || '').toUpperCase()).filter(Boolean))];
  const recoveryRevenueCurrency = matchedCurrencies.length === 1
    ? matchedCurrencies[0]
    : (matchedCurrencies.length === 0 ? verifiedCurrency : null);
  const tokenMatchedRecoveredRevenue = tokenMatchedOrders.length > 0 && recoveryRevenueCurrency
    ? Number(tokenMatchedOrders.reduce((sum, o) => sum + o.net_total, 0).toFixed(2))
    : null;

  // Match cleared findings against executed actions cleanly
  const clearedFindings = clearedOrResolved.filter(f => f.status === 'cleared');
  const resolvedFindings = clearedOrResolved.filter(f => f.status === 'resolved');
  const clearedCount = Math.max(Number(clearedCountDirect) || 0, clearedFindings.length);

  let verifiedClearedAfterAction = 0;
  let totalRedirectBeforeBrokenSessions = 0;
  let totalRedirectAfterBrokenSessions = 0;
  let totalRedirectAfterTargetSessions = 0;
  let hasRedirectTelemetry = false;

  const timeline = [];

  for (const row of actions) {
    const execAt = row.executed_at || row.created_at;
    const isExecuted = row.status === 'executed';
    const isRolledBack = row.status === 'rolled_back';
    if (!isExecuted && !isRolledBack) continue;

    const findingTypes = ACTION_TO_FINDING_TYPES[row.action_type] || [];
    const execMs = new Date(execAt).getTime();
    const matchedCleared = isExecuted
      ? clearedFindings.filter(f =>
          (!f.store_id || f.store_id === row.store_id) &&
          findingTypes.includes(f.type) &&
          new Date(f.cleared_at || f.updated_at).getTime() >= execMs,
        )
      : [];
    if (matchedCleared.length > 0) verifiedClearedAfterAction += matchedCleared.length;

    const measuredReality = [];
    let beforeLabel = 'Prior Shopify state';
    let afterLabel = ACTION_LABELS[row.action_type] || row.action_type;
    let measurementNote = 'State transition confirmed by Shopify Admin API.';

    const p = row.preview_json || {};
    if (row.action_type === 'url_redirect_create') {
      const path = row.input_json?.path || p.after?.path || row.resource_id;
      const target = row.input_json?.target || p.after?.target || '';
      beforeLabel = `Before: ${path} -> ${p.before?.target || '404 / Not Found'}`;
      afterLabel = `After: ${path} -> ${target}`;

      const execDay = utcDayMs(execAt);
      const relevantSnaps = landingSnapshots.filter(s => s.store_id === row.store_id && utcDayMs(s.day) !== null);
      if (execDay !== null && relevantSnaps.length > 0) {
        const beforeBroken = relevantSnaps
          .filter(s => s.dimension_value === path && utcDayMs(s.day) < execDay)
          .reduce((sum, s) => sum + Number(s.sessions || 0), 0);
        const afterBroken = relevantSnaps
          .filter(s => s.dimension_value === path && utcDayMs(s.day) > execDay)
          .reduce((sum, s) => sum + Number(s.sessions || 0), 0);
        const afterTarget = relevantSnaps
          .filter(s => s.dimension_value === target && utcDayMs(s.day) > execDay)
          .reduce((sum, s) => sum + Number(s.sessions || 0), 0);
        hasRedirectTelemetry = true;
        totalRedirectBeforeBrokenSessions += beforeBroken;
        totalRedirectAfterBrokenSessions += afterBroken;
        totalRedirectAfterTargetSessions += afterTarget;
        measuredReality.push({ label: 'Pre-fix dead visits', value: `${beforeBroken} sessions`, tone: 'neutral' });
        measuredReality.push({ label: 'Post-fix dead visits', value: `${afterBroken} sessions`, tone: afterBroken === 0 ? 'positive' : 'attention' });
        if (afterTarget > 0) {
          measuredReality.push({ label: 'Post-fix target landings', value: `${afterTarget} sessions`, tone: 'positive' });
        }
        measurementNote = 'Measured from ShopifyQL daily landing snapshots before vs after redirect publish.';
      } else {
        measuredReality.push({ label: 'Redirect status', value: isRolledBack ? 'Deleted via rollback' : 'Active in Shopify', tone: isRolledBack ? 'neutral' : 'positive' });
        measurementNote = 'Awaiting next full UTC day of ShopifyQL landing telemetry.';
      }
    } else if (row.action_type === 'discount_code_deactivate' || row.action_type === 'discount_code_harden') {
      const codeLabel = p.title || row.resource_id;
      beforeLabel = row.action_type === 'discount_code_deactivate'
        ? `Before: ${p.before?.status || 'ACTIVE'} (${codeLabel})`
        : `Before: Unrestricted stacking / expiry`;
      afterLabel = row.action_type === 'discount_code_deactivate'
        ? 'After: EXPIRED (code paused)'
        : `After: Guardrails active${p.after?.usageLimit ? ` · limit ${p.after.usageLimit}` : ''}`;

      const codeText = String(p.title || '').match(/\(([^)]+)\)/)?.[1]?.toUpperCase() || null;
      if (codeText && liveOrders.length > 0) {
        const beforeOrders = liveOrders.filter(o => o.store_id === row.store_id && String(o.coupon_code || '').toUpperCase() === codeText && new Date(o.ordered_at).getTime() < execMs);
        const afterOrders = liveOrders.filter(o => o.store_id === row.store_id && String(o.coupon_code || '').toUpperCase() === codeText && new Date(o.ordered_at).getTime() >= execMs);
        const beforeDisc = beforeOrders.reduce((s, o) => s + Number(o.discount_amount || 0), 0);
        const afterDisc = afterOrders.reduce((s, o) => s + Number(o.discount_amount || 0), 0);
        measuredReality.push({
          label: 'Code uses (before -> after)',
          value: `${beforeOrders.length} -> ${afterOrders.length} orders`,
          tone: afterOrders.length <= beforeOrders.length ? 'positive' : 'neutral',
        });
        if (verifiedCurrency && (beforeDisc > 0 || afterDisc > 0)) {
          measuredReality.push({
            label: 'Measured discount given',
            value: `${safeMoney(beforeDisc, verifiedCurrency)} -> ${safeMoney(afterDisc, verifiedCurrency)}`,
            tone: 'neutral',
          });
        }
        measurementNote = 'Observed from completed store orders before and after guardrail timestamp.';
      } else {
        measuredReality.push({ label: 'Discount guardrail', value: isRolledBack ? 'Restored' : 'Verified active', tone: isRolledBack ? 'neutral' : 'positive' });
      }
    } else if (row.action_type === 'checkout_recovery_trigger') {
      const modeLabel = row.input_json?.delivery_mode || row.provider_result?.delivery_mode || 'revluma_sequence';
      const queuedCount = Array.isArray(row.provider_result?.queued_cart_ids) ? row.provider_result.queued_cart_ids.length : Number(p.after?.queued_carts_count || 0);
      beforeLabel = `Before: ${queuedCount} uncontacted abandoned checkouts`;
      afterLabel = `After: ${queuedCount} queued via ${modeLabel.replaceAll('_', ' ')}`;

      const matchedForAct = tokenMatchedOrders.filter(o => o.matched_action_id === row.id);
      measuredReality.push({
        label: 'Token-matched orders',
        value: `${matchedForAct.length} recovered`,
        tone: matchedForAct.length > 0 ? 'positive' : 'neutral',
      });
      if (matchedForAct.length > 0 && recoveryRevenueCurrency) {
        const rev = matchedForAct.reduce((sum, o) => sum + o.net_total, 0);
        measuredReality.push({
          label: 'Verified recovered net',
          value: safeMoney(rev, recoveryRevenueCurrency),
          tone: 'positive',
        });
      }
      measurementNote = 'Orders attributed strictly via Shopify checkout_token / abandoned_cart_id / sequence_id.';
    } else if (row.action_type === 'product_visibility_update') {
      const mode = row.input_json?.mode || 'add_stockout_tag';
      beforeLabel = `Before: Status ${p.before?.status || 'ACTIVE'}${Array.isArray(p.before?.tags) ? ` (${p.before.tags.length} tags)` : ''}`;
      afterLabel = mode === 'set_draft'
        ? `After: Status ${p.after?.status || 'DRAFT'}`
        : `After: Tagged "${row.input_json?.tag || 'revluma-stockout-hidden'}"`;
      measuredReality.push({ label: 'Catalog guard', value: isRolledBack ? 'Restored' : 'Applied in Shopify', tone: isRolledBack ? 'neutral' : 'positive' });
    } else if (row.action_type === 'shop_policy_publish') {
      const policyType = row.input_json?.policy_type || row.resource_id;
      const beforeLen = Number(p.before?.length || String(p.before?.body || '').length || 0);
      const afterLen = Number(p.after?.length || String(p.after?.body || row.input_json?.body || '').length || 0);
      beforeLabel = beforeLen > 0 ? `Before: ${policyType} (${beforeLen} chars)` : `Before: ${policyType} unset`;
      afterLabel = `After: ${policyType} published (${afterLen} chars)`;
      measuredReality.push({ label: 'Legal policy', value: isRolledBack ? 'Reverted' : 'Live on storefront', tone: isRolledBack ? 'neutral' : 'positive' });
    } else if (row.action_type === 'product_update_description') {
      const beforeLen = String(p.before?.description || '').length;
      const afterLen = String(p.after?.description || row.input_json?.description || '').length;
      beforeLabel = `Before: ${beforeLen} chars`;
      afterLabel = `After: ${afterLen} chars`;
      measuredReality.push({ label: 'Product copy', value: isRolledBack ? 'Reverted' : 'Updated live', tone: isRolledBack ? 'neutral' : 'positive' });
    }

    if (matchedCleared.length > 0) {
      measuredReality.push({
        label: 'Detector re-evaluation',
        value: `${matchedCleared.length} finding cleared`,
        tone: 'positive',
      });
    }

    timeline.push({
      id: `action:${row.id}`,
      kind: isRolledBack ? 'action_rolled_back' : 'action_executed',
      action_id: row.id,
      action_type: row.action_type,
      title: p.title || ACTION_LABELS[row.action_type] || row.action_type,
      status: row.status,
      occurred_at: isoDate(isRolledBack ? (row.rolled_back_at || row.updated_at) : execAt),
      rollback_available: row.status === 'executed',
      confirmation_hash: row.status === 'executed' ? row.request_hash : null,
      before_after: {
        before_label: beforeLabel,
        after_label: afterLabel,
        measurement_note: measurementNote,
      },
      measured_reality: measuredReality,
    });
  }

  // Also include cleared findings & token-matched orders that aren't solely duplicates of above
  for (const f of clearedFindings.slice(0, 8)) {
    timeline.push({
      id: `cleared:${f.id}`,
      kind: 'finding_cleared',
      action_id: null,
      action_type: f.type,
      title: `Finding cleared: ${f.title}`,
      status: 'cleared',
      occurred_at: isoDate(f.cleared_at || f.updated_at || f.detected_at),
      rollback_available: false,
      confirmation_hash: null,
      before_after: {
        before_label: 'Before: Active verified finding',
        after_label: 'After: Condition absent on fresh store re-evaluation',
        measurement_note: 'Cleared automatically by fresh store sync verification.',
      },
      measured_reality: [{ label: 'Verification', value: 'Cleared on fresh data', tone: 'positive' }],
    });
  }

  for (const order of tokenMatchedOrders.slice(0, 6)) {
    const amt = safeMoney(order.net_total, order.currency || recoveryRevenueCurrency);
    timeline.push({
      id: `order:${order.id}`,
      kind: 'recovery_order_matched',
      action_id: order.matched_action_id,
      action_type: 'checkout_recovery_trigger',
      title: `Token-matched recovered order ${order.external_order_name || order.id.slice(0, 8)}`,
      status: 'recovered',
      occurred_at: isoDate(order.ordered_at),
      rollback_available: false,
      confirmation_hash: null,
      before_after: {
        before_label: 'Before: Open abandoned checkout',
        after_label: `After: Completed order${amt ? ` (${amt})` : ''}`,
        measurement_note: `Matched directly by ${order.match_basis.replaceAll('_', ' ')}.`,
      },
      measured_reality: [
        ...(amt ? [{ label: 'Net order total', value: amt, tone: 'positive' }] : []),
        { label: 'Match key', value: order.match_basis.replaceAll('_', ' '), tone: 'positive' },
      ],
    });
  }

  timeline.sort((a, b) => new Date(b.occurred_at || 0).getTime() - new Date(a.occurred_at || 0).getTime());

  const boundedLimit = Math.min(Math.max(Number(limit) || 15, 1), 50);

  return {
    summary: {
      total_actions: actions.length,
      executed_count: executedActions.length,
      rolled_back_count: rolledBackActions.length,
      awaiting_confirmation_count: actions.filter(a => a.status === 'awaiting_confirmation').length,
      cleared_findings_count: clearedCount,
      resolved_findings_count: resolvedFindings.length,
      verified_cleared_after_action_count: verifiedClearedAfterAction,
      token_matched_recovered_orders_count: tokenMatchedOrders.length,
      token_matched_recovered_revenue: tokenMatchedRecoveredRevenue,
      currency: recoveryRevenueCurrency || verifiedCurrency,
      post_fix_redirect_telemetry: hasRedirectTelemetry
        ? {
            before_broken_sessions: totalRedirectBeforeBrokenSessions,
            after_broken_sessions: totalRedirectAfterBrokenSessions,
            after_target_sessions: totalRedirectAfterTargetSessions,
          }
        : null,
      attribution_method: 'strict_state_and_token_match_v1',
    },
    timeline: timeline.slice(0, boundedLimit),
    // Backwards-compatible fields preserved for existing consumers & tests
    executed: executedActions.length,
    rolled_back: rolledBackActions.length,
    cleared_findings: clearedCount,
    actions: actions.map(publicAction),
  };
}

module.exports = {
  ACTION_TO_FINDING_TYPES,
  ACTION_LABELS,
  buildVerifiedValueLedger,
};
