'use strict';

const dns = require('dns').promises;
const net = require('net');
const crypto = require('crypto');
const {
  ScopedCookieJar,
  extractScriptRecords,
  analyzeHeadAndMedia,
  analyzePdpHtml,
  analyzeStructuredAndAi,
  pickCartProbeCandidate,
  runSafeCartAndCheckoutProbe,
  extractXmlLocs,
  detectAnnouncementStaleYear,
  extractCustomPolicyLinks,
} = require('./storefrontScanner/probes');

const SCAN_TIMEOUT_MS = 7500;
const SUBREQUEST_TIMEOUT_MS = 4500;

// ── Bandwidth budget ────────────────────────────────────────────────────────
// A scan reads *other people's* servers, so every byte above costs this
// deployment real egress. Render's free plan meters 5 GB per workspace per
// month and suspends the services when it runs out (see
// deploy/render-cloudflare-plan.md §2), so the caps below are cost controls,
// not just safety valves.
//
// Every one is env-overridable: widen a single cap if a scan ever needs more
// depth, without a code change.
function positiveIntEnv(name, fallback) {
  const parsed = Number.parseInt(process.env[name] || '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const MAX_HTML_BYTES = positiveIntEnv('SCAN_MAX_HTML_BYTES', 600_000);
// products.json must stay parseable — a truncated response is a wasted request —
// so the cap is deliberately generous relative to PRODUCTS_LIMIT.
const MAX_JSON_BYTES = positiveIntEnv('SCAN_MAX_JSON_BYTES', 900_000);
const PRODUCTS_LIMIT = positiveIntEnv('SCAN_PRODUCTS_LIMIT', 100);
const MAX_PDP_BYTES = positiveIntEnv('SCAN_MAX_PDP_BYTES', 400_000);
const MAX_POLICY_BYTES = positiveIntEnv('SCAN_MAX_POLICY_BYTES', 60_000);
const MAX_SITEMAP_BYTES = positiveIntEnv('SCAN_MAX_SITEMAP_BYTES', 150_000);
const MAX_PSI_BYTES = positiveIntEnv('SCAN_MAX_PSI_BYTES', 500_000);
// Once the cheap probes alone have crossed this, the optional deep fetches are
// skipped instead of doubling the spend on an already-heavy storefront.
const SCAN_SOFT_BYTE_BUDGET = positiveIntEnv('SCAN_SOFT_BYTE_BUDGET', 1_200_000);
const USER_AGENT = 'RevlumaStorefrontAuditor/2.0 (+https://getrevluma.com/scan)';
const PUBLIC_SCAN_BASE_URL = (process.env.PUBLIC_SCAN_BASE_URL || 'https://getrevluma.com/scan').replace(/\/+$/, '');
const VALID_SCAN_ID_RE = /^[a-z0-9][a-z0-9-]{2,79}$/;

function isPrivateIp(ip) {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // Multicast / reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA
    if (lower.startsWith('fe80:') || lower.startsWith('ff')) return true; // link-local / multicast
    if (lower.startsWith('::ffff:')) return isPrivateIp(lower.slice(7));
    return false;
  }
  return true;
}

function normalizeStoreDomain(rawInput) {
  let raw = String(rawInput || '').trim();
  if (!raw || raw.length > 253) {
    const err = new Error('Please enter a valid Shopify store domain.');
    err.code = 'INVALID_DOMAIN';
    err.httpStatus = 400;
    throw err;
  }
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    const err = new Error('Could not parse that storefront domain.');
    err.code = 'INVALID_DOMAIN';
    err.httpStatus = 400;
    throw err;
  }
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.port) {
    const err = new Error('Only standard public storefronts are supported.');
    err.code = 'INVALID_DOMAIN';
    err.httpStatus = 400;
    throw err;
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.arpa') ||
    net.isIP(hostname) ||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(hostname)
  ) {
    const err = new Error('Enter a public storefront domain such as brand.com or store.myshopify.com.');
    err.code = 'INVALID_DOMAIN';
    err.httpStatus = 400;
    throw err;
  }
  return hostname;
}

function buildScanId(hostname) {
  const baseLabel = String(hostname || 'store')
    .replace(/^www\./, '')
    .replace(/\.myshopify\.com$/i, '')
    .split('.')[0]
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 26) || 'store';
  const suffix = crypto.randomBytes(4).toString('hex');
  return `${baseLabel}-${suffix}`;
}

async function assertPublicHost(hostname, lookup = dns.lookup) {
  let records;
  try {
    records = await lookup(hostname, { all: true });
  } catch {
    const err = new Error(`Could not resolve DNS for ${hostname}.`);
    err.code = 'STOREFRONT_UNREACHABLE';
    err.httpStatus = 422;
    throw err;
  }
  if (!Array.isArray(records) || records.length === 0 || records.some(r => isPrivateIp(r.address))) {
    const err = new Error('That domain resolves to a non-public address and cannot be scanned.');
    err.code = 'FORBIDDEN_TARGET';
    err.httpStatus = 400;
    throw err;
  }
  return records[0].address;
}

async function readBoundedText(response, maxBytes) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text();
    return text.length > maxBytes ? text.slice(0, maxBytes) : text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        const remaining = value.subarray(0, Math.max(0, value.byteLength - (total - maxBytes)));
        if (remaining.byteLength) chunks.push(remaining);
        try { await reader.cancel(); } catch { /* ignore */ }
        break;
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks.map(c => Buffer.from(c))).toString('utf8');
}

async function safeFetch(
  targetUrl,
  {
    method = 'GET',
    maxBytes = MAX_HTML_BYTES,
    timeoutMs = SCAN_TIMEOUT_MS,
    headers: customHeaders = {},
    body = undefined,
    noRedirect = false,
    cookieJar = null,
    lookup = dns.lookup,
    fetchImpl = fetch,
  } = {},
  depth = 0,
) {
  const url = new URL(targetUrl);
  const host = normalizeStoreDomain(url.hostname);
  await assertPublicHost(host, lookup);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();

  const mergedHeaders = {
    'user-agent': USER_AGENT,
    accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
    ...customHeaders,
  };
  if (cookieJar) {
    const cookieHeader = cookieJar.headerForHost(host);
    if (cookieHeader) mergedHeaders.cookie = cookieHeader;
  }

  try {
    const res = await fetchImpl(url.toString(), {
      method,
      redirect: 'manual',
      signal: controller.signal,
      headers: mergedHeaders,
      ...(body !== undefined ? { body } : {}),
    });
    const ttfbMs = Date.now() - startedAt;
    if (cookieJar) {
      cookieJar.ingestFromHeaders(res.headers, host);
    }
    if (!noRedirect && res.status >= 300 && res.status < 400) {
      const location = res.headers && typeof res.headers.get === 'function' ? res.headers.get('location') : null;
      if (location && depth < 2) {
        const nextUrl = new URL(location, url);
        if (['https:', 'http:'].includes(nextUrl.protocol)) {
          return safeFetch(
            nextUrl.toString(),
            { method, maxBytes, timeoutMs, headers: customHeaders, body, noRedirect, cookieJar, lookup, fetchImpl },
            depth + 1,
          );
        }
      }
    }
    const text = method === 'HEAD' ? '' : await readBoundedText(res, maxBytes);
    return { ok: res.ok, status: res.status, finalUrl: url.toString(), headers: res.headers, ttfbMs, text };
  } finally {
    clearTimeout(timer);
  }
}

