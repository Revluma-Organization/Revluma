'use strict';

/**
 * Revenue-leak program, detector wave B (Phase 4): traffic, content, product
 * and retention leaks on data Revluma already reads. Pure and side-effect free:
 * the analysis helpers turn plain rows into store-scoped aggregates, and each
 * detect function turns an aggregate into a finding (or null) through the
 * engine's guarded buildFinding, which also attaches the v2 contract.
 *
 * Statistical detectors fire only above their minimum sample and every one of
 * their findings carries a 95% interval (exit gate 4.1). Thresholds live in
 * leakWaveBContract.RULES and match the ground-truth probes.
 */

const { buildFinding } = require('./intelligenceFindingsEngine');
const { compareProportions, wilson, Z_95 } = require('./funnelStats');
const { WAVE_B_TYPES: T, RULES } = require('./leakWaveBContract');
const { plainText, productHandleOf } = require('./leakWaveADetectors');
const { formatMoney: formatStoreMoney } = require('../utils/currencyFormat');

const DAY = 86400000;
const round = (value, digits = 2) => (Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null);
const pct = (value, digits = 2) => round(value * 100, digits);
const fmtInt = (value) => (Number.isFinite(value) ? Math.round(value).toLocaleString('en-US') : '0');
const fmtPct = (value) => {
  if (!Number.isFinite(value)) return '0%';
  const p = value * 100;
  return `${p < 1 ? round(p, 2) : p < 10 ? round(p, 1) : Math.round(p)}%`;
};
const plural = (n, one, many) => `${fmtInt(n)} ${n === 1 ? one : many}`;
const scopeOk = (scope) => Boolean(scope?.organizationId && scope?.storeId);
const int = (value, min = 0) => Number.isInteger(value) && value >= min;
const num = (value) => (value === null || value === undefined ? 0 : Number(value) || 0);
const text = (value, max = 100) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);
const formatMoney = (value, currency) => formatStoreMoney(value, currency, { fractionDigits: 2 });

const dayMs = (value) => {
  const iso = value instanceof Date ? value.toISOString().slice(0, 10) : String(value || '').slice(0, 10);
  return Date.parse(`${iso}T00:00:00Z`);
};
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const QUIET_VALUES = /^(|\(not set\)|unknown|other|none)$/i;

function withKey(item, key) {
  if (item) item.dedupe_key = key;
  return item;
}
const currentKey = (type, storeId) => `${type}:${storeId}:current`;

function base(scope, source, evidence) {
  return { verified: true, complete: true, source, storeId: scope.storeId, ...evidence };
}

// ---------------------------------------------------------------------------
// Funnel snapshot helpers (pure)
// ---------------------------------------------------------------------------

/**
 * The 28 complete reported days ending at the latest reported day, and the 28
 * before. ShopifyQL reports a day late, so the window ends at the data, not at
 * the clock. Returns null without any total row.
 */
function funnelWindows(rows, days = RULES.window.days) {
  const totals = (rows || []).filter((r) => r && r.dimension === 'total').map((r) => dayMs(r.day)).filter(Number.isFinite);
  if (!totals.length) return null;
  const latest = Math.max(...totals);
  const currentStart = latest - (days - 1) * DAY;
  const previousStart = currentStart - days * DAY;
  return {
    latest, currentStartMs: currentStart, previousStartMs: previousStart,
    currentStart: isoDay(currentStart), currentEnd: isoDay(latest + DAY),
    previousStart: isoDay(previousStart), previousEnd: isoDay(currentStart), windowDays: days,
  };
}

const inRange = (row, start, endInclusive) => { const d = dayMs(row.day); return d >= start && d <= endInclusive; };
const inCurrent = (row, w) => inRange(row, w.currentStartMs, w.latest);
const inPrevious = (row, w) => inRange(row, w.previousStartMs, w.currentStartMs - DAY);

function totalsOf(rows) {
  const t = { sessions: 0, carts: 0, checkouts: 0, orders: 0, bounces: 0, bouncesKnown: true, days: new Set() };
  for (const row of rows) {
    t.sessions += num(row.sessions);
    t.carts += num(row.cart_sessions);
    t.checkouts += num(row.checkout_sessions);
    t.orders += num(row.completed_sessions);
    if (row.bounces === null || row.bounces === undefined) t.bouncesKnown = false; else t.bounces += num(row.bounces);
    t.days.add(dayMs(row.day));
  }
  return t;
}

/** Per-value totals of one dimension in the current window, plus whether the split adds up to the total. */
function splitOf(rows, dimension, w, total) {
  const values = new Map();
  for (const row of rows) {
    if (row.dimension !== dimension || !inCurrent(row, w)) continue;
    const key = String(row.dimension_value ?? '');
    if (!values.has(key)) values.set(key, []);
    values.get(key).push(row);
  }
  const split = [...values.entries()].map(([value, list]) => ({ value, ...totalsOf(list) }));
  const sum = split.reduce((acc, s) => acc + s.sessions, 0);
  const consistent = total.sessions > 0 && Math.abs(sum - total.sessions) / total.sessions <= 0.03;
  return { split, consistent };
}

/** Qualified totals: total minus the excluded (non-buying) countries, for one window predicate. */
function qualifiedTotals(rows, exclusions, predicate) {
  const total = totalsOf(rows.filter((r) => r.dimension === 'total' && predicate(r)));
  const excluded = totalsOf(rows.filter((r) => r.dimension === 'session_country' && exclusions.has(String(r.dimension_value)) && predicate(r)));
  return {
    sessions: Math.max(0, total.sessions - excluded.sessions), carts: Math.max(0, total.carts - excluded.carts),
    checkouts: Math.max(0, total.checkouts - excluded.checkouts), orders: Math.max(0, total.orders - excluded.orders),
    rawSessions: total.sessions, excludedSessions: excluded.sessions, days: total.days.size,
  };
}

// ---------------------------------------------------------------------------
// Analysis helpers (pure)
// ---------------------------------------------------------------------------

/**
 * Non-buying traffic share over the 28-day window. `classification` is
 * trafficQuality.classifyTrafficSegments(rows): a country counts when it is
 * classified non_buying over 8 weeks and had no cart or order in the window.
 */
function analyzeNonBuyingTraffic(rows, classification) {
  const w = funnelWindows(rows);
  if (!w || !classification || classification.status !== 'ok') return null;
  const total = totalsOf(rows.filter((r) => r.dimension === 'total' && inCurrent(r, w)));
  const flagged = new Map((classification.segments || [])
    .filter((s) => s.dimension === 'session_country' && s.nonBuying)
    .map((s) => [String(s.value), s]));
  const { split } = splitOf(rows, 'session_country', w, total);
  const hits = split.filter((s) => flagged.has(s.value) && s.carts === 0 && s.orders === 0 && s.sessions > 0 && !QUIET_VALUES.test(s.value))
    .sort((a, b) => b.sessions - a.sessions);
  const nonBuying = hits.reduce((acc, s) => acc + s.sessions, 0);
  const top = hits[0] || null;
  const topClass = top ? flagged.get(top.value) : null;
  return {
    currentStart: w.currentStart, currentEnd: w.currentEnd, windowDays: w.windowDays, daysCovered: total.days.size,
    totalSessions: total.sessions, nonBuyingSessions: nonBuying,
    nonBuyingSharePct: total.sessions ? pct(nonBuying / total.sessions) : 0,
    nonBuyingSegmentsCount: hits.length,
    nonBuyingSegments: hits.slice(0, 5).map((s) => s.value.slice(0, 40)).join(', '),
    topSegment: top ? top.value.slice(0, 80) : null,
    topSegmentSessions: top ? top.sessions : 0,
    topSegmentBounceRatePct: top && top.bouncesKnown && top.sessions ? pct(top.bounces / top.sessions) : null,
    botSuspected: Boolean(topClass?.botSuspected || topClass?.class === 'suspected_bot'),
    qualifiedSessions: Math.max(0, total.sessions - nonBuying),
  };
}

