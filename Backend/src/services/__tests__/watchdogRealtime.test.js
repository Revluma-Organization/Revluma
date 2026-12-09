'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

if (!process.env.SHOPIFY_TOKEN_ENCRYPTION_KEY) {
  process.env.SHOPIFY_TOKEN_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
}
if (!process.env.EVENT_TRACKING_SECRET) {
  process.env.EVENT_TRACKING_SECRET = 'test-event-tracking-secret-32-chars!!';
}
const DB_PATH = require.resolve('../../configs/database');
if (!require.cache[DB_PATH]) {
  require.cache[DB_PATH] = { id: DB_PATH, filename: DB_PATH, loaded: true, exports: { prisma: {} } };
}

const {
  INCIDENT_TYPES,
  detectThemePublishRegression,
  detectPaidAdBurn,
  detectCheckoutAndPaymentSpikes,
} = require('../watchdogDetectors');
const {
  sanitizeAndBuildChannelUpdate,
  maskChannelsForResponse,
  dispatchWatchdogIncident,
} = require('../watchdogAlertDelivery');
const {
  handleThemePublishedWebhook,
  evaluateStoreWatchdog,
  updateWatchdogIncidentStatus,
} = require('../watchdogRealtimeService');
const { getOrganizationWatchdog } = require('../watchdogService');
const { makeCollect } = require('../../controller/pixelCollectController');
const { createStoreTrackingKey } = require('../../controller/eventController');

function makeStore(overrides = {}) {
  return {
    id: 'store-wd-1',
    organization_id: 'org-wd-1',
    shop_domain: 'acme-test.myshopify.com',
    status: 'active',
    initial_sync_status: 'completed',
    ...overrides,
  };
}

