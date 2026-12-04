// Pure, runtime-independent logic for the Revluma Web Pixel: turns Shopify
// standard events into the compact shape POST /api/v1/pixel/collect accepts,
// and batches them. No names, emails, phone numbers or addresses are read;
// only commerce amounts, ids, the country code and a coarse page context.
// The backend re-validates every field and hashes the checkout token.

export const SUBSCRIBED_EVENTS = Object.freeze([
  'page_viewed', 'product_viewed', 'collection_viewed', 'search_submitted',
  'product_added_to_cart', 'product_removed_from_cart', 'cart_viewed',
  'checkout_started', 'checkout_contact_info_submitted', 'checkout_address_info_submitted',
  'checkout_shipping_info_submitted', 'payment_info_submitted', 'checkout_completed',
  'alert_displayed', 'ui_extension_errored',
]);

export const MAX_BATCH = 10;
export const FLUSH_DELAY_MS = 2000;
const URGENT = new Set(['checkout_completed', 'payment_info_submitted', 'alert_displayed', 'ui_extension_errored']);

const num = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const amount = (money) => (money && typeof money === 'object' ? num(money.amount) : null);
const code = (money) => (money && typeof money === 'object' && typeof money.currencyCode === 'string' ? money.currencyCode : null);
const str = (value, max) => (value === null || value === undefined ? null : String(value).slice(0, max));

function variantFields(variant) {
  if (!variant || typeof variant !== 'object') return {};
  return {
    variantId: str(variant.id, 80),
    productId: str(variant.product && variant.product.id, 80),
    productTitle: str(variant.product && variant.product.title, 160),
    price: amount(variant.price),
    currency: code(variant.price),
  };
}

function checkoutFields(checkout) {
  if (!checkout || typeof checkout !== 'object') return null;
  const shippingPrice = checkout.shippingLine && checkout.shippingLine.price;
  return {
    token: str(checkout.token, 200),
    subtotal: amount(checkout.subtotalPrice),
    shipping: amount(shippingPrice),
    total: amount(checkout.totalPrice),
    currency: str(checkout.currencyCode, 3) || code(checkout.totalPrice),
    lineCount: Array.isArray(checkout.lineItems) ? checkout.lineItems.length : null,
    discountCount: Array.isArray(checkout.discountApplications) ? checkout.discountApplications.length : null,
    country: str(checkout.shippingAddress && checkout.shippingAddress.countryCode, 2),
    orderId: str(checkout.order && checkout.order.id, 80),
  };
}

/** Event-specific data, reduced to what the funnel detectors use. */
export function eventData(name, data) {
  const d = data && typeof data === 'object' ? data : {};
  switch (name) {
    case 'product_viewed':
      return variantFields(d.productVariant);
    case 'product_added_to_cart':
    case 'product_removed_from_cart': {
      const line = d.cartLine || {};
      return { ...variantFields(line.merchandise), quantity: num(line.quantity), value: amount(line.cost && line.cost.totalAmount) };
    }
    case 'collection_viewed':
      return { collectionId: str(d.collection && d.collection.id, 80), collectionTitle: str(d.collection && d.collection.title, 160) };
    case 'search_submitted': {
      const result = d.searchResult || {};
      return { query: str(result.query, 100), resultCount: Array.isArray(result.productVariants) ? result.productVariants.length : null };
    }
    case 'cart_viewed': {
      const cart = d.cart || {};
      return {
        lineCount: Array.isArray(cart.lines) ? cart.lines.length : num(cart.totalQuantity),
        value: amount(cart.cost && cart.cost.totalAmount),
        currency: code(cart.cost && cart.cost.totalAmount),
      };
    }
    case 'alert_displayed': {
      const alert = d.alert || {};
      return { checkout: checkoutFields(d.checkout), type: str(alert.type, 60), target: str(alert.target, 120), message: str(alert.value, 160) };
    }
    case 'ui_extension_errored': {
      const error = d.error || {};
      return {
        checkout: checkoutFields(d.checkout), appName: str(error.appName, 80), extensionName: str(error.extensionName, 80),
        extensionTarget: str(error.extensionTarget, 120), errorType: str(error.type, 60), message: str(error.message, 160),
      };
    }
    default:
      return name.startsWith('checkout_') || name === 'payment_info_submitted' ? { checkout: checkoutFields(d.checkout) } : {};
  }
}

/** One Shopify event -> one collect event. Returns null for unsupported events. */
export function toCollectEvent(event, { sessionId, consent }) {
  if (!event || !SUBSCRIBED_EVENTS.includes(event.name) || !event.id) return null;
  const context = event.context || {};
  const doc = context.document || {};
  const location = doc.location || (context.window && context.window.location) || {};
  return {
    name: event.name,
    id: str(event.id, 128),
    ts: event.timestamp || new Date().toISOString(),
    clientId: str(event.clientId, 128),
    sid: sessionId,
    data: eventData(event.name, event.data),
    ctx: {
      url: str(location.href, 500),
      referrer: str(doc.referrer, 500),
      ua: str(context.navigator && context.navigator.userAgent, 300),
    },
    consent: consent || null,
  };
}

/**
 * Batches events and sends them with fetch keepalive as text/plain (a simple
 * CORS request, no preflight). Failures are dropped silently: analytics must
 * never affect the shopper.
 */
export function createBatcher({ endpoint, trackingKey, send, schedule, cancel }) {
  let queue = [];
  let timer = null;
  const flush = () => {
    if (timer !== null) { cancel(timer); timer = null; }
    if (!queue.length) return;
    const events = queue.slice(0, MAX_BATCH);
    queue = queue.slice(MAX_BATCH);
    try {
      const pending = send(endpoint, JSON.stringify({ k: trackingKey, events }));
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch (_) { /* never surface to the storefront */ }
    if (queue.length) flush();
  };
  return {
    push(collectEvent) {
      if (!collectEvent) return;
      queue.push(collectEvent);
      if (queue.length >= MAX_BATCH || URGENT.has(collectEvent.name)) flush();
      else if (timer === null) timer = schedule(flush, FLUSH_DELAY_MS);
    },
    flush,
    size: () => queue.length,
  };
}

export function consentFlags(privacy) {
  const allowed = privacy && privacy.visitorConsent;
  if (!allowed || typeof allowed !== 'object') return null;
  return { analytics: allowed.analytics, marketing: allowed.marketing, preferences: allowed.preferences, saleOfData: allowed.saleOfData };
}

export function newSessionId(random = Math.random, now = Date.now) {
  return `s${now().toString(36)}${Math.floor(random() * 1e12).toString(36)}`.slice(0, 64);
}