/**
 * Average daily sessions, last 28 reported days against the 28 before, on
 * qualified sessions (non-buying countries removed) when exclusions are
 * known. The 95% interval of the ratio of daily means uses the day-to-day
 * spread (delta method on the log ratio), so ordinary daily noise widens it.
 */
function analyzeTrafficDecline(rows, { exclusions = new Set() } = {}) {
  const w = funnelWindows(rows);
  if (!w) return null;
  const daily = new Map();
  for (const row of rows) {
    const isTotal = row.dimension === 'total';
    const isExcluded = row.dimension === 'session_country' && exclusions.has(String(row.dimension_value));
    if (!isTotal && !isExcluded) continue;
    const d = dayMs(row.day);
    if (!daily.has(d)) daily.set(d, { total: null, excluded: 0, carts: 0 });
    const entry = daily.get(d);
    if (isTotal) { entry.total = (entry.total || 0) + num(row.sessions); entry.carts += num(row.cart_sessions); }
    else { entry.excluded += num(row.sessions); entry.carts -= num(row.cart_sessions); }
  }
  const series = (start, end) => [...daily.entries()].filter(([d, e]) => d >= start && d <= end && e.total !== null)
    .map(([, e]) => ({ qualified: Math.max(0, e.total - e.excluded), raw: e.total, carts: Math.max(0, e.carts) }));
  const cur = series(w.currentStartMs, w.latest);
  const prev = series(w.previousStartMs, w.currentStartMs - DAY);
  const sum = (list, key) => list.reduce((acc, x) => acc + x[key], 0);
  const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
  const variance = (list, m) => (list.length > 1 ? list.reduce((a, b) => a + (b - m) ** 2, 0) / (list.length - 1) : 0);
  const curValues = cur.map((x) => x.qualified);
  const prevValues = prev.map((x) => x.qualified);
  const mCur = mean(curValues);
  const mPrev = mean(prevValues);
  let ratio = null; let ratioLow = null; let ratioHigh = null; let z = null;
  if (cur.length && prev.length && mPrev > 0) {
    ratio = mCur / mPrev;
    if (mCur > 0) {
      const se = Math.sqrt(variance(curValues, mCur) / (cur.length * mCur ** 2) + variance(prevValues, mPrev) / (prev.length * mPrev ** 2));
      const log = Math.log(ratio);
      ratioLow = Math.exp(log - Z_95 * se);
      ratioHigh = Math.exp(log + Z_95 * se);
      z = se > 0 ? log / se : null;
    } else { ratioLow = 0; ratioHigh = 0; }
  }

  // Which referrer source fell most (raw sessions; the split is by one dimension only).
  let topSource = null;
  const rawDropDaily = (sum(prev, 'raw') / (prev.length || 1)) - (sum(cur, 'raw') / (cur.length || 1));
  if (rawDropDaily > 0 && cur.length && prev.length) {
    const bySource = new Map();
    for (const row of rows) {
      if (row.dimension !== 'referrer_source') continue;
      const bucket = inCurrent(row, w) ? 'cur' : inPrevious(row, w) ? 'prev' : null;
      if (!bucket) continue;
      const key = String(row.dimension_value ?? '');
      if (!bySource.has(key)) bySource.set(key, { cur: 0, prev: 0 });
      bySource.get(key)[bucket] += num(row.sessions);
    }
    for (const [value, s] of bySource) {
      if (QUIET_VALUES.test(value)) continue;
      const drop = s.prev / prev.length - s.cur / cur.length;
      if (drop > 0 && (!topSource || drop > topSource.drop)) topSource = { value, drop, cur: s.cur, prev: s.prev };
    }
  }
  return {
    currentStart: w.currentStart, currentEnd: w.currentEnd, previousStart: w.previousStart, previousEnd: w.previousEnd, windowDays: w.windowDays,
    sessionBasis: exclusions.size ? 'qualified' : 'raw',
    currentSessions: sum(cur, 'qualified'), previousSessions: sum(prev, 'qualified'), currentDays: cur.length, previousDays: prev.length,
    currentDailySessions: round(mCur, 1), previousDailySessions: round(mPrev, 1),
    dailyChangePct: ratio === null ? null : pct(ratio - 1),
    declineLowPct: ratioHigh === null ? null : pct(1 - ratioHigh), declineHighPct: ratioLow === null ? null : pct(1 - ratioLow),
    zScore: z === null ? null : round(z, 2),
    significant: ratioHigh !== null && ratioHigh < 1,
    rawCurrentSessions: sum(cur, 'raw'), rawPreviousSessions: sum(prev, 'raw'),
    currentCartSessions: sum(cur, 'carts'), previousCartSessions: sum(prev, 'carts'),
    topDecliningSource: topSource ? topSource.value.slice(0, 60) : null,
    topDecliningSourceCurrent: topSource ? topSource.cur : null,
    topDecliningSourcePrevious: topSource ? topSource.prev : null,
    topDecliningSourceSharePct: topSource ? pct(Math.min(1, topSource.drop / rawDropDaily), 1) : null,
    interval: ratioLow === null ? null : { low: 1 - ratioHigh, point: 1 - ratio, high: 1 - ratioLow },
  };
}

/**
 * Traffic sources (referrer, non-content landing pages) whose add-to-cart rate
 * is far below the rest of the store. Blog articles are left to the content
 * detector and product pages to the wave A unavailable-product detector.
 */
