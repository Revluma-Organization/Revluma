'use strict';

// Revenue-leak program, Phase 1: product links inside content bodies.

const test = require('node:test');
const assert = require('node:assert/strict');
const { extractContentLinks, resolveProductLinks, MAX_LINKS, withArticleLinks } = require('../leakProgram/contentLinks');

test('product and collection handles from every Shopify link form', () => {
  const html = `
    <a href="/products/the-name-of-the-rose">Rose</a>
    <a href='https://www.Shop.example.com/collections/italian/products/Il-Gattopardo?variant=42#reviews'>G</a>
    <a href="/fr-ca/products/livre%C3%A9t%C3%A9">Livre</a>
    <a href="https://other-store.com/products/not-ours">Elsewhere</a>
    <a href="/collections/new-arrivals">New</a>
    <a href="/collections/all">All</a>
    <a href="/products/the-name-of-the-rose">Duplicate</a>
    <a href="/pages/about">About</a>
    <a href="mailto:hello@example.com">Mail</a>
    <img src="/products/not-a-link.jpg">`;
  const { productLinks, collectionLinks } = extractContentLinks(html);
  assert.deepEqual(productLinks, [
    { handle: 'the-name-of-the-rose', host: null },
    { handle: 'il-gattopardo', host: 'shop.example.com' },
    { handle: 'livreété', host: null },
    { handle: 'not-ours', host: 'other-store.com' },
  ]);
  assert.deepEqual(collectionLinks, [{ handle: 'new-arrivals', host: null }]);
});

test('bodies without links, or without a body, give empty lists', () => {
  assert.deepEqual(extractContentLinks('<p>No links here</p>'), { productLinks: [], collectionLinks: [] });
  assert.deepEqual(extractContentLinks(null), { productLinks: [], collectionLinks: [] });
  assert.deepEqual(withArticleLinks({ id: 'a' }), { id: 'a' });
});

test('link lists are bounded', () => {
  const html = Array.from({ length: MAX_LINKS + 20 }, (_, i) => `<a href="/products/book-${i}">b</a>`).join('');
  assert.equal(extractContentLinks(html).productLinks.length, MAX_LINKS);
});

test('links resolve against the catalog: active, draft, missing, external', () => {
  const links = [
    { handle: 'rose', host: null },
    { handle: 'gattopardo', host: 'shop.example.com' },
    { handle: 'retired', host: null },
    { handle: 'deleted', host: null },
    { handle: 'theirs', host: 'other-store.com' },
  ];
  const resolved = resolveProductLinks(links, {
    storeHosts: ['www.shop.example.com', 'casa.myshopify.com'],
    products: [
      { handle: 'rose', status: 'ACTIVE', external_id: '1' },
      { handle: 'gattopardo', status: 'active', external_id: '2' },
      { handle: 'retired', status: 'draft', external_id: '3' },
    ],
  });
  assert.deepEqual(resolved.map((link) => [link.handle, link.internal, link.status]), [
    ['rose', true, 'active'], ['gattopardo', true, 'active'], ['retired', true, 'draft'],
    ['deleted', true, 'missing'], ['theirs', false, 'external'],
  ]);
  assert.equal(resolved[0].productId, '1');
});
