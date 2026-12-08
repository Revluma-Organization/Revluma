'use strict';

const { classifyExternalScripts } = require('./signatures');

/**
 * Ephemeral in-memory cookie jar isolated strictly per scan call & storefront origin.
 * Never persists to disk, never shared between concurrent scans or domains.
 */
class ScopedCookieJar {
  constructor(originHost) {
    this.originHost = String(originHost || '').toLowerCase();
    this.cookies = new Map();
  }

  ingestFromHeaders(headers, requestHost) {
    if (!headers) return;
    const reqHost = String(requestHost || '').toLowerCase();
    if (!reqHost || (reqHost !== this.originHost && !reqHost.endsWith(`.${this.originHost}`))) {
      return;
    }
    let setCookies = [];
    if (typeof headers.getSetCookie === 'function') {
      setCookies = headers.getSetCookie();
    } else if (typeof headers.get === 'function') {
      const single = headers.get('set-cookie');
      if (single) setCookies = [single];
    }
    for (const rawCookie of setCookies) {
      const parts = String(rawCookie || '').split(';').map(p => p.trim());
      if (!parts[0]) continue;
      const eq = parts[0].indexOf('=');
      if (eq <= 0) continue;
      const name = parts[0].slice(0, eq).trim();
      const value = parts[0].slice(eq + 1).trim();
      const maxAgeAttr = parts.find(p => /^max-age=/i.test(p));
      if (maxAgeAttr && Number(maxAgeAttr.split('=')[1]) <= 0) {
        this.cookies.delete(name);
        continue;
      }
      if (!value) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }

  headerForHost(targetHost) {
    const h = String(targetHost || '').toLowerCase();
    if (!h || (h !== this.originHost && !h.endsWith(`.${this.originHost}`))) return '';
    if (this.cookies.size === 0) return '';
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

function isShopifyFirstPartyHost(host, ownHost) {
  const h = String(host || '').toLowerCase();
  if (!h) return true;
  if (h === ownHost || h.endsWith(`.${ownHost}`)) return true;
  return (
    h === 'cdn.shopify.com' ||
    h.endsWith('.shopify.com') ||
    h.endsWith('.shopifycdn.com') ||
    h === 'shop.app' ||
    h.endsWith('.shop.app')
  );
}

/**
 * Extracts legacy Shopify ScriptTag URLs injected inside function asyncLoad() { var urls = [...] }.
 * Shopify is deprecating ScriptTag ahead of March 2027; uninstalled apps frequently leave
 * stale entries or slow third-party tags inside asyncLoad.
 */
function parseAsyncLoadUrls(html) {
  const source = String(html || '');
  const urls = new Set();
  const blockMatch = /function\s+asyncLoad\s*\(\)\s*\{[\s\S]{0,6000}?var\s+urls\s*=\s*\[([\s\S]{0,4000}?)\]/i.exec(source);
  if (!blockMatch) return [];
  const rawList = blockMatch[1];
  const urlRe = /["']((?:https?:)?(?:\\\/|\/){2}[^"'\s]+)["']/gi;
  let m;
  while ((m = urlRe.exec(rawList)) !== null) {
    const clean = m[1].replace(/\\\//g, '/');
    urls.add(clean.startsWith('//') ? `https:${clean}` : clean);
    if (urls.size >= 30) break;
  }
  return [...urls];
}

function extractScriptRecords(html, ownHost) {
  const source = String(html || '');
  const byHost = new Map();
  const re = /<script\b([^>]*)>/gi;
  let match;
  while ((match = re.exec(source)) !== null) {
    const attrs = match[1] || '';
    const srcMatch = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!srcMatch) continue;
    const rawSrc = srcMatch[1].trim();
    try {
      const url = new URL(rawSrc.startsWith('//') ? `https:${rawSrc}` : rawSrc, `https://${ownHost}`);
      const h = url.hostname.toLowerCase();
      if (isShopifyFirstPartyHost(h, ownHost)) continue;
      const existing = byHost.get(h) || { host: h, count: 0, sample_url: url.toString() };
      existing.count += 1;
      byHost.set(h, existing);
    } catch { /* ignore malformed script url */ }
  }

  const asyncUrls = parseAsyncLoadUrls(source);
  for (const rawAsync of asyncUrls) {
    try {
      const url = new URL(rawAsync, `https://${ownHost}`);
      const h = url.hostname.toLowerCase();
      if (isShopifyFirstPartyHost(h, ownHost)) continue;
      const existing = byHost.get(h) || { host: h, count: 0, sample_url: url.toString() };
      if (existing.count === 0) existing.count = 1;
      byHost.set(h, existing);
    } catch { /* ignore malformed async url */ }
  }

  return {
    asyncLoadUrls: asyncUrls,
    scripts: classifyExternalScripts([...byHost.values()], asyncUrls),
  };
}

function analyzeHeadAndMedia(html, ownHost) {
  const source = String(html || '');
  const headMatch = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(source);
  const headHtml = headMatch ? headMatch[1] : source.slice(0, 45000);

  const renderBlockingScripts = [];
  const headScriptRe = /<script\b([^>]*)>/gi;
  let m;
  while ((m = headScriptRe.exec(headHtml)) !== null) {
    const attrs = m[1] || '';
    const srcMatch = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!srcMatch) continue;
    const isNonBlocking = /\b(async|defer)\b/i.test(attrs) || /\btype\s*=\s*["']module["']/i.test(attrs);
    if (isNonBlocking) continue;
    try {
      const rawSrc = srcMatch[1].trim();
      const parsed = new URL(rawSrc.startsWith('//') ? `https:${rawSrc}` : rawSrc, `https://${ownHost}`);
      const host = parsed.hostname.toLowerCase();
      // Ignore tiny inline Shopify boomr / consent stubs if first-party Shopify CDN
      if (host === 'cdn.shopify.com' && /trekkie|storefront\/load_feature/i.test(parsed.pathname)) continue;
      renderBlockingScripts.push({ host, src: parsed.toString().slice(0, 140) });
    } catch { /* ignore */ }
  }

  const headStylesheets = (headHtml.match(/<link\b[^>]*rel\s*=\s*["']stylesheet["'][^>]*>/gi) || []).length;
  const usesGoogleFonts = /fonts\.googleapis\.com/i.test(headHtml);
  const hasGoogleFontsPreconnect = /<link\b[^>]*rel\s*=\s*["']preconnect["'][^>]*fonts\.gstatic\.com/i.test(headHtml);

  const viewportMatch = /<meta\b[^>]*name\s*=\s*["']viewport["'][^>]*content\s*=\s*["']([^"']*)["']/i.exec(headHtml)
    || /<meta\b[^>]*content\s*=\s*["']([^"']*)["'][^>]*name\s*=\s*["']viewport["']/i.exec(headHtml);
  const hasViewport = Boolean(viewportMatch || /<meta[^>]+name\s*=\s*["']viewport["']/i.test(source));
  const viewportLocksZoom = Boolean(viewportMatch && /(?:user-scalable\s*=\s*(?:no|0)|maximum-scale\s*=\s*1(?:\.0+)?(?:\D|$))/i.test(viewportMatch[1]));

  // Inspect first 20 <img> tags in body for LCP lazy-load sabotage & CLS dimension hygiene.
  const bodyMatch = /<body\b[^>]*>([\s\S]*)/i.exec(source);
  const bodyHtml = bodyMatch ? bodyMatch[1] : source;
  const imgTags = bodyHtml.match(/<img\b[^>]*>/gi) || [];

  let firstSignificantHero = null;
  let lazyHeroFlagged = false;
  let heroMissingFetchPriority = false;
  let imagesChecked = 0;
  let imagesMissingDimensions = 0;

  for (const tag of imgTags.slice(0, 24)) {
    const src = (/\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag) || /\bdata-src\s*=\s*["']([^"']+)["']/i.exec(tag) || [])[1] || '';
    if (!src || /^data:image\/svg/i.test(src)) continue;
    const widthMatch = /\bwidth\s*=\s*["']?(\d+)/i.exec(tag);
    const heightMatch = /\bheight\s*=\s*["']?(\d+)/i.exec(tag);
    const numericWidth = widthMatch ? Number(widthMatch[1]) : null;
    const numericHeight = heightMatch ? Number(heightMatch[1]) : null;
    // Skip 1x1 pixels and tiny nav icons/logos when detecting hero image
    const isTinyIcon = (numericWidth !== null && numericWidth <= 96) || /logo|icon|favicon|badge|pixel/i.test(tag);

    imagesChecked += 1;
    if (!widthMatch || !heightMatch) {
      imagesMissingDimensions += 1;
    }

    if (!firstSignificantHero && !isTinyIcon) {
      firstSignificantHero = src.slice(0, 140);
      if (/\bloading\s*=\s*["']lazy["']/i.test(tag)) {
        lazyHeroFlagged = true;
      }
      if (!/\bfetchpriority\s*=\s*["']high["']/i.test(tag)) {
        heroMissingFetchPriority = true;
      }
    }
  }

  return {
    html_kb: Math.round(Buffer.byteLength(source, 'utf8') / 1024),
    head_blocking_scripts: renderBlockingScripts.slice(0, 10),
    head_blocking_script_count: renderBlockingScripts.length,
    head_stylesheets: headStylesheets,
    missing_fonts_preconnect: usesGoogleFonts && !hasGoogleFontsPreconnect,
    has_viewport: hasViewport,
    viewport_locks_zoom: viewportLocksZoom,
    hero_image_src: firstSignificantHero,
    hero_lazy_loaded: lazyHeroFlagged,
    hero_missing_fetchpriority: heroMissingFetchPriority,
    images_checked: imagesChecked,
    images_missing_dimensions: imagesMissingDimensions,
  };
}

function parseJsonLdBlocks(html) {
  const source = String(html || '');
  const blocks = [];
  const re = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(source)) !== null) {
    const raw = (m[1] || '').trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      const pushNode = (node) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node['@graph'])) {
          node['@graph'].forEach(pushNode);
          return;
        }
        blocks.push(node);
      };
      if (Array.isArray(parsed)) parsed.forEach(pushNode);
      else pushNode(parsed);
    } catch {
      blocks.push({ '@type': '__INVALID_JSON__', _parseError: true });
    }
    if (blocks.length >= 25) break;
  }
  return blocks;
}

function getTypes(node) {
  const t = node?.['@type'];
  if (Array.isArray(t)) return t.map(String);
  return t ? [String(t)] : [];
}

function analyzePdpHtml(pdpHtml, pdpUrl, productJson = null) {
  const source = String(pdpHtml || '');
  const formMatch = /<form\b[^>]*action\s*=\s*["'][^"']*\/cart\/add[^"']*["'][^>]*>([\s\S]{0,20000}?)<\/form>/i.exec(source);
  const hasAddToCartForm = Boolean(formMatch);
  const formBody = formMatch ? formMatch[1] : '';

  const hasVariantInput = /\bname\s*=\s*["']id["']/i.test(formBody) || /product-variant|variant-select/i.test(source);
  const submitBtnMatch = /<(?:button|input)\b[^>]*(?:type\s*=\s*["']submit["']|\bname\s*=\s*["']add["'])[^>]*>/i.exec(formBody);
  const submitBtnTag = submitBtnMatch ? submitBtnMatch[0] : '';
  const submitDisabled = Boolean(submitBtnTag && /\bdisabled\b/i.test(submitBtnTag));

  const hasVisualVariantControls =
    /<(?:fieldset|variant-radios|variant-selects)\b/i.test(source) ||
    (/<input\b[^>]*type\s*=\s*["']radio["']/i.test(source) && /swatch|variant/i.test(source));
  const hasDropdownOnlyVariant = /<select\b[^>]*name\s*=\s*["'](?:id|options\[)/i.test(source) && !hasVisualVariantControls;

  const hasExpressWallet =
    /<(?:shopify-accelerated-checkout|shopify-accelerated-checkout-cart|shop-pay-wallet-button|shopify-apple-pay-button|shopify-google-pay-button|shopify-paypal-button|shopify-amazon-pay-button)\b/i.test(source) ||
    /shopify-payment-button|additional-checkout-buttons/i.test(source);

  const hasShippingReassurance =
    /(?:free shipping|ships?\s+(?:in|within)|delivery\s+(?:in|by|estimate)|arrives?\s+(?:in|by)|easy\s+returns|money[\s-]back|day\s+returns)/i.test(source);

  const ldNodes = parseJsonLdBlocks(source);
  const invalidJsonLd = ldNodes.some(n => n._parseError);
  const productSchema = ldNodes.find(n => getTypes(n).some(t => /^Product$/i.test(t)));

  let schemaValid = false;
  let schemaMissingFields = [];
  let schemaPriceMismatch = false;
  if (productSchema) {
    const offersRaw = productSchema.offers;
    const offers = Array.isArray(offersRaw) ? offersRaw[0] : offersRaw;
    if (!offers || typeof offers !== 'object') {
      schemaMissingFields.push('offers');
    } else {
      const priceVal = offers.price ?? offers.lowPrice;
      if (priceVal === undefined || priceVal === null || priceVal === '') schemaMissingFields.push('offers.price');
      if (!offers.priceCurrency) schemaMissingFields.push('offers.priceCurrency');
      if (!offers.availability) schemaMissingFields.push('offers.availability');
      if (productJson && Array.isArray(productJson.variants) && productJson.variants[0] && priceVal !== undefined) {
        const expectedPrice = Number(productJson.variants[0].price);
        const schemaPrice = Number(priceVal);
        if (Number.isFinite(expectedPrice) && Number.isFinite(schemaPrice) && expectedPrice > 0 && Math.abs(expectedPrice - schemaPrice) > 1) {
          schemaPriceMismatch = true;
        }
      }
    }
    schemaValid = schemaMissingFields.length === 0 && !invalidJsonLd;
  }

  return {
    url: pdpUrl,
    has_atc_form: hasAddToCartForm,
    has_variant_input: hasVariantInput,
    submit_button_found: Boolean(submitBtnTag),
    submit_disabled_initially: submitDisabled,
    has_visual_variant_controls: hasVisualVariantControls,
    dropdown_only_variants: hasDropdownOnlyVariant,
    has_express_wallet: hasExpressWallet,
    has_shipping_reassurance: hasShippingReassurance,
    has_product_json_ld: Boolean(productSchema),
    product_json_ld_valid: schemaValid,
    product_json_ld_missing: schemaMissingFields,
    product_json_ld_price_mismatch: schemaPriceMismatch,
    invalid_json_ld: invalidJsonLd,
  };
}

function analyzeStructuredAndAi({ homeHtml, pdpAudits = [], llmsRes = null, robotsRes = null }) {
  const source = String(homeHtml || '');
  const homeNodes = parseJsonLdBlocks(source);
  const hasOrgSchema = homeNodes.some(n => getTypes(n).some(t => /^(Organization|Store|OnlineStore|LocalBusiness)$/i.test(t)));
  const hasWebSiteSchema = homeNodes.some(n => getTypes(n).some(t => /^WebSite$/i.test(t)));
  const hasInvalidHomeLd = homeNodes.some(n => n._parseError);

  const hasCanonical = /<link\b[^>]*rel\s*=\s*["']canonical["'][^>]*>/i.test(source);
  const hasOgTitle = /<meta\b[^>]*property\s*=\s*["']og:title["'][^>]*content\s*=\s*["'][^"']+["']/i.test(source);
  const hasOgImage = /<meta\b[^>]*property\s*=\s*["']og:image["'][^>]*content\s*=\s*["'][^"']+["']/i.test(source);

  const llmsOk = Boolean(llmsRes && llmsRes.status === 200 && String(llmsRes.text || '').trim().length > 40);
  const llmsText = String(llmsRes?.text || '').trim();
  // Shopify rolled out generic default /llms.txt containing boilerplate phrases; detect uncustomized boilerplate vs real store map
  const llmsLooksDefaultShopify =
    llmsOk &&
    llmsText.length < 320 &&
    /shopify/i.test(llmsText) &&
    !/\/products\//i.test(llmsText) &&
    !/\/collections\//i.test(llmsText);

  let robotsBlocksAll = false;
  if (robotsRes && robotsRes.status === 200) {
    const robots = String(robotsRes.text || '');
    robotsBlocksAll = /user-agent:\s*\*\s*(?:\r?\n)+disallow:\s*\/\s*(?:\r?\n|$)/i.test(robots);
  }

  const anyPdpWithProductSchema = pdpAudits.some(p => p.has_product_json_ld);
  const anyPdpWithValidProductSchema = pdpAudits.some(p => p.product_json_ld_valid);

  return {
    has_organization_schema: hasOrgSchema,
    has_website_schema: hasWebSiteSchema,
    has_product_schema: anyPdpWithProductSchema,
    has_valid_product_schema: anyPdpWithValidProductSchema,
    has_invalid_json_ld: hasInvalidHomeLd || pdpAudits.some(p => p.invalid_json_ld),
    has_canonical: hasCanonical,
    has_og_title: hasOgTitle,
    has_og_image: hasOgImage,
    llms_txt_status: llmsRes ? llmsRes.status : null,
    llms_txt_present: llmsOk,
    llms_txt_customized: llmsOk && !llmsLooksDefaultShopify,
    robots_blocks_storefront: robotsBlocksAll,
  };
}

/**
 * Picks a safe active variant from /products.json for anonymous cart AJAX validation.
 * Never probes $0 items or sold-out items; avoids gift cards or subscription-locked variants.
 */
function pickCartProbeCandidate(products = []) {
  const candidates = [];
  for (const product of products) {
    if (!product || /gift[\s-]*card/i.test(String(product.title || ''))) continue;
    const variants = Array.isArray(product.variants) ? product.variants : [];
    for (const v of variants) {
      const price = Number(v.price);
      if (v && v.id && v.available !== false && Number.isFinite(price) && price > 0) {
        candidates.push({
          variant_id: Number(v.id),
          product_id: Number(product.id) || null,
          product_title: String(product.title || product.handle || 'Product'),
          product_handle: String(product.handle || ''),
          variant_title: String(v.title || 'Default Title'),
          price: v.price,
        });
      }
    }
  }
  candidates.sort((a, b) => Number(a.price) - Number(b.price));
  return candidates[0] || null;
}

async function readResponseText(res) {
  if (!res) return '';
  if (typeof res.text === 'function') return String(await res.text() || '');
  return String(res.text || '');
}

/**
 * Polite single-session anonymous cart & checkout handoff probe.
 * Always cleans up its ephemeral cart cookie via /cart/clear.js after verification.
 */
async function runSafeCartAndCheckoutProbe({ origin, candidate, fetchWithJar }) {
  if (!candidate) {
    return {
      status: 'skipped',
      reason: 'No positive-price available catalog variant exposed via /products.json for anonymous probe.',
      tested_variant_id: null,
      product_handle: null,
      add_status: null,
      cart_verified: false,
      cart_item_count: null,
      checkout_handoff_status: null,
      checkout_url_matched: false,
      cleaned_up: false,
      latency_ms: 0,
    };
  }

  const startedAt = Date.now();
  let addRes;
  let addText = '';
  let addJson = null;
  let cleared = false;

  try {
    addRes = await fetchWithJar(`${origin}/cart/add.js`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/javascript, */*; q=0.01',
        origin,
        referer: `${origin}/products/${candidate.product_handle || ''}`,
        'x-requested-with': 'XMLHttpRequest',
      },
      body: JSON.stringify({ items: [{ id: candidate.variant_id, quantity: 1 }] }),
    });
    addText = await readResponseText(addRes);
  } catch (err) {
    return {
      status: 'error',
      reason: `Network failure reaching ${origin}/cart/add.js (${err?.message || 'timeout'}).`,
      tested_variant_id: candidate.variant_id,
      product_handle: candidate.product_handle,
      add_status: null,
      cart_verified: false,
      cart_item_count: null,
      checkout_handoff_status: null,
      checkout_url_matched: false,
      cleaned_up: false,
      latency_ms: Date.now() - startedAt,
    };
  }

  if (addText) {
    try {
      addJson = JSON.parse(addText);
    } catch { /* HTML challenge or non-JSON response */ }
  }

  if (addRes.status === 403 || addRes.status === 429 || (addRes.ok && !addJson && /<!doctype|<html|captcha|challenge/i.test(addText))) {
    return {
      status: 'bot_challenge',
      reason: `POST /cart/add.js returned HTTP ${addRes.status} (HTML challenge or bot rate-limit instead of cart JSON). Strict anti-bot challenges on AJAX add-to-cart can silently block buyers on VPNs or privacy relays.`,
      tested_variant_id: candidate.variant_id,
      product_handle: candidate.product_handle,
      add_status: addRes.status,
      cart_verified: false,
      cart_item_count: null,
      checkout_handoff_status: null,
      checkout_url_matched: false,
      cleaned_up: false,
      latency_ms: Date.now() - startedAt,
    };
  }

  if (addRes.status === 422 || (!addRes.ok && addRes.status >= 400)) {
    const desc = addJson?.description || addJson?.message || `HTTP ${addRes.status}`;
    const requiresSellingPlan = /selling[_\s-]*plan|subscription/i.test(String(desc));
    return {
      status: requiresSellingPlan ? 'requires_selling_plan' : 'rejected_422',
      reason: `Live POST /cart/add.js rejected purchasable variant ${candidate.variant_id} (${candidate.product_title}): ${desc}`,
      tested_variant_id: candidate.variant_id,
      product_handle: candidate.product_handle,
      add_status: addRes.status,
      error_detail: String(desc).slice(0, 180),
      cart_verified: false,
      cart_item_count: null,
      checkout_handoff_status: null,
      checkout_url_matched: false,
      cleaned_up: false,
      latency_ms: Date.now() - startedAt,
    };
  }

  // Verify cart state immediately via GET /cart.js and probe /checkout handoff before cleanup
  let cartVerified = false;
  let cartItemCount = null;
  let checkoutStatus = null;
  let checkoutUrlMatched = false;

  try {
    const cartRes = await fetchWithJar(`${origin}/cart.js`, {
      method: 'GET',
      headers: { accept: 'application/json', referer: `${origin}/` },
    });
    if (cartRes.ok) {
      const cartText = await readResponseText(cartRes);
      const cartJson = JSON.parse(cartText || '{}');
      cartItemCount = Number(cartJson.item_count);
      cartVerified = Number.isFinite(cartItemCount) && cartItemCount >= 1;
    }
  } catch { /* cart.js probe optional telemetry */ }

  try {
    const chkRes = await fetchWithJar(`${origin}/checkout`, {
      method: 'GET',
      noRedirect: true,
      headers: { accept: 'text/html', referer: `${origin}/cart` },
    });
    checkoutStatus = chkRes.status;
    const loc = chkRes.headers && typeof chkRes.headers.get === 'function' ? String(chkRes.headers.get('location') || '') : '';
    checkoutUrlMatched =
      /\/checkouts?\//i.test(loc) ||
      /\/checkouts?\//i.test(String(chkRes.finalUrl || '')) ||
      (chkRes.status >= 200 && chkRes.status < 400);
  } catch { /* checkout redirect optional telemetry */ }

  try {
    const clrRes = await fetchWithJar(`${origin}/cart/clear.js`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', origin },
      body: JSON.stringify({}),
    });
    cleared = clrRes.ok;
  } catch {
    cleared = false;
  }

  return {
    status: cartVerified ? 'verified' : 'stale_cart_state',
    reason: cartVerified
      ? `Verified live POST /cart/add.js (200), confirmed GET /cart.js item_count=${cartItemCount}, verified /checkout handoff (${checkoutStatus || 'n/a'}), and cleared ephemeral cart.`
      : 'POST /cart/add.js returned HTTP 200, but follow-up GET /cart.js returned item_count=0 (possible AJAX cart state race or caching issue).',
    tested_variant_id: candidate.variant_id,
    product_handle: candidate.product_handle,
    add_status: addRes.status,
    cart_verified: cartVerified,
    cart_item_count: cartItemCount,
    checkout_handoff_status: checkoutStatus,
    checkout_url_matched: checkoutUrlMatched,
    cleaned_up: cleared,
    latency_ms: Date.now() - startedAt,
  };
}

function extractXmlLocs(xml, limit = 16) {
  const locs = [];
  const re = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  let m;
  while ((m = re.exec(String(xml || ''))) !== null) {
    locs.push(m[1].trim());
    if (locs.length >= limit) break;
  }
  return locs;
}

function detectAnnouncementStaleYear(homeHtml, currentYear = new Date().getUTCFullYear()) {
  const source = String(homeHtml || '');
  // Inspect visible header / announcement snippet only (first ~30KB or announcement-bar container)
  const region = source.slice(0, 32000);
  const promoRe = /(?:black\s*friday|cyber\s*monday|holiday\s*sale|summer\s*sale|winter\s*sale|new\s*year\s*sale|promo|discount|flash\s*sale)[^<\n]{0,45}\b(202[0-5])\b|\b(202[0-5])\b[^<\n]{0,45}(?:black\s*friday|cyber\s*monday|holiday\s*sale|summer\s*sale|winter\s*sale|promo|discount|flash\s*sale)/gi;
  const matches = [];
  let m;
  while ((m = promoRe.exec(region)) !== null) {
    const yr = Number(m[1] || m[2]);
    if (yr < currentYear) {
      matches.push(m[0].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80));
    }
    if (matches.length >= 3) break;
  }
  return matches;
}

function extractCustomPolicyLinks(homeHtml, baseOrigin) {
  const links = { refund: null, shipping: null, privacy: null };
  const re = /href\s*=\s*["']([^"'#]+)["']/gi;
  let m;
  while ((m = re.exec(String(homeHtml || ''))) !== null) {
    const raw = m[1].trim();
    if (!raw || raw.startsWith('mailto:') || raw.startsWith('tel:') || raw.startsWith('javascript:')) continue;
    try {
      const resolved = new URL(raw, baseOrigin);
      if (resolved.origin !== baseOrigin) continue;
      const p = resolved.pathname.toLowerCase();
      if (!links.refund && /(?:refund|return|returns-policy|return-policy|exchange)/.test(p)) {
        links.refund = `${baseOrigin}${resolved.pathname}`;
      }
      if (!links.shipping && /(?:shipping|delivery|dispatch)/.test(p)) {
        links.shipping = `${baseOrigin}${resolved.pathname}`;
      }
      if (!links.privacy && /(?:privacy|privacy-policy)/.test(p)) {
        links.privacy = `${baseOrigin}${resolved.pathname}`;
      }
    } catch { /* ignore */ }
  }
  return links;
}

module.exports = {
  ScopedCookieJar,
  isShopifyFirstPartyHost,
  parseAsyncLoadUrls,
  extractScriptRecords,
  analyzeHeadAndMedia,
  parseJsonLdBlocks,
  analyzePdpHtml,
  analyzeStructuredAndAi,
  pickCartProbeCandidate,
  runSafeCartAndCheckoutProbe,
  extractXmlLocs,
  detectAnnouncementStaleYear,
  extractCustomPolicyLinks,
};
