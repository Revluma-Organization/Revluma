'use strict';

/**
 * Revenue-leak program, detector wave A (Phase 3): deterministic "broken
 * things" on data Revluma already reads. Pure and side-effect free: the
 * analysis helpers turn plain rows into store-scoped aggregates, and each
 * detect function turns an aggregate into a finding (or null) through the
 * engine's guarded buildFinding, which also attaches the v2 contract.
 *
 * Thresholds live in leakDetectorContract.RULES and match the ground-truth
 * probes (leakProgram/groundTruthProbes.js).
 */

const { buildFinding } = require('./intelligenceFindingsEngine');
const { LEAK_TYPES, RULES, DIGITAL_POLICY_WORDS } = require('./leakDetectorContract');
const { formatMoney: formatStoreMoney } = require('../utils/currencyFormat');

const DAY = 86400000;
const round = (value, digits = 2) => (Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null);
const pct = (value) => round(value * 100, 2);
const fmtInt = (value) => (Number.isFinite(value) ? Math.round(value).toLocaleString('en-US') : '0');
const fmtPct = (value) => `${round(value * 100, value < 0.1 ? 1 : 0)}%`;
const plural = (n, one, many) => `${fmtInt(n)} ${n === 1 ? one : many}`;
const scopeOk = (scope) => Boolean(scope?.organizationId && scope?.storeId);
const int = (value, min = 0) => Number.isInteger(value) && value >= min;
const text = (value, max = 100) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);

// The store's own currency sign (₦, €, $ ...), never an assumed dollar.
const formatMoney = (value, currency) => formatStoreMoney(value, currency, { fractionDigits: 2 });

function withKey(item, type, storeId) {
  if (item) item.dedupe_key = `${type}:${storeId}:current`;
  return item;
}

function base(scope, source, evidence) {
  return { verified: true, complete: true, source, storeId: scope.storeId, ...evidence };
}

// ---------------------------------------------------------------------------
// Analysis helpers (pure)
// ---------------------------------------------------------------------------

