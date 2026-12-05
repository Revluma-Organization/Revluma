import { register } from '@shopify/web-pixels-extension';
import { SUBSCRIBED_EVENTS, toCollectEvent, createBatcher, consentFlags, newSessionId, checkoutTokenOf } from './collector.js';

const SESSION_KEY = 'revluma_sid';
const SESSION_TOUCH_KEY = 'revluma_sid_at';
const SESSION_IDLE_MS = 30 * 60 * 1000;

register(({ analytics, browser, settings, init, customerPrivacy }) => {
  const endpoint = settings && settings.endpoint;
  const trackingKey = settings && settings.trackingKey;
  if (!endpoint || !trackingKey || !/^https:\/\//.test(endpoint)) return;

  let consent = consentFlags(init && init.customerPrivacy);
  if (customerPrivacy && typeof customerPrivacy.subscribe === 'function') {
    customerPrivacy.subscribe('visitorConsentCollected', (event) => { consent = consentFlags({ visitorConsent: event && event.customerPrivacy }); });
  }

  // A visit = activity with no 30-minute gap, kept in sessionStorage.
  let sessionId = null;
  const currentSession = async () => {
    const now = Date.now();
    try {
      const [stored, touched] = await Promise.all([
        browser.sessionStorage.getItem(SESSION_KEY), browser.sessionStorage.getItem(SESSION_TOUCH_KEY),
      ]);
      sessionId = stored && touched && now - Number(touched) < SESSION_IDLE_MS ? stored : newSessionId();
      await Promise.all([
        browser.sessionStorage.setItem(SESSION_KEY, sessionId), browser.sessionStorage.setItem(SESSION_TOUCH_KEY, String(now)),
      ]);
    } catch (_) {
      sessionId = sessionId || newSessionId();
    }
    return sessionId;
  };

  const batcher = createBatcher({
    endpoint,
    trackingKey,
    send: (url, body) => fetch(url, { method: 'POST', body, keepalive: true, mode: 'cors', credentials: 'omit', headers: { 'Content-Type': 'text/plain' } }),
    schedule: (fn, ms) => setTimeout(fn, ms),
    cancel: (id) => clearTimeout(id),
  });

  // Checkout open on this page; alerts and extension errors arrive without it.
  let checkoutToken = null;
  for (const name of SUBSCRIBED_EVENTS) {
    analytics.subscribe(name, async (event) => {
      checkoutToken = checkoutTokenOf(event) || checkoutToken;
      batcher.push(toCollectEvent(event, { sessionId: await currentSession(), consent, checkoutToken }));
    });
  }
});
