'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeStoreInput, analyzeStore, composeMessages, extractContacts, runStoreLeakCheck,
} = require('../storeLeakCheck');
const { isBlockedAddress, assertPublicUrl, publicGet } = require('../../utils/publicHttpGet');

const NOW = Date.parse('2026-11-30T12:00:00Z');
const LONG = '<p>' + 'Soft cotton tee with a relaxed fit, ribbed collar and dropped shoulders. '.repeat(3) + '</p>';

function product(overrides = {}) {
  return {
    title: 'Plain Tee',
    handle: 'plain-tee',
    body_html: LONG,
    product_type: 'Shirts',
    tags: [],
    published_at: '2026-11-01T00:00:00Z',
    images: [{ alt: 'front' }, { alt: 'back' }, { alt: 'detail' }],
    variants: [
      { title: 'S', available: true, price: '30.00', compare_at_price: null },
      { title: 'M', available: true, price: '30.00', compare_at_price: null },
    ],
    ...overrides,
  };
}

function catalogue(count, overrides = () => ({})) {
  return Array.from({ length: count }, (_, i) => product({ title: `Item ${i}`, handle: `item-${i}`, ...overrides(i) }));
}

const DASHES = /[\u2013\u2014]/;

test('normalizeStoreInput accepts bare domains, product links and myshopify domains', () => {
  assert.equal(normalizeStoreInput('Kith.com').origin, 'https://kith.com');
  assert.equal(normalizeStoreInput('https://shop.example.co.uk/products/x?y=1').origin, 'https://shop.example.co.uk');
  assert.equal(normalizeStoreInput('http://brand.myshopify.com').origin, 'https://brand.myshopify.com');
  for (const bad of ['', 'localhost', '127.0.0.1', 'not a url', 'https://10.0.0.1/x', 'a'.repeat(400)]) {
    assert.throws(() => normalizeStoreInput(bad), (e) => e.statusCode === 400, bad);
  }
});

test('a healthy catalogue produces no findings and no message', () => {
  const { findings, stats } = analyzeStore({ origin: 'https://s.com', products: catalogue(12), now: NOW });
  assert.deepEqual(findings, []);
  assert.equal(stats.products, 12);
  assert.equal(composeMessages({ storeName: 'S', findings }), null);
});

test('size gaps name the product and the missing options', () => {
  const products = catalogue(10);
  products[3] = product({
    title: 'Linen Shirt', handle: 'linen-shirt',
    variants: ['S', 'M', 'L', 'XL'].map((t) => ({ title: t, available: !['M', 'L'].includes(t), price: '60.00' })),
  });
  const { findings } = analyzeStore({ origin: 'https://s.com', products, now: NOW });
  const gap = findings.find((f) => f.id === 'variant_gaps');
  assert.ok(gap);
  assert.match(gap.fact, /^"Linen Shirt" is sold out in M and L while other options are still in stock$/);
  assert.equal(gap.evidence[0].url, 'https://s.com/products/linen-shirt');
});

test('fully sold-out share, single photos, thin copy and missing alt are counted', () => {
  const products = catalogue(20, (i) => ({
    variants: [{ title: 'Default Title', available: i >= 4, price: '25.00' }],
    images: i % 2 ? [{ alt: null }] : [{ alt: '' }, { alt: null }],
    body_html: i < 10 ? '<p>Nice.</p>' : LONG,
  }));
  const { findings, stats } = analyzeStore({ origin: 'https://s.com', products, now: NOW });
  const ids = findings.map((f) => f.id);
  assert.ok(ids.includes('sold_out_products'));
  assert.ok(ids.includes('single_image'));
  assert.ok(ids.includes('thin_descriptions'));
  assert.ok(ids.includes('missing_alt_text'));
  assert.ok(!ids.includes('variant_gaps'), 'single-variant products have no option gaps');
  assert.equal(stats.sold_out_products, 4);
  assert.match(findings.find((f) => f.id === 'sold_out_products').fact, /^4 of your 20 products \(20%\) are completely sold out/);
  // ranked by score, highest first
  for (let i = 1; i < findings.length; i += 1) assert.ok(findings[i - 1].score >= findings[i].score);
});