function makeMemoryDb({
  store = makeStore(),
  events = [],
  products = [],
  variants = [],
  inventoryItems = [],
  inventoryLevels = [],
  locations = [],
  redirects = [],
  members = [{ user_id: 'user-1', role: 'owner', status: 'active' }],
  users = [{ id: 'user-1', email: 'founder@acme.com' }],
} = {}) {
  const settings = new Map();
  const notifications = [];
  const alertQueue = [];
  const dedupeSet = new Set();

  return {
    _settings: settings,
    _notifications: notifications,
    _alertQueue: alertQueue,
    stores: {
      findMany: async () => [store],
      findFirst: async () => store,
      findUnique: async () => store,
    },
    store_domains: {
      findMany: async () => [{ host: store.shop_domain, kind: 'primary' }],
    },
    store_profiles: {
      findFirst: async () => ({ shop_name: 'Acme Test', primary_domain_host: store.shop_domain }),
    },
    store_settings: {
      findUnique: async ({ where }) => {
        const key = `${where.store_id_settings_group.store_id}:${where.store_id_settings_group.settings_group}`;
        return settings.has(key) ? { settings: settings.get(key) } : null;
      },
      findMany: async ({ where }) => {
        const groups = where?.settings_group?.in || [];
        return groups
          .map((g) => {
            const key = `${where.store_id}:${g}`;
            return settings.has(key) ? { settings_group: g, settings: settings.get(key) } : null;
          })
          .filter(Boolean);
      },
      upsert: async ({ where, create, update }) => {
        const key = `${where.store_id_settings_group.store_id}:${where.store_id_settings_group.settings_group}`;
        const val = settings.has(key) ? update.settings : create.settings;
        settings.set(key, val);
        return { settings: val };
      },
    },
    store_pixel_connections: {
      findMany: async () => [{ store_id: store.id, status: 'active', last_event_at: new Date() }],
      updateMany: async () => ({ count: 1 }),
    },
    events: {
      findMany: async () => events,
      create: async ({ data }) => {
        events.push(data);
        return data;
      },
      createMany: async ({ data }) => {
        const items = Array.isArray(data) ? data : [];
        events.push(...items);
        return { count: items.length };
      },
      count: async () => events.length,
    },
    products: { findMany: async () => products },
    product_variants: { findMany: async () => variants },
    inventory_items: { findMany: async () => inventoryItems },
    inventory_levels: { findMany: async () => inventoryLevels },
    locations: { findMany: async () => locations },
    commerce_resource_records: {
      findMany: async ({ where }) => {
        if (where?.resource_id === 'content.redirects') {
          return redirects.map((r) => ({ payload: r }));
        }
        return [];
      },
    },
    intelligence_findings: {
      findMany: async () => [],
      count: async () => 0,
    },
    commerce_action_requests: { findMany: async () => [] },
    abandoned_carts: { findMany: async () => [] },
    organization_members: { findMany: async () => members },
    users: { findMany: async () => users },
    alert_queue: {
      create: async ({ data }) => {
        if (dedupeSet.has(data.dedupe_key)) {
          const err = new Error('Unique constraint');
          err.code = 'P2002';
          throw err;
        }
        dedupeSet.add(data.dedupe_key);
        alertQueue.push(data);
        return data;
      },
    },
    notifications: {
      createMany: async ({ data }) => {
        notifications.push(...data);
        return { count: data.length };
      },
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Detector Unit Tests
// ---------------------------------------------------------------------------

test('detectThemePublishRegression catches synthetic ATC failure immediately within 30m watch', () => {
  const now = new Date('2026-12-03T12:08:00.000Z');
  const incident = detectThemePublishRegression({
    store: makeStore(),
    themeGuard: {
      theme_id: '1999',
      theme_name: 'Dawn Holiday v4',
      previous_theme_id: '1888',
      previous_theme_name: 'Dawn Stable',
      published_at: '2026-12-03T12:02:00.000Z',
      watch_until: '2026-12-03T12:32:00.000Z',
    },
    recentPixelEvents: [],
    baselinePixelEvents: [],
    syntheticProbe: {
      status: 'rejected_422',
      add_status: 422,
      add_to_cart_ok: false,
      reason: 'PDP Add-to-Cart button disabled on /products/silk-dress',
      pdp_atc_broken: true,
      checked_at: '2026-12-03T12:03:00.000Z',
    },
    now,
  });

  assert.ok(incident);
  assert.equal(incident.type, INCIDENT_TYPES.THEME_PUBLISH_REGRESSION);
  assert.equal(incident.severity, 'critical');
  assert.match(incident.title, /Dawn Holiday v4/);
  assert.match(incident.summary, /Dawn Stable/);
});

test('detectThemePublishRegression catches mobile ATC collapse >50% after publish', () => {
  const now = new Date('2026-12-03T12:15:00.000Z');
  const publishedMs = Date.parse('2026-12-03T12:00:00.000Z');

  // Baseline: 50 mobile product viewers, 20 ATCs (40% mobile ATC rate)
  const baseline = [];
  for (let i = 0; i < 50; i += 1) {
    const sid = `base-${i}`;
    const ts = new Date(publishedMs - (i + 1) * 3600_000).toISOString();
    baseline.push({ event_type: 'PRODUCT_VIEW', session_id: sid, created_at: ts, payload: { device: 'mobile' } });
    if (i < 20) {
      baseline.push({ event_type: 'ADD_TO_CART', session_id: sid, created_at: ts, payload: { device: 'mobile' } });
    }
  }

  // Post-publish: 18 mobile product viewers, 0 ATCs (0% vs 40% baseline)
  const recent = [];
  for (let i = 0; i < 18; i += 1) {
    const sid = `post-${i}`;
    const ts = new Date(publishedMs + (i + 1) * 30_000).toISOString();
    recent.push({ event_type: 'PRODUCT_VIEW', session_id: sid, created_at: ts, payload: { device: 'mobile' } });
  }

  const incident = detectThemePublishRegression({
    store: makeStore(),
    themeGuard: {
      theme_id: '2001',
      theme_name: 'Winter Refresh',
      published_at: new Date(publishedMs).toISOString(),
      watch_until: new Date(publishedMs + 30 * 60_000).toISOString(),
    },
    recentPixelEvents: [...baseline, ...recent],
    baselinePixelEvents: baseline,
    now,
  });

  assert.ok(incident);
  assert.equal(incident.severity, 'critical');
  assert.equal(incident.evidence.mobile_views, 18);
  assert.equal(incident.evidence.mobile_atc_rate_pct, 0);
});

test('detectPaidAdBurn detects OOS paid clicks, 404 paid landings, and respects active redirects', () => {
  const now = new Date('2026-12-03T14:00:00.000Z');
  const paidLandings = [
    // 3 paid visitors on an OOS hero product
    ...['s1a', 's1b', 's1c'].map((sid) => ({
      event_type: 'PRODUCT_VIEW',
      session_id: sid,
      created_at: now.toISOString(),
      payload: {
        path: '/products/summer-linen-dress',
        is_paid_traffic: true,
        utm_source: 'facebook',
        utm_campaign: 'bfcm_scale',
        ad_click_platform: 'meta',
      },
    })),
    // 3 paid visitors on a 404 deleted URL
    ...['s2a', 's2b', 's2c'].map((sid) => ({
      event_type: 'PAGE_VIEW',
      session_id: sid,
      created_at: now.toISOString(),
      payload: {
        path: '/products/deleted-promo',
        page_not_found: true,
        is_paid_traffic: true,
        utm_source: 'google',
        ad_click_platform: 'google',
      },
    })),
    // 3 paid visitors on an old URL covered by an active redirect -> must NOT alert
    ...['s3a', 's3b', 's3c'].map((sid) => ({
      event_type: 'PAGE_VIEW',
      session_id: sid,
      created_at: now.toISOString(),
      payload: {
        path: '/products/old-redirected',
        page_not_found: false,
        is_paid_traffic: true,
        utm_source: 'tiktok',
        ad_click_platform: 'tiktok',
      },
    })),
  ];

  const incidents = detectPaidAdBurn({
    store: makeStore(),
    paidLandingEvents: paidLandings,
    catalogProducts: [
      { external_id: 'p1', name: 'Summer Linen Dress', slug: 'summer-linen-dress', status: 'active' },
    ],
    variants: [
      { external_id: 'v1', product_external_id: 'p1', title: 'S', available_for_sale: false, inventory_item_external_id: 'inv1' },
    ],
    inventoryItems: [{ external_id: 'inv1', tracked: true }],
    inventoryLevels: [{ inventory_item_external_id: 'inv1', location_external_id: 'loc1', quantities: { available: 0 } }],
    locations: [{ external_id: 'loc1', is_active: true }],
    redirects: [{ path: '/products/old-redirected', target: '/products/summer-linen-dress' }],
    now,
  });

  assert.equal(incidents.length, 2);
  const oos = incidents.find((i) => i.evidence.path === '/products/summer-linen-dress');
  const notFound = incidents.find((i) => i.evidence.path === '/products/deleted-promo');
  assert.ok(oos);
  assert.equal(oos.evidence.issue_kind, 'out_of_stock');
  assert.equal(oos.severity, 'critical');
  assert.ok(notFound);
  assert.equal(notFound.evidence.issue_kind, 'http_404');
  assert.ok(Array.isArray(notFound.recommended_actions));
});

test('detectCheckoutAndPaymentSpikes flags payment gateway failure and shipping/country alert spikes', () => {
  const now = new Date('2026-12-03T15:00:00.000Z');
  const baselineEvents = [];
  for (let i = 0; i < 20; i += 1) {
    const sid = `b-${i}`;
    baselineEvents.push({ event_type: 'CHECKOUT_STARTED', session_id: sid, created_at: '2026-12-02T10:00:00.000Z', payload: {} });
    baselineEvents.push({ event_type: 'PAYMENT_INFO_SUBMITTED', session_id: sid, created_at: '2026-12-02T10:01:00.000Z', payload: {} });
    if (i < 16) {
      baselineEvents.push({ event_type: 'PURCHASE_COMPLETED', session_id: sid, created_at: '2026-12-02T10:02:00.000Z', payload: {} });
    }
  }

  const recentEvents = [];
  for (let i = 0; i < 8; i += 1) {
    const sid = `r-${i}`;
    recentEvents.push({ event_type: 'CHECKOUT_STARTED', session_id: sid, created_at: now.toISOString(), payload: {} });
    recentEvents.push({ event_type: 'PAYMENT_INFO_SUBMITTED', session_id: sid, created_at: now.toISOString(), payload: {} });
    if (i < 6) {
      recentEvents.push({
        event_type: 'CHECKOUT_ALERT',
        session_id: sid,
        created_at: now.toISOString(),
        payload: {
          country: 'GB',
          alert_type: 'DELIVERY_ERROR',
          alert_target: 'shippingAddress.countryCode',
          alert_message: 'Shipping unavailable for GB',
        },
      });
    }
  }

  const incidents = detectCheckoutAndPaymentSpikes({
    store: makeStore(),
    recentEvents,
    baselineEvents,
    now,
  });

  assert.equal(incidents.length, 2);
  const pay = incidents.find((i) => i.type === INCIDENT_TYPES.PAYMENT_GATEWAY_SPIKE);
  const ship = incidents.find((i) => i.type === INCIDENT_TYPES.SHIPPING_STEP_SPIKE);
  assert.ok(pay);
  assert.equal(pay.severity, 'critical');
  assert.equal(pay.evidence.completed_60m, 0);
  assert.equal(pay.evidence.payment_submitted_60m, 8);
  assert.ok(ship);
  assert.equal(ship.evidence.affected_checkouts_60m, 6);
  assert.equal(ship.evidence.country, 'GB');
});

// ---------------------------------------------------------------------------
// 2. Delivery SSRF + Encryption + Channel Dispatch Tests
// ---------------------------------------------------------------------------

test('sanitizeAndBuildChannelUpdate enforces HTTPS/SSRF and masks stored secrets', async () => {
  await assert.rejects(
    () => sanitizeAndBuildChannelUpdate(null, {
      slack: { enabled: true, webhook_url: 'http://127.0.0.1:8080/hook' },
    }),
    (err) => err.code === 'INVALID_WEBHOOK_URL' && err.statusCode === 400,
  );

  await assert.rejects(
    () => sanitizeAndBuildChannelUpdate(null, {
      webhook: { enabled: true, url: 'https://internal.local/latest/meta-data' },
    }, {
      lookup: async () => [{ address: '169.254.169.254', family: 4 }],
    }),
    /public storefront|private/i,
  );

  const stored = await sanitizeAndBuildChannelUpdate(null, {
    severity_threshold: 'all',
    cooldown_minutes: 60,
    slack: { enabled: true, webhook_url: 'https://hooks.slack.com/services/T111/B222/secret123', channel_label: '#ops' },
    email: { enabled: true, recipients: ['founder@acme.com'] },
    webhook: { enabled: true, url: 'https://hooks.acme.example/watchdog', secret: 'whsec_topsecret' },
    whatsapp: { enabled: true, provider: 'meta', to_number: '+14155551234' },
  }, {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
  });

  const masked = maskChannelsForResponse(stored, {
    WHATSAPP_PHONE_NUMBER_ID: '123456',
    WHATSAPP_ACCESS_TOKEN: 'meta-token',
    RESEND_API_KEY: 're_test_key',
  });
  assert.equal(masked.slack.enabled, true);
  assert.equal(masked.slack.configured, true);
  assert.equal(JSON.stringify(masked).includes('secret123'), false);
  assert.equal(JSON.stringify(masked).includes('whsec_topsecret'), false);
  assert.equal(masked.whatsapp.configured, true);
  assert.equal(masked.whatsapp.to_masked, '+14••••234');
});

test('dispatchWatchdogIncident delivers across Slack, Email, signed Webhook, WhatsApp (Meta & Twilio) & In-App', async () => {
  const db = makeMemoryDb();
  const stored = await sanitizeAndBuildChannelUpdate(null, {
    slack: { enabled: true, webhook_url: 'https://hooks.slack.com/services/T1/B2/tok' },
    email: { enabled: true, recipients: ['ops@acme.com'] },
    webhook: { enabled: true, url: 'https://hooks.acme.example/revluma', secret: 'my-signing-secret' },
    whatsapp: { enabled: true, provider: 'meta', to_number: '+14155559999', phone_number_id: '998877', access_token: 'wa-secret' },
  }, {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
  });

  const requests = [];
  const emails = [];
  const fakeFetch = async (url, init) => {
    requests.push({ url, method: init.method, headers: init.headers, body: init.body });
    return { ok: true, status: 200, text: async () => 'ok' };
  };
  const fakeMailer = async (msg) => {
    emails.push(msg);
    return { provider: 'resend', messageId: 'msg-1' };
  };

  const incident = {
    id: 'inc-test-1',
    dedupe_key: 'paid_ad_burn:/products/silk:oos',
    type: INCIDENT_TYPES.PAID_AD_BURN_OOS_404,
    severity: 'critical',
    title: 'Paid Meta traffic hitting out-of-stock /products/silk',
    summary: '4 paid visitors landed on an out-of-stock variant.',
    detected_at: '2026-12-03T16:00:00.000Z',
    action_url: '/dashboard/watchdog',
    evidence: { path: '/products/silk' },
  };

  const result = await dispatchWatchdogIncident({
    db,
    organizationId: 'org-wd-1',
    store: makeStore(),
    incident,
    channelConfig: stored,
    env: { ...process.env, RESEND_API_KEY: 're_test' },
    fetchImpl: fakeFetch,
    sendMailImpl: fakeMailer,
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
  });

  assert.equal(result.receipts.in_app.status, 'delivered');
  assert.equal(result.receipts.slack.status, 'delivered');
  assert.equal(result.receipts.email.status, 'delivered');
  assert.equal(result.receipts.webhook.status, 'delivered');
  assert.equal(result.receipts.whatsapp.status, 'delivered');
  assert.equal(db._notifications.length, 1);
  assert.equal(emails.length, 1);
  assert.equal(requests.length, 3);

  const customHook = requests.find((r) => r.url === 'https://hooks.acme.example/revluma');
  assert.ok(customHook);
  const sigHeader = customHook.headers['X-Revluma-Signature'];
  const tsHeader = customHook.headers['X-Revluma-Timestamp'];
  const expectedSig = 'sha256=' + crypto.createHmac('sha256', 'my-signing-secret').update(`${tsHeader}.${customHook.body}`).digest('hex');
  assert.equal(sigHeader, expectedSig);

  // Also verify Twilio WhatsApp dispatch path
  const twilioStored = await sanitizeAndBuildChannelUpdate(null, {
    whatsapp: {
      enabled: true,
      provider: 'twilio',
      to_number: '+14155559999',
      from_number: '+14155238886',
      account_sid: 'AC1234567890',
      auth_token: 'twilio-secret',
    },
  });
  const twilioReqs = [];
  const twilioRes = await dispatchWatchdogIncident({
    db,
    organizationId: 'org-wd-1',
    store: makeStore(),
    incident: { ...incident, dedupe_key: 'twilio-check' },
    channelConfig: twilioStored,
    onlyExternal: true,
    fetchImpl: async (url, init) => {
      twilioReqs.push({ url, init });
      return { ok: true, status: 201 };
    },
  });
  assert.equal(twilioRes.receipts.whatsapp.status, 'delivered');
  assert.equal(twilioRes.receipts.whatsapp.provider, 'twilio');
  assert.match(twilioReqs[0].url, /api\.twilio\.com.*AC1234567890/);
});

// ---------------------------------------------------------------------------
// 3. End-to-End Webhook, Pixel Collect, & Watchdog Summary Integration Tests
// ---------------------------------------------------------------------------

test('handleThemePublishedWebhook + synthetic probe failure creates critical incident & acknowledges cleanly', async () => {
  const db = makeMemoryDb();
  const res = await handleThemePublishedWebhook({
    store: makeStore(),
    payload: { id: 8888, name: 'Black Friday Live' },
    occurredAt: new Date('2026-12-03T17:00:00.000Z'),
    now: new Date('2026-12-03T17:01:00.000Z'),
    db,
    probeImpl: async () => ({
      status: 'rejected_422',
      add_status: 422,
      add_to_cart_ok: false,
      reason: 'HTTP 422 on /cart/add.js',
      checked_at: '2026-12-03T17:01:00.000Z',
    }),
  });

  assert.equal(res.action, 'theme_publish_guard_armed');
  assert.equal(res.evaluation.active_count, 1);
  assert.equal(res.evaluation.incidents[0].type, INCIDENT_TYPES.THEME_PUBLISH_REGRESSION);
  assert.equal(db._notifications.length, 1);

  const summaryOpen = await getOrganizationWatchdog('org-wd-1', { db });
  assert.equal(summaryOpen.status, 'needs_attention');
  assert.equal(summaryOpen.live_watchdog.active_incidents.length, 1);

  const acked = await updateWatchdogIncidentStatus('store-wd-1', res.evaluation.incidents[0].id, 'acknowledged', { db });
  assert.equal(acked.status, 'acknowledged');

  const summary = await getOrganizationWatchdog('org-wd-1', { db });
  assert.equal(summary.live_watchdog.active_incidents.length, 1);
  assert.equal(summary.live_watchdog.active_incidents[0].status, 'acknowledged');
  assert.equal(summary.live_watchdog.theme_publish_guard.theme_name, 'Black Friday Live');
  assert.equal(summary.pixel.connected, true);
});

test('POST pixel/collect syncRealtime fires real-time Watchdog Paid Ad-Burn alert on 404 landing', async () => {
  const store = makeStore();
  const db = makeMemoryDb({ store });
  const trackingKey = createStoreTrackingKey(store.id);
  const now = new Date('2026-12-03T18:00:00.000Z');
  const collect = makeCollect({
    db,
    now: () => now,
    syncRealtime: true,
    onPixelBatch: async (ctx) => evaluateStoreWatchdog({ store: ctx.store, db, now }),
  });

  const fakeReq = {
    body: {
      k: trackingKey,
      events: [
        {
          id: 'ev-404-1',
          name: 'page_viewed',
          ts: now.toISOString(),
          sid: 'sess-fb-1',
          clientId: 'client-fb-1',
          ctx: {
            url: 'https://acme-test.myshopify.com/products/flash-drop?utm_source=facebook&utm_medium=paid_social&fbclid=fb.1.1234',
            title: '404 Not Found — Acme Test',
            ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
          },
        },
        {
          id: 'ev-404-2',
          name: 'page_viewed',
          ts: now.toISOString(),
          sid: 'sess-fb-2',
          clientId: 'client-fb-2',
          ctx: {
            url: 'https://acme-test.myshopify.com/products/flash-drop?utm_source=facebook&utm_medium=paid_social&fbclid=fb.1.5678',
            title: '404 Not Found — Acme Test',
            ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
          },
        },
      ],
    },
  };

  let statusCode = null;
  let body = null;
  const fakeRes = {
    set: () => {},
    status: (code) => {
      statusCode = code;
      return {
        json: (payload) => {
          body = payload;
        },
      };
    },
  };

  await collect(fakeReq, fakeRes);

  assert.equal(statusCode, 202);
  assert.equal(body.accepted, 2);

  const summary = await getOrganizationWatchdog('org-wd-1', { db });
  assert.equal(summary.live_watchdog.active_incidents.length, 1);
  assert.equal(summary.live_watchdog.active_incidents[0].type, INCIDENT_TYPES.PAID_AD_BURN_OOS_404);
  assert.equal(db._notifications.length, 1);

  // Verify auto-resolution once traffic clears in a later 60m window
  const later = new Date(now.getTime() + 90 * 60_000);
  const cleanEval = await evaluateStoreWatchdog({ store, db, now: later });
  assert.equal(cleanEval.active_count, 0);
  assert.equal(cleanEval.incidents[0].status, 'resolved');
});

test('dispatchWatchdogIncident respects critical-only severity threshold', async () => {
  const db = makeMemoryDb();
  const res = await dispatchWatchdogIncident({
    db,
    organizationId: 'org-wd-1',
    store: makeStore(),
    incident: {
      id: 'inc-high-only',
      dedupe_key: 'high-only',
      type: INCIDENT_TYPES.SHIPPING_STEP_SPIKE,
      severity: 'high',
      title: 'High-severity shipping spike',
      summary: 'Minor checkouts spike',
      detected_at: new Date().toISOString(),
    },
    channelConfig: { severity_threshold: 'critical' },
  });
  assert.equal(res.skipped, 'below_severity_threshold');
  assert.equal(db._notifications.length, 0);
});
