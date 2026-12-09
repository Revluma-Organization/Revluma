'use strict';

/**
 * Pure, deterministic real-time incident detectors for Move 2
 * ("Checkout & Ad-Burn Watchdog").
 *
 * No database or network I/O here — every function accepts already-loaded
 * events/catalog rows and returns structured Watchdog Incident objects or null.
 */

const INCIDENT_TYPES = Object.freeze({
  THEME_PUBLISH_REGRESSION: 'theme_publish_regression',
  PAID_AD_BURN_OOS_404: 'paid_ad_burn_oos_404',
  PAYMENT_GATEWAY_SPIKE: 'payment_gateway_spike',
  SHIPPING_STEP_SPIKE: 'shipping_step_spike',
});

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

const round = (v, d = 1) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
const pct = (num, den, d = 1) => (den > 0 ? round((num / den) * 100, d) : null);

function toMs(value) {
  if (!value) return NaN;
  return value instanceof Date ? value.getTime() : Date.parse(String(value));
}

function eventVisitorKey(ev) {
  return String(ev?.session_id || ev?.anonymous_id || ev?.source_event_id || '');
}

function eventCheckoutKey(ev) {
  const p = ev?.payload || {};
  return String(p.checkout_token_hash || ev?.session_id || ev?.source_event_id || '');
}