test('a zero price is flagged unless the product is plainly meant to be free', () => {
  const products = catalogue(6);
  products[0] = product({ title: 'Silk Scarf', variants: [{ title: 'Default Title', available: true, price: '0.00' }] });
  products[1] = product({ title: 'Free Sample Pack', variants: [{ title: 'Default Title', available: true, price: '0.00' }] });
  const { findings } = analyzeStore({ origin: 'https://s.com', meta: { currency: 'GBP' }, products, now: NOW });
  assert.equal(findings[0].id, 'zero_price');
  assert.match(findings[0].fact, /^"Silk Scarf" is showing a price of £0 and can be added to cart$/);
});

test('Shop Pay Installments only flagged for eligible high-ticket stores', () => {
  const products = catalogue(6, () => ({ variants: [{ title: 'Default Title', available: true, price: '120.00' }] }));
  const us = analyzeStore({ origin: 'https://s.com', meta: { country: 'US', currency: 'USD', offers_shop_pay_installments: false }, products, now: NOW });
  assert.ok(us.findings.some((f) => f.id === 'installments_off'));
  const ng = analyzeStore({ origin: 'https://s.com', meta: { country: 'NG', currency: 'NGN', offers_shop_pay_installments: false }, products, now: NOW });
  assert.ok(!ng.findings.some((f) => f.id === 'installments_off'));
});

test('a stale catalogue reports days since the newest product', () => {
  const products = catalogue(6, () => ({ published_at: '2026-06-01T00:00:00Z' }));
  const { findings } = analyzeStore({ origin: 'https://s.com', products, now: NOW });
  assert.match(findings.find((f) => f.id === 'stale_catalogue').fact, /about 182 days ago/);
});