function analyzeDeadEndSources(rows) {
  const w = funnelWindows(rows);
  if (!w) return { window: null, candidates: [], daysCovered: 0 };
  const total = totalsOf(rows.filter((r) => r.dimension === 'total' && inCurrent(r, w)));
  const candidates = [];
  const r = RULES.deadEnd;
  for (const dimension of ['referrer_source', 'landing_page_path']) {
    const { split, consistent } = splitOf(rows, dimension, w, total);
    if (!consistent) continue;
    for (const seg of split) {
      if (QUIET_VALUES.test(seg.value)) continue;
      if (dimension === 'landing_page_path' && /^\/(blogs|products)\//i.test(seg.value)) continue;
      const restSessions = total.sessions - seg.sessions;
      const restCarts = total.carts - seg.carts;
      if (seg.sessions < r.minSessions || restCarts < r.minRestCarts || restSessions <= 0 || restCarts > restSessions) continue;
      const comparison = compareProportions(restCarts, restSessions, seg.carts, seg.sessions);
      if (!comparison) continue;
      candidates.push({
        dimension, value: seg.value, comparison,
        evidence: {
          currentStart: w.currentStart, currentEnd: w.currentEnd, windowDays: w.windowDays, daysCovered: total.days.size,
          dimension, dimensionValue: seg.value.slice(0, 100),
          segmentSessions: seg.sessions, segmentCartSessions: seg.carts, segmentOrders: seg.orders,
          restSessions, restCartSessions: restCarts,
          segmentCartRatePct: pct(seg.carts / seg.sessions, 3), restCartRatePct: pct(restCarts / restSessions, 3),
          rateGapLowPct: pct(comparison.diff_low, 3), rateGapHighPct: pct(comparison.diff_high, 3), zScore: round(comparison.z, 2),
        },
      });
    }
  }
  return { window: w, candidates: candidates.sort((a, b) => b.evidence.segmentSessions - a.evidence.segmentSessions), daysCovered: total.days.size };
}

/** Mobile against desktop add-to-cart rate in the current window. */
function analyzeDeviceGap(rows) {
  const w = funnelWindows(rows);
  if (!w) return null;
  const total = totalsOf(rows.filter((r) => r.dimension === 'total' && inCurrent(r, w)));
  const { split, consistent } = splitOf(rows, 'session_device_type', w, total);
  if (!consistent) return null;
  const get = (key) => split.filter((s) => s.value.toLowerCase() === key).reduce((acc, s) => ({ sessions: acc.sessions + s.sessions, carts: acc.carts + s.carts, orders: acc.orders + s.orders }), { sessions: 0, carts: 0, orders: 0 });
  const mobile = get('mobile');
  const desktop = get('desktop');
  const comparison = compareProportions(desktop.carts, desktop.sessions, mobile.carts, mobile.sessions);
  return {
    comparison,
    evidence: {
      currentStart: w.currentStart, currentEnd: w.currentEnd, windowDays: w.windowDays, daysCovered: total.days.size,
      mobileSessions: mobile.sessions, mobileCartSessions: mobile.carts, mobileOrders: mobile.orders,
      desktopSessions: desktop.sessions, desktopCartSessions: desktop.carts, desktopOrders: desktop.orders,
      mobileCartRatePct: mobile.sessions ? pct(mobile.carts / mobile.sessions, 3) : null,
      desktopCartRatePct: desktop.sessions ? pct(desktop.carts / desktop.sessions, 3) : null,
      rateGapLowPct: comparison ? pct(comparison.diff_low, 3) : null, rateGapHighPct: comparison ? pct(comparison.diff_high, 3) : null,
      zScore: comparison ? round(comparison.z, 2) : null,
    },
  };
}

/** Qualified funnel totals for the current and previous 28-day windows. */
function analyzeStageRates(rows, { exclusions = new Set() } = {}) {
  const w = funnelWindows(rows);
  if (!w) return null;
  return {
    window: w,
    sessionBasis: exclusions.size ? 'qualified' : 'raw',
    current: qualifiedTotals(rows, exclusions, (r) => inCurrent(r, w)),
    previous: qualifiedTotals(rows, exclusions, (r) => inPrevious(r, w)),
  };
}

function articleIndex(blogs, { activeHandles, storeHosts = [] }) {
  const hosts = new Set(storeHosts.map((h) => String(h).toLowerCase().replace(/^www\./, '')));
  const index = new Map();
  for (const blog of blogs || []) {
    const blogHandle = text(blog?.handle, 255)?.toLowerCase();
    if (!blogHandle) continue;
    const nodes = Array.isArray(blog?.articles?.nodes) ? blog.articles.nodes : Array.isArray(blog?.articles) ? blog.articles : [];
    for (const article of nodes) {
      const handle = text(article?.handle, 255)?.toLowerCase();
      if (!handle) continue;
      const links = Array.isArray(article?.productLinks) ? article.productLinks : [];
      const linksActive = links.some((link) => {
        const h = typeof link?.handle === 'string' ? link.handle.toLowerCase() : null;
        const host = link?.host ? String(link.host).toLowerCase().replace(/^www\./, '').replace(/:\d+$/, '') : null;
        return h && (!host || hosts.has(host)) && activeHandles.has(h);
      });
      index.set(`/blogs/${blogHandle}/${handle}`, { linksActive, links: links.length });
    }
  }
  return index;
}

const normalizeLandingPath = (value) => String(value || '').toLowerCase().replace(/[?#].*$/, '').replace(/^\/[a-z]{2}(-[a-z]{2,4})?(?=\/blogs\/)/, '').replace(/\/+$/, '');

/** Blog-article landings over the window and whether the visited articles link a product for sale. */
function analyzeContentCommerce(rows, blogs, { activeHandles = new Set(), storeHosts = [] } = {}) {
  const w = funnelWindows(rows);
  if (!w) return null;
  const total = totalsOf(rows.filter((r) => r.dimension === 'total' && inCurrent(r, w)));
  const landing = rows.filter((r) => r.dimension === 'landing_page_path' && inCurrent(r, w));
  const landingDays = new Set(landing.map((r) => dayMs(r.day))).size;
  const byPath = new Map();
  for (const row of landing) {
    const path = normalizeLandingPath(row.dimension_value);
    if (!path.startsWith('/blogs/')) continue;
    if (!byPath.has(path)) byPath.set(path, { sessions: 0, carts: 0, orders: 0 });
    const entry = byPath.get(path);
    entry.sessions += num(row.sessions); entry.carts += num(row.cart_sessions); entry.orders += num(row.completed_sessions);
  }
  const index = articleIndex(blogs, { activeHandles, storeHosts });
  let sessions = 0; let carts = 0; let orders = 0;
  let withTraffic = 0; let withoutLink = 0; let sessionsWithoutLink = 0;
  let top = null;
  for (const [path, entry] of byPath) {
    sessions += entry.sessions; carts += entry.carts; orders += entry.orders;
    const article = index.get(path);
    if (!article) continue;
    if (entry.sessions >= RULES.content.minArticleSessions) {
      withTraffic += 1;
      if (!article.linksActive) { withoutLink += 1; sessionsWithoutLink += entry.sessions; }
    }
    if (!top || entry.sessions > top.sessions) top = { path, sessions: entry.sessions, linksActive: article.linksActive };
  }
  return {
    currentStart: w.currentStart, currentEnd: w.currentEnd, windowDays: w.windowDays, daysCovered: landingDays,
    contentSessions: sessions, contentCartSessions: carts, contentOrders: orders, contentPathsCount: byPath.size,
    contentSharePct: total.sessions ? pct(sessions / total.sessions, 1) : 0,
    articlesWithTrafficCount: withTraffic, articlesWithoutProductLinkCount: withoutLink, sessionsWithoutProductLink: sessionsWithoutLink,
    topArticlePath: top ? top.path.slice(0, 160) : null, topArticleSessions: top ? top.sessions : 0,
    topArticleLinksProduct: top ? top.linksActive : null,
  };
}

/**
 * Active top-level products with thin descriptions or no images, weighted by
 * landing sessions on their pages. `media` is the product.media payload list
 * (null when not synced).
 */
function analyzeProductContent(products, media, landingRows = [], { minChars = RULES.productContent.minChars } = {}) {
  const active = (products || []).filter((p) => p && String(p.status || '').toLowerCase() === 'active' && !p.parent_external_id);
  const mediaKnown = Array.isArray(media) && media.length > 0;
  const mediaCount = new Map();
  for (const m of media || []) {
    const id = typeof m?.id === 'string' ? m.id.replace(/^.*\//, '') : null;
    if (id) mediaCount.set(id, Array.isArray(m?.media?.nodes) ? m.media.nodes.length : 0);
  }
  const landing = new Map();
  for (const row of landingRows || []) {
    const handle = productHandleOf(String(row.dimension_value || '').toLowerCase());
    if (handle) landing.set(handle, (landing.get(handle) || 0) + num(row.sessions));
  }
  let thin = 0; let empty = 0; let noMedia = 0; let thinSessions = 0; let productSessions = 0; let top = null;
  for (const p of active) {
    const length = plainText(p.description).length;
    const handle = typeof p.slug === 'string' ? p.slug.toLowerCase() : null;
    const sessions = handle ? landing.get(handle) || 0 : 0;
    productSessions += sessions;
    if (mediaKnown && mediaCount.has(String(p.external_id)) && mediaCount.get(String(p.external_id)) === 0) noMedia += 1;
    if (length < minChars) {
      thin += 1;
      if (length === 0) empty += 1;
      thinSessions += sessions;
      if (sessions > 0 && (!top || sessions > top.sessions)) top = { handle, sessions };
    }
  }
  return {
    activeProductsCount: active.length, thinDescriptionCount: thin, emptyDescriptionCount: empty, noMediaCount: noMedia, mediaKnown,
    thinSharePct: active.length ? pct(thin / active.length, 1) : 0, minDescriptionChars: minChars,
    thinPageLandingSessions: thinSessions, productLandingSessions: productSessions,
    topThinProduct: top ? top.handle.slice(0, 120) : null, topThinProductSessions: top ? top.sessions : 0,
  };
}

/**
 * Variant price errors on active products: a compare-at price below the price
 * (never a valid sale price), and prices 10x above or below the median of the
 * same product type (types with at least 10 variants; gift cards excluded).
 */
function analyzePrices(variants, products, { rules = RULES.price } = {}) {
  const productById = new Map((products || []).filter((p) => p && String(p.status || '').toLowerCase() === 'active')
    .map((p) => [String(p.external_id), p]));
  const rows = [];
  for (const v of variants || []) {
    const product = productById.get(String(v?.product_external_id));
    if (!product) continue;
    const price = Number(v.price);
    if (!Number.isFinite(price) || price <= 0) continue;
    const compareAt = v.compare_at_price === null || v.compare_at_price === undefined ? null : Number(v.compare_at_price);
    rows.push({ product, title: v.title, price, compareAt: Number.isFinite(compareAt) ? compareAt : null });
  }
  const compareErrors = rows.filter((r) => r.compareAt !== null && r.compareAt > 0 && r.compareAt < r.price);
  const giftCard = (r) => /gift\s*card/i.test(`${r.product.name || ''} ${r.product.type || ''}`);
  const byType = new Map();
  for (const r of rows) {
    if (giftCard(r)) continue;
    const key = String(r.product.type || '').trim().toLowerCase();
    if (!key) continue;
    if (!byType.has(key)) byType.set(key, []);
    byType.get(key).push(r);
  }
  const outliers = [];
  for (const list of byType.values()) {
    if (list.length < rules.minTypeVariants) continue;
    const sorted = list.map((r) => r.price).sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    for (const r of list) if (median > 0 && (r.price >= rules.outlierRatio * median || r.price <= median / rules.outlierRatio)) outliers.push({ ...r, median });
  }
  const top = compareErrors.sort((a, b) => (b.price - b.compareAt) - (a.price - a.compareAt))[0] || null;
  const topOutlier = outliers.sort((a, b) => Math.abs(Math.log(b.price / b.median)) - Math.abs(Math.log(a.price / a.median)))[0] || null;
  const example = top || topOutlier;
  return {
    variantsCheckedCount: rows.length,
    compareAtBelowPriceCount: compareErrors.length,
    compareAtBelowPriceProductsCount: new Set(compareErrors.map((r) => String(r.product.external_id))).size,
    priceOutliersCount: outliers.length,
    outlierRatio: rules.outlierRatio,
    topAnomalyKind: top ? 'compare_at_below_price' : topOutlier ? 'type_outlier' : null,
    topAnomalyProduct: example ? text(example.product.name, 120) : null,
    topAnomalyVariant: example ? text(example.title, 80) : null,
    topAnomalyPrice: example ? round(example.price, 2) : null,
    topAnomalyCompareAt: top ? round(top.compareAt, 2) : null,
  };
}

/** Per-customer order times (live orders with a customer), oldest first. */
function customerHistories(orders) {
  const byCustomer = new Map();
  for (const o of orders || []) {
    if (!o?.customer_id || !(o.ordered_at instanceof Date)) continue;
    if (!byCustomer.has(o.customer_id)) byCustomer.set(o.customer_id, []);
    byCustomer.get(o.customer_id).push(o);
  }
  for (const list of byCustomer.values()) list.sort((a, b) => a.ordered_at - b.ordered_at);
  return byCustomer;
}

/** Share of buyers whose first order was 90 days to 12 months ago and who never ordered again. */
function analyzeOneAndDone(orders, { now, rules = RULES.oneAndDone } = {}) {
  const end = now.getTime() - rules.matureDays * DAY;
  const start = end - rules.cohortDays * DAY;
  let matured = 0; let one = 0;
  for (const list of customerHistories(orders).values()) {
    const first = list[0].ordered_at.getTime();
    if (first < start || first >= end) continue;
    matured += 1;
    if (list.filter((o) => o.ordered_at.getTime() < now.getTime()).length === 1) one += 1;
  }
  const interval = wilson(one, matured);
  return {
    cohortStart: new Date(start).toISOString(), cohortEnd: new Date(end).toISOString(), matureDays: rules.matureDays,
    maturedBuyersCount: matured, oneOrderBuyersCount: one,
    oneAndDoneRatePct: matured ? pct(one / matured, 1) : null,
    rateLowPct: interval ? pct(interval.low, 1) : null, rateHighPct: interval ? pct(interval.high, 1) : null,
    reviewLinePct: pct(rules.reviewLine, 1),
    significant: Boolean(interval && interval.low > rules.reviewLine),
  };
}

/** Repeat buyers whose time since their last order is far past their usual gap. */
function analyzeLapsingBuyers(orders, { now, rules = RULES.lapsing } = {}) {
  let repeat = 0; let lapsing = 0; let spend = 0; let longest = 0;
  const gaps = [];
  const currencies = new Set();
  for (const list of customerHistories(orders).values()) {
    const past = list.filter((o) => o.ordered_at.getTime() < now.getTime());
    if (past.length < 2) continue;
    repeat += 1;
    const own = [];
    for (let i = 1; i < past.length; i += 1) own.push((past[i].ordered_at - past[i - 1].ordered_at) / DAY);
    own.sort((a, b) => a - b);
    const median = own.length % 2 ? own[(own.length - 1) / 2] : (own[own.length / 2 - 1] + own[own.length / 2]) / 2;
    gaps.push(median);
    const lapse = (now.getTime() - past[past.length - 1].ordered_at.getTime()) / DAY;
    if (lapse > Math.max(rules.minGapDays, rules.gapMultiple * median) && lapse <= rules.maxDays) {
      lapsing += 1;
      longest = Math.max(longest, lapse);
      for (const o of past) {
        const total = Number(o.total);
        if (Number.isFinite(total) && total > 0) spend += total;
        if (o.currency) currencies.add(String(o.currency).toUpperCase());
      }
    }
  }
  gaps.sort((a, b) => a - b);
  const single = currencies.size === 1 ? [...currencies][0] : null;
  return {
    repeatBuyersCount: repeat, lapsingBuyersCount: lapsing,
    lapsingSharePct: repeat ? pct(lapsing / repeat, 1) : null,
    medianGapDays: gaps.length ? Math.round(gaps[Math.floor(gaps.length / 2)]) : null,
    longestLapseDays: Math.round(longest),
    ...(single && spend > 0 ? { lapsingRecordedSpend: round(spend, 2), currency: single } : {}),
  };
}

/** 90-day repeat rate of the latest matured first-order cohort against the two before it. */
function analyzeCohortRepeat(orders, { now, rules = RULES.cohort } = {}) {
  const latestEnd = now.getTime() - rules.repeatDays * DAY;
  const latestStart = latestEnd - rules.cohortDays * DAY;
  const priorStart = latestStart - rules.priorCohorts * rules.cohortDays * DAY;
  const arms = { latest: { buyers: 0, repeaters: 0 }, prior: { buyers: 0, repeaters: 0 } };
  for (const list of customerHistories(orders).values()) {
    const first = list[0].ordered_at.getTime();
    const arm = first >= latestStart && first < latestEnd ? arms.latest : first >= priorStart && first < latestStart ? arms.prior : null;
    if (!arm) continue;
    arm.buyers += 1;
    if (list.some((o, i) => i > 0 && o.ordered_at.getTime() - first <= rules.repeatDays * DAY && o.ordered_at.getTime() < now.getTime())) arm.repeaters += 1;
  }
  const comparison = compareProportions(arms.prior.repeaters, arms.prior.buyers, arms.latest.repeaters, arms.latest.buyers);
  return {
    comparison,
    evidence: {
      latestCohortStart: new Date(latestStart).toISOString(), latestCohortEnd: new Date(latestEnd).toISOString(),
      priorCohortStart: new Date(priorStart).toISOString(), repeatWindowDays: rules.repeatDays,
      latestCohortBuyers: arms.latest.buyers, latestCohortRepeaters: arms.latest.repeaters,
      priorCohortBuyers: arms.prior.buyers, priorCohortRepeaters: arms.prior.repeaters,
      latestRepeatRatePct: arms.latest.buyers ? pct(arms.latest.repeaters / arms.latest.buyers, 1) : null,
      priorRepeatRatePct: arms.prior.buyers ? pct(arms.prior.repeaters / arms.prior.buyers, 1) : null,
      relativeDropPct: comparison && comparison.relative_gap !== null ? pct(comparison.relative_gap, 1) : null,
      zScore: comparison ? round(comparison.z, 2) : null,
    },
  };
}

// ---------------------------------------------------------------------------
// Detectors
// ---------------------------------------------------------------------------

const intervalText = (lowPct, highPct) => (Number.isFinite(lowPct) && Number.isFinite(highPct) ? `${lowPct}% to ${highPct}%` : 'unavailable');

function detectNonBuyingTraffic({ scope, evidence, observedAt }) {
  const r = RULES.nonBuying;
  const e = evidence;
  if (!scopeOk(scope) || !e || !int(e.daysCovered, RULES.window.minDaysCovered) || !int(e.nonBuyingSessions, r.minSessions) ||
      !int(e.totalSessions, 1) || e.nonBuyingSessions / e.totalSessions < r.minShare || !int(e.nonBuyingSegmentsCount, 1)) return null;
  const share = e.nonBuyingSessions / e.totalSessions;
  const bounce = Number.isFinite(e.topSegmentBounceRatePct) ? ` ${e.topSegmentBounceRatePct}% of its sessions left after one page${e.botSuspected ? ', a pattern typical of automated traffic' : ''}.` : '';
  const item = buildFinding(T.NON_BUYING_TRAFFIC, scope, share >= 0.25 ? 'medium' : 'low',
    `${fmtPct(share)} of visits come from ${e.nonBuyingSegmentsCount === 1 ? 'a country that never adds' : 'countries that never add'} to cart`,
    `Over the ${e.windowDays} reported days to ${e.currentEnd}, ${plural(e.nonBuyingSessions, 'session', 'sessions')} of ${fmtInt(e.totalSessions)} came from ${e.nonBuyingSegments} with no cart and no order. Over 8 weeks this traffic never added to cart, although its volume would have produced carts at the rest of the store's rate.${bounce} Revluma leaves it out of qualified sessions, so the store's conversion rate is read on ${fmtInt(e.qualifiedSessions)} sessions.`,
    base(scope, 'shopifyql_sessions', { ...e, observed_at: observedAt }),
    { label: 'Review traffic by country', route: '/dashboard/rev-intell',
      guidance: 'Check the listed countries in Shopify Analytics (Sessions by location). If you do not sell there, exclude them from ads and review bot protection.',
      measurement: 'Compare the non-buying share of sessions over the next 28 days.' });
  return withKey(item, currentKey(T.NON_BUYING_TRAFFIC, scope.storeId));
}

function detectTrafficDecline({ scope, evidence, observedAt }) {
  const r = RULES.decline;
  const e = evidence;
  if (!scopeOk(scope) || !e || !int(e.currentDays, r.minDays) || !int(e.previousDays, r.minDays) || !int(e.previousSessions, r.minPreviousSessions) ||
      !Number.isFinite(e.currentDailySessions) || !(e.previousDailySessions > 0) || !e.interval) return null;
  const ratio = (e.currentSessions / e.currentDays) / (e.previousSessions / e.previousDays);
  if (!(ratio <= r.maxRatio) || e.significant !== true) return null;
  const basis = e.sessionBasis === 'qualified' ? 'qualified sessions (countries that never buy left out)' : 'sessions';
  const source = e.topDecliningSource
    ? ` By referrer, the largest fall is ${e.topDecliningSource}: ${fmtInt(e.topDecliningSourcePrevious)} sessions before against ${fmtInt(e.topDecliningSourceCurrent)} now, about ${Math.round(e.topDecliningSourceSharePct)}% of the fall in all sessions.` : '';
  const carts = Number.isInteger(e.currentCartSessions) && Number.isInteger(e.previousCartSessions)
    ? ` Cart sessions went from ${fmtInt(e.previousCartSessions)} to ${fmtInt(e.currentCartSessions)}${e.currentCartSessions >= e.previousCartSessions ? ', so the fall is in visits that were not adding to cart' : ''}.` : '';
  const cartsFell = e.currentCartSessions < e.previousCartSessions;
  const item = buildFinding(T.TRAFFIC_DECLINE, scope, cartsFell && ratio <= 0.5 ? 'high' : 'medium',
    `Daily visits fell ${Math.round((1 - ratio) * 100)}% against the previous 28 days`,
    `Average daily ${basis} were ${fmtInt(e.currentDailySessions)} over the ${e.currentDays} reported days to ${e.currentEnd}, against ${fmtInt(e.previousDailySessions)} over the ${e.previousDays} days before (95% interval of the fall: ${intervalText(e.declineLowPct, e.declineHighPct)}).${source}${carts} The comparison does not establish why traffic fell.`,
    base(scope, 'shopifyql_sessions', (({ interval, ...rest }) => ({ ...rest, observed_at: observedAt }))(e)),
    { label: 'Check the falling source', route: '/dashboard/rev-intell',
      guidance: 'Open Shopify Analytics (Sessions by referrer) for the listed source and check search rankings, social posts, ads and referral links in the same period.',
      measurement: 'Compare average daily sessions over the next 28 days with the same previous window.' });
  return withKey(item, currentKey(T.TRAFFIC_DECLINE, scope.storeId));
}

function detectDeadEndSources({ scope, analysis, observedAt }) {
  if (!scopeOk(scope) || !analysis || !analysis.window || analysis.daysCovered < RULES.window.minDaysCovered) return [];
  const r = RULES.deadEnd;
  const out = [];
  for (const c of analysis.candidates) {
    if (out.length >= r.maxFindings) break;
    const e = c.evidence;
    const segRate = e.segmentCartSessions / e.segmentSessions;
    const restRate = e.restCartSessions / e.restSessions;
    if (!(segRate < r.maxRelativeRate * restRate) || !(c.comparison.z >= r.minZ) || !(c.comparison.diff_low > 0)) continue;
    const label = c.dimension === 'referrer_source' ? `Visitors from ${e.dimensionValue}` : `Visitors landing on ${e.dimensionValue}`;
    const item = buildFinding(T.DEAD_END_SOURCE, { ...scope, segment: `${c.dimension}:${e.dimensionValue}` }, e.segmentSessions >= 1000 ? 'medium' : 'low',
      `${label} almost never add to cart`,
      `Over the ${e.windowDays} reported days to ${e.currentEnd}, ${plural(e.segmentSessions, 'session', 'sessions')} ${c.dimension === 'referrer_source' ? `came from ${e.dimensionValue}` : `landed on ${e.dimensionValue}`} and ${plural(e.segmentCartSessions, 'added to cart', 'added to cart')} (${fmtPct(segRate)}), against ${fmtPct(restRate)} for the rest of the store's sessions (95% interval of the gap: ${intervalText(e.rateGapLowPct, e.rateGapHighPct)} points, z = ${e.zScore}). ${plural(e.segmentOrders, 'order', 'orders')} came from these sessions. The gap shows where visits stop, not why.`,
      base(scope, 'shopifyql_sessions', { ...e, observed_at: observedAt }),
      { label: 'Review where this traffic lands', route: '/dashboard/rev-intell',
        guidance: 'Open the pages this source sends visitors to and check each shows a product, a price and an add-to-cart path; for search traffic, add product links to the pages that rank.',
        measurement: 'Compare this source\'s add-to-cart rate with the rest of the store over the next 28 days.' });
    out.push(withKey(item, `${T.DEAD_END_SOURCE}:${scope.storeId}:${c.dimension}:${e.dimensionValue.slice(0, 120)}`));
  }
  return out;
}

function detectDeviceGap({ scope, analysis, observedAt }) {
  const r = RULES.device;
  if (!scopeOk(scope) || !analysis || !analysis.comparison) return null;
  const e = analysis.evidence;
  if (!int(e.daysCovered, RULES.window.minDaysCovered) || !int(e.mobileSessions, r.minMobileSessions) || !int(e.desktopCartSessions, r.minDesktopCarts)) return null;
  const m = e.mobileCartSessions / e.mobileSessions;
  const dk = e.desktopCartSessions / e.desktopSessions;
  if (!(m < r.maxRelativeRate * dk) || !(analysis.comparison.z >= r.minZ) || !(analysis.comparison.diff_low > 0)) return null;
  const item = buildFinding(T.DEVICE_GAP, { ...scope, segment: 'mobile' }, m < 0.35 * dk ? 'medium' : 'low',
    'Mobile visitors add to cart far less often than desktop visitors',
    `Over the ${e.windowDays} reported days to ${e.currentEnd}, ${fmtPct(m)} of ${fmtInt(e.mobileSessions)} mobile sessions added to cart (${fmtInt(e.mobileCartSessions)}), against ${fmtPct(dk)} of ${fmtInt(e.desktopSessions)} desktop sessions (${fmtInt(e.desktopCartSessions)}); 95% interval of the gap: ${intervalText(e.rateGapLowPct, e.rateGapHighPct)} points, z = ${e.zScore}. The gap shows where buying stops on phones, not why.`,
    base(scope, 'shopifyql_sessions', { ...e, observed_at: observedAt }),
    { label: 'Test the store on a phone', route: '/dashboard/rev-intell',
      guidance: 'Place a test order on a phone: check the product page layout, the add-to-cart button position, pop-ups covering the page and which express payment options appear.',
      measurement: 'Compare the mobile and desktop add-to-cart rates over the next 28 days.' });
  return withKey(item, currentKey(T.DEVICE_GAP, scope.storeId));
}

/** Rate below a review line: Wilson interval and whether the whole interval sits below the line. */
function lineCheck(successes, trials, line) {
  const interval = wilson(successes, trials);
  if (!interval) return null;
  return { rate: interval.p, low: interval.low, high: interval.high, significant: interval.high < line,
    z: (line - interval.p) / Math.sqrt((line * (1 - line)) / trials) };
}

function detectCartToCheckoutDrop({ scope, analysis, observedAt }) {
  const r = RULES.cartToCheckout;
  if (!scopeOk(scope) || !analysis) return null;
  const { current: c, previous: p, window: w } = analysis;
  if (!int(c.days, RULES.window.minDaysCovered) || !int(c.carts, r.minCarts) || c.checkouts > c.carts) return null;
  const check = lineCheck(c.checkouts, c.carts, r.reviewLine);
  if (!check || !(check.rate < r.reviewLine)) return null;
  const prevRate = p.carts > 0 && p.checkouts <= p.carts ? p.checkouts / p.carts : null;
  const evidence = {
    currentStart: w.currentStart, currentEnd: w.currentEnd, previousStart: w.previousStart, previousEnd: w.previousEnd, windowDays: w.windowDays,
    daysCovered: c.days, sessionBasis: analysis.sessionBasis, cartSessions: c.carts, checkoutSessions: c.checkouts,
    cartToCheckoutRatePct: pct(check.rate, 1), rateLowPct: pct(check.low, 1), rateHighPct: pct(check.high, 1), reviewLinePct: pct(r.reviewLine, 0),
    zScore: round(check.z, 2), significant: check.significant,
    previousDenominator: p.carts, previousSuccesses: p.checkouts, previousRatePct: prevRate === null ? null : pct(prevRate, 1),
  };
  const prevText = prevRate === null ? '' : ` In the previous 28 days it was ${fmtPct(prevRate)} (${fmtInt(p.checkouts)} of ${fmtInt(p.carts)}).`;
  const hedge = check.significant ? '' : ` With ${fmtInt(c.carts)} cart sessions the interval still reaches the ${evidence.reviewLinePct}% review line, so treat this as a rate to watch rather than a settled one.`;
  const item = buildFinding(T.CART_TO_CHECKOUT, scope, check.significant ? 'medium' : 'low',
    'Most shoppers who add to cart never reach checkout',
    `Over the ${w.windowDays} reported days to ${w.currentEnd}, ${fmtInt(c.checkouts)} of ${fmtInt(c.carts)} cart sessions reached checkout (${fmtPct(check.rate)}; 95% interval ${evidence.rateLowPct}% to ${evidence.rateHighPct}%), below the ${evidence.reviewLinePct}% review line.${prevText}${hedge} The review line is not an industry benchmark.`,
    base(scope, 'shopifyql_sessions', { ...evidence, observed_at: observedAt }),
    { label: 'Walk through the cart', route: '/dashboard/rev-intell',
      guidance: 'Add a product to the cart on mobile and desktop and go to checkout: check the cart page or drawer, shipping estimate, discount field and checkout button.',
      measurement: 'Compare the share of cart sessions that reach checkout over the next 28 days.' });
  return withKey(item, currentKey(T.CART_TO_CHECKOUT, scope.storeId));
}

function detectStoreConversionLow({ scope, analysis, observedAt }) {
  const r = RULES.storeConversion;
  if (!scopeOk(scope) || !analysis) return null;
  const { current: c, previous: p, window: w } = analysis;
  if (!int(c.days, RULES.window.minDaysCovered) || !int(c.sessions, r.minSessions) || c.orders > c.sessions) return null;
  const check = lineCheck(c.orders, c.sessions, r.reviewLine);
  if (!check || !(check.rate < r.reviewLine)) return null;
  const prevRate = p.sessions > 0 && p.orders <= p.sessions ? p.orders / p.sessions : null;
  const evidence = {
    currentStart: w.currentStart, currentEnd: w.currentEnd, previousStart: w.previousStart, previousEnd: w.previousEnd, windowDays: w.windowDays,
    daysCovered: c.days, sessionBasis: analysis.sessionBasis, qualifiedSessions: c.sessions, completedSessions: c.orders, rawSessions: c.rawSessions,
    conversionRatePct: pct(check.rate, 3), rateLowPct: pct(check.low, 3), rateHighPct: pct(check.high, 3), reviewLinePct: pct(r.reviewLine, 1),
    zScore: round(check.z, 2), significant: check.significant,
    previousDenominator: p.sessions, previousSuccesses: p.orders, previousRatePct: prevRate === null ? null : pct(prevRate, 3),
  };
  const basis = analysis.sessionBasis === 'qualified' ? ` qualified sessions (${fmtInt(c.rawSessions - c.sessions)} from countries that never buy left out)` : ' sessions';
  const hedge = check.significant ? '' : ` With this many sessions the interval still reaches the ${evidence.reviewLinePct}% review line.`;
  const item = buildFinding(T.STORE_CONVERSION_LOW, scope, check.significant ? 'medium' : 'low',
    'Very few visits become orders',
    `Over the ${w.windowDays} reported days to ${w.currentEnd}, ${fmtInt(c.orders)} of ${fmtInt(c.sessions)}${basis} became orders (${evidence.conversionRatePct}%; 95% interval ${evidence.rateLowPct}% to ${evidence.rateHighPct}%), below the ${evidence.reviewLinePct}% review line.${prevRate === null ? '' : ` In the previous 28 days it was ${evidence.previousRatePct}%.`}${hedge} This is a symptom: the traffic, landing and cart findings show where sessions stop. The review line is not an industry benchmark.`,
    base(scope, 'shopifyql_sessions', { ...evidence, observed_at: observedAt }),
    { label: 'Find where visits stop', route: '/dashboard/rev-intell',
      guidance: 'Start with the traffic quality, landing page and cart findings, then place a test order end to end on mobile and desktop.',
      measurement: 'Compare the session-to-order rate on qualified sessions over the next 28 days.' });
  return withKey(item, currentKey(T.STORE_CONVERSION_LOW, scope.storeId));
}

function detectContentCommerceGap({ scope, evidence, observedAt }) {
  const r = RULES.content;
  const e = evidence;
  if (!scopeOk(scope) || !e || !int(e.daysCovered, RULES.window.minDaysCovered) || !int(e.contentSessions, r.minSessions) ||
      !int(e.contentCartSessions) || e.contentCartSessions / e.contentSessions >= r.maxCartRate || !int(e.contentPathsCount, 1)) return null;
  const links = e.articlesWithTrafficCount > 0
    ? ` Of ${plural(e.articlesWithTrafficCount, 'article', 'articles')} with at least ${r.minArticleSessions} landing sessions, ${fmtInt(e.articlesWithoutProductLinkCount)} ${e.articlesWithoutProductLinkCount === 1 ? 'links' : 'link'} to no product that is for sale (${plural(e.sessionsWithoutProductLink, 'session', 'sessions')}).` : '';
  const top = e.topArticlePath ? ` The most visited is ${e.topArticlePath} (${plural(e.topArticleSessions, 'session', 'sessions')}${e.topArticleLinksProduct === false ? ', no product link' : e.topArticleLinksProduct ? ', links a product' : ''}).` : '';
  const item = buildFinding(T.CONTENT_GAP, scope, e.contentSharePct >= 25 ? 'medium' : 'low',
    `Blog articles draw ${Math.round(e.contentSharePct)}% of visits that almost never reach a cart`,
    `Over the ${e.windowDays} reported days to ${e.currentEnd}, ${plural(e.contentSessions, 'session', 'sessions')} started on ${plural(e.contentPathsCount, 'blog page', 'blog pages')} and ${plural(e.contentCartSessions, 'added to cart', 'added to cart')} (${fmtPct(e.contentCartSessions / e.contentSessions)}), with ${plural(e.contentOrders, 'order', 'orders')}.${links}${top}`,
    base(scope, 'shopifyql_sessions', { ...e, observed_at: observedAt }),
    { label: 'Link articles to products', route: '/dashboard/rev-intell',
      guidance: 'Add links or a product block for the products each article discusses, starting with the most visited articles.',
      measurement: 'Compare the add-to-cart rate of sessions that land on articles over the next 28 days.' });
  return withKey(item, currentKey(T.CONTENT_GAP, scope.storeId));
}

function detectProductContentGap({ scope, evidence, observedAt }) {
  const r = RULES.productContent;
  const e = evidence;
  if (!scopeOk(scope) || !e || !int(e.activeProductsCount, r.minProducts)) return null;
  const thin = e.thinDescriptionCount >= r.minProducts && e.thinDescriptionCount / e.activeProductsCount >= r.minShare;
  const bare = e.noMediaCount >= r.minProducts && e.noMediaCount / e.activeProductsCount >= r.minShare;
  if (!thin && !bare) return null;
  const parts = [];
  if (e.thinDescriptionCount) parts.push(`${fmtInt(e.thinDescriptionCount)} of ${fmtInt(e.activeProductsCount)} active products (${e.thinSharePct}%) have under ${e.minDescriptionChars} characters of description${e.emptyDescriptionCount ? `, ${fmtInt(e.emptyDescriptionCount)} of them none at all` : ''}`);
  if (e.noMediaCount) parts.push(`${fmtInt(e.noMediaCount)} have no image or video`);
  const traffic = e.thinPageLandingSessions > 0
    ? ` Their pages received ${plural(e.thinPageLandingSessions, 'landing session', 'landing sessions')} in the last 28 reported days${e.topThinProduct ? `, most on /products/${e.topThinProduct} (${fmtInt(e.topThinProductSessions)})` : ''}.` : '';
  const item = buildFinding(T.PRODUCT_CONTENT_GAP, scope, e.thinPageLandingSessions >= 100 ? 'medium' : 'low',
    `${fmtInt(thin ? e.thinDescriptionCount : e.noMediaCount)} active products have ${thin ? 'no real description' : 'no images'}`,
    `${parts.join('; ')}.${traffic} Shoppers on these pages have little to decide on.`,
    base(scope, 'products', { ...e, observed_at: observedAt }),
    { label: 'Fill in product pages', route: '/dashboard/rev-intell',
      guidance: 'Write a short description (what it is, format, who it is for) and add images, starting with the products that receive the most landing visits.',
      measurement: 'Confirm the number of thin product pages falls after the next catalogue sync.' });
  return withKey(item, currentKey(T.PRODUCT_CONTENT_GAP, scope.storeId));
}

function detectPriceAnomalies({ scope, evidence, observedAt, currency = null }) {
  const e = evidence;
  if (!scopeOk(scope) || !e || !int(e.variantsCheckedCount, 1) || !(e.compareAtBelowPriceCount + e.priceOutliersCount >= 1)) return null;
  const parts = [];
  if (e.compareAtBelowPriceCount) parts.push(`${plural(e.compareAtBelowPriceCount, 'variant', 'variants')} on ${plural(e.compareAtBelowPriceProductsCount, 'product', 'products')} have a compare-at price below the price, which is never a valid sale price`);
  if (e.priceOutliersCount) parts.push(`${plural(e.priceOutliersCount, 'variant is', 'variants are')} priced at least ${e.outlierRatio} times above or below the median of their product type`);
  const money = (value) => (currency ? formatMoney(value, currency) : String(value));
  const example = e.topAnomalyProduct
    ? ` Example: ${e.topAnomalyProduct}${e.topAnomalyVariant ? ` (${e.topAnomalyVariant})` : ''} at ${money(e.topAnomalyPrice)}${e.topAnomalyKind === 'compare_at_below_price' ? ` with a compare-at price of ${money(e.topAnomalyCompareAt)}` : ''}.` : '';
  const item = buildFinding(T.PRICE_ANOMALY, scope, e.compareAtBelowPriceCount >= 10 ? 'medium' : 'low',
    `${fmtInt(e.compareAtBelowPriceCount + e.priceOutliersCount)} variant prices look wrong`,
    `Of ${fmtInt(e.variantsCheckedCount)} priced variants on active products, ${parts.join(', and ')}.${example} Whether the price or the compare-at price is the mistake needs a person to decide.`,
    base(scope, 'product_variants', { ...e, observed_at: observedAt }),
    { label: 'Correct the prices', route: '/dashboard/rev-intell',
      guidance: 'Open the listed variants in Shopify Admin (Products) and correct the price or compare-at price; a compare-at price should be above the price or empty.',
      measurement: 'Confirm no active variant has a compare-at price below its price after the next catalogue sync.' });
  return withKey(item, currentKey(T.PRICE_ANOMALY, scope.storeId));
}

function detectOneAndDone({ scope, evidence, observedAt }) {
  const r = RULES.oneAndDone;
  const e = evidence;
  if (!scopeOk(scope) || !e || !int(e.maturedBuyersCount, r.minBuyers) || !int(e.oneOrderBuyersCount) ||
      e.oneOrderBuyersCount / e.maturedBuyersCount < r.reviewLine) return null;
  const hedge = e.significant ? '' : ` With ${fmtInt(e.maturedBuyersCount)} buyers the interval still reaches the ${e.reviewLinePct}% review line.`;
  const item = buildFinding(T.ONE_AND_DONE, scope, e.significant ? 'medium' : 'low',
    `${Math.round(e.oneAndDoneRatePct)}% of last year's buyers never ordered again`,
    `Of ${fmtInt(e.maturedBuyersCount)} customers whose first order was between ${e.cohortStart.slice(0, 10)} and ${e.cohortEnd.slice(0, 10)}, ${fmtInt(e.oneOrderBuyersCount)} have ordered only once (${e.oneAndDoneRatePct}%; 95% interval ${intervalText(e.rateLowPct, e.rateHighPct)}), at or above the ${e.reviewLinePct}% review line.${hedge} Every buyer counted had at least ${e.matureDays} days to return.`,
    base(scope, 'orders', { ...e, observed_at: observedAt }),
    { label: 'Give first-time buyers a reason to return', route: '/dashboard/rev-intell',
      guidance: 'Set up a post-purchase flow: thank-you email, a related product and a reason to come back, and review what first-time buyers receive after their order.',
      measurement: 'Compare the share of buyers with a second order over the next cohort.' });
  return withKey(item, currentKey(T.ONE_AND_DONE, scope.storeId));
}

function detectLapsingBuyers({ scope, evidence, observedAt }) {
  const r = RULES.lapsing;
  const e = evidence;
  if (!scopeOk(scope) || !e || !int(e.repeatBuyersCount, 1) || !int(e.lapsingBuyersCount, r.minLapsing) || e.lapsingBuyersCount / e.repeatBuyersCount < r.minShare) return null;
  const spend = Number.isFinite(e.lapsingRecordedSpend) && e.currency ? ` Together they spent ${formatMoney(e.lapsingRecordedSpend, e.currency)} in their earlier orders; this is past spend, not a forecast.` : '';
  const item = buildFinding(T.LAPSING_BUYERS, scope, e.lapsingBuyersCount >= 25 ? 'medium' : 'low',
    `${fmtInt(e.lapsingBuyersCount)} repeat buyers have gone quiet`,
    `Of ${fmtInt(e.repeatBuyersCount)} customers with two or more orders, ${fmtInt(e.lapsingBuyersCount)} (${e.lapsingSharePct}%) have not ordered for more than twice their usual gap between orders and at least ${r.minGapDays} days.${Number.isFinite(e.medianGapDays) ? ` The typical gap between orders is ${e.medianGapDays} days.` : ''}${spend}`,
    base(scope, 'orders', { ...e, observed_at: observedAt }),
    { label: 'Reach out to quiet repeat buyers', route: '/dashboard/rev-intell',
      guidance: 'Contact these customers with something relevant to what they bought before, and check whether stock, price or shipping changed for them.',
      measurement: 'Count repeat buyers past twice their usual gap over the next 90 days.' });
  return withKey(item, currentKey(T.LAPSING_BUYERS, scope.storeId));
}

function detectCohortRepeatDecline({ scope, analysis, observedAt }) {
  const r = RULES.cohort;
  if (!scopeOk(scope) || !analysis || !analysis.comparison) return null;
  const e = analysis.evidence;
  const cmp = analysis.comparison;
  if (!int(e.latestCohortBuyers, r.minBuyers) || !int(e.priorCohortBuyers, r.minBuyers)) return null;
  if (!(cmp.diff_low > 0) || !(cmp.z >= r.minZ) || !((cmp.relative_gap ?? 0) >= r.minRelativeDrop)) return null;
  const item = buildFinding(T.COHORT_DECLINE, scope, 'medium',
    'Recent first-time buyers come back less often than earlier ones',
    `${e.latestRepeatRatePct}% of the ${fmtInt(e.latestCohortBuyers)} customers whose first order was between ${e.latestCohortStart.slice(0, 10)} and ${e.latestCohortEnd.slice(0, 10)} ordered again within ${e.repeatWindowDays} days, against ${e.priorRepeatRatePct}% of ${fmtInt(e.priorCohortBuyers)} first-time buyers in the ${r.priorCohorts * r.cohortDays} days before (95% interval of the gap: ${pct(cmp.diff_low, 1)} to ${pct(cmp.diff_high, 1)} points, z = ${e.zScore}). The comparison does not establish why.`,
    base(scope, 'orders', { ...e, observed_at: observedAt }),
    { label: 'Compare recent and earlier first orders', route: '/dashboard/rev-intell',
      guidance: 'Compare what recent first-time buyers experienced with earlier ones: products, delivery times, discounts and follow-up emails.',
      measurement: 'Compare the 90-day repeat rate of the next cohort with the earlier cohorts.' });
  return withKey(item, currentKey(T.COHORT_DECLINE, scope.storeId));
}

module.exports = {
  // helpers
  funnelWindows,
  analyzeNonBuyingTraffic,
  analyzeTrafficDecline,
  analyzeDeadEndSources,
  analyzeDeviceGap,
  analyzeStageRates,
  analyzeContentCommerce,
  analyzeProductContent,
  analyzePrices,
  analyzeOneAndDone,
  analyzeLapsingBuyers,
  analyzeCohortRepeat,
  lineCheck,
  // detectors
  detectNonBuyingTraffic,
  detectTrafficDecline,
  detectDeadEndSources,
  detectDeviceGap,
  detectCartToCheckoutDrop,
  detectStoreConversionLow,
  detectContentCommerceGap,
  detectProductContentGap,
  detectPriceAnomalies,
  detectOneAndDone,
  detectLapsingBuyers,
  detectCohortRepeatDecline,
};