/** Strip HTML tags and entities to plain text. */
function plainText(html) {
  return String(html || '')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&ndash;|&#8211;/gi, '-')
    .replace(/&mdash;|&#8212;/gi, '-')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Longest processing / dispatch time a shipping policy promises, in business
 * days. Only sentences about processing, dispatch or shipping out count;
 * sentences about arrival, delivery or transit are ignored. Returns null when
 * no explicit business- or working-day promise is found (no guessing).
 */
function parseProcessingPromise(policyBody) {
  const body = plainText(policyBody).replace(/[\u2012-\u2015]/g, '-');
  if (!body) return null;
  const sentences = body.split(/(?<=[.!?])\s+|\s{2,}|\n/);
  let promise = null;
  const NUMBER = /(\d{1,2})(?:\s*(?:-|to)\s*(\d{1,2}))?\s*(?:business|working)\s+days?/gi;
  for (const sentence of sentences) {
    if (!/(process|dispatch|ships?\s+(?:out\s+)?within|shipped\s+within|fulfil|prepare|handling)/i.test(sentence)) continue;
    if (/(arriv|deliver|transit|reach you|returns?\b|refund)/i.test(sentence)) continue;
    for (const match of sentence.matchAll(NUMBER)) {
      const high = Number(match[2] || match[1]);
      if (Number.isInteger(high) && high >= 1 && high <= 60) promise = Math.max(promise ?? 0, high);
    }
  }
  return promise;
}

/** Whole business days (Mon-Fri, UTC) elapsed from `from` to `to`. */
function businessDaysBetween(from, to) {
  const start = new Date(from).getTime();
  const end = new Date(to).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
  let days = 0;
  const cursor = new Date(start);
  // Count each 24h step whose landing day is a weekday.
  for (let t = start + DAY; t <= end; t += DAY) {
    cursor.setTime(t);
    const dow = cursor.getUTCDay();
    if (dow !== 0 && dow !== 6) days += 1;
  }
  return days;
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** Normalize a storefront path: lower case, no host, no query, no trailing slash. */
function normalizePath(raw, storeHosts = []) {
  let value = String(raw || '').trim();
  if (!value) return null;
  const absolute = value.match(/^https?:\/\/([^/?#]+)(.*)$/i);
  if (absolute) {
    const host = absolute[1].toLowerCase().replace(/^www\./, '');
    if (!storeHosts.map((h) => String(h).toLowerCase().replace(/^www\./, '')).includes(host)) return { external: true, path: null };
    value = absolute[2] || '/';
  }
  value = value.split('#')[0].split('?')[0];
  try { value = decodeURIComponent(value); } catch { /* keep as is */ }
  value = value.toLowerCase();
  if (value.length > 1) value = value.replace(/\/+$/, '');
  return { external: false, path: value || '/' };
}

const productHandleOf = (path) => {
  const match = /^(?:\/[a-z]{2}(?:-[a-z]{2,4})?)?(?:\/collections\/[^/]+)?\/products\/([^/]+)$/.exec(path || '');
  return match ? match[1] : null;
};

// Storefront paths Shopify always serves; a redirect from them never fires.
const SYSTEM_PATHS = ['/', '/collections', '/collections/all', '/search', '/cart', '/account'];

/**
 * Paths that resolve on the storefront today, besides active product pages:
 * system pages, collections, published pages, blogs and published articles.
 * Shopify applies a URL redirect only when its path does not resolve, so a
 * redirect from (or through) one of these paths never fires.
 */
function liveContentPaths({ collections = [], pages = [], blogs = [] } = {}) {
  const paths = new Set(SYSTEM_PATHS);
  const handle = (value) => (typeof value === 'string' && value.trim() ? value.trim().toLowerCase() : null);
  for (const c of collections || []) if (handle(c?.handle)) paths.add(`/collections/${handle(c.handle)}`);
  for (const p of pages || []) if (handle(p?.handle) && p.isPublished !== false) paths.add(`/pages/${handle(p.handle)}`);
  for (const b of blogs || []) {
    const blog = handle(b?.handle);
    if (!blog) continue;
    paths.add(`/blogs/${blog}`);
    const nodes = Array.isArray(b?.articles?.nodes) ? b.articles.nodes : Array.isArray(b?.articles) ? b.articles : [];
    for (const a of nodes) if (handle(a?.handle) && a.publishedAt) paths.add(`/blogs/${blog}/${handle(a.handle)}`);
  }
  return paths;
}

/**
 * Follow each URL redirect through the store's other redirects (Shopify
 * applies them one hop per request) and classify where it ends. Hops stop at
 * any path that resolves (active product page or `livePaths`).
 * @param {Array<{path, target}>} redirects
 * @param {{ activeHandles: Set<string>, knownHandles: Map<string,string>, storeHosts: string[], livePaths?: Set<string> }} catalog
 */
function analyzeRedirects(redirects, { activeHandles, knownHandles = new Map(), storeHosts = [], livePaths = new Set(SYSTEM_PATHS) }) {
  const byPath = new Map();
  for (const redirect of redirects || []) {
    const from = normalizePath(redirect?.path, storeHosts);
    if (from && !from.external && from.path) byPath.set(from.path, redirect.target);
  }
  let toUnavailable = 0;
  let loops = 0;
  let chains = 0;
  const brokenTargets = new Map();
  // Shopify applies a redirect only when its path does not resolve, so a
  // redirect from (or through) a live product page never fires.
  const live = (path) => {
    if (livePaths.has(path)) return true;
    const handle = productHandleOf(path);
    return Boolean(handle && activeHandles.has(handle));
  };
  let considered = 0;
  for (const [from, target] of byPath) {
    if (live(from)) continue;
    considered += 1;
    const seen = new Set([from]);
    let current = normalizePath(target, storeHosts);
    let hops = 1;
    let loop = false;
    while (current && !current.external && byPath.has(current.path) && !live(current.path) && hops <= RULES.links.maxHops) {
      if (seen.has(current.path)) { loop = true; break; }
      seen.add(current.path);
      current = normalizePath(byPath.get(current.path), storeHosts);
      hops += 1;
    }
    if (loop || hops > RULES.links.maxHops) { loops += 1; continue; }
    if (hops >= 2) chains += 1;
    if (!current || current.external) continue;
    const handle = productHandleOf(current.path);
    if (handle && !activeHandles.has(handle)) {
      toUnavailable += 1;
      brokenTargets.set(handle, (brokenTargets.get(handle) || 0) + 1);
    }
  }
  const top = [...brokenTargets.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0] || null;
  return {
    redirectsCount: considered,
    redirectsToUnavailableCount: toUnavailable,
    redirectLoopsCount: loops,
    redirectChainsCount: chains,
    brokenTargetsCount: brokenTargets.size,
    topBrokenTarget: top ? top[0].slice(0, 100) : null,
    topBrokenTargetRedirects: top ? top[1] : null,
    topBrokenTargetStatus: top ? (knownHandles.get(top[0]) || 'missing') : null,
  };
}

/**
 * Product links inside store pages and blog articles (extracted at sync time
 * by leakProgram/contentLinks) that point to a product that is not for sale
 * and has no redirect.
 */
function analyzeContentLinks(pages, blogs, { activeHandles, redirectPaths = new Set(), storeHosts = [] }) {
  const hosts = new Set(storeHosts.map((h) => String(h).toLowerCase().replace(/^www\./, '')));
  const links = [];
  for (const page of pages || []) if (Array.isArray(page?.productLinks)) links.push(...page.productLinks);
  for (const blog of blogs || []) {
    const nodes = Array.isArray(blog?.articles?.nodes) ? blog.articles.nodes : Array.isArray(blog?.articles) ? blog.articles : [];
    for (const article of nodes) if (Array.isArray(article?.productLinks)) links.push(...article.productLinks);
  }
  let checked = 0;
  let broken = 0;
  for (const link of links) {
    const handle = typeof link?.handle === 'string' ? link.handle.toLowerCase() : null;
    if (!handle) continue;
    const host = link.host ? String(link.host).toLowerCase().replace(/^www\./, '').replace(/:\d+$/, '') : null;
    if (host && !hosts.has(host)) continue;
    checked += 1;
    if (!activeHandles.has(handle) && !redirectPaths.has(`/products/${handle}`)) broken += 1;
  }
  return { contentLinksCheckedCount: checked, contentLinksToUnavailableCount: broken };
}

/** Converted = completed, matched by token/id on an order, or same customer ordering within N days. */
function analyzeCheckoutRecovery(checkouts, orders, { now, rules = RULES.recovery } = {}) {
  const end = now.getTime() - rules.settleDays * DAY;
  const start = now.getTime() - rules.windowDays * DAY;
  const inWindow = (checkouts || []).filter((c) => c && c.source_resource === 'abandonedCheckouts' &&
    c.abandoned_at instanceof Date && c.abandoned_at.getTime() >= start && c.abandoned_at.getTime() < end);
  const before = (orders || []).filter((o) => o.ordered_at instanceof Date && o.ordered_at.getTime() < now.getTime());
  const tokens = new Set(before.map((o) => o.source_checkout_token).filter(Boolean));
  const ids = new Set(before.map((o) => o.source_checkout_id).filter(Boolean));
  const byCustomer = new Map();
  for (const o of before) {
    if (!o.customer_id) continue;
    if (!byCustomer.has(o.customer_id)) byCustomer.set(o.customer_id, []);
    byCustomer.get(o.customer_id).push(o.ordered_at.getTime());
  }
  let converted = 0;
  let known = 0;
  let value = 0;
  const currencies = new Set();
  for (const c of inWindow) {
    const at = c.abandoned_at.getTime();
    const done = (c.completed_at instanceof Date && c.completed_at.getTime() < now.getTime()) ||
      (c.recovered_at instanceof Date && c.recovered_at.getTime() < now.getTime()) ||
      (c.source_checkout_token && tokens.has(c.source_checkout_token)) ||
      (c.source_checkout_id && ids.has(c.source_checkout_id)) ||
      (c.customer_id && (byCustomer.get(c.customer_id) || []).some((t) => t > at && t <= at + rules.conversionDays * DAY));
    if (done) converted += 1;
    if (c.customer_id) {
      known += 1;
      if (!done) {
        const amount = Number(c.cart_value);
        if (Number.isFinite(amount) && amount > 0) value += amount;
        if (c.currency) currencies.add(c.currency);
      }
    }
  }
  return {
    currentStart: new Date(start).toISOString(),
    currentEnd: new Date(end).toISOString(),
    windowDays: rules.windowDays,
    conversionWindowDays: rules.conversionDays,
    abandonedCheckoutsCount: inWindow.length,
    knownCustomerCheckoutsCount: known,
    convertedCheckoutsCount: converted,
    convertedSharePct: inWindow.length ? pct(converted / inWindow.length) : 0,
    ...(currencies.size === 1 ? { unconvertedContactableValue: round(value), currency: [...currencies][0] } : {}),
  };
}

const failed = (t) => ['FAILURE', 'ERROR'].includes(String(t.status || '').toUpperCase());

function analyzePaymentAttempts(transactions, { now, rules = RULES.payment } = {}) {
  const start = now.getTime() - rules.windowDays * DAY;
  const attempts = (transactions || []).filter((t) => t && ['SALE', 'AUTHORIZATION'].includes(String(t.kind || '').toUpperCase()) &&
    t.processed_at instanceof Date && t.processed_at.getTime() >= start && t.processed_at.getTime() < now.getTime());
  const failures = attempts.filter(failed);
  const tally = (rows, key) => {
    const counts = new Map();
    for (const row of rows) counts.set(key(row), (counts.get(key(row)) || 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  };
  const codes = tally(failures, (t) => String(t.error_code || 'unrecorded').slice(0, 60));
  const gateways = tally(failures, (t) => String(t.gateway || 'unknown').slice(0, 60));
  // Gateway outage spike: the single UTC day with the most failures.
  const byDay = new Map();
  for (const t of attempts) {
    const day = t.processed_at.toISOString().slice(0, 10);
    const entry = byDay.get(day) || { attempts: 0, failures: 0 };
    entry.attempts += 1;
    if (failed(t)) entry.failures += 1;
    byDay.set(day, entry);
  }
  const spike = [...byDay.entries()].filter(([, v]) => v.failures >= rules.spikeMinFailures && v.failures / v.attempts >= rules.spikeMinShare)
    .sort((a, b) => b[1].failures - a[1].failures || (a[0] < b[0] ? -1 : 1))[0] || null;
  return {
    currentStart: new Date(start).toISOString(),
    currentEnd: now.toISOString(),
    windowDays: rules.windowDays,
    paymentAttemptsCount: attempts.length,
    failedAttemptsCount: failures.length,
    ordersWithAttemptCount: new Set(attempts.map((t) => t.external_order_id)).size,
    ordersWithFailedAttemptCount: new Set(failures.map((t) => t.external_order_id)).size,
    failureSharePct: attempts.length ? pct(failures.length / attempts.length) : 0,
    topErrorCode: codes[0] ? codes[0][0] : null,
    topErrorCodeCount: codes[0] ? codes[0][1] : null,
    topGateway: gateways[0] ? gateways[0][0] : null,
    topGatewayFailures: gateways[0] ? gateways[0][1] : null,
    spikeDay: spike ? spike[0] : null,
    spikeDayFailures: spike ? spike[1].failures : null,
    spikeDayAttempts: spike ? spike[1].attempts : null,
  };
}

const AUTOMATIC = '(automatic or unrecorded)';
const liveOrder = (o) => o && o.test_flag !== true && !o.cancel_reason &&
  !['cancelled', 'canceled', 'voided', 'deleted'].includes(String(o.recovery_status || '').toLowerCase());

function analyzeDiscounts(orders, { now, rules = RULES.discount, spikeRules = RULES.discountSpike } = {}) {
  const start = now.getTime() - rules.windowDays * DAY;
  const live = (orders || []).filter((o) => liveOrder(o) && o.ordered_at instanceof Date &&
    o.ordered_at.getTime() >= start && o.ordered_at.getTime() < now.getTime());
  const discounted = live.filter((o) => Number(o.discount_amount) > 0);
  const currencies = new Set(live.map((o) => o.currency).filter(Boolean));
  const discountTotal = discounted.reduce((sum, o) => sum + Number(o.discount_amount), 0);
  const revenueTotal = live.reduce((sum, o) => sum + (Number.isFinite(Number(o.total)) ? Number(o.total) : 0), 0);
  const depth = discounted.map((o) => Number(o.discount_amount) / (Number(o.total) + Number(o.discount_amount))).filter((v) => Number.isFinite(v) && v >= 0 && v <= 1);
  const codes = new Map();
  for (const o of discounted) {
    const code = text(o.coupon_code, 60) || AUTOMATIC;
    codes.set(code, (codes.get(code) || 0) + 1);
  }
  const named = [...codes.entries()].filter(([code, n]) => code !== AUTOMATIC && n >= 2).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const dependence = {
    currentStart: new Date(start).toISOString(),
    currentEnd: now.toISOString(),
    windowDays: rules.windowDays,
    ordersCount: live.length,
    discountedOrdersCount: discounted.length,
    discountedSharePct: live.length ? pct(discounted.length / live.length) : 0,
    averageDiscountDepthPct: depth.length ? pct(depth.reduce((a, b) => a + b, 0) / depth.length) : null,
    topCode: named[0] ? named[0][0] : null,
    topCodeOrders: named[0] ? named[0][1] : null,
    automaticDiscountOrders: codes.get(AUTOMATIC) || 0,
    singleUseCodesCount: [...codes.entries()].filter(([code, n]) => code !== AUTOMATIC && n < 2).length,
    ...(currencies.size === 1 ? { discountTotal: round(discountTotal), revenueTotal: round(revenueTotal), currency: [...currencies][0] } : {}),
  };

  // Code-volume spike: the last 7 days against the code's own previous weeks.
  const spikeEnd = now.getTime();
  const spikeStart = spikeEnd - spikeRules.windowDays * DAY;
  const priorStart = spikeStart - spikeRules.priorWeeks * 7 * DAY;
  const allLive = (orders || []).filter((o) => liveOrder(o) && o.ordered_at instanceof Date && Number(o.discount_amount) > 0 && text(o.coupon_code, 60));
  const perCode = new Map();
  for (const o of allLive) {
    const t = o.ordered_at.getTime();
    if (t < priorStart || t >= spikeEnd) continue;
    const code = text(o.coupon_code, 60).toUpperCase();
    const entry = perCode.get(code) || { uses: 0, prior: 0, discount: 0, currencies: new Set() };
    if (t >= spikeStart) { entry.uses += 1; entry.discount += Number(o.discount_amount); if (o.currency) entry.currencies.add(o.currency); } else entry.prior += 1;
    perCode.set(code, entry);
  }
  const spikes = [...perCode.entries()].map(([code, v]) => ({ code, ...v, priorAvg: v.prior / spikeRules.priorWeeks }))
    .filter((v) => v.uses >= spikeRules.minUses && v.uses >= spikeRules.minRatio * Math.max(v.priorAvg, 1))
    .sort((a, b) => b.uses - a.uses || (a.code < b.code ? -1 : 1));
  const top = spikes[0] || null;
  const spike = top ? {
    currentStart: new Date(spikeStart).toISOString(),
    currentEnd: new Date(spikeEnd).toISOString(),
    windowDays: spikeRules.windowDays,
    priorWeeks: spikeRules.priorWeeks,
    spikeCode: top.code,
    spikeCodeUses: top.uses,
    spikeCodePriorWeeklyAverage: round(top.priorAvg, 2),
    ...(top.currencies.size === 1 ? { spikeCodeDiscount: round(top.discount), currency: [...top.currencies][0] } : {}),
  } : null;
  return { dependence, spike };
}

const REQUIRED_POLICIES = ['REFUND_POLICY', 'PRIVACY_POLICY', 'TERMS_OF_SERVICE'];

function analyzePolicies(policies, variants) {
  const byType = new Map();
  for (const policy of policies || []) {
    const type = String(policy?.type || '').toUpperCase();
    const body = typeof policy?.body === 'string' ? policy.body : '';
    if (type && plainText(body).length > 0 && !byType.has(type)) byType.set(type, body);
  }
  const flagged = (variants || []).filter((v) => typeof v.requires_shipping === 'boolean');
  const digital = flagged.filter((v) => v.requires_shipping === false).length;
  const physical = flagged.length - digital;
  const required = physical > 0 ? [...REQUIRED_POLICIES, 'SHIPPING_POLICY'] : REQUIRED_POLICIES;
  const missing = required.filter((type) => !byType.has(type));
  const refund = byType.get('REFUND_POLICY') || null;
  return {
    refundPolicyPresent: Boolean(refund),
    mismatch: {
      policyType: 'REFUND_POLICY',
      policyLength: refund ? refund.length : 0,
      policyMentionsDigital: refund ? DIGITAL_POLICY_WORDS.test(plainText(refund)) : false,
      activeVariantsWithShippingFlag: flagged.length,
      digitalVariantsCount: digital,
      digitalSharePct: flagged.length ? pct(digital / flagged.length) : 0,
    },
    missing: {
      missingPolicies: missing.map((type) => type.toLowerCase().replace(/_/g, ' ')).join(', '),
      missingPoliciesCount: missing.length,
      physicalVariantsCount: physical,
    },
    shippingPolicy: byType.get('SHIPPING_POLICY') || null,
  };
}

/**
 * Landing sessions on /products/<handle> pages that are not for sale and
 * have no URL redirect, over the funnel window.
 */
function analyzeLandingPages(rows, { activeHandles, knownHandles = new Map(), redirectPaths = new Set(), windowStart, windowEnd }) {
  const days = new Set();
  const perHandle = new Map();
  for (const row of rows || []) {
    days.add(new Date(row.day).getTime());
    const match = /^\/products\/([^/?#]+)/i.exec(String(row.dimension_value || ''));
    if (!match) continue;
    const handle = match[1].toLowerCase();
    perHandle.set(handle, (perHandle.get(handle) || 0) + (Number.isInteger(row.sessions) ? row.sessions : 0));
  }
  const dead = [...perHandle.entries()].filter(([handle]) => !activeHandles.has(handle) && !redirectPaths.has(`/products/${handle}`))
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const top = dead[0] || null;
  return {
    currentStart: new Date(windowStart).toISOString(),
    currentEnd: new Date(windowEnd).toISOString(),
    windowDays: Math.round((windowEnd - windowStart) / DAY),
    landingDaysCovered: days.size,
    unavailableHandlesCount: dead.length,
    unavailableSessions: dead.reduce((sum, [, n]) => sum + n, 0),
    missingHandlesCount: dead.filter(([handle]) => !knownHandles.has(handle)).length,
    topHandle: top ? top[0].slice(0, 100) : null,
    topHandleSessions: top ? top[1] : null,
    topHandleStatus: top ? (knownHandles.get(top[0]) || 'missing') : null,
  };
}

function analyzeFulfillment(orders, fulfillments, { now, promisedBusinessDays, rules = RULES.fulfillment } = {}) {
  const start = now.getTime() - rules.windowDays * DAY;
  const lastByOrder = new Map();
  for (const f of fulfillments || []) {
    const at = f?.created_at instanceof Date ? f.created_at.getTime() : NaN;
    if (!Number.isFinite(at) || String(f.status || '').toUpperCase() === 'CANCELLED') continue;
    lastByOrder.set(f.external_order_id, Math.max(lastByOrder.get(f.external_order_id) || 0, at));
  }
  const fulfilled = (orders || []).filter((o) => liveOrder(o) && o.ordered_at instanceof Date &&
    o.ordered_at.getTime() >= start && o.ordered_at.getTime() < now.getTime() &&
    String(o.display_fulfillment_status || '').toUpperCase() === 'FULFILLED' && lastByOrder.has(o.external_order_id));
  const days = fulfilled.map((o) => businessDaysBetween(o.ordered_at, new Date(lastByOrder.get(o.external_order_id))));
  const late = days.filter((d) => d > promisedBusinessDays).length;
  return {
    currentStart: new Date(start).toISOString(),
    currentEnd: now.toISOString(),
    windowDays: rules.windowDays,
    promisedBusinessDays,
    fulfilledOrdersCount: fulfilled.length,
    lateOrdersCount: late,
    lateSharePct: fulfilled.length ? pct(late / fulfilled.length) : 0,
    medianFulfillmentBusinessDays: days.length ? round(median(days), 1) : null,
    slowestFulfillmentBusinessDays: days.length ? Math.max(...days) : null,
  };
}

const orderIdOf = (gid) => {
  const match = /(\d+)$/.exec(String(gid || ''));
  return match ? match[1] : null;
};
const highRisk = (risk) => {
  if (!risk || typeof risk !== 'object') return false;
  if (String(risk.recommendation || '').toUpperCase() === 'CANCEL') return true;
  return (Array.isArray(risk.assessments) ? risk.assessments : []).some((a) => String(a?.riskLevel || '').toUpperCase() === 'HIGH');
};

function analyzeRisk(riskPayloads, orders, { now, rules = RULES.risk } = {}) {
  const start = now.getTime() - rules.windowDays * DAY;
  const recent = new Map((orders || []).filter((o) => liveOrder(o) && o.ordered_at instanceof Date &&
    o.ordered_at.getTime() >= start && o.ordered_at.getTime() < now.getTime()).map((o) => [orderIdOf(o.external_order_id), o]));
  let assessed = 0;
  const risky = [];
  for (const payload of riskPayloads || []) {
    const id = orderIdOf(payload?.id);
    const order = id ? recent.get(id) : null;
    if (!order) continue;
    assessed += 1;
    if (highRisk(payload.risk)) risky.push(order);
  }
  const shipped = risky.filter((o) => ['FULFILLED', 'PARTIALLY_FULFILLED'].includes(String(o.display_fulfillment_status || '').toUpperCase()));
  const currencies = new Set(shipped.map((o) => o.currency).filter(Boolean));
  return {
    currentStart: new Date(start).toISOString(),
    currentEnd: now.toISOString(),
    windowDays: rules.windowDays,
    ordersAssessedCount: assessed,
    highRiskOrdersCount: risky.length,
    highRiskFulfilledCount: shipped.length,
    ...(currencies.size === 1 ? { highRiskFulfilledValue: round(shipped.reduce((sum, o) => sum + Math.max(0, Number(o.total) || 0), 0)), currency: [...currencies][0] } : {}),
  };
}

function analyzeProductRefunds(refunds, items, { now, rules = RULES.productRefunds } = {}) {
  const start = now.getTime() - rules.windowDays * DAY;
  const recentItems = (items || []).filter((i) => i.ordered_at instanceof Date && i.ordered_at.getTime() >= start && i.ordered_at.getTime() < now.getTime());
  const productByLine = new Map(recentItems.map((i) => [String(i.external_line_item_id), i]));
  const sold = new Map();
  const names = new Map();
  for (const i of recentItems) {
    const key = i.external_product_id || `name:${i.product_name}`;
    sold.set(key, (sold.get(key) || 0) + (Number.isInteger(i.quantity) ? i.quantity : 0));
    names.set(key, i.product_name);
  }
  const refunded = new Map();
  const amount = new Map();
  const currencies = new Set();
  for (const refund of refunds || []) {
    const lines = Array.isArray(refund?.refund_line_items) ? refund.refund_line_items : [];
    for (const line of lines) {
      const item = productByLine.get(String(line?.line_item_id));
      if (!item) continue;
      const key = item.external_product_id || `name:${item.product_name}`;
      refunded.set(key, (refunded.get(key) || 0) + (Number.isInteger(line.quantity) ? line.quantity : 0));
      const value = Number(line.amount);
      if (Number.isFinite(value)) amount.set(key, (amount.get(key) || 0) + Math.abs(value));
      if (line.currency) currencies.add(line.currency);
    }
  }
  const flagged = [...refunded.entries()].map(([key, units]) => ({ key, units, soldUnits: sold.get(key) || 0 }))
    .filter((p) => p.units >= rules.minRefundedUnits && p.soldUnits > 0 && p.units / p.soldUnits >= rules.minRate)
    .sort((a, b) => b.units - a.units || (a.key < b.key ? -1 : 1));
  const top = flagged[0] || null;
  return {
    currentStart: new Date(start).toISOString(),
    currentEnd: now.toISOString(),
    windowDays: rules.windowDays,
    productsFlaggedCount: flagged.length,
    topProductName: top ? text(names.get(top.key), 100) : null,
    topProductRefundedUnits: top ? top.units : null,
    topProductSoldUnits: top ? top.soldUnits : null,
    topProductRefundRatePct: top ? pct(top.units / top.soldUnits) : null,
    flaggedRefundedUnits: flagged.reduce((sum, p) => sum + p.units, 0),
    ...(currencies.size === 1 ? { flaggedRefundAmount: round(flagged.reduce((sum, p) => sum + (amount.get(p.key) || 0), 0)), currency: [...currencies][0] } : {}),
  };
}

function analyzeStockDemand(items, outOfStockVariantIds, { now, rules = RULES.stockDemand } = {}) {
  const start = now.getTime() - rules.windowDays * DAY;
  const per = new Map();
  const currencies = new Set();
  for (const i of items || []) {
    if (!(i.ordered_at instanceof Date) || i.ordered_at.getTime() < start || i.ordered_at.getTime() >= now.getTime()) continue;
    const id = i.external_variant_id ? String(i.external_variant_id) : null;
    if (!id || !outOfStockVariantIds.has(id)) continue;
    const entry = per.get(id) || { units: 0, value: 0, name: [i.product_name, i.variant_title].filter(Boolean).join(' - ') };
    entry.units += Number.isInteger(i.quantity) ? i.quantity : 0;
    const line = Number(i.line_total);
    if (Number.isFinite(line)) entry.value += Math.max(0, line);
    if (i.currency) currencies.add(i.currency);
    per.set(id, entry);
  }
  const selling = [...per.values()].filter((v) => v.units >= rules.minUnits).sort((a, b) => b.units - a.units || (a.name < b.name ? -1 : 1));
  return {
    currentStart: new Date(start).toISOString(),
    currentEnd: now.toISOString(),
    windowDays: rules.windowDays,
    variantsWithSalesCount: selling.length,
    unitsSold: selling.reduce((sum, v) => sum + v.units, 0),
    topVariantName: selling[0] ? text(selling[0].name, 100) : null,
    topVariantUnits: selling[0] ? selling[0].units : null,
    ...(currencies.size === 1 ? { salesValue: round(selling.reduce((sum, v) => sum + v.value, 0)), currency: [...currencies][0] } : {}),
  };
}

/** Session-to-order rate before and after the live theme's last change (complete UTC days only). */
function analyzeThemeChange(totalRows, { changedAt, themeName = null, latestDay, rules = RULES.theme }) {
  const change = new Date(changedAt).getTime();
  if (!Number.isFinite(change) || !Number.isFinite(latestDay)) return null;
  const changeDay = Date.UTC(new Date(change).getUTCFullYear(), new Date(change).getUTCMonth(), new Date(change).getUTCDate());
  const afterStart = changeDay + DAY; // first full day after the change
  const afterEnd = Math.min(latestDay + DAY, afterStart + rules.maxAfterDays * DAY);
  const beforeStart = changeDay - rules.beforeDays * DAY;
  const sumRows = (from, to) => (totalRows || []).filter((r) => {
    const t = new Date(r.day).getTime();
    return t >= from && t < to;
  }).reduce((acc, r) => ({ sessions: acc.sessions + (r.sessions || 0), completed: acc.completed + (r.completed_sessions || 0), days: acc.days + 1 }), { sessions: 0, completed: 0, days: 0 });
  const before = sumRows(beforeStart, changeDay);
  const after = sumRows(afterStart, afterEnd);
  return {
    themeChangedAt: new Date(change).toISOString(),
    themeName: text(themeName, 100),
    beforeStart: new Date(beforeStart).toISOString(),
    afterEnd: new Date(Math.max(afterEnd, afterStart)).toISOString(),
    afterDays: after.days,
    beforeDays: before.days,
    beforeSessions: before.sessions,
    beforeCompleted: before.completed,
    afterSessions: after.sessions,
    afterCompleted: after.completed,
  };
}

// ---------------------------------------------------------------------------
// Detectors (aggregate -> finding | null)
// ---------------------------------------------------------------------------

function detectCheckoutRecoveryGap({ scope, evidence, observedAt }) {
  const r = RULES.recovery;
  const e = evidence;
  if (!scopeOk(scope) || !e || !int(e.knownCustomerCheckoutsCount, r.minKnownCustomer) || !int(e.abandonedCheckoutsCount, 1)) return null;
  if (e.convertedCheckoutsCount / e.abandonedCheckoutsCount >= r.maxConvertedShare) return null;
  const valueText = formatMoney(e.unconvertedContactableValue, e.currency);
  const item = buildFinding(LEAK_TYPES.CHECKOUT_RECOVERY_GAP, scope, e.knownCustomerCheckoutsCount >= 25 ? 'high' : 'medium',
    `${plural(e.knownCustomerCheckoutsCount, 'abandoned checkout', 'abandoned checkouts')} with a known customer did not turn into an order`,
    `Between ${e.currentStart.slice(0, 10)} and ${e.currentEnd.slice(0, 10)}, ${fmtInt(e.abandonedCheckoutsCount)} checkouts were abandoned and ${fmtInt(e.convertedCheckoutsCount)} later became an order (${fmtPct(e.convertedCheckoutsCount / e.abandonedCheckoutsCount)}). ${fmtInt(e.knownCustomerCheckoutsCount)} of them had the shopper's contact details, so a reminder could reach them.${valueText ? ` Their recorded cart value is ${valueText}, an upper bound of what was left in carts, not an amount that would have been paid.` : ''} A checkout counts as converted when it was completed, an order carries its checkout token, or the same customer ordered within ${r.conversionDays} days.`,
    base(scope, 'abandoned_carts', { ...e, observed_at: observedAt }),
    { label: 'Check abandoned checkout emails', route: '/dashboard/rev-intell',
      guidance: 'Open Shopify Admin (Marketing > Automations) and confirm the abandoned checkout email is switched on and links back to the checkout. Abandon a test checkout to see what shoppers receive.',
      measurement: 'Check the share of abandoned checkouts with a known customer that become orders within 14 days over the next 90 days.' });
  return withKey(item, LEAK_TYPES.CHECKOUT_RECOVERY_GAP, scope.storeId);
}

function detectPaymentDeclines({ scope, evidence, observedAt }) {
  const r = RULES.payment;
  const e = evidence;
  if (!scopeOk(scope) || !e || !int(e.paymentAttemptsCount, r.minAttempts) || !int(e.failedAttemptsCount, r.minFailed)) return null;
  if (e.failedAttemptsCount / e.paymentAttemptsCount < r.minShare) return null;
  const code = e.topErrorCode ? ` The most frequent decline code is ${e.topErrorCode} (${fmtInt(e.topErrorCodeCount)}), mostly on ${e.topGateway}.` : '';
  const spike = e.spikeDay ? ` On ${e.spikeDay}, ${fmtInt(e.spikeDayFailures)} of ${fmtInt(e.spikeDayAttempts)} attempts failed, which can indicate a gateway problem that day.` : '';
  const item = buildFinding(LEAK_TYPES.PAYMENT_DECLINES, scope, e.spikeDay || e.failedAttemptsCount / e.paymentAttemptsCount >= 0.15 ? 'high' : 'medium',
    `${fmtPct(e.failedAttemptsCount / e.paymentAttemptsCount)} of card payment attempts failed in the last ${e.windowDays} days`,
    `${fmtInt(e.failedAttemptsCount)} of ${fmtInt(e.paymentAttemptsCount)} recorded sale or authorization attempts over the last ${e.windowDays} days failed, across ${plural(e.ordersWithFailedAttemptCount, 'order', 'orders')}.${code}${spike} Declines are often legitimate bank decisions, and shoppers who gave up after a decline leave no order, so this count is a floor.`,
    base(scope, 'order_transactions', { ...e, observed_at: observedAt }),
    { label: 'Review payment declines', route: '/dashboard/rev-intell',
      guidance: 'Open your payment gateway dashboard and review the decline codes, 3-D Secure and fraud settings; confirm express wallets are switched on.',
      measurement: 'Compare the failed share of payment attempts over the next 60 days.' });
  return withKey(item, LEAK_TYPES.PAYMENT_DECLINES, scope.storeId);
}

function detectDiscountDependence({ scope, evidence, observedAt }) {
  const r = RULES.discount;
  const e = evidence;
  if (!scopeOk(scope) || !e || !int(e.ordersCount, r.minOrders) || e.discountedOrdersCount / e.ordersCount < r.minShare) return null;
  const given = formatMoney(e.discountTotal, e.currency);
  const revenue = formatMoney(e.revenueTotal, e.currency);
  const code = e.topCode ? ` The most used code is ${e.topCode} (${plural(e.topCodeOrders, 'order', 'orders')}).` : '';
  const automatic = e.automaticDiscountOrders ? ` ${plural(e.automaticDiscountOrders, 'order', 'orders')} had a discount without a code (automatic discounts).` : '';
  const shieldNote = Array.isArray(e.shieldSignals) && e.shieldSignals.length
    ? ` Discount Shield also flagged ${e.shieldSignals.slice(0, 3).map((s) => String(s).replace(/_/g, ' ')).join(', ')}.`
    : '';
  const item = buildFinding(LEAK_TYPES.DISCOUNT_DEPENDENCE, scope, e.discountedOrdersCount / e.ordersCount >= 0.8 ? 'high' : 'medium',
    `${fmtPct(e.discountedOrdersCount / e.ordersCount)} of orders in the last ${e.windowDays} days used a discount`,
    `${fmtInt(e.discountedOrdersCount)} of ${fmtInt(e.ordersCount)} live orders over the last ${e.windowDays} days carried a discount${given ? `, giving away ${given}${revenue ? ` on ${revenue} of recorded sales` : ''}` : ''}${Number.isFinite(e.averageDiscountDepthPct) ? `; the average discount was ${e.averageDiscountDepthPct}% of the order` : ''}.${code}${automatic}${shieldNote} When most orders need a discount, full-price sales are rare. The discount figure is recorded, not an estimate of sales that would have happened at full price.`,
    base(scope, 'orders', { ...e, observed_at: observedAt }),
    { label: 'Open Discount & Margin Shield', route: '/dashboard/watchdog',
      guidance: 'Open the Discount & Margin Shield in Watchdog or Actions below to deactivate unexpired static codes or add stacking, end-date and usage-limit guardrails.',
      measurement: 'Compare the share of discounted orders and the discount given over the next 60 days.' });
  return withKey(item, LEAK_TYPES.DISCOUNT_DEPENDENCE, scope.storeId);
}

function detectDiscountCodeSpike({ scope, evidence, observedAt }) {
  const r = RULES.discountSpike;
  const e = evidence;
  if (!scopeOk(scope) || !e || !text(e.spikeCode) || !int(e.spikeCodeUses, r.minUses)) return null;
  if (e.spikeCodeUses < r.minRatio * Math.max(e.spikeCodePriorWeeklyAverage, 1)) return null;
  const given = formatMoney(e.spikeCodeDiscount, e.currency);
  const shieldMatch = Array.isArray(e.leakingCodes) ? e.leakingCodes.find((c) => c.code === e.spikeCode) : null;
  const channelNote = shieldMatch && shieldMatch.distinctChannelsCount >= 2
    ? ` Redeemed across ${shieldMatch.distinctChannelsCount} distinct acquisition channels (${shieldMatch.channels.slice(0, 3).join(', ')}).`
    : '';
  const item = buildFinding(LEAK_TYPES.DISCOUNT_CODE_SPIKE, scope, 'medium',
    `Discount code ${e.spikeCode} was used ${fmtInt(e.spikeCodeUses)} times in the last 7 days`,
    `The code ${e.spikeCode} was used on ${plural(e.spikeCodeUses, 'order', 'orders')} in the last 7 days${given ? ` (${given} of discount)` : ''}, against an average of ${e.spikeCodePriorWeeklyAverage} uses per week over the previous ${e.priorWeeks} weeks.${channelNote} A planned promotion also produces a spike; if this was not planned, browser extensions or coupon aggregators may have surfaced the code.`,
    base(scope, 'orders', { ...e, observed_at: observedAt }),
    { label: 'Harden or pause this code', route: '/dashboard/watchdog',
      guidance: 'Use the reversible guardrail action in this drawer or Discount & Margin Shield to pause the code, disable combinesWith stacking, or enforce an expiry and usage limit.',
      measurement: 'Compare weekly uses of the code over the next weeks.' });
  return withKey(item, LEAK_TYPES.DISCOUNT_CODE_SPIKE, scope.storeId);
}

function detectPolicyCatalogueMismatch({ scope, evidence, observedAt }) {
  const r = RULES.policy;
  const e = evidence;
  if (!scopeOk(scope) || !e || e.policyMentionsDigital !== false || !int(e.policyLength, 1) || !int(e.activeVariantsWithShippingFlag, r.minVariants)) return null;
  if (e.digitalVariantsCount / e.activeVariantsWithShippingFlag < r.minDigitalShare) return null;
  const item = buildFinding(LEAK_TYPES.POLICY_CATALOGUE_MISMATCH, scope, e.digitalVariantsCount / e.activeVariantsWithShippingFlag >= 0.5 ? 'medium' : 'low',
    'The refund policy does not mention digital items, but much of the catalogue is digital',
    `${fmtInt(e.digitalVariantsCount)} of ${fmtInt(e.activeVariantsWithShippingFlag)} variants of active products (${fmtPct(e.digitalVariantsCount / e.activeVariantsWithShippingFlag)}) need no shipping, so they are digital or downloadable. The refund policy (${fmtInt(e.policyLength)} characters) contains no digital, e-book, download or electronic wording, so buyers of digital items cannot tell whether or how they can get a refund.`,
    base(scope, 'shop.policies', { ...e, observed_at: observedAt }),
    { label: 'Update the refund policy', route: '/dashboard/rev-intell',
      guidance: 'Edit the refund policy in Shopify Admin (Settings > Policies) to say how refunds work for digital items.',
      measurement: 'Confirm the refund policy mentions digital items after the next policy sync.' });
  return withKey(item, LEAK_TYPES.POLICY_CATALOGUE_MISMATCH, scope.storeId);
}

function detectPoliciesMissing({ scope, evidence, observedAt }) {
  const e = evidence;
  if (!scopeOk(scope) || !e || !int(e.missingPoliciesCount, 1) || !text(e.missingPolicies)) return null;
  const item = buildFinding(LEAK_TYPES.POLICIES_MISSING, scope, /refund/.test(e.missingPolicies) ? 'medium' : 'low',
    `The store has no ${e.missingPolicies} set`,
    `Shopify reports no ${e.missingPolicies} for this store (Settings > Policies). Shoppers look for these before buying from a store they do not know, and payment providers and marketplaces expect them${e.physicalVariantsCount > 0 ? '; a shipping policy is expected because the catalogue has items that need shipping' : ''}.`,
    base(scope, 'shop.policies', { ...e, observed_at: observedAt }),
    { label: 'Add store policies', route: '/dashboard/rev-intell',
      guidance: 'Add the listed policies in Shopify Admin (Settings > Policies); Shopify offers templates you can adapt.',
      measurement: 'Confirm the listed policies are present after the next policy sync.' });
  return withKey(item, LEAK_TYPES.POLICIES_MISSING, scope.storeId);
}

function detectTrafficToUnavailable({ scope, evidence, observedAt }) {
  const r = RULES.landing;
  const e = evidence;
  if (!scopeOk(scope) || !e || !int(e.landingDaysCovered, r.minDaysCovered) || !int(e.unavailableSessions, r.minSessions) || !int(e.unavailableHandlesCount, 1)) return null;
  const top = e.topHandle ? ` The most visited is /products/${e.topHandle} (${plural(e.topHandleSessions, 'session', 'sessions')}, ${e.topHandleStatus === 'missing' ? 'no such product' : `status ${e.topHandleStatus}`}).` : '';
  const item = buildFinding(LEAK_TYPES.TRAFFIC_TO_UNAVAILABLE, scope, e.unavailableSessions >= 50 ? 'high' : 'medium',
    `${plural(e.unavailableSessions, 'visit', 'visits')} landed on product pages that are not for sale`,
    `Over the ${e.windowDays} reported days to ${e.currentEnd.slice(0, 10)}, ${plural(e.unavailableSessions, 'session', 'sessions')} started on ${plural(e.unavailableHandlesCount, 'product page', 'product pages')} where no active product has that address and no URL redirect exists, so the visitor reaches a page that cannot sell.${top}`,
    base(scope, 'shopifyql_sessions', { ...e, observed_at: observedAt }),
    { label: 'Redirect or republish', route: '/dashboard/rev-intell',
      guidance: 'For each page, republish the product or add a URL redirect (Online Store > Navigation > URL Redirects) to the closest product or collection that is for sale.',
      measurement: 'Count landing sessions on product pages that are not for sale over the next 28 days.' });
  return withKey(item, LEAK_TYPES.TRAFFIC_TO_UNAVAILABLE, scope.storeId);
}

function detectBrokenInternalLinks({ scope, evidence, observedAt }) {
  const e = evidence;
  if (!scopeOk(scope) || !e || !int(e.redirectsToUnavailableCount) || !int(e.redirectLoopsCount) || !int(e.contentLinksToUnavailableCount)) return null;
  const broken = e.redirectsToUnavailableCount + e.redirectLoopsCount + e.contentLinksToUnavailableCount;
  if (broken < RULES.links.minBroken) return null;
  const parts = [];
  if (e.redirectsToUnavailableCount) parts.push(`${plural(e.redirectsToUnavailableCount, 'URL redirect ends', 'URL redirects end')} on a product page that is not for sale (${plural(e.brokenTargetsCount, 'product', 'products')}; the most common is /products/${e.topBrokenTarget}, ${e.topBrokenTargetStatus === 'missing' ? 'no such product' : `status ${e.topBrokenTargetStatus}`}, from ${plural(e.topBrokenTargetRedirects, 'redirect', 'redirects')})`);
  if (e.redirectLoopsCount) parts.push(`${plural(e.redirectLoopsCount, 'redirect loops', 'redirects loop')} back on itself or never settle`);
  if (e.contentLinksToUnavailableCount) parts.push(`${plural(e.contentLinksToUnavailableCount, 'link', 'links')} in store pages or blog articles point to products that are not for sale`);
  const item = buildFinding(LEAK_TYPES.BROKEN_LINKS, scope, broken >= 50 ? 'medium' : 'low',
    `${plural(broken, 'redirect or link sends', 'redirects and links send')} visitors to pages that cannot sell`,
    `Of ${fmtInt(e.redirectsCount)} URL redirects that can take effect (a redirect from a page that exists never does), ${parts.join('; ')}.${e.redirectChainsCount ? ` ${plural(e.redirectChainsCount, 'redirect needs', 'redirects need')} more than one hop to settle, which slows the visit.` : ''} Only redirects and store content are checked, not theme menus or other websites.`,
    base(scope, 'content.redirects', { ...e, observed_at: observedAt }),
    { label: 'Fix redirects and links', route: '/dashboard/rev-intell',
      guidance: 'In Shopify Admin (Online Store > Navigation > URL Redirects), point these redirects at products that are for sale, remove loops, and update store pages or articles that link to removed products.',
      measurement: 'Confirm no redirect or content link ends on a product that is not for sale after the next content sync.' });
  return withKey(item, LEAK_TYPES.BROKEN_LINKS, scope.storeId);
}

function detectLateFulfillment({ scope, evidence, observedAt }) {
  const r = RULES.fulfillment;
  const e = evidence;
  if (!scopeOk(scope) || !e || !int(e.promisedBusinessDays, 1) || !int(e.fulfilledOrdersCount, r.minFulfilled) || !int(e.lateOrdersCount, r.minLate)) return null;
  if (e.lateOrdersCount / e.fulfilledOrdersCount < r.minLateShare) return null;
  const item = buildFinding(LEAK_TYPES.LATE_FULFILLMENT, scope, e.lateOrdersCount / e.fulfilledOrdersCount >= 0.3 ? 'high' : 'medium',
    `${plural(e.lateOrdersCount, 'order', 'orders')} shipped later than the shipping policy promises`,
    `The shipping policy promises processing within ${e.promisedBusinessDays} business days at most. Of ${fmtInt(e.fulfilledOrdersCount)} orders placed in the last ${e.windowDays} days and fulfilled, ${fmtInt(e.lateOrdersCount)} (${fmtPct(e.lateOrdersCount / e.fulfilledOrdersCount)}) took longer; the median was ${e.medianFulfillmentBusinessDays} and the slowest ${e.slowestFulfillmentBusinessDays} business days from order to the last fulfilment. Shoppers who wait past a stated promise often send \"where is my order\" messages or ask for refunds.`,
    base(scope, 'order_fulfillments', { ...e, observed_at: observedAt }),
    { label: 'Align dispatch with the promise', route: '/dashboard/rev-intell',
      guidance: 'Speed up dispatch (stock, supplier or print partner lead times) or update the shipping policy to a promise you can keep.',
      measurement: 'Compare the share of orders fulfilled later than the policy promise over the next 60 days.' });
  return withKey(item, LEAK_TYPES.LATE_FULFILLMENT, scope.storeId);
}

function detectHighRiskFulfilled({ scope, evidence, observedAt }) {
  const e = evidence;
  if (!scopeOk(scope) || !e || !int(e.highRiskFulfilledCount, 1)) return null;
  const value = formatMoney(e.highRiskFulfilledValue, e.currency);
  const item = buildFinding(LEAK_TYPES.HIGH_RISK_FULFILLED, scope, 'high',
    `${plural(e.highRiskFulfilledCount, 'high-risk order was', 'high-risk orders were')} fulfilled`,
    `Shopify assessed ${plural(e.highRiskOrdersCount, 'order', 'orders')} from the last ${e.windowDays} days as high risk (recommendation to cancel or a high risk level), and ${fmtInt(e.highRiskFulfilledCount)} of them were fulfilled${value ? ` (${value} recorded order value)` : ''}. Fulfilling a fraudulent order exposes the store to a chargeback for the order value plus fees. Shopify's assessment is a recommendation; a high-risk order can be legitimate.`,
    base(scope, 'order.risk', { ...e, observed_at: observedAt }),
    { label: 'Review high-risk orders', route: '/dashboard/rev-intell',
      guidance: 'Review these orders in Shopify Admin (Orders > Fraud analysis) and hold high-risk orders for review before fulfilment.',
      measurement: 'Confirm no high-risk order is fulfilled without review over the next 60 days.' });
  return withKey(item, LEAK_TYPES.HIGH_RISK_FULFILLED, scope.storeId);
}

function detectProductRefunds({ scope, evidence, observedAt }) {
  const r = RULES.productRefunds;
  const e = evidence;
  if (!scopeOk(scope) || !e || !int(e.productsFlaggedCount, 1) || !int(e.topProductRefundedUnits, r.minRefundedUnits) || !int(e.topProductSoldUnits, 1)) return null;
  if (e.topProductRefundedUnits / e.topProductSoldUnits < r.minRate) return null;
  const value = formatMoney(e.flaggedRefundAmount, e.currency);
  const item = buildFinding(LEAK_TYPES.PRODUCT_REFUNDS, scope, 'medium',
    `${e.topProductName || 'One product'} is refunded on ${fmtPct(e.topProductRefundedUnits / e.topProductSoldUnits)} of units sold`,
    `Over the last ${e.windowDays} days, ${fmtInt(e.topProductRefundedUnits)} of ${fmtInt(e.topProductSoldUnits)} units of ${e.topProductName || 'this product'} sold were refunded. ${plural(e.productsFlaggedCount, 'product has', 'products have')} at least ${r.minRefundedUnits} refunded units and a refund rate of ${Math.round(r.minRate * 100)}% or more${value ? `, with ${value} refunded in total` : ''}. Refund notes and buyer messages show what buyers expected.`,
    base(scope, 'order_refunds', { ...e, observed_at: observedAt }),
    { label: 'Review the product listing', route: '/dashboard/rev-intell',
      guidance: 'Read the refund notes for this product and compare its description, images, format and quality with what buyers received.',
      measurement: 'Compare the product refund rate over the next 90 days.' });
  return withKey(item, LEAK_TYPES.PRODUCT_REFUNDS, scope.storeId);
}

function detectDemandStockouts({ scope, evidence, observedAt }) {
  const e = evidence;
  if (!scopeOk(scope) || !e || !int(e.variantsWithSalesCount, 1) || !int(e.unitsSold, RULES.stockDemand.minUnits)) return null;
  const value = formatMoney(e.salesValue, e.currency);
  const item = buildFinding(LEAK_TYPES.DEMAND_STOCKOUTS, scope, e.unitsSold >= 10 ? 'high' : 'medium',
    `${plural(e.variantsWithSalesCount, 'variant that was selling is', 'variants that were selling are')} out of stock`,
    `${plural(e.variantsWithSalesCount, 'tracked variant', 'tracked variants')} with zero available stock at every active location sold ${plural(e.unitsSold, 'unit', 'units')} in the last ${e.windowDays} days${value ? ` (${value} of recorded sales)` : ''}${e.topVariantName ? `; the fastest was ${e.topVariantName} (${plural(e.topVariantUnits, 'unit', 'units')})` : ''}. Until they are restocked, shoppers cannot buy them. The sales figure shows their recent pace; it is not a forecast.`,
    base(scope, 'inventory_levels', { ...e, observed_at: observedAt }),
    { label: 'Restock selling variants', route: '/dashboard/rev-intell',
      guidance: 'Restock these variants first, allow overselling if you can fulfil later, or offer a back-in-stock signup.',
      measurement: 'Confirm these variants are back in stock after the next inventory sync.' });
  return withKey(item, LEAK_TYPES.DEMAND_STOCKOUTS, scope.storeId);
}

function detectThemeChangeDrop({ scope, evidence, comparison, observedAt }) {
  const r = RULES.theme;
  const e = evidence;
  if (!scopeOk(scope) || !e || !comparison || !int(e.afterDays, r.minAfterDays) || !int(e.beforeSessions, r.minSessions) || !int(e.afterSessions, r.minSessions)) return null;
  if (!(comparison.diff_low > 0) || !(comparison.z >= r.minZ) || !((comparison.relative_gap ?? 0) >= r.minRelativeDrop)) return null;
  const before = e.beforeCompleted / e.beforeSessions;
  const after = e.afterCompleted / e.afterSessions;
  const item = buildFinding(LEAK_TYPES.THEME_CHANGE_DROP, scope, 'medium',
    'Fewer sessions became orders after the live theme changed',
    `The live theme${e.themeName ? ` "${e.themeName}"` : ''} was last edited or published on ${e.themeChangedAt.slice(0, 10)}. In the ${e.afterDays} full days after, ${fmtPct(after)} of sessions became orders (${fmtInt(e.afterCompleted)} of ${fmtInt(e.afterSessions)}), against ${fmtPct(before)} in the 14 days before (${fmtInt(e.beforeCompleted)} of ${fmtInt(e.beforeSessions)}). The timing coincides with the change; seasonality and traffic mix are not removed, so the change is not shown to explain the drop.`,
    base(scope, 'shopifyql_sessions', { ...e, beforeRatePct: pct(before), afterRatePct: pct(after),
      relativeDropPct: pct(comparison.relative_gap), zScore: round(comparison.z, 2), observed_at: observedAt }),
    { label: 'Review the theme change', route: '/dashboard/rev-intell',
      guidance: 'Review what changed in the live theme on that date (Online Store > Themes) and place a test order on mobile and desktop.',
      measurement: 'Compare the session-to-order rate over the next 14 days with the 14 days before the change.' });
  return withKey(item, LEAK_TYPES.THEME_CHANGE_DROP, scope.storeId);
}

module.exports = {
  // helpers
  plainText,
  parseProcessingPromise,
  businessDaysBetween,
  normalizePath,
  productHandleOf,
  liveContentPaths,
  analyzeRedirects,
  analyzeContentLinks,
  analyzeCheckoutRecovery,
  analyzePaymentAttempts,
  analyzeDiscounts,
  analyzePolicies,
  analyzeLandingPages,
  analyzeFulfillment,
  analyzeRisk,
  analyzeProductRefunds,
  analyzeStockDemand,
  analyzeThemeChange,
  // detectors
  detectCheckoutRecoveryGap,
  detectPaymentDeclines,
  detectDiscountDependence,
  detectDiscountCodeSpike,
  detectPolicyCatalogueMismatch,
  detectPoliciesMissing,
  detectTrafficToUnavailable,
  detectBrokenInternalLinks,
  detectLateFulfillment,
  detectHighRiskFulfilled,
  detectProductRefunds,
  detectDemandStockouts,
  detectThemeChangeDrop,
};
