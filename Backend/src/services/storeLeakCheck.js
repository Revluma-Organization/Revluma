'use strict';

/**
 * Store leak check: an internal, admin-only prospecting aid.
 *
 * Reads a Shopify store's PUBLIC storefront JSON (/meta.json, /products.json)
 * and homepage, finds 2-3 specific, verifiable things that may be costing the
 * store sales, and drafts a short value-first message the founder can send.
 *
 * Rules the copy follows (from the founder):
 *   - lead with something useful, no pitch in the first message;
 *   - every finding is factual and names a real product or number;
 *   - ask permission before sending any link;
 *   - only promise what the Founding Merchants offer promises;
 *   - no em dashes anywhere.
 */

const { publicGet } = require('../utils/publicHttpGet');

const PAGE_SIZE = 250;
const MAX_PAGES = 4; // up to 1,000 products is plenty for a first look
const DAY_MS = 24 * 60 * 60 * 1000;
const INSTALLMENT_COUNTRIES = new Set(['US', 'CA']);

// ── Input ────────────────────────────────────────────────────────────────

function normalizeStoreInput(input) {
  let raw = String(input || '').trim();
  if (!raw || raw.length > 300) throw inputError('enter_a_store_url');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
  let url;
  try { url = new URL(raw); } catch { throw inputError('not_a_valid_url'); }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!/^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) {
    throw inputError('not_a_valid_store_domain');
  }
  return { host, origin: `https://${host}` };
}

function inputError(code) {
  return Object.assign(new Error(code), { code, statusCode: 400 });
}

// ── Text helpers ─────────────────────────────────────────────────────────

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

function decodeEntities(text) {
  return String(text || '').replace(/&(#\d+|#x[0-9a-f]+|[a-z]+\d*);/gi, (match, name) => {
    const key = name.toLowerCase();
    if (ENTITIES[key] !== undefined) return ENTITIES[key];
    if (key.startsWith('#x')) return String.fromCodePoint(parseInt(key.slice(2), 16) || 32);
    if (key.startsWith('#')) return String.fromCodePoint(Number(key.slice(1)) || 32);
    return match;
  });
}

/** Store copy must never carry an em or en dash into our messages. */
function clean(text) {
  return decodeEntities(text).replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, ' ').trim();
}

function shortTitle(title, max = 55) {
  const value = clean(title);
  return value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;
}

/** Product names are quoted so they read clearly inside a sentence. */
function q(title) {
  return `"${shortTitle(title)}"`;
}

