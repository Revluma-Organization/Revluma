import test from 'node:test';
import assert from 'node:assert/strict';
import { toCollectEvent, createBatcher, eventData, MAX_BATCH } from '../src/collector.js';

const base = { id: 'evt-123456', timestamp: '2026-11-18T10:00:00.000Z', clientId: 'client-abc',
  context: { document: { location: { href: 'https://shop.example-demo.com/products/x?utm=1' }, referrer: 'https://google.com/' }, navigator: { userAgent: 'iPhone Mobile' } } };

test('checkout events carry amounts and token, never contact details', () => {
  const out = toCollectEvent({ ...base, name: 'checkout_shipping_info_submitted', data: { checkout: {
    token: 'tok123', subtotalPrice: { amount: 40, currencyCode: 'EUR' }, shippingLine: { price: { amount: 12.5, currencyCode: 'EUR' } },
    totalPrice: { amount: 52.5, currencyCode: 'EUR' }, currencyCode: 'EUR', lineItems: [{}, {}], discountApplications: [],
    shippingAddress: { countryCode: 'SE', address1: 'Secret street 1', firstName: 'Ann' }, email: 'a@b.se', phone: '+46',
  } } }, { sessionId: 'sess-123456', consent: { analytics: true } });
  assert.equal(out.name, 'checkout_shipping_info_submitted');
  assert.deepEqual(out.data.checkout, { token: 'tok123', subtotal: 40, shipping: 12.5, total: 52.5, currency: 'EUR', lineCount: 2, discountCount: 0, country: 'SE', orderId: null });
  const json = JSON.stringify(out);
  for (const secret of ['Secret street', 'Ann', 'a@b.se', '+46']) assert.ok(!json.includes(secret), secret);
});

test('cart, product and search data', () => {
  assert.deepEqual(eventData('search_submitted', { searchResult: { query: 'Red Shoes', productVariants: [] } }), { query: 'Red Shoes', resultCount: 0 });
  const add = eventData('product_added_to_cart', { cartLine: { quantity: 2, cost: { totalAmount: { amount: 30 } },
    merchandise: { id: 'gid://shopify/ProductVariant/9', price: { amount: 15, currencyCode: 'USD' }, product: { id: 'gid://shopify/Product/4', title: 'Mug' } } } });
  assert.equal(add.variantId, 'gid://shopify/ProductVariant/9');
  assert.equal(add.quantity, 2);
  assert.equal(add.value, 30);
  assert.equal(toCollectEvent({ ...base, name: 'unknown_event' }, { sessionId: 's' }), null);
});

test('batcher flushes on size, on urgent events and swallows send errors', () => {
  const sent = [];
  let scheduled = 0;
  const batcher = createBatcher({ endpoint: 'https://api', trackingKey: 'k', send: (url, body) => { sent.push(JSON.parse(body)); return Promise.reject(new Error('offline')); },
    schedule: () => { scheduled += 1; return 1; }, cancel: () => {} });
  batcher.push({ name: 'page_viewed' });
  assert.equal(sent.length, 0);
  assert.equal(scheduled, 1);
  batcher.push({ name: 'checkout_completed' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].events.length, 2);
  assert.equal(sent[0].k, 'k');
  for (let i = 0; i < MAX_BATCH; i += 1) batcher.push({ name: 'page_viewed' });
  assert.equal(sent.length, 2);
  assert.equal(batcher.size(), 0);
});