function normalizePathKey(path) {
  const raw = String(path || '').trim();
  if (!raw) return '/';
  const cleaned = raw.split(/[?#]/)[0].toLowerCase().replace(/\/+$/, '');
  return cleaned || '/';
}

function extractProductHandleFromPath(path) {
  const m = /^\/(?:[a-z]{2}(?:-[a-z]{2,4})?\/)?products\/([a-z0-9._-]+)/i.exec(normalizePathKey(path));
  return m ? m[1].toLowerCase() : null;
}

function formatAdPlatform(payload = {}) {
  const raw = String(payload.ad_click_platform || payload.utm_source || '').toLowerCase();
  if (!raw) return 'Paid Ads';
  if (['meta', 'facebook', 'fb', 'ig', 'instagram'].includes(raw)) return 'Meta';
  if (raw.includes('tiktok')) return 'TikTok';
  if (['google', 'google_ads', 'adwords'].includes(raw)) return 'Google';
  if (raw.includes('pinterest')) return 'Pinterest';
  if (raw.includes('snap')) return 'Snapchat';
  if (raw.includes('microsoft') || raw.includes('bing')) return 'Microsoft';
  return raw.slice(0, 24);
}

// ---------------------------------------------------------------------------
// 1. Post-Theme-Publish Guard (30-min watch window + synthetic ATC check)
// ---------------------------------------------------------------------------

function detectThemePublishRegression({
  store,
  themeGuard = null,
  recentPixelEvents = [],
  baselinePixelEvents = [],
  syntheticProbe = null,
  now = new Date(),
} = {}) {
  if (!store?.id || !themeGuard?.published_at) return null;
  const publishedMs = toMs(themeGuard.published_at);
  if (!Number.isFinite(publishedMs)) return null;
  const nowMs = now.getTime();
  const watchUntilMs = themeGuard.watch_until ? toMs(themeGuard.watch_until) : publishedMs + 35 * MINUTE_MS;
  if (nowMs < publishedMs - 5000 || nowMs > watchUntilMs) return null;

  const elapsedMinutes = Math.max(1, Math.round((nowMs - publishedMs) / MINUTE_MS));

  const summarizeMobileFunnel = (events) => {
    const viewSessions = new Set();
    const atcSessions = new Set();
    const checkoutSessions = new Set();
    const extErrors = [];
    const checkoutAlerts = [];
    for (const ev of events || []) {
      const p = ev?.payload || {};
      const key = eventVisitorKey(ev);
      const isMobile = p.device === 'mobile';
      if (isMobile && (ev.event_type === 'PAGE_VIEW' || ev.event_type === 'PRODUCT_VIEW')) {
        if (key) viewSessions.add(key);
      }
      if (isMobile && ev.event_type === 'ADD_TO_CART') {
        if (key) atcSessions.add(key);
      }
      if (isMobile && ev.event_type === 'CHECKOUT_STARTED') {
        if (key) checkoutSessions.add(key);
      }
      if (ev.event_type === 'CHECKOUT_EXTENSION_ERROR') extErrors.push(ev);
      if (ev.event_type === 'CHECKOUT_ALERT') checkoutAlerts.push(ev);
    }
    return {
      mobileViews: viewSessions.size,
      mobileAdds: atcSessions.size,
      mobileCheckoutStarts: checkoutSessions.size,
      extErrors,
      checkoutAlerts,
    };
  };

  const postEvents = (recentPixelEvents || []).filter((ev) => toMs(ev.created_at) >= publishedMs);
  const preEvents = (baselinePixelEvents || []).filter((ev) => toMs(ev.created_at) < publishedMs);

  const post = summarizeMobileFunnel(postEvents);
  const base = summarizeMobileFunnel(preEvents);

  const postAtcRate = post.mobileViews > 0 ? post.mobileAdds / post.mobileViews : null;
  const baseAtcRate = base.mobileViews > 0 ? base.mobileAdds / base.mobileViews : null;
  const postCheckoutRate = post.mobileViews > 0 ? post.mobileCheckoutStarts / post.mobileViews : null;
  const baseCheckoutRate = base.mobileViews > 0 ? base.mobileCheckoutStarts / base.mobileViews : null;

  const probeMatchesPublish = Boolean(
    syntheticProbe &&
    syntheticProbe.checked_at &&
    toMs(syntheticProbe.checked_at) >= publishedMs - MINUTE_MS,
  );
  const syntheticFailed = Boolean(
    probeMatchesPublish &&
    (
      ['rejected_422', 'bot_challenge', 'error', 'stale_cart_state', 'requires_selling_plan', 'failed'].includes(syntheticProbe.status) ||
      syntheticProbe.pdp_atc_broken === true ||
      syntheticProbe.add_to_cart_ok === false
    ),
  );

  const mobileAtcDropped = Boolean(
    post.mobileViews >= 15 &&
    base.mobileViews >= 40 &&
    baseAtcRate !== null &&
    baseAtcRate >= 0.03 &&
    postAtcRate !== null &&
    postAtcRate <= baseAtcRate * 0.55,
  );

  const mobileCheckoutDropped = Boolean(
    post.mobileViews >= 15 &&
    base.mobileViews >= 40 &&
    baseCheckoutRate !== null &&
    baseCheckoutRate >= 0.015 &&
    postCheckoutRate !== null &&
    postCheckoutRate <= baseCheckoutRate * 0.55,
  );

  const extensionSpike = post.extErrors.length >= 3;

  if (!syntheticFailed && !mobileAtcDropped && !mobileCheckoutDropped && !extensionSpike) {
    return null;
  }

  const reasons = [];
  if (syntheticFailed) {
    reasons.push(`synthetic Add-to-Cart probe failed (${syntheticProbe.status}${syntheticProbe.add_status ? ` HTTP ${syntheticProbe.add_status}` : ''})`);
  }
  if (mobileAtcDropped) {
    reasons.push(`mobile add-to-cart dropped from ${pct(base.mobileAdds, base.mobileViews)}% to ${pct(post.mobileAdds, post.mobileViews)}% across ${post.mobileViews} mobile sessions`);
  }
  if (mobileCheckoutDropped) {
    reasons.push(`mobile checkout starts dropped from ${pct(base.mobileCheckoutStarts, base.mobileViews)}% to ${pct(post.mobileCheckoutStarts, post.mobileViews)}%`);
  }
  if (extensionSpike) {
    reasons.push(`${post.extErrors.length} UI extension errors fired within ${elapsedMinutes}m of publish`);
  }

  const extCountByApp = new Map();
  for (const err of post.extErrors) {
    const app = String(err?.payload?.extension_app || err?.payload?.extension_name || 'Theme/Checkout Extension');
    extCountByApp.set(app, (extCountByApp.get(app) || 0) + 1);
  }
  const topExtApp = [...extCountByApp.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;

  const themeName = themeGuard.theme_name || 'Published Theme';
  const prevThemeName = themeGuard.previous_theme_name || null;
  const shopDomain = store.shop_domain || '';
  const shopAdminThemesUrl = shopDomain ? `https://${shopDomain}/admin/themes` : null;

  const isCritical = syntheticFailed || mobileAtcDropped || mobileCheckoutDropped || post.extErrors.length >= 5;
  const title = syntheticFailed
    ? `Theme "${themeName}" failed live Add-to-Cart check right after publish`
    : mobileAtcDropped
      ? `Theme "${themeName}" caused sharp mobile Add-to-Cart drop (${elapsedMinutes}m post-publish)`
      : mobileCheckoutDropped
        ? `Theme "${themeName}" cut mobile checkout starts (${elapsedMinutes}m post-publish)`
        : `UI extension errors spiked after publishing "${themeName}"`;

  return {
    id: `inc_theme_${themeGuard.theme_id || publishedMs}`,
    dedupe_key: `${INCIDENT_TYPES.THEME_PUBLISH_REGRESSION}:${store.id}:${themeGuard.theme_id || publishedMs}`,
    type: INCIDENT_TYPES.THEME_PUBLISH_REGRESSION,
    category: 'theme_publish_guard',
    severity: isCritical ? 'critical' : 'high',
    status: 'open',
    title,
    summary: `Detected ${elapsedMinutes}m after publishing "${themeName}"${prevThemeName ? ` (replacing "${prevThemeName}")` : ''}: ${reasons.join('; ')}.`,
    detected_at: now.toISOString(),
    action_url: '/dashboard/watchdog',
    evidence: {
      theme_id: themeGuard.theme_id || null,
      theme_name: themeName,
      previous_theme_id: themeGuard.previous_theme_id || null,
      previous_theme_name: prevThemeName,
      published_at: new Date(publishedMs).toISOString(),
      minutes_since_publish: elapsedMinutes,
      mobile_views: post.mobileViews,
      mobile_adds: post.mobileAdds,
      mobile_checkout_starts: post.mobileCheckoutStarts,
      mobile_atc_rate_pct: pct(post.mobileAdds, post.mobileViews),
      baseline_mobile_atc_rate_pct: pct(base.mobileAdds, base.mobileViews),
      mobile_checkout_rate_pct: pct(post.mobileCheckoutStarts, post.mobileViews),
      baseline_mobile_checkout_rate_pct: pct(base.mobileCheckoutStarts, base.mobileViews),
      extension_errors: post.extErrors.length,
      top_extension_app: topExtApp,
      synthetic_probe: probeMatchesPublish ? {
        status: syntheticProbe.status,
        add_status: syntheticProbe.add_status ?? null,
        cart_verified: Boolean(syntheticProbe.cart_verified),
        reason: syntheticProbe.reason || null,
      } : null,
    },
    recommended_actions: [
      ...(shopAdminThemesUrl ? [{
        kind: 'open_shopify_themes',
        label: prevThemeName ? `Roll back to "${prevThemeName}" in Shopify` : 'Open Shopify Theme Library to roll back',
        url: shopAdminThemesUrl,
      }] : []),
      {
        kind: 'run_synthetic_atc',
        label: 'Re-run synthetic Add-to-Cart probe',
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// 2. Paid Ad-Burn on Out-of-Stock / 404 / Draft URLs
// ---------------------------------------------------------------------------

function buildOutOfStockIndex({
  catalogProducts = [],
  variants = [],
  inventoryItems = [],
  inventoryLevels = [],
  locations = [],
}) {
  const productsById = new Map();
  const productsByHandle = new Map();
  for (const p of catalogProducts || []) {
    if (!p) continue;
    const extId = String(p.external_id || '');
    const handle = typeof p.slug === 'string' ? p.slug.trim().toLowerCase() : '';
    const record = {
      external_id: extId,
      name: String(p.name || p.title || handle || 'Product'),
      status: String(p.status || 'unknown').toLowerCase(),
      handle,
    };
    if (extId) productsById.set(extId, record);
    if (handle) productsByHandle.set(handle, record);
  }

  const inactiveLocations = new Set(
    (locations || []).filter((l) => l && l.is_active === false).map((l) => String(l.external_id)),
  );
  const itemById = new Map((inventoryItems || []).map((i) => [String(i.external_id), i]));

  // Aggregate tracked inventory availability per inventory_item_external_id across active locations
  const levelStatsByItem = new Map();
  for (const row of inventoryLevels || []) {
    const itemId = String(row?.inventory_item_external_id || '');
    if (!itemId) continue;
    if (inactiveLocations.has(String(row.location_external_id || ''))) continue;
    const q = row?.quantities && typeof row.quantities === 'object' ? row.quantities : {};
    const avail = q.available === null || q.available === undefined || q.available === '' ? NaN : Number(q.available);
    if (!Number.isFinite(avail)) continue;
    const entry = levelStatsByItem.get(itemId) || { known: 0, positive: 0, totalAvailable: 0 };
    entry.known += 1;
    if (avail > 0) entry.positive += 1;
    entry.totalAvailable += Math.max(0, avail);
    levelStatsByItem.set(itemId, entry);
  }

  const variantsByProduct = new Map();
  const variantAvailabilityById = new Map();

  for (const v of variants || []) {
    if (!v) continue;
    const pid = String(v.product_external_id || '');
    const vid = String(v.external_id || '');
    const itemId = v.inventory_item_external_id ? String(v.inventory_item_external_id) : null;
    const item = itemId ? itemById.get(itemId) : null;
    const levelStats = itemId ? levelStatsByItem.get(itemId) : null;

    let outOfStock = false;
    if (v.available_for_sale === false) {
      outOfStock = true;
    } else if (
      item &&
      item.tracked === true &&
      levelStats &&
      levelStats.known > 0 &&
      levelStats.positive === 0 &&
      String(v.inventory_policy || '').toUpperCase() !== 'CONTINUE'
    ) {
      outOfStock = true;
    }

    const enriched = {
      external_id: vid,
      product_external_id: pid,
      title: String(v.title || 'Default Title'),
      outOfStock,
      availableQty: levelStats ? levelStats.totalAvailable : null,
    };
    if (vid) variantAvailabilityById.set(vid, enriched);
    if (pid) {
      if (!variantsByProduct.has(pid)) variantsByProduct.set(pid, []);
      variantsByProduct.get(pid).push(enriched);
    }
  }

  return { productsById, productsByHandle, variantsByProduct, variantAvailabilityById };
}

function detectPaidAdBurn({
  store,
  paidLandingEvents = [],
  catalogProducts = [],
  variants = [],
  inventoryItems = [],
  inventoryLevels = [],
  locations = [],
  redirects = [],
  confirmed404Paths = new Set(),
  now = new Date(),
} = {}) {
  if (!store?.id || !Array.isArray(paidLandingEvents) || paidLandingEvents.length === 0) return [];
  const windowStartMs = now.getTime() - 60 * MINUTE_MS;
  const relevant = paidLandingEvents.filter((ev) => {
    const ms = toMs(ev?.created_at);
    const p = ev?.payload || {};
    return Number.isFinite(ms) && ms >= windowStartMs && Boolean(p.is_paid_traffic);
  });
  if (!relevant.length) return [];

  const index = buildOutOfStockIndex({ catalogProducts, variants, inventoryItems, inventoryLevels, locations });
  const redirectSet = new Set((redirects || []).map((r) => normalizePathKey(r.path)).filter(Boolean));
  const confirmedSet = confirmed404Paths instanceof Set
    ? new Set([...confirmed404Paths].map(normalizePathKey))
    : new Set();

  const buckets = new Map();
  for (const ev of relevant) {
    const p = ev.payload || {};
    const path = normalizePathKey(p.path);
    if (!buckets.has(path)) {
      buckets.set(path, {
        path,
        visitors: new Set(),
        hits: 0,
        sources: new Map(),
        campaigns: new Map(),
        variantIds: new Set(),
        sawPageNotFound: false,
        latestAt: 0,
      });
    }
    const b = buckets.get(path);
    b.hits += 1;
    const vk = eventVisitorKey(ev);
    if (vk) b.visitors.add(vk);
    const src = formatAdPlatform(p);
    b.sources.set(src, (b.sources.get(src) || 0) + 1);
    if (p.utm_campaign) b.campaigns.set(String(p.utm_campaign), (b.campaigns.get(String(p.utm_campaign)) || 0) + 1);
    if (p.landing_variant_id) b.variantIds.add(String(p.landing_variant_id));
    if (p.variant_id) b.variantIds.add(String(p.variant_id));
    if (p.page_not_found === true) b.sawPageNotFound = true;
    b.latestAt = Math.max(b.latestAt, toMs(ev.created_at) || now.getTime());
  }

  const incidents = [];
  for (const b of buckets.values()) {
    const handle = extractProductHandleFromPath(b.path);
    const product = handle ? index.productsByHandle.get(handle) : null;
    let issueKind = null;
    let issueDetail = '';

    if (b.sawPageNotFound || confirmedSet.has(b.path)) {
      issueKind = 'http_404';
      issueDetail = 'landing URL returned HTTP 404 / Not Found';
    } else if (handle && !product && !redirectSet.has(b.path) && index.productsByHandle.size > 0) {
      issueKind = 'missing_product';
      issueDetail = `product handle "${handle}" is not in active catalog and has no URL redirect`;
    } else if (product && product.status !== 'active' && !redirectSet.has(b.path)) {
      issueKind = 'draft_or_archived';
      issueDetail = `product "${product.name}" is ${product.status} (unavailable to buyers)`;
    } else if (product && product.status === 'active') {
      const prodVariants = index.variantsByProduct.get(product.external_id) || [];
      if (prodVariants.length > 0 && prodVariants.every((v) => v.outOfStock)) {
        issueKind = 'out_of_stock';
        issueDetail = `all ${prodVariants.length} variants of "${product.name}" are out of stock`;
      } else {
        for (const vid of b.variantIds) {
          const targeted = index.variantAvailabilityById.get(vid);
          if (targeted && targeted.outOfStock) {
            issueKind = 'sold_out_variant';
            issueDetail = `targeted hero variant "${targeted.title}" of "${product.name}" is sold out`;
            break;
          }
        }
      }
    }

    if (!issueKind) continue;
    const uniqueVisitors = b.visitors.size || b.hits;
    // Fast trigger: >= 2 unique paid visitors or >= 3 paid clicks in 60 minutes
    if (uniqueVisitors < 2 && b.hits < 3) continue;

    const topSource = [...b.sources.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 'Paid Ads';
    const topCampaign = [...b.campaigns.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    const isCritical = uniqueVisitors >= 5 || (['http_404', 'out_of_stock'].includes(issueKind) && uniqueVisitors >= 3);

    const actionList = [];
    if (['http_404', 'missing_product', 'draft_or_archived'].includes(issueKind) && b.path.startsWith('/')) {
      actionList.push({
        kind: 'url_redirect_create',
        label: `Redirect ${b.path} -> /collections/all`,
        preview_payload: {
          action_type: 'url_redirect_create',
          store_id: store.id,
          path: b.path,
          target: '/collections/all',
        },
      });
    }
    if (store.shop_domain) {
      actionList.push({
        kind: 'open_shopify_product',
        label: product ? `Inspect "${product.name}" in Shopify` : 'Inspect URL Redirects in Shopify',
        url: product?.external_id
          ? `https://${store.shop_domain}/admin/products/${product.external_id}`
          : `https://${store.shop_domain}/admin/redirects`,
      });
    }

    const labelVerb = issueKind === 'http_404' || issueKind === 'missing_product'
      ? '404 / dead URL'
      : issueKind === 'draft_or_archived'
        ? `${product.status} product URL`
        : 'sold-out hero product';

    incidents.push({
      id: `inc_adburn_${b.path.replace(/[^a-z0-9]+/gi, '_').slice(0, 40)}`,
      dedupe_key: `${INCIDENT_TYPES.PAID_AD_BURN_OOS_404}:${store.id}:${b.path}`,
      type: INCIDENT_TYPES.PAID_AD_BURN_OOS_404,
      category: 'paid_ad_burn',
      severity: isCritical ? 'critical' : 'high',
      status: 'open',
      title: `Paid ${topSource} ads hitting ${labelVerb}: ${b.path}`,
      summary: `${uniqueVisitors} paid shopper session(s) (${b.hits} clicks) from ${topSource}${topCampaign ? ` (campaign: ${topCampaign})` : ''} landed on ${b.path} in the last 60m — ${issueDetail}.`,
      detected_at: now.toISOString(),
      action_url: '/dashboard/watchdog',
      evidence: {
        path: b.path,
        issue_kind: issueKind,
        top_source: topSource,
        utm_campaign: topCampaign,
        paid_sessions_60m: uniqueVisitors,
        paid_hits_60m: b.hits,
        product_id: product?.external_id || null,
        product_name: product?.name || null,
        product_status: product?.status || null,
        sources: Object.fromEntries(b.sources),
      },
      recommended_actions: actionList,
    });
  }

  return incidents
    .sort((a, b) => (b.evidence.paid_sessions_60m - a.evidence.paid_sessions_60m) || a.id.localeCompare(b.id))
    .slice(0, 5);
}

// ---------------------------------------------------------------------------
// 3. Payment Gateway Collapse & Shipping-Step / Country Alert Spike
// ---------------------------------------------------------------------------

function summarizeCheckoutWindow(events) {
  const byCheckout = new Map();
  const alertsByBucket = new Map();
  const paymentAlerts = new Set();

  for (const ev of events || []) {
    const p = ev?.payload || {};
    const ckey = eventCheckoutKey(ev);
    if (!ckey) continue;
    if (!byCheckout.has(ckey)) {
      byCheckout.set(ckey, {
        started: false,
        shipping: false,
        payment: false,
        completed: false,
        country: null,
        gateway: null,
      });
    }
    const c = byCheckout.get(ckey);
    if (p.country) c.country = p.country;
    if (p.payment_gateway) c.gateway = p.payment_gateway;

    if (ev.event_type === 'CHECKOUT_STARTED') c.started = true;
    if (ev.event_type === 'CHECKOUT_STEP' && p.step === 'shipping') c.shipping = true;
    if (ev.event_type === 'PAYMENT_INFO_SUBMITTED') {
      c.shipping = true;
      c.payment = true;
    }
    if (ev.event_type === 'PURCHASE_COMPLETED') {
      c.started = true;
      c.shipping = true;
      c.payment = true;
      c.completed = true;
    }

    if (ev.event_type === 'CHECKOUT_ALERT' || ev.event_type === 'CHECKOUT_EXTENSION_ERROR') {
      const alertType = ev.event_type === 'CHECKOUT_EXTENSION_ERROR'
        ? 'EXTENSION_ERROR'
        : String(p.alert_type || 'CHECKOUT_ERROR').toUpperCase();
      const country = p.country || c.country || 'ALL';
      if (['PAYMENT_ERROR', 'CHECKOUT_ERROR'].includes(alertType)) {
        paymentAlerts.add(ckey);
      }
      if (['DELIVERY_ERROR', 'INVENTORY_ERROR', 'CHECKOUT_ERROR', 'MERCHANDISE_ERROR', 'EXTENSION_ERROR'].includes(alertType)) {
        const bKey = `${country}:${alertType}`;
        if (!alertsByBucket.has(bKey)) {
          alertsByBucket.set(bKey, {
            country,
            alertType,
            checkouts: new Set(),
            sampleMessage: p.alert_message || p.error_message || null,
            sampleTarget: p.alert_target || p.extension_target || null,
          });
        }
        const bucket = alertsByBucket.get(bKey);
        bucket.checkouts.add(ckey);
        if (!bucket.sampleMessage && (p.alert_message || p.error_message)) {
          bucket.sampleMessage = p.alert_message || p.error_message;
        }
      }
    }
  }

  let started = 0;
  let shipping = 0;
  let payment = 0;
  let completed = 0;
  const countries = new Map();
  const gateways = new Map();

  for (const c of byCheckout.values()) {
    if (c.started) started += 1;
    if (c.shipping) shipping += 1;
    if (c.payment) payment += 1;
    if (c.completed) completed += 1;
    if (c.country && c.payment) {
      const entry = countries.get(c.country) || { payment: 0, completed: 0 };
      entry.payment += 1;
      if (c.completed) entry.completed += 1;
      countries.set(c.country, entry);
    }
    if (c.gateway && c.completed) {
      gateways.set(c.gateway, (gateways.get(c.gateway) || 0) + 1);
    }
  }

  return {
    started,
    shipping,
    payment,
    completed,
    paymentAlertsCount: paymentAlerts.size,
    alertsByBucket,
    countries,
    gateways,
  };
}

function detectCheckoutAndPaymentSpikes({
  store,
  recentEvents = [],
  baselineEvents = [],
  now = new Date(),
} = {}) {
  if (!store?.id) return [];
  const window60StartMs = now.getTime() - 60 * MINUTE_MS;
  const recent = (recentEvents || []).filter((ev) => toMs(ev?.created_at) >= window60StartMs);
  const baseline = (baselineEvents || []).filter((ev) => toMs(ev?.created_at) < window60StartMs);

  const cur = summarizeCheckoutWindow(recent);
  const base = summarizeCheckoutWindow(baseline);
  const incidents = [];

  // A. Payment Gateway / Payment-to-Completion Collapse
  const curPayRate = cur.payment > 0 ? cur.completed / cur.payment : null;
  const basePayRate = base.payment > 0 ? base.completed / base.payment : null;

  const paymentCollapsedRelative = Boolean(
    cur.payment >= 5 &&
    base.payment >= 15 &&
    basePayRate !== null &&
    basePayRate >= 0.45 &&
    curPayRate !== null &&
    curPayRate <= basePayRate * 0.5 &&
    (basePayRate - curPayRate) >= 0.25,
  );
  const paymentCollapsedZero = Boolean(
    cur.payment >= 5 &&
    cur.completed === 0 &&
    (base.payment === 0 || (basePayRate !== null && basePayRate >= 0.40)),
  );
  const paymentAlertSpike = cur.paymentAlertsCount >= 3;

  if (paymentCollapsedRelative || paymentCollapsedZero || paymentAlertSpike) {
    const worstCountry = [...cur.countries.entries()]
      .filter(([, v]) => v.payment >= 3)
      .sort((a, b) => (a[1].completed / a[1].payment) - (b[1].completed / b[1].payment))[0] || null;
    const isCritical = (cur.payment >= 8 && curPayRate !== null && curPayRate < 0.25) || cur.paymentAlertsCount >= 5;

    const rateLine = curPayRate !== null
      ? `Payment completion dropped to ${pct(cur.completed, cur.payment)}% (${cur.completed}/${cur.payment} checkouts in 60m${basePayRate !== null ? ` vs ${pct(base.completed, base.payment)}% baseline` : ''})`
      : `${cur.paymentAlertsCount} checkouts hit payment errors in 60m`;

    incidents.push({
      id: `inc_payment_spike_${store.id}`,
      dedupe_key: `${INCIDENT_TYPES.PAYMENT_GATEWAY_SPIKE}:${store.id}:current`,
      type: INCIDENT_TYPES.PAYMENT_GATEWAY_SPIKE,
      category: 'payment_gateway_guard',
      severity: isCritical ? 'critical' : 'high',
      status: 'open',
      title: `Payment completion crash: ${pct(cur.completed, cur.payment) ?? 0}% completing in last 60m`,
      summary: `${rateLine}${cur.paymentAlertsCount > 0 ? `; ${cur.paymentAlertsCount} payment error alerts` : ''}${worstCountry ? `; sharpest impact in ${worstCountry[0]} (${worstCountry[1].completed}/${worstCountry[1].payment})` : ''}.`,
      detected_at: now.toISOString(),
      action_url: '/dashboard/watchdog',
      evidence: {
        payment_submitted_60m: cur.payment,
        completed_60m: cur.completed,
        payment_completion_rate_pct: pct(cur.completed, cur.payment),
        baseline_payment_submitted: base.payment,
        baseline_completed: base.completed,
        baseline_payment_completion_rate_pct: pct(base.completed, base.payment),
        payment_alerts_60m: cur.paymentAlertsCount,
        worst_country: worstCountry ? worstCountry[0] : null,
      },
      recommended_actions: [
        ...(store.shop_domain ? [{
          kind: 'open_shopify_payments',
          label: 'Inspect Shopify Payments & Gateways',
          url: `https://${store.shop_domain}/admin/settings/payments`,
        }] : []),
        {
          kind: 'run_synthetic_atc',
          label: 'Verify live checkout handoff now',
        },
      ],
    });
  }

  // B. Country / Shipping-Step Alert Surge or Shipping Dropoff
  const spikedBuckets = [...cur.alertsByBucket.values()]
    .filter((b) => b.checkouts.size >= 3)
    .sort((a, b) => b.checkouts.size - a.checkouts.size);

  const curShipRate = cur.shipping > 0 ? Math.min(1, cur.payment / cur.shipping) : null;
  const baseShipRate = base.shipping > 0 ? Math.min(1, base.payment / base.shipping) : null;
  const shippingStepCollapsed = Boolean(
    cur.shipping >= 6 &&
    base.shipping >= 15 &&
    baseShipRate !== null &&
    baseShipRate >= 0.40 &&
    curShipRate !== null &&
    curShipRate <= baseShipRate * 0.5 &&
    (baseShipRate - curShipRate) >= 0.25,
  );

  if (spikedBuckets.length > 0) {
    const top = spikedBuckets[0];
    const countryLabel = top.country !== 'ALL' ? ` in ${top.country}` : '';
    const isCritical = top.checkouts.size >= 5 || top.alertType === 'DELIVERY_ERROR';
    incidents.push({
      id: `inc_shipping_alert_${top.country}_${top.alertType}`,
      dedupe_key: `${INCIDENT_TYPES.SHIPPING_STEP_SPIKE}:${store.id}:${top.country}:${top.alertType}`,
      type: INCIDENT_TYPES.SHIPPING_STEP_SPIKE,
      category: 'shipping_checkout_guard',
      severity: isCritical ? 'critical' : 'high',
      status: 'open',
      title: `Checkout ${top.alertType.toLowerCase().replace(/_/g, ' ')} surge${countryLabel} (${top.checkouts.size} checkouts/hr)`,
      summary: `${top.checkouts.size} distinct checkouts${countryLabel} displayed ${top.alertType}${top.sampleMessage ? ` ("${top.sampleMessage}")` : ''} in the last 60 minutes before shoppers bounced.`,
      detected_at: now.toISOString(),
      action_url: '/dashboard/watchdog',
      evidence: {
        country: top.country,
        alert_type: top.alertType,
        affected_checkouts_60m: top.checkouts.size,
        sample_message: top.sampleMessage,
        sample_target: top.sampleTarget,
        shipping_reached_60m: cur.shipping,
        payment_submitted_60m: cur.payment,
      },
      recommended_actions: [
        ...(store.shop_domain ? [{
          kind: 'open_shopify_shipping',
          label: 'Check Shipping Zones & Rates in Shopify',
          url: `https://${store.shop_domain}/admin/settings/shipping`,
        }] : []),
      ],
    });
  } else if (shippingStepCollapsed) {
    incidents.push({
      id: `inc_shipping_step_drop_${store.id}`,
      dedupe_key: `${INCIDENT_TYPES.SHIPPING_STEP_SPIKE}:${store.id}:ALL:STEP_DROP`,
      type: INCIDENT_TYPES.SHIPPING_STEP_SPIKE,
      category: 'shipping_checkout_guard',
      severity: 'high',
      status: 'open',
      title: `Shipping-to-payment step dropped to ${pct(cur.payment, cur.shipping)}% in last 60m`,
      summary: `Only ${cur.payment} of ${cur.shipping} checkouts reaching shipping continued to payment (${pct(cur.payment, cur.shipping)}% vs ${pct(base.payment, base.shipping)}% 7-day baseline).`,
      detected_at: now.toISOString(),
      action_url: '/dashboard/watchdog',
      evidence: {
        country: 'ALL',
        alert_type: 'SHIPPING_STEP_DROP',
        shipping_reached_60m: cur.shipping,
        payment_submitted_60m: cur.payment,
        shipping_to_payment_pct: pct(cur.payment, cur.shipping),
        baseline_shipping_to_payment_pct: pct(base.payment, base.shipping),
      },
      recommended_actions: [
        ...(store.shop_domain ? [{
          kind: 'open_shopify_shipping',
          label: 'Inspect Shipping Rates in Shopify Admin',
          url: `https://${store.shop_domain}/admin/settings/shipping`,
        }] : []),
      ],
    });
  }

  return incidents;
}

module.exports = {
  INCIDENT_TYPES,
  normalizePathKey,
  extractProductHandleFromPath,
  buildOutOfStockIndex,
  detectThemePublishRegression,
  detectPaidAdBurn,
  detectCheckoutAndPaymentSpikes,
};
