'use strict';

/**
 * "Works with Shopify Flow" Trigger & Action Connector (Move 5)
 *
 * Triggers emitted from Revluma -> Shopify Flow (`flowTriggerReceive` 2026-10):
 *   1. revluma_revenue_leak_detected
 *   2. revluma_checkout_error_spike
 *   3. revluma_high_value_cart_unrecovered
 *
 * Inbound Flow Actions (Shopify Flow -> Revluma signed webhook):
 *   - queue_cart_recovery
 *   - evaluate_watchdog
 *   - acknowledge_finding
 */

const { randomUUID } = require('crypto');
const logger = require('../utils/logger');
const { shopifyGraphql } = require('./shopifyGraphql');

const FLOW_SETTINGS_GROUP = 'shopify_flow_state';

function getDefaultDb() {
  return require('../configs/database').prisma;
}

const FLOW_TRIGGER_RECEIVE_MUTATION = `mutation RevlumaFlowTriggerReceive($handle: String!, $payload: JSON!) {
  flowTriggerReceive(handle: $handle, payload: $payload) {
    userErrors { field message }
  }
}`;

const FLOW_TRIGGER_CATALOG = Object.freeze([
  {
    key: 'revenue_leak_detected',
    handle: 'revluma-revenue-leak-detected',
    title: 'Revluma: Revenue Leak Detected',
    description: 'Fires when Revluma detects a verified high-impact revenue or net-margin leak (extension bleed, paid ad burn, stockout, or broken promo).',
    fields: ['finding_id', 'leak_type', 'severity', 'title', 'exposed_amount', 'currency', 'action_url'],
  },
  {
    key: 'checkout_error_spike',
    handle: 'revluma-checkout-error-spike',
    title: 'Revluma: Checkout Error Spike',
    description: 'Fires immediately when checkout errors or post-theme Add-to-Cart regressions spike across the live storefront.',
    fields: ['incident_id', 'incident_type', 'severity', 'title', 'error_rate_pct', 'shop_domain', 'action_url'],
  },
  {
    key: 'high_value_cart_unrecovered',
    handle: 'revluma-high-value-cart-unrecovered',
    title: 'Revluma: High-Value Cart Unrecovered',
    description: 'Fires when an unrecovered abandoned checkout crosses your configured minimum cart value threshold.',
    fields: ['cart_id', 'checkout_value', 'currency', 'customer_email', 'recovery_url', 'has_marketing_consent'],
  },
]);

const FLOW_TEMPLATES = Object.freeze([
  {
    id: 'slack_checkout_spike',
    trigger_key: 'checkout_error_spike',
    name: 'Alert #ops in Slack when Checkout Errors Spike',
    plan_requirement: 'Grow, Advanced, or Plus',
    steps: [
      'Trigger: Revluma: Checkout Error Spike',
      'Condition: Severity equals critical OR high',
      'Action: Send Slack message to #storefront-ops with Incident URL & Rollback link',
    ],
  },
  {
    id: 'vip_abandoned_cart_tag_klaviyo',
    trigger_key: 'high_value_cart_unrecovered',
    name: 'Tag High-Value Abandoned Cart Customer & Trigger Klaviyo Flow',
    plan_requirement: 'Grow, Advanced, or Plus',
    steps: [
      'Trigger: Revluma: High-Value Cart Unrecovered',
      'Condition: checkout_value >= $150 AND has_marketing_consent = true',
      'Action: Add customer tag "revluma-vip-cart" -> Track Klaviyo High-Value Cart event',
    ],
  },
  {
    id: 'hold_high_margin_leak_fulfillment',
    trigger_key: 'revenue_leak_detected',
    name: 'Tag & Notify Finance on Margin-Bleeding Discount Leak',
    plan_requirement: 'Grow, Advanced, or Plus',
    steps: [
      'Trigger: Revluma: Revenue Leak Detected',
      'Condition: leak_type contains discount OR exposed_amount >= 250',
      'Action: Send Slack/Email alert to Finance + Tag affected product "revluma-margin-review"',
    ],
  },
]);

function defaultFlowConfig() {
  return {
    enabled: false,
    high_value_cart_threshold: 150,
    triggers: {
      revenue_leak_detected: true,
      checkout_error_spike: true,
      high_value_cart_unrecovered: true,
    },
    recent_deliveries: [],
    updated_at: null,
  };
}

