import test from 'node:test';
import assert from 'node:assert/strict';
import { toCollectEvent, createBatcher, eventData, redactAlertText, checkoutTokenOf, MAX_BATCH } from '../src/collector.js';

const base = { id: 'evt-123456', timestamp: '2026-11-18T10:00:00.000Z', clientId: 'client-abc',
  context: { document: { location: { href: 'https://shop.example-demo.com/products/x?utm=1' }, referrer: 'https://google.com/' }, navigator: { userAgent: 'iPhone Mobile' } } };

test('checkout events carry amounts and token, never contact details', () => {
  const out = toCollectEvent({ ...base, name: 'checkout_shipping_info_submitted', data: { checkout: {
    token: 'tok123', subtotalPrice: { amount: 40, currencyCode: 'EUR' }, shippingLine: { price: { amount: 12.5, currencyCode: 'EUR' } },
    totalPrice: { amount: 52.5, currencyCode: 'EUR' }, currencyCode: 'EUR', lineItems: [{}, {}], discountApplications: [],
    shippingAddress: { countryCode: 'SE', address1: 'Secret street 1', firstName: 'Ann' }, email: 'a@b.se', phone: '+46',
  } } }, { sessionId: 'sess-123456', consent: { analytics: true } });
  assert.equal(out.name, 'checkout_shipping_info_submitted');
  assert.deepEqual(out.data.checkout, { token: 'tok123', subtotal: 40, shipping: 12.5, total: 52.5, currency: 'EUR', lineCount: 2, discountCount: 0, country: 'SE', orderId: null, payments: null });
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

test('alerts send the shown message, never the typed value, except a discount code', () => {
  const contact = eventData('alert_displayed', { alert: { type: 'CONTACT_ERROR', target: 'buyerIdentity.email', message: 'Enter a valid email', value: 'ann@example.se' } });
  assert.equal(contact.message, 'Enter a valid email');
  assert.equal(contact.code, null);
  assert.ok(!JSON.stringify(contact).includes('ann@example.se'));
  const discount = eventData('alert_displayed', { alert: { type: 'DISCOUNT_ERROR', target: 'cart.discountCodes', message: 'Enter a valid discount code', value: 'SUMMER10' } });
  assert.equal(discount.code, 'SUMMER10');
  assert.equal(discount.type, 'DISCOUNT_ERROR');
  // Shopify text that quotes the shopper is redacted before it is sent.
  assert.equal(redactAlertText('ann@example.se is not valid'), '[email] is not valid');
  assert.equal(redactAlertText('Card 4242 4242 4242 4242 was declined'), 'Card [number] was declined');
  assert.equal(redactAlertText('Call +46 70 123 45 67'), 'Call [number]');
  assert.equal(redactAlertText('Only 2 left in stock'), 'Only 2 left in stock');
});

test('completed checkouts carry the payment provider and method type only', () => {
  const out = eventData('checkout_completed', { checkout: { token: 't', order: { id: 'gid://shopify/Order/5' },
    transactions: [{ gateway: 'shopify_payments', amount: { amount: 10 }, paymentMethod: { type: 'wallet', name: 'Apple Pay' } }],
    billingAddress: { address1: 'Hidden 2' } } });
  assert.deepEqual(out.checkout.payments, [{ gateway: 'shopify_payments', methodType: 'wallet', methodName: 'Apple Pay' }]);
  assert.ok(!JSON.stringify(out).includes('Hidden 2'));
});

test('alerts and extension errors carry the checkout token remembered from this page', () => {
  const started = { name: 'checkout_started', id: 'evt-1', data: { checkout: { token: 'tok-123' } } };
  assert.equal(checkoutTokenOf(started), 'tok-123');
  assert.equal(checkoutTokenOf({ name: 'alert_displayed', data: { alert: {} } }), null);
  const alert = toCollectEvent({ name: 'alert_displayed', id: 'evt-2', data: { alert: { type: 'DELIVERY_ERROR', message: 'No rates' } } },
    { sessionId: 'sess-1', checkoutToken: 'tok-123' });
  assert.equal(alert.data.checkout.token, 'tok-123');
  const errored = toCollectEvent({ name: 'ui_extension_errored', id: 'evt-3', data: { error: { appName: 'Upsell', message: 'Failed for ann@example.se' } } },
    { sessionId: 'sess-1', checkoutToken: 'tok-123' });
  assert.equal(errored.data.checkout.token, 'tok-123');
  assert.equal(errored.data.message, 'Failed for [email]');
  // Other events never borrow a token.
  const view = toCollectEvent({ name: 'page_viewed', id: 'evt-4', data: {} }, { sessionId: 'sess-1', checkoutToken: 'tok-123' });
  assert.equal(view.data.checkout, undefined);
});
