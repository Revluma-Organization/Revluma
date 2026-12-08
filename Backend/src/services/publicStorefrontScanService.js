'use strict';

const dns = require('dns').promises;
const net = require('net');
const crypto = require('crypto');

const SCAN_TIMEOUT_MS = 7500;
const MAX_HTML_BYTES = 1_500_000;
const MAX_JSON_BYTES = 1_500_000;
const USER_AGENT = 'RevlumaStorefrontAuditor/1.0 (+https://getrevluma.com)';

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

async function safeFetch(targetUrl, { method = 'GET', maxBytes = MAX_HTML_BYTES, timeoutMs = SCAN_TIMEOUT_MS, lookup = dns.lookup, fetchImpl = fetch } = {}, depth = 0) {
  const url = new URL(targetUrl);
  const host = normalizeStoreDomain(url.hostname);
  await assertPublicHost(host, lookup);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  try {
    const res = await fetchImpl(url.toString(), {
      method,
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'user-agent': USER_AGENT,
        accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
      },
    });
    const ttfbMs = Date.now() - startedAt;
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (location && depth < 2) {
        const nextUrl = new URL(location, url);
        if (['https:', 'http:'].includes(nextUrl.protocol)) {
          return safeFetch(nextUrl.toString(), { method, maxBytes, timeoutMs, lookup, fetchImpl }, depth + 1);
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
  return String(html || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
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

function extractInternalLinks(html, baseOrigin) {
  const found = new Set();
  const re = /href\s*=\s*["']([^"'#]+)["']/gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    const rawHref = match[1].trim();
    if (!rawHref || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:') || rawHref.startsWith('javascript:')) continue;
    try {
      const resolved = new URL(rawHref, baseOrigin);
      if (resolved.origin !== baseOrigin) continue;
      if (/^\/(products|collections|pages)\/[a-z0-9-_]+/i.test(resolved.pathname)) {
        found.add(`${baseOrigin}${resolved.pathname}`);
      }
    } catch { /* ignore invalid href */ }
    if (found.size >= 10) break;
  }
  return [...found];
}

function extractThirdPartyScripts(html, ownHost) {
  const hosts = new Map();
  const re = /<script[^>]+src\s*=\s*["']([^"']+)["']/gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    const src = match[1].trim();
    try {
      const url = new URL(src.startsWith('//') ? `https:${src}` : src, `https://${ownHost}`);
      const h = url.hostname.toLowerCase();
      if (h === ownHost || h.endsWith('shopify.com') || h.endsWith('shopifycdn.com')) continue;
      hosts.set(h, (hosts.get(h) || 0) + 1);
    } catch { /* ignore */ }
  }
  return [...hosts.entries()].map(([host, count]) => ({ host, count }));
}

function sampleScanReport() {
  return {
    scan_id: 'sample-storefront-audit',
    is_sample: true,
    scanned_at: new Date().toISOString(),
    duration_ms: 420,
    store: {
      domain: 'northbound-goods.myshopify.com',
      title: 'Northbound Goods (Illustrative Sample)',
      is_shopify: true,
      ttfb_ms: 680,
      scanned_products: 48,
      scanned_variants: 124,
    },
    score: 64,
    score_band: 'needs_attention',
    summary: { critical: 2, warning: 3, pass: 3 },
    checks: [
      {
        id: 'broken_internal_links',
        category: 'Traffic & Ad Spend',
        status: 'critical',
        title: '2 navigation & featured product links return HTTP 404',
        detail: 'Featured storefront links point to handles no longer live on the catalog, silently dropping paid and organic visitors before a cart ever opens.',
        evidence_items: ['/products/winter-parka-archive -> 404', '/collections/holiday-drops -> 404'],
        fix_hint: 'Create instant URL redirects in Revluma after connecting Shopify.',
      },
      {
        id: 'thin_descriptions',
        category: 'Conversion Copy',
        status: 'critical',
        title: '9 of 48 scanned products have thin descriptions (<80 characters)',
        detail: 'Shoppers hesitate at checkout when material specs, sizing, and shipping clarity are missing from the PDP.',
        evidence_items: ['merino-crewneck', 'trail-daypack-22l', 'canvas-utility-tote'],
        fix_hint: 'Upgrade product copy in 1 click with full rollback protection.',
      },
      {
        id: 'third_party_script_load',
        category: 'Mobile Speed',
        status: 'warning',
        title: '7 external storefront script hosts detected on homepage HTML',
        detail: 'Stacked app scripts compete on the main thread during initial mobile add-to-cart interaction.',
        evidence_items: ['legacy-popup.example.net (2)', 'countdown-badge.example.org (1)'],
        fix_hint: 'Pair with Revluma Web Pixel checkout timing to spot lag.',
      },
      {
        id: 'sold_out_catalog',
        category: 'Inventory Availability',
        status: 'warning',
        title: '4 published products have 0 available variants',
        detail: 'Merchandising sold-out items alongside live collections leaks session intent unless restocked or redirected.',
        evidence_items: ['brass-pour-over-kettle', 'leather-cardholder-espresso'],
        fix_hint: 'Revluma matches stockouts against traffic & refund rates once connected.',
      },
      {
        id: 'missing_policy',
        category: 'Checkout Trust',
        status: 'warning',
        title: 'Shipping policy route returned empty or missing content',
        detail: 'Unexpected delivery timelines are one of the highest drivers of checkout hesitation.',
        evidence_items: ['/policies/shipping-policy -> 404'],
        fix_hint: 'Revluma verifies live Shopify policies automatically.',
      },
      {
        id: 'zero_price_guard',
        category: 'Pricing Integrity',
        status: 'pass',
        title: 'No $0.00 purchasable variants detected',
        detail: 'All 124 active variants scanned carried positive retail prices.',
        evidence_items: [],
        fix_hint: null,
      },
      {
        id: 'ttfb_speed',
        category: 'Storefront Response',
        status: 'pass',
        title: 'Initial HTML response measured at 680 ms',
        detail: 'Storefront edge responded within healthy latency bounds during this check.',
        evidence_items: [],
        fix_hint: null,
      },
      {
        id: 'mobile_viewport',
        category: 'Mobile Foundation',
        status: 'pass',
        title: 'Responsive viewport & cart routes verified',
        detail: 'Storefront declares standard mobile viewport scaling and Shopify cart endpoints.',
        evidence_items: [],
        fix_hint: null,
      },
    ],
  };
}

async function scanPublicStorefront(rawDomain, { sample = false, fetchImpl = fetch, lookup = dns.lookup } = {}) {
  if (sample) return sampleScanReport();

  const startedAt = Date.now();
  const hostname = normalizeStoreDomain(rawDomain);
  await assertPublicHost(hostname, lookup);

  let homeRes;
  try {
    homeRes = await safeFetch(`https://${hostname}/`, { method: 'GET', maxBytes: MAX_HTML_BYTES, lookup, fetchImpl });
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
  const isShopify = detectShopifySignals(homeRes);

  const [productsRes, refundPolicyRes, shippingPolicyRes, privacyPolicyRes] = await Promise.allSettled([
    safeFetch(`${origin}/products.json?limit=250`, { method: 'GET', maxBytes: MAX_JSON_BYTES, lookup, fetchImpl }),
    safeFetch(`${origin}/policies/refund-policy`, { method: 'GET', maxBytes: 120_000, lookup, fetchImpl }),
    safeFetch(`${origin}/policies/shipping-policy`, { method: 'GET', maxBytes: 120_000, lookup, fetchImpl }),
    safeFetch(`${origin}/policies/privacy-policy`, { method: 'GET', maxBytes: 120_000, lookup, fetchImpl }),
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

  const candidateLinks = extractInternalLinks(homeRes.text, origin);
  const linkChecks = await Promise.allSettled(
    candidateLinks.map(link => safeFetch(link, { method: 'HEAD', maxBytes: 8192, timeoutMs: 4500, lookup, fetchImpl })),
  );
  const brokenLinks = [];
  candidateLinks.forEach((link, idx) => {
    const res = linkChecks[idx];
    if (res.status === 'fulfilled' && res.value.status === 404) {
      brokenLinks.push(new URL(link).pathname);
    }
  });

  const checks = [];
  let scannedVariants = 0;
  const zeroPriceVariants = [];
  const thinDescriptions = [];
  const soldOutProducts = [];
  const missingImages = [];

  for (const product of products) {
    const variants = Array.isArray(product.variants) ? product.variants : [];
    scannedVariants += variants.length;
    const zeroVar = variants.find(v => Number(v.price) === 0 && v.available !== false);
    if (zeroVar) zeroPriceVariants.push(`${product.title} (${zeroVar.title || 'Default'})`);
    const desc = stripTags(product.body_html || '');
    if (desc.length < 80) thinDescriptions.push(product.handle || product.title);
    if (variants.length > 0 && variants.every(v => v.available === false)) {
      soldOutProducts.push(product.handle || product.title);
    }
    if (!Array.isArray(product.images) || product.images.length === 0) {
      missingImages.push(product.handle || product.title);
    }
  }

  if (zeroPriceVariants.length > 0) {
    checks.push({
      id: 'zero_price_variants',
      category: 'Pricing Integrity',
      status: 'critical',
      title: `${zeroPriceVariants.length} active catalog item${zeroPriceVariants.length === 1 ? '' : 's'} priced at $0.00`,
      detail: 'Purchasable $0 variants expose your checkout to free orders before staff notices.',
      evidence_items: zeroPriceVariants.slice(0, 5),
      fix_hint: 'Connect Shopify for live price-integrity alerts and margin protection.',
    });
  } else if (productsReadable) {
    checks.push({
      id: 'zero_price_variants',
      category: 'Pricing Integrity',
      status: 'pass',
      title: 'Zero purchasable $0.00 variants found',
      detail: `Checked ${scannedVariants} variants across ${products.length} published products.`,
      evidence_items: [],
      fix_hint: null,
    });
  }

  if (brokenLinks.length > 0) {
    checks.push({
      id: 'broken_internal_links',
      category: 'Traffic & Ad Spend',
      status: 'critical',
      title: `${brokenLinks.length} featured storefront link${brokenLinks.length === 1 ? '' : 's'} return HTTP 404`,
      detail: 'Visitors clicking dead product or collection links from your homepage leave without ever seeing an Add to Cart button.',
      evidence_items: brokenLinks.slice(0, 6),
      fix_hint: 'Fix 404 routes in 1 click using Revluma URL Redirect creation + rollback.',
    });
  } else if (candidateLinks.length > 0) {
    checks.push({
      id: 'broken_internal_links',
      category: 'Traffic & Ad Spend',
      status: 'pass',
      title: `${candidateLinks.length} sampled storefront routes resolve cleanly`,
      detail: 'Featured product and collection navigation links returned live pages.',
      evidence_items: [],
      fix_hint: null,
    });
  }

  if (productsReadable && thinDescriptions.length > 0) {
    checks.push({
      id: 'thin_descriptions',
      category: 'Conversion Copy',
      status: thinDescriptions.length >= 5 ? 'critical' : 'warning',
      title: `${thinDescriptions.length} of ${products.length} scanned products have minimal copy (<80 chars)`,
      detail: 'Short or blank product descriptions withhold specs and return clarity that shoppers need before buying.',
      evidence_items: thinDescriptions.slice(0, 5),
      fix_hint: 'Preview and publish upgraded descriptions in 1 click inside Revluma.',
    });
  } else if (productsReadable && products.length > 0) {
    checks.push({
      id: 'thin_descriptions',
      category: 'Conversion Copy',
      status: 'pass',
      title: 'Product catalog copy depth looks healthy',
      detail: `All ${products.length} scanned products carry 80+ characters of shopper copy.`,
      evidence_items: [],
      fix_hint: null,
    });
  }

  if (productsReadable && soldOutProducts.length > 0) {
    checks.push({
      id: 'sold_out_catalog',
      category: 'Inventory Availability',
      status: 'warning',
      title: `${soldOutProducts.length} active catalog product${soldOutProducts.length === 1 ? ' is' : 's are'} completely sold out`,
      detail: 'Merchandising out-of-stock SKUs drains ad clicks unless restocked or redirected.',
      evidence_items: soldOutProducts.slice(0, 5),
      fix_hint: 'Revluma matches stockouts against traffic & refund rates once connected.',
    });
  }

  if (productsReadable && missingImages.length > 0) {
    checks.push({
      id: 'missing_images',
      category: 'Catalog Presentation',
      status: 'warning',
      title: `${missingImages.length} published product${missingImages.length === 1 ? ' has' : 's have'} no images`,
      detail: 'Listings without photography sharply reduce product-to-cart progression.',
      evidence_items: missingImages.slice(0, 5),
      fix_hint: 'Revluma surfaces broken media assets alongside PDP conversion drops.',
    });
  }

  const missingPolicies = [];
  const checkPolicy = (label, path, res) => {
    const textLen = res.status === 'fulfilled' && res.value.ok ? stripTags(res.value.text).length : 0;
    if (textLen < 120) missingPolicies.push(`${path} (${res.status === 'fulfilled' ? res.value.status : 'unreachable'})`);
  };
  checkPolicy('Refund Policy', '/policies/refund-policy', refundPolicyRes);
  checkPolicy('Shipping Policy', '/policies/shipping-policy', shippingPolicyRes);
  checkPolicy('Privacy Policy', '/policies/privacy-policy', privacyPolicyRes);

  if (missingPolicies.length > 0) {
    checks.push({
      id: 'missing_policies',
      category: 'Checkout Trust',
      status: 'warning',
      title: `${missingPolicies.length} core trust polic${missingPolicies.length === 1 ? 'y route looks' : 'ies look'} missing or empty`,
      detail: 'Missing shipping or refund clarity contributes directly to checkout hesitation.',
      evidence_items: missingPolicies,
      fix_hint: 'Connect Shopify to audit store policies against actual return & refund leaks.',
    });
  } else {
    checks.push({
      id: 'missing_policies',
      category: 'Checkout Trust',
      status: 'pass',
      title: 'Refund, shipping, and privacy policy routes are live',
      detail: 'Key buyer reassurance policies are published and accessible from checkout.',
      evidence_items: [],
      fix_hint: null,
    });
  }

  const externalScripts = extractThirdPartyScripts(homeRes.text, hostname);
  if (externalScripts.length >= 6) {
    checks.push({
      id: 'third_party_script_load',
      category: 'Mobile Speed',
      status: 'warning',
      title: `${externalScripts.length} external script hosts loaded on homepage HTML`,
      detail: 'High third-party script fanout often stems from leftover uninstalled app snippets slowing mobile checkout.',
      evidence_items: externalScripts.slice(0, 6).map(s => `${s.host} (${s.count})`),
      fix_hint: 'Enable Revluma Web Pixel to monitor real storefront checkout errors.',
    });
  } else {
    checks.push({
      id: 'third_party_script_load',
      category: 'Mobile Speed',
      status: 'pass',
      title: `Lean external script footprint (${externalScripts.length} third-party host${externalScripts.length === 1 ? '' : 's'})`,
      detail: 'Homepage third-party script count is compact.',
      evidence_items: [],
      fix_hint: null,
    });
  }

  const ttfbMs = homeRes.ttfbMs;
  if (ttfbMs > 1200) {
    checks.push({
      id: 'ttfb_speed',
      category: 'Storefront Response',
      status: 'warning',
      title: `Slow initial storefront HTML response (${ttfbMs} ms)`,
      detail: 'Slow initial document latency compounds mobile bounce before product pages paint.',
      evidence_items: [`Measured TTFB: ${ttfbMs} ms`],
      fix_hint: 'Track mobile funnel drop-off inside Revluma once connected.',
    });
  } else {
    checks.push({
      id: 'ttfb_speed',
      category: 'Storefront Response',
      status: 'pass',
      title: `Storefront edge responded in ${ttfbMs} ms`,
      detail: 'Initial HTML TTFB is within healthy bounds.',
      evidence_items: [],
      fix_hint: null,
    });
  }

  const hasViewport = /<meta[^>]+name\s*=\s*["']viewport["']/i.test(homeRes.text);
  if (!hasViewport) {
    checks.push({
      id: 'mobile_viewport',
      category: 'Mobile Foundation',
      status: 'critical',
      title: 'Missing mobile viewport meta tag on homepage',
      detail: 'Mobile visitors receive desktop-scaled text and cramped tap targets.',
      evidence_items: ['<meta name="viewport"> not found'],
      fix_hint: 'Audit mobile conversion telemetry inside Revluma.',
    });
  }

  const critical = checks.filter(c => c.status === 'critical').length;
  const warning = checks.filter(c => c.status === 'warning').length;
  const pass = checks.filter(c => c.status === 'pass').length;
  const score = Math.max(18, Math.min(100, 100 - critical * 18 - warning * 8));
  const scoreBand = score >= 85 ? 'healthy' : score >= 65 ? 'needs_attention' : 'at_risk';

  return {
    scan_id: crypto.randomUUID(),
    is_sample: false,
    scanned_at: new Date().toISOString(),
    duration_ms: Date.now() - startedAt,
    store: {
      domain: hostname,
      title: extractTitle(homeRes.text) || hostname,
      is_shopify: isShopify,
      ttfb_ms: ttfbMs,
      scanned_products: products.length,
      scanned_variants: scannedVariants,
    },
    score,
    score_band: scoreBand,
    summary: { critical, warning, pass },
    checks,
  };
}

module.exports = {
  normalizeStoreDomain,
  isPrivateIp,
  scanPublicStorefront,
  sampleScanReport,
};