function normalizeFlowConfig(raw) {
  const def = defaultFlowConfig();
  if (!raw || typeof raw !== 'object') return def;
  const triggers = raw.triggers && typeof raw.triggers === 'object' ? raw.triggers : {};
  return {
    enabled: Boolean(raw.enabled),
    high_value_cart_threshold: Number.isFinite(Number(raw.high_value_cart_threshold)) && Number(raw.high_value_cart_threshold) >= 0
      ? Number(raw.high_value_cart_threshold)
      : def.high_value_cart_threshold,
    triggers: {
      revenue_leak_detected: triggers.revenue_leak_detected !== false,
      checkout_error_spike: triggers.checkout_error_spike !== false,
      high_value_cart_unrecovered: triggers.high_value_cart_unrecovered !== false,
    },
    recent_deliveries: Array.isArray(raw.recent_deliveries) ? raw.recent_deliveries.slice(0, 20) : [],
    updated_at: raw.updated_at || null,
  };
}

function sanitizeFlowConfigInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw Object.assign(new Error('Shopify Flow config must be a JSON object.'), { status: 400, code: 'INVALID_FLOW_CONFIG' });
  }
  const threshold = body.high_value_cart_threshold !== undefined
    ? Number(body.high_value_cart_threshold)
    : 150;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1_000_000) {
    throw Object.assign(new Error('high_value_cart_threshold must be between 0 and 1,000,000.'), { status: 400, code: 'INVALID_FLOW_THRESHOLD' });
  }
  const t = body.triggers && typeof body.triggers === 'object' ? body.triggers : {};
  return {
    enabled: body.enabled !== false,
    high_value_cart_threshold: Math.round(threshold * 100) / 100,
    triggers: {
      revenue_leak_detected: t.revenue_leak_detected !== false,
      checkout_error_spike: t.checkout_error_spike !== false,
      high_value_cart_unrecovered: t.high_value_cart_unrecovered !== false,
    },
    updated_at: new Date().toISOString(),
  };
}

async function readFlowState(db, storeId) {
  if (!db?.store_settings?.findFirst) return defaultFlowConfig();
  const row = await db.store_settings.findFirst({
    where: { store_id: storeId, settings_group: FLOW_SETTINGS_GROUP },
    select: { settings: true },
  }).catch(() => null);
  return normalizeFlowConfig(row?.settings);
}

async function writeFlowState(db, storeId, state) {
  if (!db?.store_settings?.findFirst) return state;
  const existing = await db.store_settings.findFirst({
    where: { store_id: storeId, settings_group: FLOW_SETTINGS_GROUP },
    select: { id: true },
  }).catch(() => null);
  const now = new Date();
  if (existing?.id && db.store_settings.update) {
    await db.store_settings.update({
      where: { id: existing.id },
      data: { settings: state, updated_at: now },
    });
  } else if (db.store_settings.create) {
    await db.store_settings.create({
      data: {
        id: randomUUID(),
        store_id: storeId,
        settings_group: FLOW_SETTINGS_GROUP,
        settings: state,
        created_at: now,
        updated_at: now,
      },
    });
  }
  return state;
}

async function primaryStoreForOrg(db, organizationId) {
  if (!db?.stores?.findMany) return null;
  const stores = await db.stores.findMany({
    where: { organization_id: organizationId, status: { notIn: ['deleted', 'redacted'] } },
    select: { id: true, organization_id: true, shop_domain: true, platform: true, access_token: true, refresh_token: true, granted_scopes: true },
    orderBy: { created_at: 'desc' },
    take: 5,
  }).catch(() => []);
  return stores.find((s) => String(s.platform || '').toLowerCase() === 'shopify') || stores[0] || null;
}