function plainWords(html) {
  return clean(String(html || '').replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')).split(' ').filter(Boolean);
}

function pct(part, whole) {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

function listJoin(items) {
  if (items.length <= 1) return items.join('');
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

function formatMoney(amount, currency) {
  const value = Number(amount);
  if (!Number.isFinite(value)) return String(amount);
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency', currency: currency || 'USD',
      maximumFractionDigits: value % 1 === 0 ? 0 : 2,
    }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency || ''}`.trim();
  }
}

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// ── Analysis ─────────────────────────────────────────────────────────────

function productUrl(origin, product) {
  return `${origin}/products/${encodeURIComponent(product.handle || '')}`;
}

function isRealVariantSet(product) {
  const variants = product.variants || [];
  return variants.length >= 2 && !(variants.length === 1 && /default title/i.test(variants[0].title || ''));
}

function looksIntentionallyFree(product) {
  const text = `${product.title || ''} ${product.product_type || ''} ${(product.tags || []).join(' ')}`;
  return /gift ?card|sample|free|swatch|donat|insurance|protection|tip\b|e-?gift/i.test(text);
}

/**
 * Pure: turns public store data into ranked findings. Each finding carries a
 * concrete `fact`, a one-line `tip`, a `score` for ranking and `evidence`
 * links the founder can open to double-check before sending anything.
 */
function analyzeStore({ origin, meta = {}, products = [], now = Date.now() }) {
  const currency = meta.currency || 'USD';
  const live = products.filter((p) => Array.isArray(p.variants) && p.variants.length > 0);
  const total = live.length;
  const findings = [];
  if (total === 0) return { findings, stats: { products: 0 } };

  const fullySoldOut = [];
  const gaps = [];
  const fewImages = [];
  const noImages = [];
  const thin = [];
  const zeroPriced = [];
  const onSale = [];
  const prices = [];
  let images = 0;
  let imagesNoAlt = 0;
  let newest = 0;

  for (const product of live) {
    const variants = product.variants;
    const available = variants.filter((v) => v.available === true);
    const unavailable = variants.filter((v) => v.available === false);
    if (available.length === 0) fullySoldOut.push(product);
    else if (unavailable.length > 0 && isRealVariantSet(product)) gaps.push({ product, unavailable, available });

    const imageList = Array.isArray(product.images) ? product.images : [];
    if (imageList.length === 0) noImages.push(product);
    else if (imageList.length === 1) fewImages.push(product);
    images += imageList.length;
    imagesNoAlt += imageList.filter((img) => !String(img.alt || '').trim()).length;

    if (plainWords(product.body_html).length < 20) thin.push(product);

    if (available.length && !looksIntentionallyFree(product)
      && available.some((v) => Number(v.price) === 0)) zeroPriced.push(product);

    const cheapest = Math.min(...available.map((v) => Number(v.price)).filter(Number.isFinite));
    if (Number.isFinite(cheapest) && cheapest > 0) prices.push(cheapest);
    if (available.some((v) => Number(v.compare_at_price) > Number(v.price))) onSale.push(product);

    const published = Date.parse(product.published_at || product.created_at || '');
    if (Number.isFinite(published) && published > newest) newest = published;
  }

  const ev = (list) => list.slice(0, 5).map((p) => ({ title: shortTitle(p.title, 80), url: productUrl(origin, p) }));

  // F. Something is buyable for nothing. Highest priority if not intentional.
  if (zeroPriced.length) {
    const first = zeroPriced[0];
    findings.push({
      id: 'zero_price',
      score: 95,
      fact: `${q(first.title)} is showing a price of ${formatMoney(0, currency)} and can be added to cart${zeroPriced.length > 1 ? ` (${plural(zeroPriced.length - 1, 'other product does', 'other products do')} too)` : ''}`,
      tip: 'if that is not on purpose, anyone can check it out for free.',
      evidence: ev(zeroPriced),
    });
  }

  // A. Some options sold out while the rest still sell (size and colour gaps).
  if (gaps.length) {
    gaps.sort((a, b) => b.unavailable.length - a.unavailable.length);
    const { product, unavailable } = gaps[0];
    const names = unavailable.map((v) => clean(v.title)).filter(Boolean);
    const shown = names.slice(0, 3);
    const more = names.length - shown.length;
    const share = pct(gaps.length, total);
    findings.push({
      id: 'variant_gaps',
      score: 70 + Math.min(20, share),
      fact: `${q(product.title)} is sold out in ${listJoin(shown)}${more > 0 ? ` and ${more} more` : ''} while other options are still in stock${gaps.length > 1 ? `, and ${plural(gaps.length - 1, 'other product has', 'other products have')} the same kind of gap` : ''}`,
      tip: 'shoppers who wanted those usually leave without a word. A "notify me when it\'s back" button on just those options would catch them.',
      evidence: ev(gaps.map((g) => g.product)),
    });
  }

  // B. Fully sold-out products still live in the catalogue.
  const soldOutShare = pct(fullySoldOut.length, total);
  if (fullySoldOut.length >= 3 || (fullySoldOut.length >= 1 && soldOutShare >= 5)) {
    findings.push({
      id: 'sold_out_products',
      score: 55 + Math.min(35, soldOutShare),
      examples: fullySoldOut,
      make: (p) => `${fullySoldOut.length} of your ${total} products (${soldOutShare}%) are completely sold out but still live, like ${q(p.title)}`,
      tip: 'if they still show in collections, visitors click into a dead end. Moving them to the bottom or adding a back-in-stock signup fixes that.',
      evidence: ev(fullySoldOut),
    });
  }

  // C. Products with one photo or none.
  const imageShare = pct(fewImages.length + noImages.length, total);
  if (noImages.length) {
    findings.push({
      id: 'no_images',
      score: 70,
      examples: noImages,
      make: (p) => `${plural(noImages.length, 'product has', 'products have')} no photo at all, for example ${q(p.title)}`,
      tip: 'very few people buy something they cannot see, so these pages are likely getting visits that cannot convert.',
      evidence: ev(noImages),
    });
  } else if (fewImages.length >= 2 && imageShare >= 15) {
    findings.push({
      id: 'single_image',
      score: 40 + Math.round(imageShare * 0.4),
      examples: fewImages,
      make: (p) => `${fewImages.length} of your ${total} products have only one photo, for example ${q(p.title)}`,
      tip: 'one shot leaves shoppers guessing about detail and fit, a common point where browsers drop off.',
      evidence: ev(fewImages),
    });
  }

  // D. Thin product descriptions.
  const thinShare = pct(thin.length, total);
  if (thin.length >= 2 && thinShare >= 15) {
    findings.push({
      id: 'thin_descriptions',
      score: 35 + Math.round(thinShare * 0.4),
      examples: thin,
      make: (p) => `${thin.length} of your ${total} products have a description under 20 words, such as ${q(p.title)}`,
      tip: 'shoppers who cannot find sizing or materials tend to leave rather than ask. A few lines on fit, feel and care usually answers it.',
      evidence: ev(thin),
    });
  }

  // H. Shop Pay Installments off on a higher-ticket US/CA catalogue.
  const typicalPrice = median(prices);
  if (meta.offers_shop_pay_installments === false && INSTALLMENT_COUNTRIES.has(String(meta.country || '').toUpperCase())
    && ['USD', 'CAD'].includes(currency) && typicalPrice >= 50) {
    findings.push({
      id: 'installments_off',
      score: 45,
      fact: `Shop Pay Installments does not appear to be switched on, and your typical product is around ${formatMoney(typicalPrice, currency)}`,
      tip: 'letting people split that into 4 payments is a setting in Shopify Payments and often helps hesitant shoppers on higher-priced items.',
      evidence: [],
    });
  }

  // G. Nothing new for a while.
  const daysSinceNew = newest ? Math.floor((now - newest) / DAY_MS) : null;
  if (total >= 5 && daysSinceNew !== null && daysSinceNew >= 90) {
    findings.push({
      id: 'stale_catalogue',
      score: 30,
      fact: `your newest product went live about ${daysSinceNew} days ago`,
      tip: 'returning visitors who see the same catalogue tend to stop checking back. Even one new colour, bundle or drop a month gives them a reason to.',
      evidence: [],
    });
  }

  // E. Product photos without alt text.
  const altShare = pct(imagesNoAlt, images);
  if (images >= 5 && altShare >= 50) {
    findings.push({
      id: 'missing_alt_text',
      score: 25 + Math.round(altShare * 0.2),
      fact: `${altShare}% of your product photos have no alt text`,
      tip: 'that is the text Google Images and screen readers rely on, so those photos are invisible to image search. It is a quick fix per product.',
      evidence: [],
    });
  }

  // I. Almost everything permanently marked down.
  const saleShare = pct(onSale.length, total);
  if (total >= 10 && saleShare >= 60) {
    findings.push({
      id: 'heavy_discounting',
      score: 25,
      fact: `${saleShare}% of your products are marked down right now`,
      tip: 'when nearly everything is always on sale, shoppers learn to wait for the next deal and full-price sales get harder.',
      evidence: ev(onSale),
    });
  }

  findings.sort((a, b) => b.score - a.score);

  // Use a different product as the example in each finding where possible,
  // so a message never leans on the same item twice.
  const used = new Set(findings.filter((f) => f.id === 'variant_gaps' || f.id === 'zero_price')
    .map((f) => f.evidence[0] && f.evidence[0].url));
  for (const finding of findings) {
    if (!finding.make) continue;
    const pick = finding.examples.find((p) => !used.has(productUrl(origin, p))) || finding.examples[0];
    used.add(productUrl(origin, pick));
    finding.fact = finding.make(pick);
    finding.evidence = ev([pick, ...finding.examples.filter((p) => p !== pick)]);
    delete finding.make;
    delete finding.examples;
  }

  return {
    findings,
    stats: {
      products: total,
      sold_out_products: fullySoldOut.length,
      products_with_variant_gaps: gaps.length,
      products_with_one_or_no_photo: fewImages.length + noImages.length,
      thin_descriptions: thin.length,
      on_sale: onSale.length,
      typical_price: typicalPrice === null ? null : formatMoney(typicalPrice, currency),
      days_since_newest_product: daysSinceNew,
      images_missing_alt_pct: images ? altShare : null,
    },
  };
}

// ── Messages ─────────────────────────────────────────────────────────────

function capitalize(text) {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

function findingLine(finding) {
  return `${capitalize(finding.fact)}. ${capitalize(finding.tip)}`;
}

/**
 * Drafts the outreach copy. The first touch gives value and asks nothing but
 * permission; the link only appears in the follow-up, after they reply.
 */
function composeMessages({ storeName, findings, senderName = 'Splendor', waitlistUrl = 'https://getrevluma.com/waitlist', recipientName = '' }) {
  const picked = findings.slice(0, 3);
  if (picked.length === 0) return null;
  const name = clean(storeName) || 'your store';
  const hi = recipientName ? `Hi ${clean(recipientName)},` : 'Hi,';
  const sender = clean(senderName) || 'Splendor';
  const lines = picked.map((f, i) => `${i + 1}. ${findingLine(f)}`).join('\n\n');
  const lead = picked.length === 1
    ? `I was looking around ${name} and noticed something that might be quietly costing you sales:`
    : `I was looking around ${name} and noticed ${picked.length} things that might be quietly costing you sales:`;

  const dm = [
    hi,
    '',
    lead,
    '',
    lines,
    '',
    'Happy to point out a couple more if that is useful. No catch, I just like this stuff.',
    '',
    sender,
  ].join('\n');

  const email = {
    subject: picked.length === 1 ? `Something I noticed on ${name}` : `${picked.length} quick things I noticed on ${name}`,
    body: [
      hi,
      '',
      `I spend a lot of time looking at Shopify stores, and while browsing ${name} ${picked.length === 1 ? 'one thing stood out' : `${picked.length} things stood out`} that might be costing you sales:`,
      '',
      lines,
      '',
      'Most of these are quick fixes. If it would help, I am happy to take a closer look and send you a few more. Just reply to this email.',
      '',
      'Best,',
      sender,
    ].join('\n'),
  };

  const top = picked[0];
  const short = `${hi} I had a look around ${name} and spotted something: ${top.fact}. ${capitalize(top.tip)} Happy to share a couple more if useful.`;

  const followUp = [
    'Glad it helped!',
    '',
    'Since you asked what I do: I am building Revluma, which watches a Shopify store for exactly this kind of thing and tells you in plain English where shoppers drop off and what to fix first.',
    '',
    'We are taking a small group of Founding Merchants right now. You would get early access, a direct line to me and the team, and a real say in what we build next. Want me to send the link? It is a short application, about 3 minutes.',
  ].join('\n');

  const followUpWithLink = [
    `Here it is: ${waitlistUrl}`,
    '',
    'If anything in the form is unclear, just reply here and I will help.',
  ].join('\n');

  return { dm, short, email, follow_up: followUp, follow_up_with_link: followUpWithLink };
}

// ── Contacts (where to send it) ──────────────────────────────────────────

const SOCIAL_PATTERNS = [
  ['instagram', /instagram\.com\/([A-Za-z0-9_.]{2,30})/g, /^(p|reel|reels|explore|stories|accounts|tv|share)$/i],
  ['tiktok', /tiktok\.com\/@([A-Za-z0-9_.]{2,30})/g, null],
  ['x', /(?:twitter|x)\.com\/([A-Za-z0-9_]{2,15})(?![A-Za-z0-9_])/g, /^(share|intent|home|search|hashtag|i)$/i],
  ['facebook', /facebook\.com\/([A-Za-z0-9.]{3,50})/g, /^(sharer|share|dialog|tr|plugins|groups|events|watch)(\.php)?$/i],
];

function extractContacts(html) {
  const text = String(html || '');
  const contacts = {};
  for (const [network, pattern, ignore] of SOCIAL_PATTERNS) {
    const seen = new Set();
    for (const match of text.matchAll(pattern)) {
      const handle = match[1].replace(/\.$/, '');
      if ((ignore && ignore.test(handle)) || /shopify/i.test(handle)) continue;
      seen.add(handle);
    }
    if (seen.size) contacts[network] = [...seen].slice(0, 2);
  }
  const emails = new Set();
  for (const match of text.matchAll(/mailto:([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g)) {
    emails.add(match[1].toLowerCase());
  }
  if (emails.size) contacts.email = [...emails].slice(0, 3);
  return contacts;
}

// ── Fetching ─────────────────────────────────────────────────────────────

function lookupError(code, statusCode = 422) {
  return Object.assign(new Error(code), { code, statusCode });
}

function parseJson(response) {
  if (response.status === 429) throw lookupError('store_rate_limited_try_again_in_a_minute', 429);
  if (response.status < 200 || response.status >= 300) return null;
  try { return JSON.parse(response.body); } catch { return null; }
}

async function fetchCatalog(origin, get) {
  const products = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const response = await get(`${origin}/products.json?limit=${PAGE_SIZE}&page=${page}`, { accept: 'application/json' });
    if (/\/password(\b|$)/.test(new URL(response.url).pathname)) throw lookupError('store_is_password_protected');
    const data = parseJson(response);
    if (!data || !Array.isArray(data.products)) {
      if (page === 1) throw lookupError('not_a_shopify_store_or_catalogue_is_hidden');
      break;
    }
    products.push(...data.products);
    if (data.products.length < PAGE_SIZE) break;
  }
  return { products, truncated: products.length >= PAGE_SIZE * MAX_PAGES };
}

/**
 * Full check for one store. `get` is injectable for tests and defaults to the
 * private-network-safe public fetcher.
 */
async function runStoreLeakCheck(input, { get = publicGet, senderName, waitlistUrl, recipientName, now = Date.now() } = {}) {
  const started = Date.now();
  const { origin: requested } = normalizeStoreInput(input);

  // The homepage tells us the real storefront origin (after redirects) and
  // where the merchant can be reached. A failure here is not fatal.
  let origin = requested;
  let contacts = {};
  try {
    const home = await get(`${requested}/`, { accept: 'text/html', maxBytes: 3 * 1024 * 1024 });
    origin = new URL(home.url).origin;
    if (home.status >= 200 && home.status < 300) contacts = extractContacts(home.body);
  } catch (error) {
    if (error?.code === 'BLOCKED_URL' || error?.code === 'BLOCKED_ADDRESS') throw lookupError('store_url_not_allowed', 400);
    if (error?.code === 'ENOTFOUND') throw lookupError('store_domain_not_found', 404);
  }

  let meta = {};
  try {
    meta = parseJson(await get(`${origin}/meta.json`, { accept: 'application/json', maxBytes: 512 * 1024 })) || {};
  } catch (error) {
    if (error?.statusCode === 429) throw error;
  }

  const { products, truncated } = await fetchCatalog(origin, get);
  const { findings, stats } = analyzeStore({ origin, meta, products, now });
  const storeName = clean(meta.name) || new URL(origin).hostname.replace(/^www\./, '');
  const messages = composeMessages({ storeName, findings, senderName, waitlistUrl, recipientName });

  return {
    store: {
      name: storeName,
      url: origin,
      myshopify_domain: meta.myshopify_domain || null,
      country: meta.country || null,
      city: clean(meta.city) || null,
      currency: meta.currency || null,
      description: clean(meta.description).slice(0, 300) || null,
      published_products_count: meta.published_products_count ?? null,
      catalogue_truncated: truncated,
    },
    contacts,
    stats,
    findings: findings.slice(0, 6),
    messages,
    verdict: findings.length >= 2 ? 'good_prospect' : findings.length === 1 ? 'thin' : 'looks_healthy',
    took_ms: Date.now() - started,
  };
}

module.exports = {
  normalizeStoreInput,
  analyzeStore,
  composeMessages,
  extractContacts,
  runStoreLeakCheck,
  clean,
};
