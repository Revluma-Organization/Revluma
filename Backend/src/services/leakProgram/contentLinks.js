'use strict';

// Product and collection links inside store content (revenue-leak program,
// Phase 1: content bodies).
//
// Blog articles are stored as 4 KiB excerpts (authorizedResourceCatalog), so a
// link further down an article would be lost. Links are therefore extracted
// from the full body at sync time and stored next to the excerpt as
// productLinks / collectionLinks. Pages are stored whole and get the same
// fields. Later detectors (content that sends traffic to a dead or out-of-stock
// product, blog traffic that never reaches a product) read these fields and
// resolve the handles against the synced catalog with resolveProductLinks.
//
// Pure. Only handles are kept - never query strings, fragments or link text.

const MAX_LINKS = 50;
// href="..." or href='...' (Shopify rich text is HTML).
const HREF = /href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
// Optional scheme+host, optional locale prefix (/fr/, /en-ca/), optional
// /collections/<handle>/ before /products/<handle>.
const PRODUCT_PATH = /^(?:https?:\/\/([^/?#\s]+))?(?:\/[a-z]{2}(?:-[a-z]{2,4})?)?(?:\/collections\/[^/?#\s]+)?\/products\/([^/?#\s]+)/i;
const COLLECTION_PATH = /^(?:https?:\/\/([^/?#\s]+))?(?:\/[a-z]{2}(?:-[a-z]{2,4})?)?\/collections\/([^/?#\s]+)\/?(?:[?#]|$)/i;
const HANDLE = /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,254}$/u;

function decodeHandle(raw) {
  let text = String(raw || '');
  try { text = decodeURIComponent(text); } catch { /* keep as is */ }
  text = text.replace(/&amp;/g, '&').trim().toLowerCase();
  return HANDLE.test(text) ? text : null;
}

function hostOf(raw) {
  return raw ? String(raw).toLowerCase().replace(/^www\./, '').replace(/:\d+$/, '') : null;
}

/**
 * Extract product and collection handles from an HTML body.
 * @returns {{ productLinks: Array<{handle, host}>, collectionLinks: Array<{handle, host}> }}
 *   host is null for relative links (always the store itself).
 */
function extractContentLinks(html) {
  const productLinks = [];
  const collectionLinks = [];
  const seen = new Set();
  if (typeof html !== 'string' || !html) return { productLinks, collectionLinks };
  HREF.lastIndex = 0;
  let match;
  while ((match = HREF.exec(html)) !== null) {
    const href = (match[1] ?? match[2] ?? '').trim();
    const product = PRODUCT_PATH.exec(href);
    if (product) {
      const handle = decodeHandle(product[2]);
      const host = hostOf(product[1]);
      const key = `p|${host || ''}|${handle}`;
      if (handle && !seen.has(key) && productLinks.length < MAX_LINKS) { seen.add(key); productLinks.push({ handle, host }); }
      continue;
    }
    const collection = COLLECTION_PATH.exec(href);
    if (collection) {
      const handle = decodeHandle(collection[2]);
      const host = hostOf(collection[1]);
      const key = `c|${host || ''}|${handle}`;
      if (handle && handle !== 'all' && !seen.has(key) && collectionLinks.length < MAX_LINKS) { seen.add(key); collectionLinks.push({ handle, host }); }
    }
  }
  return { productLinks, collectionLinks };
}

/** Article: links from the full body, then the caller bounds the body. */
function withArticleLinks(article) {
  if (!article || typeof article.body !== 'string') return article;
  return { ...article, ...extractContentLinks(article.body) };
}

/** Page record (stored whole): add the same link fields. */
function withPageLinks(page) {
  if (!page || typeof page.body !== 'string') return page;
  return { ...page, ...extractContentLinks(page.body) };
}

/**
 * Resolve links against the store's catalog.
 * @param {Array<{handle, host}>} links
 * @param {{ storeHosts: string[], products: Array<{ handle, status, external_id? }> }} catalog
 * @returns {Array<{ handle, host, internal, status: 'active'|'draft'|'archived'|'missing'|'external', productId? }>}
 */
function resolveProductLinks(links, { storeHosts = [], products = [] } = {}) {
  const hosts = new Set(storeHosts.map(hostOf).filter(Boolean));
  const byHandle = new Map(products.filter((product) => product?.handle).map((product) => [String(product.handle).toLowerCase(), product]));
  return (links || []).map(({ handle, host }) => {
    const internal = !host || hosts.has(hostOf(host));
    if (!internal) return { handle, host, internal: false, status: 'external' };
    const product = byHandle.get(handle);
    if (!product) return { handle, host, internal: true, status: 'missing' };
    return { handle, host, internal: true, status: String(product.status || 'unknown').toLowerCase(), productId: product.external_id || product.id || null };
  });
}

module.exports = { MAX_LINKS, extractContentLinks, withArticleLinks, withPageLinks, resolveProductLinks };