function buildFlowPayload(triggerKey, properties = {}, store = {}) {
  const nowIso = new Date().toISOString();
  if (triggerKey === 'checkout_error_spike') {
    return {
      incident_id: String(properties.incident_id || `inc_${Date.now()}`),
      incident_type: String(properties.incident_type || 'checkout_error_spike'),
      severity: String(properties.severity || 'high'),
      title: String(properties.title || 'Checkout error spike detected').slice(0, 200),
      error_rate_pct: Number.isFinite(Number(properties.error_rate_pct)) ? Number(properties.error_rate_pct) : 0,
      shop_domain: String(store.shop_domain || properties.shop_domain || ''),
      action_url: String(properties.action_url || 'https://getrevluma.com/dashboard/watchdog'),
      detected_at: properties.detected_at || nowIso,
    };
  }
  if (triggerKey === 'high_value_cart_unrecovered') {
    return {
      cart_id: String(properties.cart_id || `cart_${Date.now()}`),
      checkout_value: Number.isFinite(Number(properties.checkout_value)) ? Number(properties.checkout_value) : 0,
      currency: String(properties.currency || 'USD').toUpperCase(),
      customer_email: properties.customer_email ? String(properties.customer_email) : '',
      recovery_url: String(properties.recovery_url || ''),
      has_marketing_consent: Boolean(properties.has_marketing_consent),
      detected_at: properties.detected_at || nowIso,
    };
  }
  return {
    finding_id: String(properties.finding_id || `find_${Date.now()}`),
    leak_type: String(properties.leak_type || 'revenue_leak'),
    severity: String(properties.severity || 'high'),
    title: String(properties.title || 'Revenue leak detected').slice(0, 200),
    exposed_amount: Number.isFinite(Number(properties.exposed_amount)) ? Number(properties.exposed_amount) : 0,
    currency: String(properties.currency || 'USD').toUpperCase(),
    action_url: String(properties.action_url || 'https://getrevluma.com/dashboard/overview'),
    detected_at: properties.detected_at || nowIso,
  };
}

async function emitFlowTrigger(store, triggerKey, properties = {}, { db = undefined, graphql = shopifyGraphql, force = false } = {}) {
  const resolvedDb = db || getDefaultDb();
  const def = FLOW_TRIGGER_CATALOG.find((t) => t.key === triggerKey || t.handle === triggerKey);
  if (!def) {
    throw Object.assign(new Error(`Unknown Shopify Flow trigger: ${triggerKey}`), { status: 400, code: 'UNKNOWN_FLOW_TRIGGER' });
  }
  if (!store?.id) {
    return { delivered: false, reason: 'store_missing' };
  }
  const state = await readFlowState(resolvedDb, store.id);
  if (!force && (!state.enabled || state.triggers[def.key] === false)) {
    return { delivered: false, skipped: true, reason: 'flow_trigger_disabled', handle: def.handle };
  }

  const payload = buildFlowPayload(def.key, properties, store);
  let status = 'failed';
  let errorDetail = null;

  if (!store.access_token) {
    status = 'skipped_no_token';
    errorDetail = 'Store access token unavailable.';
  } else {
    try {
      const resp = await graphql(store, FLOW_TRIGGER_RECEIVE_MUTATION, {
        handle: def.handle,
        payload,
      });
      const userErrors = resp?.flowTriggerReceive?.userErrors || [];
      if (userErrors.length) {
        status = 'rejected_by_shopify';
        errorDetail = userErrors.map((e) => e.message).filter(Boolean).join('; ').slice(0, 240);
      } else {
        status = 'delivered';
      }
    } catch (err) {
      status = 'failed';
      errorDetail = String(err?.message || err?.code || 'flow_trigger_error').slice(0, 240);
      logger.warn('shopify_flow_trigger_failed', { store_id: store.id, handle: def.handle, error: errorDetail });
    }
  }

  const receipt = {
    id: randomUUID(),
    trigger_key: def.key,
    handle: def.handle,
    status,
    error: errorDetail,
    payload_preview: payload,
    sent_at: new Date().toISOString(),
  };

  state.recent_deliveries = [receipt, ...(state.recent_deliveries || [])].slice(0, 20);
  await writeFlowState(resolvedDb, store.id, state).catch(() => null);

  return {
    delivered: status === 'delivered',
    receipt,
  };
}

async function getOrganizationFlowStatus(organizationId, deps = {}) {
  const db = deps.db || getDefaultDb();
  const store = deps.store || await primaryStoreForOrg(db, organizationId);
  if (!store) {
    return {
      has_store: false,
      store: null,
      config: defaultFlowConfig(),
      triggers_catalog: FLOW_TRIGGER_CATALOG,
      templates: FLOW_TEMPLATES,
      flow_scope_granted: false,
    };
  }
  const scopes = new Set(String(store.granted_scopes || '').split(',').map((s) => s.trim()).filter(Boolean));
  const config = await readFlowState(db, store.id);
  return {
    has_store: true,
    store: { id: store.id, shop_domain: store.shop_domain },
    config,
    triggers_catalog: FLOW_TRIGGER_CATALOG,
    templates: FLOW_TEMPLATES,
    flow_scope_granted: scopes.has('write_flow_triggers') || scopes.has('read_flow_triggers'),
  };
}