test('messages lead with value, keep the link for the follow-up and never use dashes', () => {
  const products = catalogue(20, (i) => ({
    title: i === 0 ? 'Café — Linen &amp; Wool Throw' : `Item ${i}`,
    variants: i === 0
      ? [{ title: 'Small', available: false, price: '80' }, { title: 'Large', available: true, price: '90' }]
      : [{ title: 'Default Title', available: i >= 4, price: '25.00' }],
    images: [{ alt: null }],
  }));
  const { findings } = analyzeStore({ origin: 'https://s.com', products, now: NOW });
  const messages = composeMessages({ storeName: 'Nest &amp; Co', findings, senderName: 'Splendor', recipientName: 'Ada' });
  const all = [messages.dm, messages.short, messages.email.subject, messages.email.body, messages.follow_up, messages.follow_up_with_link].join('\n');
  assert.doesNotMatch(all, DASHES);
  assert.match(messages.dm, /^Hi Ada,\n\nI was looking around Nest & Co and noticed 3 things/);
  assert.match(messages.dm, /"Café - Linen & Wool Throw" is sold out in Small/);
  assert.match(messages.dm, /\n1\. .+\n\n2\. .+\n\n3\. /);
  assert.doesNotMatch(messages.dm, /https?:\/\/|Revluma|waitlist/i, 'first touch carries no pitch or link');
  assert.doesNotMatch(messages.email.body, /https?:\/\/|Revluma/i);
  assert.doesNotMatch(messages.follow_up, /https?:\/\//, 'follow-up asks permission before linking');
  assert.match(messages.follow_up, /Founding Merchants/);
  assert.doesNotMatch(messages.follow_up, /free|discount|lifetime|months? off/i, 'only the real founding offer');
  assert.match(messages.follow_up_with_link, /https:\/\/getrevluma\.com\/waitlist/);
  assert.ok(messages.dm.length < 1000, `DM should stay short (${messages.dm.length})`);
  const quoted = messages.dm.match(/"[^"]+"/g).filter((t) => !/notify me/.test(t));
  assert.equal(new Set(quoted).size, quoted.length, `each finding uses a different example product: ${quoted}`);
  assert.doesNotMatch(messages.email.body, /need an app/, 'no claims we cannot back up');
});

test('extractContacts finds social handles and emails, skipping share links', () => {
  const html = `<a href="https://www.instagram.com/nestandco/">ig</a><a href="https://instagram.com/p/abc">post</a>
    <a href="https://www.tiktok.com/@nest.co">tt</a><a href="https://twitter.com/intent/tweet">share</a>
    <a href="https://x.com/nestco">x</a><a href="https://facebook.com/sharer.php">s</a>
    <a href="mailto:Hello@Nest.co?subject=hi">mail</a>`;
  assert.deepEqual(extractContacts(html), {
    instagram: ['nestandco'], tiktok: ['nest.co'], x: ['nestco'], email: ['hello@nest.co'],
  });
});

test('runStoreLeakCheck follows the storefront origin, paginates and reports contacts', async () => {
  const calls = [];
  const page1 = catalogue(250, (i) => ({ variants: [{ title: 'Default Title', available: i >= 40, price: '20' }] }));
  const page2 = catalogue(10);
  const get = async (url) => {
    calls.push(url);
    if (url === 'https://nest.co/') return { status: 200, url: 'https://www.nest.co/', body: '<a href="https://instagram.com/nestandco">ig</a>' };
    if (url.endsWith('/meta.json')) return { status: 200, url, body: JSON.stringify({ name: 'Nest &amp; Co', currency: 'USD', country: 'US' }) };
    if (url.includes('page=1')) return { status: 200, url, body: JSON.stringify({ products: page1 }) };
    if (url.includes('page=2')) return { status: 200, url, body: JSON.stringify({ products: page2 }) };
    throw new Error(`unexpected ${url}`);
  };
  const result = await runStoreLeakCheck('nest.co', { get, now: NOW });
  assert.deepEqual(calls, [
    'https://nest.co/',
    'https://www.nest.co/meta.json',
    'https://www.nest.co/products.json?limit=250&page=1',
    'https://www.nest.co/products.json?limit=250&page=2',
  ]);
  assert.equal(result.store.name, 'Nest & Co');
  assert.equal(result.stats.products, 260);
  assert.deepEqual(result.contacts, { instagram: ['nestandco'] });
  assert.ok(result.messages.dm.includes('40 of your 260 products'));
});

test('runStoreLeakCheck explains non-Shopify, password and rate-limited stores', async () => {
  const html = async (url) => ({ status: 200, url, body: '<html></html>' });
  await assert.rejects(runStoreLeakCheck('plain.com', { get: html }), { message: 'not_a_shopify_store_or_catalogue_is_hidden', statusCode: 422 });
  const locked = async (url) => (url.includes('products.json')
    ? { status: 200, url: 'https://locked.com/password', body: '<html>' } : { status: 200, url, body: '' });
  await assert.rejects(runStoreLeakCheck('locked.com', { get: locked }), { message: 'store_is_password_protected' });
  const limited = async (url) => (url.includes('products.json') ? { status: 429, url, body: '' } : { status: 200, url, body: '' });
  await assert.rejects(runStoreLeakCheck('busy.com', { get: limited }), { statusCode: 429 });
});

test('the public fetcher refuses private networks and non-https targets', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) {
    assert.equal(isBlockedAddress(ip), true, ip);
  }
  for (const ip of ['23.227.38.65', '8.8.8.8', '2606:4700::1111']) assert.equal(isBlockedAddress(ip), false, ip);
  for (const url of ['http://kith.com/', 'https://kith.com:8443/', 'https://169.254.169.254/', 'https://[::1]/', 'https://intranet/', 'https://db.internal/', 'https://u:p@kith.com/']) {
    assert.throws(() => assertPublicUrl(new URL(url)), { code: 'BLOCKED_URL' }, url);
  }
  await assert.rejects(publicGet('https://localhost.localhost/'), { code: 'BLOCKED_URL' });
});