function stripTags(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTitle(html) {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return match ? stripTags(match[1]).slice(0, 120) : '';
}

function detectShopifySignals(homeRes) {
  const html = homeRes.text || '';
  const headers = homeRes.headers;
  const shopIdHeader = headers && typeof headers.get === 'function' ? (headers.get('x-shopid') || headers.get('x-shardid')) : null;
  const poweredHeader = headers && typeof headers.get === 'function' ? headers.get('powered-by') : null;
  const hasCdn = /cdn\.shopify\.com/i.test(html);
  const hasShopifyJs = /Shopify\.(shop|theme|routes|currency)/i.test(html);
  return Boolean(shopIdHeader || /shopify/i.test(String(poweredHeader || '')) || hasCdn || hasShopifyJs);
}

function extractMyshopifyDomain(homeRes, hostname) {
  const host = String(hostname || '').trim().toLowerCase();
  if (/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(host)) return host;
  const html = String(homeRes?.text || '');
  const patterns = [
    /Shopify\.shop\s*=\s*["']([a-z0-9][a-z0-9-]*\.myshopify\.com)["']/i,
    /"myshopifyDomain"\s*:\s*"([a-z0-9][a-z0-9-]*\.myshopify\.com)"/i,
    /"myshopify_domain"\s*:\s*"([a-z0-9][a-z0-9-]*\.myshopify\.com)"/i,
  ];
  for (const re of patterns) {
    const match = re.exec(html);
    if (match?.[1]) return match[1].toLowerCase();
  }
  return null;
}

function extractInternalLinks(html, baseOrigin, maxLinks = 16) {
  const found = new Set();
  const re = /href\s*=\s*["']([^"'#]+)["']/gi;
  let match;
  while ((match = re.exec(String(html || ''))) !== null) {
    const rawHref = match[1].trim();
    if (!rawHref || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:') || rawHref.startsWith('javascript:')) continue;
    try {
      const resolved = new URL(rawHref, baseOrigin);
      if (resolved.origin !== baseOrigin) continue;
      if (/^\/(products|collections|pages)\/[a-z0-9][a-z0-9-_]*/i.test(resolved.pathname)) {
        found.add(`${baseOrigin}${resolved.pathname}`);
      }
    } catch { /* ignore invalid href */ }
    if (found.size >= maxLinks) break;
  }
  return [...found];
}

async function fetchOptionalPsiMetrics({ targetUrl, fetchImpl = fetch, lookup = dns.lookup }) {
  const apiKey = String(process.env.GOOGLE_PSI_API_KEY || process.env.PAGESPEED_API_KEY || '').trim();
  if (!apiKey) return null;
  const endpoint = `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(targetUrl)}&strategy=mobile&category=performance`;
  try {
    const res = await safeFetch(endpoint, {
      method: 'GET',
      maxBytes: MAX_PSI_BYTES,
      timeoutMs: 7000,
      headers: { 'x-goog-api-key': apiKey, accept: 'application/json' },
      lookup,
      fetchImpl,
    });
    if (!res.ok) return null;
    const data = JSON.parse(res.text || '{}');
    const perfRaw = data?.lighthouseResult?.categories?.performance?.score;
    const audits = data?.lighthouseResult?.audits || {};
    return {
      source: 'google_psi_mobile',
      performance_score: typeof perfRaw === 'number' ? Math.round(perfRaw * 100) : null,
      lcp_ms: typeof audits['largest-contentful-paint']?.numericValue === 'number'
        ? Math.round(audits['largest-contentful-paint'].numericValue)
        : null,
      cls: typeof audits['cumulative-layout-shift']?.numericValue === 'number'
        ? Number(audits['cumulative-layout-shift'].numericValue.toFixed(3))
        : null,
      inp_ms: typeof audits['interaction-to-next-paint']?.numericValue === 'number'
        ? Math.round(audits['interaction-to-next-paint'].numericValue)
        : null,
      tbt_ms: typeof audits['total-blocking-time']?.numericValue === 'number'
        ? Math.round(audits['total-blocking-time'].numericValue)
        : null,
    };
  } catch {
    return null;
  }
}

function clampScore(value) {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function computePillarScores(checks) {
  const keys = ['checkout_cart', 'speed_scripts', 'links_traffic', 'catalog_margin', 'trust_ai'];
  const weights = { checkout_cart: 0.28, speed_scripts: 0.22, links_traffic: 0.18, catalog_margin: 0.18, trust_ai: 0.14 };
  const pillars = {};

  for (const key of keys) {
    const relevant = checks.filter(c => c.pillar === key);
    let score = 100;
    for (const c of relevant) {
      if (c.status === 'critical') score -= 34;
      else if (c.status === 'warning') score -= 14;
    }
    pillars[key] = clampScore(Math.max(12, score));
  }

  let weighted = 0;
  for (const key of keys) {
    weighted += pillars[key] * weights[key];
  }
  const criticalCount = checks.filter(c => c.status === 'critical').length;
  const overall = clampScore(Math.max(15, Math.min(criticalCount >= 2 ? 78 : 100, weighted)));
  return { overall, pillars };
}

function sampleScanReport() {
  const checks = [
    {
      id: 'cart_ajax_probe',
      pillar: 'checkout_cart',
      category: 'Live Cart & Checkout Flow',
      status: 'critical',
      title: 'Anonymous cart AJAX probe rejected variant or requires selling plan',
      detail: 'POST /cart/add.js returned HTTP 422 on an active flagship catalog SKU, meaning buyers clicking quick-add receive a silent error instead of opening checkout.',
      evidence_items: ['POST /cart/add.js -> 422', '/products/merino-crewneck', 'variant_id: 49201844219'],
      proof_receipt: {
        endpoint: '/cart/add.js',
        http_status: 422,
        variant_id: 49201844219,
        cart_verified: false,
        cleaned_up: true,
      },
      fix_hint: 'Pair Revluma Web Pixel checkout telemetry with live orders to pinpoint drop-off SKUs.',
    },
    {
      id: 'broken_internal_links',
      pillar: 'links_traffic',
      category: 'Ad-Click & Link Health',
      status: 'critical',
      title: '2 navigation & featured product links return HTTP 404',
      detail: 'Featured storefront links point to handles no longer live on the catalog, silently dropping paid and organic visitors before a cart opens.',
      evidence_items: ['/products/winter-parka-archive -> 404', '/collections/holiday-drops -> 404'],
      proof_receipt: { urls_sampled: 18, broken_count: 2 },
      fix_hint: 'Create instant URL redirects with rollback protection in Revluma after connecting Shopify.',
    },
    {
      id: 'ghost_app_scripts',
      pillar: 'speed_scripts',
      category: 'Ghost Scripts & Bloat',
      status: 'critical',
      title: '2 dead or legacy app script endpoints detected in storefront HTML',
      detail: 'Uninstalled or legacy Shopify ScriptTag integrations remain referenced in asyncLoad or head scripts, adding failed network roundtrips and main-thread drag ahead of Shopify March 2027 ScriptTag cutoff.',
      evidence_items: ['load.sumo.com (Sumo / BDOW! · asyncLoad)', 'cdn.privy.io (Privy · HTTP 404)', 'asyncLoad legacy URLs: 5'],
      proof_receipt: { external_hosts: 7, async_load_urls: 5, dead_script_endpoints: 1 },
      fix_hint: 'Track storefront JS & checkout lag continuously with Revluma Web Pixel.',
    },
    {
      id: 'hero_lcp_lazy_load',
      pillar: 'speed_scripts',
      category: 'Mobile Speed & CWV',
      status: 'warning',
      title: 'Above-the-fold hero image uses loading="lazy" without fetchpriority="high"',
      detail: 'Deferring the primary hero image delays mobile Largest Contentful Paint while shoppers wait for the first screen to render.',
      evidence_items: ['loading="lazy" on hero img', 'missing fetchpriority="high"'],
      proof_receipt: { hero_lazy_loaded: true, head_blocking_scripts: 2 },
      fix_hint: 'Remove lazy loading on your first hero image section.',
    },
    {
      id: 'express_wallets',
      pillar: 'checkout_cart',
      category: 'Express Checkout',
      status: 'warning',
      title: 'No accelerated checkout wallet buttons found on sampled PDP HTML',
      detail: 'Sampled product page markup did not expose Shop Pay, Apple Pay, or Google Pay wallet elements for one-tap mobile checkout.',
      evidence_items: ['shop-pay-wallet-button absent', 'shopify-accelerated-checkout absent'],
      proof_receipt: { pdp_audited: '/products/trail-daypack-22l', express_wallet_detected: false },
      fix_hint: 'Enable dynamic accelerated checkout buttons on product & drawer templates.',
    },
    {
      id: 'thin_descriptions',
      pillar: 'catalog_margin',
      category: 'PDP & Catalog Readiness',
      status: 'warning',
      title: '9 of 48 scanned products have thin descriptions (<80 chars)',
      detail: 'Shoppers hesitate before checkout when material specs, sizing, and delivery clarity are missing from the product page.',
      evidence_items: ['merino-crewneck', 'trail-daypack-22l', 'canvas-utility-tote'],
      proof_receipt: { scanned_products: 48, thin_count: 9 },
      fix_hint: 'Upgrade product copy in 1 click with preview and instant rollback inside Revluma.',
    },
    {
      id: 'ai_shoppability',
      pillar: 'trust_ai',
      category: 'AI Discovery & Schema',
      status: 'warning',
      title: 'Storefront is missing customized /llms.txt and complete Product JSON-LD offers',
      detail: 'Missing structured Offer priceCurrency or generic /llms.txt limits accurate AI shopping citations and rich product snippets.',
      evidence_items: ['/llms.txt -> 404', 'Product schema missing offers.priceCurrency'],
      proof_receipt: { llms_status: 404, product_json_ld: true, product_json_ld_valid: false },
      fix_hint: 'Add complete Product JSON-LD offers and a store catalog guide at /llms.txt.',
    },
    {
      id: 'missing_policies',
      pillar: 'trust_ai',
      category: 'Checkout Trust',
      status: 'warning',
      title: 'Shipping policy route returned HTTP 404',
      detail: 'Unclear delivery timelines and return windows are among the top causes of mobile checkout abandonment.',
      evidence_items: ['/policies/shipping-policy -> 404'],
      proof_receipt: { missing_count: 1 },
      fix_hint: 'Publish clear shipping & return policies linked from footer and buy box.',
    },
    {
      id: 'zero_price_variants',
      pillar: 'catalog_margin',
      category: 'Pricing Integrity',
      status: 'pass',
      title: 'No zero-price purchasable catalog variants found',
      detail: 'All 124 active catalog variants carry positive retail prices.',
      evidence_items: ['124 variants verified'],
      proof_receipt: { zero_price_count: 0, scanned_variants: 124 },
      fix_hint: null,
    },
    {
      id: 'ttfb_speed',
      pillar: 'speed_scripts',
      category: 'Storefront Edge Response',
      status: 'pass',
      title: 'Initial HTML edge response measured at 540 ms',
      detail: 'Storefront server responded within healthy mobile latency bounds during this audit.',
      evidence_items: ['Homepage TTFB: 540 ms'],
      proof_receipt: { ttfb_ms: 540 },
      fix_hint: null,
    },
  ];

  const { overall, pillars } = computePillarScores(checks);
  const summary = {
    critical: checks.filter(c => c.status === 'critical').length,
    warning: checks.filter(c => c.status === 'warning').length,
    pass: checks.filter(c => c.status === 'pass').length,
  };

  return {
    version: 2,
    scan_id: 'sample-storefront-audit',
    share_url: `${PUBLIC_SCAN_BASE_URL}/sample-storefront-audit`,
    is_sample: true,
    persisted: true,
    scanned_at: new Date().toISOString(),
    duration_ms: 680,
    store: {
      domain: 'northbound-goods.myshopify.com',
      title: 'Northbound Goods (Illustrative Sample)',
      is_shopify: true,
      ttfb_ms: 540,
      scanned_products: 48,
      scanned_variants: 124,
    },
    score: overall,
    score_band: overall >= 85 ? 'healthy' : overall >= 65 ? 'needs_attention' : 'at_risk',
    pillars,
    summary,
    diagnostics: {
      cart_probe: checks[0].proof_receipt,
      ghost_scripts: { external_hosts: 7, async_load_urls: 5, dead_script_endpoints: 1, vendors: ['Privy', 'Sumo / BDOW!', 'Klaviyo', 'Gorgias'] },
      performance: { ttfb_ms: 540, head_blocking_scripts: 2, hero_lazy_loaded: true, html_kb: 118, psi_mobile: null },
      crawler: { urls_sampled: 18, broken_count: 2 },
      pdp_audit: { url: 'https://northbound-goods.myshopify.com/products/trail-daypack-22l', has_atc_form: true, has_express_wallet: false, dropdown_only_variants: true },
      ai_readability: { llms_txt_status: 404, has_organization_schema: true, has_valid_product_schema: false, has_canonical: true },
    },
    checks,
    limitations: [
      'Sample demonstration audit for illustration. Real scans execute live HTTP checks against public storefront endpoints without accessing private Shopify order or customer records.',
    ],
  };
}

async function runCoreStorefrontAudit(rawDomain, { fetchImpl = fetch, lookup = dns.lookup } = {}) {
  const startedAt = Date.now();
  const hostname = normalizeStoreDomain(rawDomain);
  await assertPublicHost(hostname, lookup);

  const jar = new ScopedCookieJar(hostname);
  const fetchOpts = { lookup, fetchImpl, cookieJar: jar };

  let homeRes;
  try {
    homeRes = await safeFetch(`https://${hostname}/`, {
      method: 'GET',
      maxBytes: MAX_HTML_BYTES,
      timeoutMs: SCAN_TIMEOUT_MS,
      ...fetchOpts,
    });
  } catch {
    const err = new Error(`Could not connect to https://${hostname}/. Verify the domain is live and publicly reachable.`);
    err.code = 'STOREFRONT_UNREACHABLE';
    err.httpStatus = 422;
    throw err;
  }

  if (!homeRes.ok && homeRes.status >= 500) {
    const err = new Error(`${hostname} returned HTTP ${homeRes.status}. Try again shortly.`);
    err.code = 'STOREFRONT_UNREACHABLE';
    err.httpStatus = 422;
    throw err;
  }

  const origin = new URL(homeRes.finalUrl).origin;
  const originHost = new URL(origin).hostname.toLowerCase();
  jar.originHost = originHost;

  const isShopify = detectShopifySignals(homeRes);
  const customPolicies = extractCustomPolicyLinks(homeRes.text, origin);

  const [
    productsRes,
    refundPolicyRes,
    shippingPolicyRes,
    privacyPolicyRes,
    sitemapRes,
    llmsRes,
    robotsRes,
    psiMetrics,
  ] = await Promise.allSettled([
    safeFetch(`${origin}/products.json?limit=${PRODUCTS_LIMIT}`, { method: 'GET', maxBytes: MAX_JSON_BYTES, timeoutMs: SUBREQUEST_TIMEOUT_MS, lookup, fetchImpl }),
    safeFetch(`${origin}/policies/refund-policy`, { method: 'GET', maxBytes: MAX_POLICY_BYTES, timeoutMs: SUBREQUEST_TIMEOUT_MS, lookup, fetchImpl }),
    safeFetch(`${origin}/policies/shipping-policy`, { method: 'GET', maxBytes: MAX_POLICY_BYTES, timeoutMs: SUBREQUEST_TIMEOUT_MS, lookup, fetchImpl }),
    safeFetch(`${origin}/policies/privacy-policy`, { method: 'GET', maxBytes: MAX_POLICY_BYTES, timeoutMs: SUBREQUEST_TIMEOUT_MS, lookup, fetchImpl }),
    safeFetch(`${origin}/sitemap.xml`, { method: 'GET', maxBytes: MAX_SITEMAP_BYTES, timeoutMs: SUBREQUEST_TIMEOUT_MS, lookup, fetchImpl }),
    safeFetch(`${origin}/llms.txt`, { method: 'GET', maxBytes: 80_000, timeoutMs: 3000, lookup, fetchImpl }),
    safeFetch(`${origin}/robots.txt`, { method: 'GET', maxBytes: 60_000, timeoutMs: 3000, lookup, fetchImpl }),
    fetchOptionalPsiMetrics({ targetUrl: origin, fetchImpl, lookup }),
  ]);

  let products = [];
  let productsReadable = false;
  if (productsRes.status === 'fulfilled' && productsRes.value.ok) {
    try {
      const parsed = JSON.parse(productsRes.value.text);
      if (Array.isArray(parsed?.products)) {
        products = parsed.products;
        productsReadable = true;
      }
    } catch { /* catalog JSON disabled or storefront password protected */ }
  }

  if (!isShopify && !productsReadable) {
    const err = new Error(`${hostname} does not expose recognizable public Shopify storefront endpoints (or is currently password-protected).`);
    err.code = 'NOT_A_SHOPIFY_STOREFRONT';
    err.httpStatus = 422;
    throw err;
  }

  // Fallback check if standard /policies/* failed or returned thin content, check custom footer links discovered on homepage
  const resolvePolicyFallback = async (standardRes, customHref) => {
    const textLen = standardRes.status === 'fulfilled' && standardRes.value.ok ? stripTags(standardRes.value.text).length : 0;
    if (textLen >= 120) return { ok: true, status: standardRes.value.status, path: new URL(standardRes.value.finalUrl).pathname };
    if (customHref) {
      try {
        const fbRes = await safeFetch(customHref, { method: 'GET', maxBytes: 120_000, timeoutMs: 3500, lookup, fetchImpl });
        if (fbRes.ok && stripTags(fbRes.text).length >= 120) {
          return { ok: true, status: fbRes.status, path: new URL(fbRes.finalUrl).pathname };
        }
        return { ok: false, status: fbRes.status, path: new URL(customHref).pathname };
      } catch { /* fall through */ }
    }
    return {
      ok: false,
      status: standardRes.status === 'fulfilled' ? standardRes.value.status : 'unreachable',
      path: null,
    };
  };

  // Pick up to 2 flagship live PDPs to inspect real buy-box, ATC form, wallets & JSON-LD
  const candidatePdps = [];
  const seenPdpPaths = new Set();
  for (const prod of products) {
    if (prod && prod.handle && !seenPdpPaths.has(`/products/${prod.handle}`)) {
      seenPdpPaths.add(`/products/${prod.handle}`);
      candidatePdps.push({ url: `${origin}/products/${prod.handle}`, product: prod });
      if (candidatePdps.length >= 2) break;
    }
  }
  const homeLinks = extractInternalLinks(homeRes.text, origin, 16);
  for (const link of homeLinks) {
    const p = new URL(link).pathname;
    if (/^\/products\//i.test(p) && !seenPdpPaths.has(p) && candidatePdps.length < 2) {
      seenPdpPaths.add(p);
      candidatePdps.push({ url: link, product: null });
    }
  }

  // Parse sitemap URLs (if child sitemap exists, sample first child)
  let sitemapUrls = [];
  if (sitemapRes.status === 'fulfilled' && sitemapRes.value.ok) {
    const firstLevelLocs = extractXmlLocs(sitemapRes.value.text, 12);
    const productChild = firstLevelLocs.find(u => /sitemap_products/i.test(u));
    if (productChild) {
      try {
        const childXml = await safeFetch(productChild, { method: 'GET', maxBytes: 220_000, timeoutMs: 3500, lookup, fetchImpl });
        if (childXml.ok) {
          sitemapUrls = extractXmlLocs(childXml.text, 8);
        }
      } catch { /* ignore child sitemap hiccup */ }
    } else {
      sitemapUrls = firstLevelLocs.slice(0, 8);
    }
  }

  const crawlTargets = [...new Set([...homeLinks, ...sitemapUrls.filter(u => {
    try { return new URL(u).origin === origin; } catch { return false; }
  })])].slice(0, 22);

  // Extract third-party scripts & legacy asyncLoad URLs
  const { asyncLoadUrls, scripts: classifiedScripts } = extractScriptRecords(homeRes.text, originHost);
  const headMediaAudit = analyzeHeadAndMedia(homeRes.text, originHost);

  // Pick safe variant for anonymous /cart/add.js + /checkout handoff probe
  const probeCandidate = pickCartProbeCandidate(products);

  // Bandwidth guard: a storefront with a very heavy homepage can already have
  // spent the per-scan budget before any deep probe runs. Measure what the first
  // wave actually cost and skip the two PDP fetches when it is over — the audit
  // still reports everything derived from the homepage, products and policies.
  // A safeFetch result carries an HTTP `status` too, so an entry is only a
  // settled promise when that field is exactly 'fulfilled' or 'rejected'.
  const textBytesOf = (entry) => {
    if (!entry) return 0;
    if (entry.status === 'fulfilled') return entry.value?.text?.length || 0;
    if (entry.status === 'rejected') return 0;
    return entry.text?.length || 0;
  };
  const bytesSpent = [homeRes, productsRes, refundPolicyRes, shippingPolicyRes, privacyPolicyRes, sitemapRes, llmsRes, robotsRes]
    .reduce((sum, entry) => sum + textBytesOf(entry), 0);
  const overSoftBudget = bytesSpent > SCAN_SOFT_BYTE_BUDGET;

  // Execute: PDP fetches, policy fallbacks, 404 link crawl, dead script endpoint checks, and anonymous cart probe in parallel
  const nonPixelScriptSamples = classifiedScripts
    .filter(s => !s.is_ad_pixel && s.sample_url)
    .slice(0, 6);

  const [
    pdpResults,
    refundResolved,
    shippingResolved,
    privacyResolved,
    linkCheckResults,
    scriptHealthResults,
    cartProbeResult,
  ] = await Promise.all([
    Promise.allSettled(
      (overSoftBudget ? [] : candidatePdps).map(item =>
        safeFetch(item.url, { method: 'GET', maxBytes: MAX_PDP_BYTES, timeoutMs: SUBREQUEST_TIMEOUT_MS, lookup, fetchImpl }),
      ),
    ),
    resolvePolicyFallback(refundPolicyRes, customPolicies.refund),
    resolvePolicyFallback(shippingPolicyRes, customPolicies.shipping),
    resolvePolicyFallback(privacyPolicyRes, customPolicies.privacy),
    Promise.allSettled(
      crawlTargets.map(async (link) => {
        const headRes = await safeFetch(link, { method: 'HEAD', maxBytes: 4096, timeoutMs: 3500, lookup, fetchImpl });
        if (headRes.status === 405 || headRes.status === 501) {
          return safeFetch(link, { method: 'GET', maxBytes: 16384, timeoutMs: 3500, lookup, fetchImpl });
        }
        return headRes;
      }),
    ),
    Promise.allSettled(
      nonPixelScriptSamples.map(s =>
        safeFetch(s.sample_url, { method: 'HEAD', maxBytes: 2048, timeoutMs: 2800, lookup, fetchImpl }),
      ),
    ),
    // The cart probe costs a PDP visit plus /cart/add.js, /cart.js, /checkout and
    // /cart/clear.js. Nothing downstream matches a 'skipped' status, so the audit
    // simply omits the cart finding for a storefront that already spent the budget.
    overSoftBudget
      ? { status: 'skipped', reason: 'Skipped this scan: the storefront had already used its bandwidth budget.', bandwidth_budget_exceeded: true }
      : runSafeCartAndCheckoutProbe({
        origin,
        candidate: probeCandidate,
        fetchWithJar: (target, opts) => safeFetch(target, {
          ...opts,
          maxBytes: 150_000,
          timeoutMs: 4200,
          ...fetchOpts,
        }),
      }),
  ]);

  // Analyze PDPs
  const pdpAudits = [];
  pdpResults.forEach((res, idx) => {
    if (res.status === 'fulfilled' && res.value.ok) {
      pdpAudits.push(analyzePdpHtml(res.value.text, candidatePdps[idx].url, candidatePdps[idx].product));
    }
  });

  // Analyze dead third-party script endpoints
  const deadScripts = [];
  nonPixelScriptSamples.forEach((scriptInfo, idx) => {
    const res = scriptHealthResults[idx];
    if (res.status === 'fulfilled' && (res.value.status === 404 || res.value.status === 410 || res.value.status >= 500)) {
      deadScripts.push({ ...scriptInfo, status: res.value.status });
    }
  });

  // Evaluate broken internal links
  const brokenLinks = [];
  crawlTargets.forEach((link, idx) => {
    const res = linkCheckResults[idx];
    if (res.status === 'fulfilled' && (res.value.status === 404 || res.value.status >= 500)) {
      brokenLinks.push({ path: new URL(link).pathname, status: res.value.status });
    }
  });

  // Evaluate structured data & AI readability
  const aiAudit = analyzeStructuredAndAi({
    homeHtml: homeRes.text,
    pdpAudits,
    llmsRes: llmsRes.status === 'fulfilled' ? llmsRes.value : null,
    robotsRes: robotsRes.status === 'fulfilled' ? robotsRes.value : null,
  });

  // Catalog audit
  let scannedVariants = 0;
  const zeroPriceVariants = [];
  const thinDescriptions = [];
  const soldOutProducts = [];
  const missingImages = [];
  const brokenComparePrices = [];

  for (const product of products) {
    const variants = Array.isArray(product.variants) ? product.variants : [];
    scannedVariants += variants.length;
    const zeroVar = variants.find(v => Number(v.price) === 0 && v.available !== false);
    if (zeroVar) zeroPriceVariants.push(`${product.title} (${zeroVar.title || 'Default'})`);
    const badCompare = variants.find(
      v => v.compare_at_price !== null && v.compare_at_price !== '' && Number(v.compare_at_price) > 0 && Number(v.compare_at_price) <= Number(v.price),
    );
    if (badCompare) brokenComparePrices.push(`${product.handle || product.title}`);
    const desc = stripTags(product.body_html || '');
    if (desc.length < 80) thinDescriptions.push(product.handle || product.title);
    if (variants.length > 0 && variants.every(v => v.available === false)) {
      soldOutProducts.push(product.handle || product.title);
    }
    if (!Array.isArray(product.images) || product.images.length === 0) {
      missingImages.push(product.handle || product.title);
    }
  }

  const staleYearPromos = detectAnnouncementStaleYear(homeRes.text);
  const checks = [];

  // ── PILLAR 1: CHECKOUT & LIVE CART FLOW ────────────────────────────────
  if (cartProbeResult.status === 'rejected_422' || cartProbeResult.status === 'stale_cart_state' || cartProbeResult.status === 'error') {
    checks.push({
      id: 'cart_ajax_probe',
      pillar: 'checkout_cart',
      category: 'Live Cart & Checkout Flow',
      status: 'critical',
      title: cartProbeResult.status === 'stale_cart_state'
        ? 'Add-to-Cart API succeeded, but cart.js returned 0 items (cart state mismatch)'
        : 'Live Add-to-Cart probe rejected active catalog SKU',
      detail: cartProbeResult.reason,
      evidence_items: [
        `POST /cart/add.js -> ${cartProbeResult.add_status || 'network error'}`,
        cartProbeResult.product_handle ? `/products/${cartProbeResult.product_handle}` : origin,
        cartProbeResult.tested_variant_id ? `variant_id: ${cartProbeResult.tested_variant_id}` : '',
      ].filter(Boolean),
      proof_receipt: cartProbeResult,
      fix_hint: 'Connect Shopify + Revluma Web Pixel to trace real customer cart rejections and silent checkout drops.',
    });
  } else if (cartProbeResult.status === 'bot_challenge' || cartProbeResult.status === 'requires_selling_plan') {
    checks.push({
      id: 'cart_ajax_probe',
      pillar: 'checkout_cart',
      category: 'Live Cart & Checkout Flow',
      status: 'warning',
      title: cartProbeResult.status === 'bot_challenge'
        ? 'Strict bot challenge returned on /cart/add.js AJAX request'
        : 'Flagship variant requires a subscription selling plan on quick-add',
      detail: cartProbeResult.reason,
      evidence_items: [`POST /cart/add.js -> ${cartProbeResult.add_status}`, cartProbeResult.product_handle ? `/products/${cartProbeResult.product_handle}` : ''].filter(Boolean),
      proof_receipt: cartProbeResult,
      fix_hint: 'Ensure one-time shoppers on mobile or privacy relays can add products without friction.',
    });
  } else if (cartProbeResult.status === 'verified') {
    checks.push({
      id: 'cart_ajax_probe',
      pillar: 'checkout_cart',
      category: 'Live Cart & Checkout Flow',
      status: 'pass',
      title: 'Live Add-to-Cart, cart state, and checkout handoff verified',
      detail: cartProbeResult.reason,
      evidence_items: [
        'POST /cart/add.js -> 200',
        `GET /cart.js -> item_count ${cartProbeResult.cart_item_count}`,
        cartProbeResult.checkout_handoff_status ? `GET /checkout -> ${cartProbeResult.checkout_handoff_status}` : '',
        cartProbeResult.cleaned_up ? 'Cart cleared cleanly' : '',
      ].filter(Boolean),
      proof_receipt: cartProbeResult,
      fix_hint: null,
    });
  }

  // PDP Buy-Box & Express Wallets check
  if (pdpAudits.length > 0) {
    const primaryPdp = pdpAudits[0];
    const buyBoxIssues = [];
    if (!primaryPdp.has_atc_form) buyBoxIssues.push('No standard /cart/add form found in initial HTML');
    if (primaryPdp.submit_disabled_initially) buyBoxIssues.push('Primary submit button initially disabled');
    if (!primaryPdp.has_express_wallet) buyBoxIssues.push('No Shop Pay / Apple Pay / Google Pay wallet markup detected');
    if (primaryPdp.dropdown_only_variants) buyBoxIssues.push('Dropdown-only variant selector (higher mobile tap friction)');

    if (!primaryPdp.has_atc_form || primaryPdp.submit_disabled_initially) {
      checks.push({
        id: 'pdp_buy_box',
        pillar: 'checkout_cart',
        category: 'PDP Buy-Box Integrity',
        status: 'warning',
        title: 'Product page buy-box shows potential add-to-cart friction',
        detail: `Inspected ${new URL(primaryPdp.url).pathname}: ${buyBoxIssues.join('; ')}.`,
        evidence_items: [new URL(primaryPdp.url).pathname, ...buyBoxIssues.slice(0, 3)],
        proof_receipt: primaryPdp,
        fix_hint: 'Pair with Revluma Web Pixel to monitor real mobile PDP add-to-cart failures.',
      });
    } else if (!primaryPdp.has_express_wallet || primaryPdp.dropdown_only_variants || !primaryPdp.has_shipping_reassurance) {
      checks.push({
        id: 'pdp_conversion_ux',
        pillar: 'checkout_cart',
        category: 'PDP Conversion UX',
        status: 'warning',
        title: !primaryPdp.has_express_wallet
          ? 'Express checkout wallets absent from sampled product page HTML'
          : 'Product buy-box lacks delivery reassurance or visual variant swatches',
        detail: 'Baymard checkout research shows shoppers hesitate when express wallets, total delivery expectations, or visual swatches are omitted on mobile PDPs.',
        evidence_items: [
          new URL(primaryPdp.url).pathname,
          !primaryPdp.has_express_wallet ? 'No Shop Pay / Apple Pay markup' : null,
          primaryPdp.dropdown_only_variants ? 'Dropdown-only variant selector' : null,
          !primaryPdp.has_shipping_reassurance ? 'No shipping/returns cue near buy box' : null,
        ].filter(Boolean),
        proof_receipt: primaryPdp,
        fix_hint: 'Enable Shopify accelerated checkout wallets and concise shipping timing near Add to Cart.',
      });
    } else {
      checks.push({
        id: 'pdp_buy_box',
        pillar: 'checkout_cart',
        category: 'PDP Buy-Box & Express Wallets',
        status: 'pass',
        title: 'Buy-box form, express wallet markup, and delivery clarity verified on PDP',
        detail: `Audited ${new URL(primaryPdp.url).pathname}: active cart form, express wallet cues, and delivery reassurance detected.`,
        evidence_items: [new URL(primaryPdp.url).pathname, 'Express wallets present'],
        proof_receipt: primaryPdp,
        fix_hint: null,
      });
    }
  }

  // ── PILLAR 2: SPEED, CWV & GHOST SCRIPT HYGIENE ─────────────────────────
  const nonPixelApps = classifiedScripts.filter(s => !s.is_ad_pixel);
  const identifiedVendors = nonPixelApps.filter(s => s.vendor).map(s => `${s.vendor}${s.in_async_load ? ' (asyncLoad)' : ''}`);

  if (deadScripts.length > 0) {
    checks.push({
      id: 'ghost_app_scripts',
      pillar: 'speed_scripts',
      category: 'Ghost Scripts & Bloat',
      status: 'critical',
      title: `${deadScripts.length} broken third-party app script endpoint${deadScripts.length === 1 ? '' : 's'} detected in theme`,
      detail: 'Residual script URLs from uninstalled or broken apps still execute network requests on every visit, causing console errors and slowing mobile page load.',
      evidence_items: [
        ...deadScripts.map(d => `${d.vendor || d.host} -> HTTP ${d.status}`),
        asyncLoadUrls.length > 0 ? `${asyncLoadUrls.length} legacy asyncLoad ScriptTags` : null,
      ].filter(Boolean).slice(0, 6),
      proof_receipt: {
        dead_script_endpoints: deadScripts,
        async_load_urls_count: asyncLoadUrls.length,
        identified_apps: identifiedVendors,
      },
      fix_hint: 'Remove residual app snippets from theme.liquid and migrate legacy ScriptTags before March 2027.',
    });
  } else if (nonPixelApps.length >= 5 || asyncLoadUrls.length >= 4 || headMediaAudit.head_blocking_script_count >= 3) {
    checks.push({
      id: 'third_party_script_load',
      pillar: 'speed_scripts',
      category: 'Ghost Scripts & Render Blocking',
      status: 'warning',
      title: `${nonPixelApps.length} third-party app host${nonPixelApps.length === 1 ? '' : 's'} & ${headMediaAudit.head_blocking_script_count} blocking <head> script${headMediaAudit.head_blocking_script_count === 1 ? '' : 's'} detected`,
      detail: 'Heavy third-party app scripts and synchronous <head> scripts delay First Contentful Paint and compete on mobile main-thread execution.',
      evidence_items: [
        ...identifiedVendors.slice(0, 4),
        asyncLoadUrls.length > 0 ? `asyncLoad legacy scripts: ${asyncLoadUrls.length}` : null,
        headMediaAudit.head_blocking_script_count > 0 ? `Blocking <head> scripts: ${headMediaAudit.head_blocking_script_count}` : null,
      ].filter(Boolean).slice(0, 6),
      proof_receipt: {
        external_app_hosts: nonPixelApps.length,
        async_load_urls_count: asyncLoadUrls.length,
        head_blocking_scripts: headMediaAudit.head_blocking_scripts,
        identified_apps: identifiedVendors,
      },
      fix_hint: 'Defer non-critical scripts and audit uninstalled app leftovers inside theme files.',
    });
  } else {
    checks.push({
      id: 'third_party_script_load',
      pillar: 'speed_scripts',
      category: 'Third-Party Script Hygiene',
      status: 'pass',
      title: `Lean third-party script footprint (${nonPixelApps.length} non-pixel app host${nonPixelApps.length === 1 ? '' : 's'})`,
      detail: 'Minimal blocking head scripts and low third-party script fanout observed on homepage HTML.',
      evidence_items: identifiedVendors.slice(0, 4),
      proof_receipt: {
        external_app_hosts: nonPixelApps.length,
        async_load_urls_count: asyncLoadUrls.length,
        head_blocking_script_count: headMediaAudit.head_blocking_script_count,
      },
      fix_hint: null,
    });
  }

  // Hero LCP & Viewport Sabotage check
  if (!headMediaAudit.has_viewport) {
    checks.push({
      id: 'mobile_viewport',
      pillar: 'speed_scripts',
      category: 'Mobile Foundation',
      status: 'critical',
      title: 'Missing mobile viewport meta tag on homepage',
      detail: 'Mobile visitors receive desktop-scaled text and cramped tap targets without responsive viewport scaling.',
      evidence_items: ['<meta name="viewport"> missing'],
      proof_receipt: headMediaAudit,
      fix_hint: 'Restore standard responsive <meta name="viewport" content="width=device-width,initial-scale=1">.',
    });
  } else if (headMediaAudit.hero_lazy_loaded || headMediaAudit.viewport_locks_zoom) {
    checks.push({
      id: 'hero_lcp_lazy_load',
      pillar: 'speed_scripts',
      category: 'Mobile Speed & CWV',
      status: 'warning',
      title: headMediaAudit.hero_lazy_loaded
        ? 'Above-the-fold hero image marked loading="lazy"'
        : 'Viewport tag restricts mobile pinch-to-zoom accessibility',
      detail: headMediaAudit.hero_lazy_loaded
        ? 'Applying loading="lazy" to the primary hero image stalls Largest Contentful Paint on mobile connections.'
        : 'Disabling user zoom degrades mobile product inspection and accessibility compliance.',
      evidence_items: [
        headMediaAudit.hero_lazy_loaded ? 'loading="lazy" on first hero image' : null,
        headMediaAudit.hero_missing_fetchpriority ? 'Missing fetchpriority="high" on hero' : null,
        headMediaAudit.viewport_locks_zoom ? 'user-scalable=no / maximum-scale=1' : null,
      ].filter(Boolean),
      proof_receipt: headMediaAudit,
      fix_hint: 'Set eager loading and fetchpriority="high" on above-the-fold hero imagery.',
    });
  }

  // Edge TTFB & Optional PageSpeed check
  const ttfbMs = homeRes.ttfbMs;
  const psiPerf = psiMetrics.status === 'fulfilled' ? psiMetrics.value : null;
  if (ttfbMs > 1200 || (psiPerf && psiPerf.lcp_ms && psiPerf.lcp_ms > 2500)) {
    checks.push({
      id: 'ttfb_speed',
      pillar: 'speed_scripts',
      category: 'Storefront Edge Response',
      status: 'warning',
      title: psiPerf && psiPerf.lcp_ms > 2500
        ? `Slow mobile LCP (${(psiPerf.lcp_ms / 1000).toFixed(2)}s) & edge TTFB (${ttfbMs} ms)`
        : `Slow initial storefront HTML response (${ttfbMs} ms)`,
      detail: 'High document latency delays initial mobile rendering and compounds bounce from paid social clicks.',
      evidence_items: [
        `Measured TTFB: ${ttfbMs} ms`,
        psiPerf?.lcp_ms ? `Mobile LCP: ${(psiPerf.lcp_ms / 1000).toFixed(2)}s` : null,
        headMediaAudit.html_kb ? `HTML weight: ${headMediaAudit.html_kb} KB` : null,
      ].filter(Boolean),
      proof_receipt: { ttfb_ms: ttfbMs, html_kb: headMediaAudit.html_kb, psi_mobile: psiPerf },
      fix_hint: 'Reduce Liquid render loops and heavy third-party head assets.',
    });
  } else {
    checks.push({
      id: 'ttfb_speed',
      pillar: 'speed_scripts',
      category: 'Storefront Edge Response',
      status: 'pass',
      title: `Storefront edge responded in ${ttfbMs} ms`,
      detail: 'Initial HTML document TTFB is within healthy mobile response bounds.',
      evidence_items: [`TTFB: ${ttfbMs} ms`, `HTML: ${headMediaAudit.html_kb} KB`],
      proof_receipt: { ttfb_ms: ttfbMs, html_kb: headMediaAudit.html_kb, psi_mobile: psiPerf },
      fix_hint: null,
    });
  }

  // ── PILLAR 3: DEAD LINKS & PAID-AD CLICK DROP ───────────────────────────
  if (brokenLinks.length > 0) {
    checks.push({
      id: 'broken_internal_links',
      pillar: 'links_traffic',
      category: 'Ad-Click & Link Health',
      status: 'critical',
      title: `${brokenLinks.length} storefront route${brokenLinks.length === 1 ? '' : 's'} returned HTTP ${brokenLinks[0].status}`,
      detail: 'Dead product or collection paths sampled from navigation, homepage CTAs, and sitemap drop paid and organic visitors before a cart ever opens.',
      evidence_items: brokenLinks.slice(0, 6).map(b => `${b.path} -> ${b.status}`),
      proof_receipt: { urls_sampled: crawlTargets.length, broken: brokenLinks },
      fix_hint: 'Fix 404 routes in 1 click using Revluma URL Redirect creation with rollback.',
    });
  } else if (crawlTargets.length > 0) {
    checks.push({
      id: 'broken_internal_links',
      pillar: 'links_traffic',
      category: 'Ad-Click & Link Health',
      status: 'pass',
      title: `All ${crawlTargets.length} sampled storefront routes resolve cleanly`,
      detail: 'Navigation, featured collection/product links, and sitemap targets returned live HTTP responses.',
      evidence_items: [`${crawlTargets.length} routes verified (0 broken)`],
      proof_receipt: { urls_sampled: crawlTargets.length, broken: [] },
      fix_hint: null,
    });
  }

  // ── PILLAR 4: CATALOG, PRICING & MARGIN INTEGRITY ───────────────────────
  if (zeroPriceVariants.length > 0) {
    checks.push({
      id: 'zero_price_variants',
      pillar: 'catalog_margin',
      category: 'Pricing Integrity',
      status: 'critical',
      title: `${zeroPriceVariants.length} active catalog item${zeroPriceVariants.length === 1 ? '' : 's'} priced at zero`,
      detail: 'Purchasable zero-price variants expose checkout to unintended free orders until corrected.',
      evidence_items: zeroPriceVariants.slice(0, 5),
      proof_receipt: { zero_price_count: zeroPriceVariants.length, samples: zeroPriceVariants.slice(0, 5) },
      fix_hint: 'Connect Shopify for live price-integrity alerts and guarded 1-click fixes.',
    });
  } else if (productsReadable) {
    checks.push({
      id: 'zero_price_variants',
      pillar: 'catalog_margin',
      category: 'Pricing Integrity',
      status: 'pass',
      title: 'Zero purchasable zero-price variants found',
      detail: `Checked ${scannedVariants} variants across ${products.length} published products.`,
      evidence_items: [`${scannedVariants} variants checked`],
      proof_receipt: { zero_price_count: 0, scanned_variants: scannedVariants },
      fix_hint: null,
    });
  }

  if (productsReadable && thinDescriptions.length > 0) {
    checks.push({
      id: 'thin_descriptions',
      pillar: 'catalog_margin',
      category: 'Conversion Copy',
      status: thinDescriptions.length >= 5 ? 'critical' : 'warning',
      title: `${thinDescriptions.length} of ${products.length} scanned products have minimal copy (<80 chars)`,
      detail: 'Short or blank product descriptions withhold material specs and sizing clarity that shoppers check before buying.',
      evidence_items: thinDescriptions.slice(0, 5),
      proof_receipt: { thin_count: thinDescriptions.length, total_products: products.length },
      fix_hint: 'Preview and publish upgraded descriptions in 1 click inside Revluma.',
    });
  } else if (productsReadable && products.length > 0) {
    checks.push({
      id: 'thin_descriptions',
      pillar: 'catalog_margin',
      category: 'Conversion Copy',
      status: 'pass',
      title: 'Product catalog copy depth looks healthy',
      detail: `All ${products.length} scanned products carry 80+ characters of shopper copy.`,
      evidence_items: [],
      proof_receipt: { thin_count: 0, total_products: products.length },
      fix_hint: null,
    });
  }

  if (productsReadable && soldOutProducts.length > 0) {
    checks.push({
      id: 'sold_out_catalog',
      pillar: 'catalog_margin',
      category: 'Inventory Availability',
      status: 'warning',
      title: `${soldOutProducts.length} active catalog product${soldOutProducts.length === 1 ? ' is' : 's are'} completely sold out`,
      detail: 'Merchandising out-of-stock SKUs drains ad clicks unless restocked or redirected.',
      evidence_items: soldOutProducts.slice(0, 5),
      proof_receipt: { sold_out_count: soldOutProducts.length },
      fix_hint: 'Revluma matches stockouts against traffic & refund rates once connected.',
    });
  }

  if (productsReadable && missingImages.length > 0) {
    checks.push({
      id: 'missing_images',
      pillar: 'catalog_margin',
      category: 'Catalog Presentation',
      status: 'warning',
      title: `${missingImages.length} published product${missingImages.length === 1 ? ' has' : 's have'} no images`,
      detail: 'Listings without product photography sharply reduce product-to-cart progression.',
      evidence_items: missingImages.slice(0, 5),
      proof_receipt: { missing_images_count: missingImages.length },
      fix_hint: 'Surface broken media assets alongside PDP conversion drops.',
    });
  }

  if (brokenComparePrices.length > 0) {
    checks.push({
      id: 'broken_compare_at_price',
      pillar: 'catalog_margin',
      category: 'Pricing Display',
      status: 'warning',
      title: `${brokenComparePrices.length} product${brokenComparePrices.length === 1 ? ' has' : 's have'} compare-at price below retail price`,
      detail: 'Invalid compare-at prices display misleading or missing discount badges on collection cards.',
      evidence_items: brokenComparePrices.slice(0, 5),
      proof_receipt: { count: brokenComparePrices.length },
      fix_hint: 'Normalize compare-at prices across active catalog SKUs.',
    });
  }

  if (staleYearPromos.length > 0) {
    checks.push({
      id: 'stale_promo_banner',
      pillar: 'catalog_margin',
      category: 'Storefront Hygiene',
      status: 'warning',
      title: 'Possible outdated seasonal/promo year detected in homepage header copy',
      detail: 'Past-year campaign banners signal neglected storefront maintenance and undermine buyer confidence.',
      evidence_items: staleYearPromos,
      proof_receipt: { matches: staleYearPromos },
      fix_hint: 'Update announcement bar promos to active campaigns.',
    });
  }

  // ── PILLAR 5: CHECKOUT TRUST, POLICIES & AI SHOPPABILITY ────────────────
  const missingPolicies = [];
  if (!refundResolved.ok) missingPolicies.push(`/policies/refund-policy (${refundResolved.status})`);
  if (!shippingResolved.ok) missingPolicies.push(`/policies/shipping-policy (${shippingResolved.status})`);
  if (!privacyResolved.ok) missingPolicies.push(`/policies/privacy-policy (${privacyResolved.status})`);

  if (missingPolicies.length > 0) {
    checks.push({
      id: 'missing_policies',
      pillar: 'trust_ai',
      category: 'Checkout Trust',
      status: 'warning',
      title: `${missingPolicies.length} core trust polic${missingPolicies.length === 1 ? 'y route looks' : 'ies look'} missing or empty`,
      detail: 'Missing shipping, refund, or privacy clarity increases hesitation right before payment entry.',
      evidence_items: missingPolicies,
      proof_receipt: { missing_policies: missingPolicies },
      fix_hint: 'Publish live shipping & refund policies in Shopify Admin.',
    });
  } else {
    checks.push({
      id: 'missing_policies',
      pillar: 'trust_ai',
      category: 'Checkout Trust',
      status: 'pass',
      title: 'Refund, shipping, and privacy policies are live',
      detail: 'Key buyer reassurance policy routes resolved with readable content.',
      evidence_items: ['Refund, Shipping & Privacy policies live'],
      proof_receipt: { missing_policies: [] },
      fix_hint: null,
    });
  }

  // AI Readability & Structured JSON-LD Audit
  if (aiAudit.robots_blocks_storefront) {
    checks.push({
      id: 'ai_readability',
      pillar: 'trust_ai',
      category: 'AI Discovery & Indexing',
      status: 'critical',
      title: '/robots.txt contains blanket Disallow: / blocking search & AI crawlers',
      detail: 'A blanket Disallow rule hides the live storefront from Google Shopping and AI shopping agents.',
      evidence_items: ['/robots.txt -> Disallow: /'],
      proof_receipt: aiAudit,
      fix_hint: 'Remove global Disallow: / in storefront robots.txt configuration.',
    });
  } else if (!aiAudit.has_valid_product_schema || !aiAudit.llms_txt_customized) {
    const gaps = [];
    if (!aiAudit.has_product_schema) gaps.push('Product JSON-LD missing on sampled PDP');
    else if (!aiAudit.has_valid_product_schema) gaps.push('Product JSON-LD Offer missing priceCurrency or availability');
    if (!aiAudit.llms_txt_present) gaps.push('/llms.txt missing (404)');
    else if (!aiAudit.llms_txt_customized) gaps.push('/llms.txt uses generic default template without product/collection links');
    if (!aiAudit.has_organization_schema) gaps.push('Organization JSON-LD missing on homepage');

    checks.push({
      id: 'ai_readability',
      pillar: 'trust_ai',
      category: 'AI Discovery & Schema',
      status: 'warning',
      title: 'Structured JSON-LD or customized /llms.txt gaps limit AI shopping visibility',
      detail: 'Shoppers discovering brands through AI assistants and rich search snippets rely on complete Product Offer JSON-LD and curated /llms.txt catalog cues.',
      evidence_items: gaps.slice(0, 4),
      proof_receipt: aiAudit,
      fix_hint: 'Add full Product Offer JSON-LD and customize /llms.txt with flagship collections.',
    });
  } else {
    checks.push({
      id: 'ai_readability',
      pillar: 'trust_ai',
      category: 'AI Discovery & Schema',
      status: 'pass',
      title: 'Valid Product JSON-LD Offer schema and customized /llms.txt verified',
      detail: 'Storefront exposes structured product offers, canonical metadata, and customized AI catalog hints.',
      evidence_items: ['Product JSON-LD Offer valid', '/llms.txt live & customized'],
      proof_receipt: aiAudit,
      fix_hint: null,
    });
  }

  // Sort checks: critical -> warning -> pass
  const rank = { critical: 0, warning: 1, pass: 2 };
  checks.sort((a, b) => rank[a.status] - rank[b.status]);

  const { overall, pillars } = computePillarScores(checks);
  const summary = {
    critical: checks.filter(c => c.status === 'critical').length,
    warning: checks.filter(c => c.status === 'warning').length,
    pass: checks.filter(c => c.status === 'pass').length,
  };

  const scanId = buildScanId(hostname);
  const myshopifyDomain = extractMyshopifyDomain(homeRes, hostname);
  return {
    version: 2,
    scan_id: scanId,
    share_url: `${PUBLIC_SCAN_BASE_URL}/${scanId}`,
    is_sample: false,
    persisted: false,
    scanned_at: new Date().toISOString(),
    duration_ms: Date.now() - startedAt,
    store: {
      domain: hostname,
      myshopify_domain: myshopifyDomain,
      title: extractTitle(homeRes.text) || hostname,
      is_shopify: isShopify,
      ttfb_ms: ttfbMs,
      scanned_products: products.length,
      scanned_variants: scannedVariants,
    },
    score: overall,
    score_band: overall >= 85 ? 'healthy' : overall >= 65 ? 'needs_attention' : 'at_risk',
    pillars,
    summary,
    diagnostics: {
      cart_probe: cartProbeResult,
      ghost_scripts: {
        external_hosts: nonPixelApps.length,
        async_load_urls: asyncLoadUrls.length,
        dead_script_endpoints: deadScripts.length,
        vendors: [...new Set(nonPixelApps.filter(s => s.vendor).map(s => s.vendor))].slice(0, 10),
        ad_pixels: classifiedScripts.filter(s => s.is_ad_pixel).map(s => s.vendor || s.host),
      },
      performance: {
        ttfb_ms: ttfbMs,
        html_kb: headMediaAudit.html_kb,
        head_blocking_scripts: headMediaAudit.head_blocking_script_count,
        head_stylesheets: headMediaAudit.head_stylesheets,
        hero_lazy_loaded: headMediaAudit.hero_lazy_loaded,
        images_missing_dimensions: headMediaAudit.images_missing_dimensions,
        psi_mobile: psiPerf,
      },
      crawler: {
        urls_sampled: crawlTargets.length,
        broken_count: brokenLinks.length,
      },
      pdp_audit: pdpAudits[0] || null,
      ai_readability: aiAudit,
    },
    checks,
    limitations: [
      'Public scan tests live HTML, /products.json, /sitemap.xml, scripts, and a single cleaned anonymous cart/checkout handoff probe. Dollar revenue at risk, actual order drop-off rates, and refund patterns require connecting Shopify OAuth.',
    ],
  };
}

function getDefaultPrisma() {
  if (!process.env.DATABASE_URL) return null;
  try {
    return require('../configs/database').prisma;
  } catch {
    return null;
  }
}

async function persistScanResult(report, compareReport = null, { prismaClient } = {}) {
  const client = prismaClient === undefined ? getDefaultPrisma() : prismaClient;
  if (!client || !client.public_storefront_scans || typeof client.public_storefront_scans.create !== 'function') {
    return false;
  }
  try {
    const summary = report?.summary || {};
    await client.public_storefront_scans.create({
      data: {
        id: report.scan_id,
        domain: report.store?.domain || 'unknown',
        compare_domain: compareReport?.store?.domain || null,
        is_sample: Boolean(report.is_sample),
        score: Number(report.score) || 0,
        score_band: String(report.score_band || 'needs_attention'),
        critical_count: Number(summary.critical) || 0,
        warning_count: Number(summary.warning) || 0,
        pass_count: Number(summary.pass) || 0,
        report_version: Number(report.version) || 2,
        report,
        compare_report: compareReport || undefined,
      },
    });
    return true;
  } catch {
    return false;
  }
}

async function scanPublicStorefront(
  rawDomain,
  { sample = false, compareDomain = null, fetchImpl = fetch, lookup = dns.lookup, prismaClient, persist = true } = {},
) {
  if (sample) {
    const sampleReport = sampleScanReport();
    if (!compareDomain) return sampleReport;
    return { report: sampleReport, compare_report: null };
  }

  const runTasks = [runCoreStorefrontAudit(rawDomain, { fetchImpl, lookup })];
  const cleanCompare = compareDomain && String(compareDomain).trim() ? String(compareDomain).trim() : null;
  if (cleanCompare) {
    runTasks.push(runCoreStorefrontAudit(cleanCompare, { fetchImpl, lookup }).catch(err => ({ _compareError: err?.message || 'Comparison store scan failed.' })));
  }

  const [primaryReport, compareOutcome] = await Promise.all(runTasks);
  let compareReport = null;
  let compareError = null;
  if (compareOutcome) {
    if (compareOutcome._compareError) compareError = compareOutcome._compareError;
    else compareReport = compareOutcome;
  }

  if (persist) {
    const saved = await persistScanResult(primaryReport, compareReport, { prismaClient });
    primaryReport.persisted = saved;
    if (compareReport) compareReport.persisted = saved;
  }

  // Keep backwards compatibility for callers expecting single report when compareDomain omitted,
  // while attaching compare fields neatly when compareDomain was requested.
  if (cleanCompare) {
    primaryReport.compare_report = compareReport;
    if (compareError) primaryReport.compare_error = compareError;
  }
  return primaryReport;
}

async function getPersistedScanReport(rawScanId, { prismaClient } = {}) {
  const scanId = String(rawScanId || '').trim().toLowerCase();
  if (!VALID_SCAN_ID_RE.test(scanId)) {
    const err = new Error('Invalid scan ID format.');
    err.code = 'INVALID_SCAN_ID';
    err.httpStatus = 400;
    throw err;
  }

  if (scanId === 'sample-storefront-audit') {
    return sampleScanReport();
  }

  const client = prismaClient === undefined ? getDefaultPrisma() : prismaClient;
  if (!client || !client.public_storefront_scans || typeof client.public_storefront_scans.findUnique !== 'function') {
    const err = new Error('Saved scan reports are temporarily unavailable.');
    err.code = 'SCAN_STORAGE_UNAVAILABLE';
    err.httpStatus = 503;
    throw err;
  }

  const row = await client.public_storefront_scans.findUnique({ where: { id: scanId } });
  if (!row || !row.report) {
    const err = new Error('Storefront scan receipt not found. Run a fresh 20-second scan below.');
    err.code = 'SCAN_NOT_FOUND';
    err.httpStatus = 404;
    throw err;
  }

  const report = typeof row.report === 'object' ? { ...row.report } : row.report;
  report.persisted = true;
  if (row.compare_report) {
    report.compare_report = row.compare_report;
  }
  return report;
}

module.exports = {
  normalizeStoreDomain,
  assertPublicHost,
  safeFetch,
  isPrivateIp,
  buildScanId,
  persistScanResult,
  scanPublicStorefront,
  getPersistedScanReport,
  sampleScanReport,
};