async function updateOrganizationFlowConfig(organizationId, body, deps = {}) {
  const db = deps.db || getDefaultDb();
  const store = deps.store || await primaryStoreForOrg(db, organizationId);
  if (!store) {
    throw Object.assign(new Error('No connected Shopify store found.'), { status: 404, code: 'STORE_NOT_FOUND' });
  }
  const clean = sanitizeFlowConfigInput(body);
  const current = await readFlowState(db, store.id);
  const next = {
    ...current,
    ...clean,
    recent_deliveries: current.recent_deliveries || [],
  };
  await writeFlowState(db, store.id, next);
  return getOrganizationFlowStatus(organizationId, { ...deps, db, store });
}

async function sendTestFlowTrigger(organizationId, triggerKey = 'revenue_leak_detected', deps = {}) {
  const db = deps.db || getDefaultDb();
  const store = deps.store || await primaryStoreForOrg(db, organizationId);
  if (!store) {
    throw Object.assign(new Error('No connected Shopify store found.'), { status: 404, code: 'STORE_NOT_FOUND' });
  }
  const sampleProps = triggerKey === 'checkout_error_spike'
    ? { incident_id: `test_${Date.now()}`, severity: 'high', title: 'Test Checkout Error Spike from Revluma', error_rate_pct: 4.8, shop_domain: store.shop_domain }
    : triggerKey === 'high_value_cart_unrecovered'
      ? { cart_id: `test_cart_${Date.now()}`, checkout_value: 245, currency: 'USD', has_marketing_consent: true, recovery_url: `https://${store.shop_domain}/cart` }
      : { finding_id: `test_find_${Date.now()}`, leak_type: 'discount_margin_bleed', severity: 'high', title: 'Test Revenue Leak Detected from Revluma', exposed_amount: 320, currency: 'USD' };

  return emitFlowTrigger(store, triggerKey, sampleProps, { db, graphql: deps.graphql || shopifyGraphql, force: true });
}

async function handleInboundFlowAction(payload = {}, { store, db = undefined } = {}) {
  const resolvedDb = db || getDefaultDb();
  const action = String(payload.action || payload.properties?.action || '').trim().toLowerCase();
  if (!store?.id) {
    throw Object.assign(new Error('Store not found for Shopify Flow action.'), { status: 404, code: 'STORE_NOT_FOUND' });
  }
  if (!action) {
    throw Object.assign(new Error('Shopify Flow action is required.'), { status: 400, code: 'FLOW_ACTION_REQUIRED' });
  }
  if (action === 'evaluate_watchdog') {
    const { evaluateStoreWatchdog } = require('./watchdogRealtimeService');
    const result = await evaluateStoreWatchdog({ store, db: resolvedDb });
    return { action, status: 'executed', result: { active_count: result?.active_count ?? 0 } };
  }
  if (action === 'acknowledge_finding') {
    const findingId = String(payload.finding_id || payload.properties?.finding_id || '').trim();
    if (!findingId) {
      throw Object.assign(new Error('finding_id is required to acknowledge finding.'), { status: 400, code: 'FINDING_ID_REQUIRED' });
    }
    if (resolvedDb?.intelligence_findings?.updateMany) {
      await resolvedDb.intelligence_findings.updateMany({
        where: { id: findingId, store_id: store.id },
        data: { status: 'acknowledged', updated_at: new Date() },
      });
    }
    return { action, status: 'executed', finding_id: findingId };
  }
  return { action, status: 'acknowledged_noop' };
}

module.exports = {
  FLOW_SETTINGS_GROUP,
  FLOW_TRIGGER_CATALOG,
  FLOW_TEMPLATES,
  FLOW_TRIGGER_RECEIVE_MUTATION,
  normalizeFlowConfig,
  sanitizeFlowConfigInput,
  buildFlowPayload,
  emitFlowTrigger,
  getOrganizationFlowStatus,
  updateOrganizationFlowConfig,
  sendTestFlowTrigger,
  handleInboundFlowAction,
};
