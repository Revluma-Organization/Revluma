'use strict';

// Phase 5 (revenue-leak program): pixel checkout detectors, pixel health,
// privacy of what the pixel stores, and the seeded one-cycle check (gate 5.3).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const px = require('../pixelCheckoutDetectors');
const funnel = require('../funnelEvidenceService');
const contract = require('../funnelFindingContract');
const v2 = require('../findingContractV2');
const { narrativeGuardrailErrors } = require('../revClaimGuardrails');
const { normalizePixelEvent, discountCodeMap, needsDiscountCodes, redactAlertText } = require('../pixelEventNormalizer');
const { pixelFixture } = require('./findingContractV2.fixtures');

const STORE = '44444444-4444-4444-8444-444444444444';
const scope = { organizationId: '11111111-1111-4111-8111-111111111111', storeId: STORE };
const NOW = new Date('2026-12-10T12:00:00.000Z');
const observedAt = NOW.toISOString();
const DAY = 86400000;

const certified = (finding) => contract.certifiedFunnelFinding({ ...finding, store_id: finding.scope.storeId });

function fixtureEvidence() {
  const data = pixelFixture(NOW);
  return {
    data,
    current: funnel.buildPixelEvidence(data.checkoutEvents, NOW, { from: data.since.getTime() }),
    previous: funnel.buildPixelEvidence(data.checkoutEvents, NOW, { from: data.previousSince.getTime(), to: data.since.getTime() }),
    products: funnel.buildProductEvidence(data.productEvents),
  };
}

test('contract: Phase 5 types are funnel types with wording, limits, verification and the right certainty', () => {
  assert.equal(contract.PIXEL_PHASE5_TYPES.length, 8);
  for (const type of contract.PIXEL_PHASE5_TYPES) {
    assert.ok(contract.FUNNEL_TYPE_SET.has(type), type);
    assert.ok(v2.CONTRACT_TYPES.includes(type), type);
    assert.equal(v2.TYPE_PROFILES[type].kind, v2.KIND.NON_MONEY, `${type} never states money`);
    assert.ok(Number.isInteger(contract.URGENCY[type]) && contract.CATEGORY[type], type);
    assert.equal(contract.RECOMMENDATIONS[type].length, 3, type);
    for (const line of [...contract.funnelLimitations({ type, evidence: {} }), ...contract.RECOMMENDATIONS[type]]) {
      assert.deepEqual(narrativeGuardrailErrors(line), [], line);
    }
    const statistical = contract.STATISTICAL_FUNNEL_TYPES.includes(type);
    assert.equal(v2.TYPE_PROFILES[type].certainty, statistical ? v2.CERTAINTY.STATISTICAL : v2.CERTAINTY.DETERMINISTIC, type);
    if (statistical) assert.equal(v2.MIN_SAMPLE[type], {
      checkout_step_dropoff: px.PIXEL_RULES.stepDropoff.minPerArm,
      product_view_to_cart_gap: px.PIXEL_RULES.productView.minProductViewers,
      cart_removal_concentration: px.PIXEL_RULES.cartRemoval.minProductAdds,
      checkout_device_friction: px.PIXEL_RULES.deviceFriction.minPerArm,
      payment_method_device_gap: px.PIXEL_RULES.paymentMethod.minPerArm,
    }[type], `${type} minimum sample matches the detector`);
  }
  assert.deepEqual([...contract.RECORDED_FUNNEL_TYPES].sort(),
    ['abandonment_out_of_stock_items', 'checkout_error_recurring', 'discount_code_rejected', 'pixel_tracking_gap']);
});

test('aggregation: monotone step funnel, device split, payment methods, refused codes and repeated errors', () => {
  const { current, previous } = fixtureEvidence();
  // 200 planned checkouts plus 11 seeded ones (stage 3) in the current window.
  assert.deepEqual(current.stepFunnel, { started: 211, contact: 201, address: 186, shipping: 171, payment: 80, completed: 70 });
  assert.deepEqual(previous.stepFunnel, { started: 200, contact: 180, address: 170, shipping: 160, payment: 140, completed: 120 });
  for (const funnelCounts of [current.stepFunnel, previous.stepFunnel]) {
    const values = Object.values(funnelCounts);
    values.slice(1).forEach((value, i) => assert.ok(value <= values[i], 'never increases along the steps'));
  }
  assert.equal(current.stepFunnelByDevice.mobile.completed, 20);
  assert.equal(current.stepFunnelByDevice.desktop.completed, 50);
  assert.deepEqual(current.paymentMethodsByDevice.mobile, { orders: 20, byType: { creditCard: 20 } });
  assert.deepEqual(current.paymentMethodsByDevice.desktop, { orders: 50, byType: { wallet: 20, creditCard: 30 } });
  assert.deepEqual(current.discountRejections, { checkouts: 6, unknownCodeCheckouts: 2, codes: [{ code: 'SUMMER10', checkouts: 4, completed: 0 }] });
  assert.equal(current.storeErrors.checkouts, 5);
  assert.equal(current.storeErrors.groups[0].type, 'DELIVERY_ERROR');
  assert.equal(current.storeErrors.groups[0].checkouts, 5);
});

test('detectors fire on the fixture and every finding certifies with a valid contract', () => {
  const { data, current, previous, products } = fixtureEvidence();
  const findings = [
    px.detectCheckoutStepDropoff({ scope, current: current.stepFunnel, previous: previous.stepFunnel, window: data.window, previousWindow: data.previousWindow, observedAt }),
    px.detectProductViewToCartGap({ scope, products, window: data.window, observedAt }),
    px.detectCartRemovals({ scope, products, window: data.window, observedAt }),
    px.detectCheckoutDeviceFriction({ scope, byDevice: current.stepFunnelByDevice, window: data.window, observedAt }),
    px.detectPaymentMethodDeviceGap({ scope, methods: current.paymentMethodsByDevice, window: data.window, observedAt }),
    px.detectDiscountCodeRejected({ scope, rejections: current.discountRejections, window: data.window, observedAt }),
    px.detectRecurringCheckoutErrors({ scope, storeErrors: current.storeErrors, window: data.window, observedAt }),
  ];
  for (const finding of findings) {
    assert.ok(finding, 'fired');
    assert.ok(certified(finding), `${finding.type} certifies`);
    assert.deepEqual(v2.validateContract(finding.contract, finding.type), [], finding.type);
    assert.equal(finding.contract.money, null, `${finding.type} states no money`);
    assert.equal(finding.dedupe_key, `${finding.type}:${STORE}:current`);
    assert.deepEqual(narrativeGuardrailErrors(`${finding.title} ${finding.description}`), [], finding.type);
  }
  const [step, view, removal, device, method, discount, error] = findings;
  assert.deepEqual([step.evidence.stepFrom, step.evidence.stepTo], ['shipping', 'payment']);
  assert.equal(view.evidence.productId, '9001');
  assert.equal(removal.evidence.productId, '9003');
  assert.equal(device.evidence.testDevice, 'mobile');
  assert.equal(device.evidence.widestGapStep, 'shipping');
  assert.deepEqual([method.evidence.paymentMethodType, method.evidence.testDevice], ['wallet', 'mobile']);
  assert.equal(discount.evidence.topRejectedCode, 'SUMMER10');
  assert.equal(discount.evidence.unknownCodeCheckouts, 2);
  assert.equal(error.evidence.topAlertType, 'DELIVERY_ERROR');
  for (const finding of findings.slice(0, 5)) assert.ok(['high', 'moderate'].includes(finding.contract.confidence.level), finding.type);
});

test('detectors stay silent below their minimums and without a gap', () => {
  const window = { currentStart: '2026-11-12T12:00:00.000Z', currentEnd: observedAt, windowDays: 28 };
  const funnelOf = (started, rate) => ({ started, contact: Math.round(started * rate), address: Math.round(started * rate * rate), shipping: Math.round(started * rate ** 3),
    payment: Math.round(started * rate ** 4), completed: Math.round(started * rate ** 5) });
  // Same rates both windows: no drop. Tiny windows: below the minimum.
  assert.equal(px.detectCheckoutStepDropoff({ scope, current: funnelOf(300, 0.9), previous: funnelOf(300, 0.9), window, previousWindow: window, observedAt }), null);
  assert.equal(px.detectCheckoutStepDropoff({ scope, current: { ...funnelOf(20, 0.9), payment: 1 }, previous: funnelOf(20, 0.9), window, previousWindow: window, observedAt }), null);
  assert.equal(px.detectCheckoutStepDropoff({ scope, current: funnelOf(300, 0.9), previous: null, window, previousWindow: null, observedAt }), null);
  assert.equal(px.detectCheckoutDeviceFriction({ scope, byDevice: { mobile: funnelOf(29, 0.5), desktop: funnelOf(500, 0.9) }, window, observedAt }), null);
  assert.equal(px.detectCheckoutDeviceFriction({ scope, byDevice: { mobile: funnelOf(200, 0.8), desktop: funnelOf(200, 0.8) }, window, observedAt }), null);
  assert.equal(px.detectProductViewToCartGap({ scope, products: [{ productId: '1', viewers: 49, adders: 0 }, { productId: '2', viewers: 900, adders: 300 }], window, observedAt }), null);
  assert.equal(px.detectCartRemovals({ scope, products: [{ productId: '1', adds: 19, removals: 19 }, { productId: '2', adds: 900, removals: 10 }], window, observedAt }), null);
  assert.equal(px.detectPaymentMethodDeviceGap({ scope, methods: { mobile: { orders: 19, byType: { creditCard: 19 } }, desktop: { orders: 80, byType: { wallet: 40, creditCard: 40 } } }, window, observedAt }), null);
  assert.equal(px.detectDiscountCodeRejected({ scope, rejections: { checkouts: 2, unknownCodeCheckouts: 0, codes: [{ code: 'X', checkouts: 2, completed: 0 }] }, window, observedAt }), null);
  assert.equal(px.detectRecurringCheckoutErrors({ scope, storeErrors: { checkouts: 2, groups: [{ type: 'DELIVERY_ERROR', message: 'm', checkouts: 2, completed: 0 }] }, window, observedAt }), null);
});

test('pixel health: install states, silence, coverage against Shopify sessions and consent share', () => {
  const days = (n, value) => Array.from({ length: n }, (_, i) => new Date(NOW.getTime() - (i + 1) * DAY).toISOString().slice(0, 10)).map((day) => [day, value]);
  const enabled = new Date(NOW.getTime() - 20 * DAY);
  const live = { status: 'active', enabled_at: enabled, last_event_at: new Date(NOW.getTime() - 3600000) };
  assert.equal(px.buildPixelHealth({ connection: null, now: NOW }).status, 'not_installed');
  assert.equal(px.buildPixelHealth({ connection: { status: 'awaiting_events', enabled_at: new Date(NOW.getTime() - 3600000) }, now: NOW }).status, 'awaiting_events');
  assert.equal(px.buildPixelHealth({ connection: { status: 'awaiting_events', enabled_at: new Date(NOW.getTime() - 49 * 3600000) }, now: NOW }).status, 'no_events_after_install');
  assert.equal(px.buildPixelHealth({ connection: { ...live, last_event_at: new Date(NOW.getTime() - 4 * DAY) }, now: NOW }).status, 'silent');
  const pixelDays = (n, sessions) => days(n, 0).map(([day]) => ({ day, sessions, marketingSessions: Math.round(sessions / 2), consentKnownSessions: sessions }));
  const healthy = px.buildPixelHealth({ connection: live, now: NOW, pixelDays: pixelDays(10, 70), shopifyDays: new Map(days(10, 100)) });
  assert.equal(healthy.status, 'healthy');
  assert.deepEqual(healthy.coverage, { days: 10, pixelSessions: 700, shopifySessions: 1000, ratioPct: 70, measured: true });
  assert.deepEqual(healthy.consent, { sessionsWithConsentState: 700, marketingSharePct: 50 });
  const low = px.buildPixelHealth({ connection: live, now: NOW, pixelDays: pixelDays(10, 30), shopifyDays: new Map(days(10, 100)) });
  assert.equal(low.status, 'low_coverage');
  // Too little traffic or too few days: coverage is reported, never judged.
  assert.equal(px.buildPixelHealth({ connection: live, now: NOW, pixelDays: pixelDays(10, 3), shopifyDays: new Map(days(10, 10)) }).status, 'healthy_coverage_unmeasured');
  assert.equal(px.buildPixelHealth({ connection: live, now: NOW, pixelDays: pixelDays(5, 30), shopifyDays: new Map(days(5, 100)) }).status, 'healthy_coverage_unmeasured');
  // Days before the pixel was enabled are not counted against it.
  const fresh = { ...live, enabled_at: new Date(NOW.getTime() - 3.5 * DAY) };
  assert.equal(px.buildPixelHealth({ connection: fresh, now: NOW, pixelDays: pixelDays(2, 70), shopifyDays: new Map(days(10, 100)) }).coverage.days, 2);

  for (const health of [low, px.buildPixelHealth({ connection: { ...live, last_event_at: new Date(NOW.getTime() - 4 * DAY) }, now: NOW }),
    px.buildPixelHealth({ connection: { status: 'awaiting_events', enabled_at: new Date(NOW.getTime() - 49 * 3600000) }, now: NOW })]) {
    const finding = px.detectPixelTrackingGap({ scope, health, observedAt });
    assert.ok(finding && certified(finding), health.status);
    assert.deepEqual(v2.validateContract(finding.contract, finding.type), [], health.status);
  }
  assert.equal(px.detectPixelTrackingGap({ scope, health: healthy, observedAt }), null);
});

test('privacy: typed values never stored; only store codes, redacted messages and payment labels', () => {
  const now = new Date('2026-12-10T12:00:05.000Z');
  const raw = (name, data, id) => ({ name, id, ts: '2026-12-10T12:00:00.000Z', clientId: 'client-0001', sid: 'session-0001',
    data, ctx: { url: 'https://shop.example-demo.com/checkouts/cn/abc?key=secret', ua: 'Mozilla/5.0 (iPhone) Mobile' } });
  const codes = discountCodeMap([{ discount: { codes: { nodes: [{ code: 'Summer10' }] } } }]);
  const known = normalizePixelEvent(STORE, raw('alert_displayed', { type: 'DISCOUNT_ERROR', message: 'Enter a valid discount code', code: 'summer10', checkout: { token: 'tok' } }, 'evt-000001'), { now, discountCodes: codes });
  assert.equal(known.payload.discount_code, 'Summer10', 'stored as the merchant wrote it');
  const unknown = normalizePixelEvent(STORE, raw('alert_displayed', { type: 'DISCOUNT_ERROR', message: 'Enter a valid discount code', code: 'GIFT-4242-4242-4242', checkout: { token: 'tok' } }, 'evt-000002'), { now, discountCodes: codes });
  assert.equal(unknown.payload.discount_code_known, false);
  assert.ok(!JSON.stringify(unknown).includes('4242'), 'a code that is not the store\'s is never stored');
  const noCodes = normalizePixelEvent(STORE, raw('alert_displayed', { type: 'DISCOUNT_ERROR', code: 'SUMMER10' }, 'evt-000003'), { now });
  assert.equal(noCodes.payload.discount_code, undefined, 'no store codes loaded: nothing kept');
  // A non-discount alert never keeps a typed value, even if one is sent.
  const contact = normalizePixelEvent(STORE, raw('alert_displayed', { type: 'CONTACT_ERROR', message: 'ann@example.se is not valid', code: 'ann@example.se' }, 'evt-000004'), { now, discountCodes: codes });
  assert.ok(!JSON.stringify(contact).includes('ann@example.se'));
  assert.equal(contact.payload.alert_message, '[email] is not valid');
  assert.equal(redactAlertText('Card 4242 4242 4242 4242 was declined'), 'Card [number] was declined');
  const completed = normalizePixelEvent(STORE, raw('checkout_completed', { checkout: { token: 'tok', payments: [
    { gateway: 'shopify_payments', methodType: 'wallet', methodName: 'Apple Pay' }, { gateway: 'x', methodType: 'creditCard' }] } }, 'evt-000005'), { now });
  assert.deepEqual([completed.payload.payment_gateway, completed.payload.payment_method_type, completed.payload.payment_method_name], ['shopify_payments', 'wallet', 'Apple Pay']);
  const sneaky = normalizePixelEvent(STORE, raw('checkout_completed', { checkout: { token: 'tok', payments: [{ gateway: 'ann@example.se', methodType: '4242 4242 4242 4242', methodName: 'Visa •••• 4242' }] } }, 'evt-000006'), { now });
  assert.ok(!/ann@|4242/.test(JSON.stringify(sneaky)), 'payment labels that do not look like labels are dropped');
  const search = normalizePixelEvent(STORE, raw('search_submitted', { query: 'Order for Ann@Example.se +46 70 123 45 67', resultCount: 0 }, 'evt-000007'), { now });
  assert.equal(search.payload.search_query, 'order for [email] [number]');
  assert.equal(normalizePixelEvent(STORE, raw('search_submitted', { query: 'Linen Shirt', resultCount: 3 }, 'evt-000008'), { now }).payload.search_query, 'linen shirt');
  assert.ok(!JSON.stringify(completed).includes('secret') && !JSON.stringify(completed).includes('"tok"'), 'no query string, no raw checkout token');
  assert.equal(needsDiscountCodes([{ name: 'alert_displayed', data: { type: 'DISCOUNT_ERROR', code: 'X' } }]), true);
  assert.equal(needsDiscountCodes([{ name: 'alert_displayed', data: { type: 'DELIVERY_ERROR' } }, { name: 'page_viewed', data: {} }]), false);
});

test('alerts without a checkout token join the latest checkout of the same pixel session', () => {
  const at = (min) => new Date(NOW.getTime() - 8 * 3600000 + min * 60000);
  const events = [
    { session_id: 's1', anonymous_id: 'a1', event_type: 'CHECKOUT_STARTED', created_at: at(0), payload: { checkout_token_hash: 'h1', device: 'mobile' } },
    { session_id: 's1', anonymous_id: 'a1', event_type: 'CHECKOUT_ALERT', created_at: at(1), payload: { alert_type: 'DELIVERY_ERROR', alert_message: 'No rates' } },
    { session_id: 's2', anonymous_id: 'a2', event_type: 'CHECKOUT_ALERT', created_at: at(2), payload: { alert_type: 'DELIVERY_ERROR', alert_message: 'No rates' } },
  ];
  const evidence = funnel.buildPixelEvidence(events, NOW);
  assert.equal(evidence.checkouts.withAlert, 1, 'joined by session; the orphan alert is ignored');
  assert.equal(evidence.storeErrors.groups[0].checkouts, 1);
});

/**
 * Gate 5.3, in code: storefront collector output for a broken discount code and
 * a forced checkout error, minutes old, goes through the backend normalizer and
 * ONE evaluateFunnelFindings pass (the aggregator cycle) reports both.
 */
test('seeded check: a broken discount code and a forced checkout error are detected within one cycle', async () => {
  const collectorUrl = pathToFileURL(path.join(__dirname, '../../../../shopify-app/extensions/revluma-pixel/src/collector.js')).href;
  const { toCollectEvent } = await import(collectorUrl);
  const discountNodes = [{ payload: { discount: { title: 'Broken test code', status: 'EXPIRED', codes: { nodes: [{ code: 'REVLUMA-BROKEN' }] } } } }];
  const codes = discountCodeMap(discountNodes.map((row) => row.payload));
  const rows = [];
  let id = 0;
  const send = (name, data, { session, minutesAgo, checkoutToken = null }) => {
    id += 1;
    const event = { name, id: `seed-evt-${String(id).padStart(4, '0')}`, timestamp: new Date(NOW.getTime() - minutesAgo * 60000).toISOString(), clientId: `seed-client-${session}`,
      context: { document: { location: { href: 'https://revluma-test-store-v1.myshopify.com/checkouts/cn/x' } }, navigator: { userAgent: 'Mozilla/5.0 (Macintosh)' } }, data };
    const raw = toCollectEvent(event, { sessionId: `seed-session-${session}`, consent: { analytics: true }, checkoutToken });
    const row = normalizePixelEvent(STORE, raw, { now: NOW, discountCodes: needsDiscountCodes([raw]) ? codes : null });
    assert.ok(row, `${name} accepted`);
    rows.push({ ...row, id: `row-${id}` });
  };
  for (let i = 1; i <= 3; i += 1) {
    const token = `seed-checkout-${i}`;
    const checkout = { token, subtotalPrice: { amount: 40, currencyCode: 'USD' }, totalPrice: { amount: 40, currencyCode: 'USD' }, currencyCode: 'USD', lineItems: [{}] };
    send('checkout_started', { checkout }, { session: i, minutesAgo: 30 - i });
    send('alert_displayed', { alert: { type: 'DISCOUNT_ERROR', target: 'cart.discountCodes', message: 'Enter a valid discount code', value: 'revluma-broken' } }, { session: i, minutesAgo: 29 - i, checkoutToken: token });
    send('alert_displayed', { alert: { type: 'DELIVERY_ERROR', target: 'deliveryAddress', message: 'Shipping not available for your address', value: '1 Test Street' } }, { session: i, minutesAgo: 28 - i, checkoutToken: token });
  }
  assert.ok(!JSON.stringify(rows).includes('1 Test Street'), 'typed address never stored');

  const matches = (row, where) => (!where.event_type?.in || where.event_type.in.includes(row.event_type)) && (!where.created_at?.gte || row.created_at >= where.created_at.gte);
  const prisma = {
    store_pixel_connections: { findMany: async () => [], findUnique: async () => ({ status: 'active', enabled_at: new Date(NOW.getTime() - 3600000), last_event_at: new Date(NOW.getTime() - 60000) }) },
    events: { findMany: async ({ where }) => rows.filter((row) => row.store_id === where.store_id && row.source === where.source && matches(row, where)) },
    commerce_resource_records: { findMany: async () => discountNodes },
  };
  const result = await funnel.evaluateFunnelFindings(prisma, { store: { id: STORE }, scope, now: NOW, disabledTypes: new Set() });
  const byType = Object.fromEntries(result.findings.map((finding) => [finding.type, finding]));
  const discount = byType.discount_code_rejected;
  const error = byType.checkout_error_recurring;
  assert.ok(discount, 'broken discount code detected in one pass');
  assert.ok(error, 'forced checkout error detected in one pass');
  assert.equal(discount.evidence.topRejectedCode, 'REVLUMA-BROKEN');
  assert.equal(discount.evidence.topRejectedCodeStatus, 'EXPIRED');
  assert.equal(error.evidence.topAlertType, 'DELIVERY_ERROR');
  assert.ok(certified(discount) && certified(error));
  assert.equal(result.contract.facts.pixel_live, true);
  assert.equal(result.contract.facts.pixel_installed, true);
  // Checkouts are minutes old: statistical detectors wait for them to settle.
  assert.equal(byType.abandonment_checkout_errors, undefined);
});

test('evaluation: pixel health is reported, a healthy pixel clears an open tracking-gap finding', async () => {
  const days = Array.from({ length: 10 }, (_, i) => new Date(NOW.getTime() - (i + 1) * DAY).toISOString().slice(0, 10));
  const prisma = {
    store_pixel_connections: { findMany: async () => [], findUnique: async () => ({ status: 'active', enabled_at: new Date(NOW.getTime() - 30 * DAY), last_event_at: new Date(NOW.getTime() - 60000) }) },
    events: { findMany: async () => [] },
    funnel_daily_snapshots: { findMany: async () => days.map((day) => ({ day: new Date(`${day}T00:00:00Z`), dimension: 'total', dimension_value: 'all', sessions: 100 })) },
    $queryRaw: async () => days.map((day) => ({ day, sessions: 80, marketing_sessions: 40, consent_known_sessions: 80 })),
  };
  const result = await funnel.evaluateFunnelFindings(prisma, { store: { id: STORE }, scope, now: NOW, disabledTypes: new Set() });
  assert.equal(result.evidence.pixel.health.status, 'healthy');
  assert.equal(result.evidence.pixel.health.coverage.ratioPct, 80);
  assert.deepEqual(result.cleared, ['pixel_tracking_gap']);
  assert.ok(!result.findings.some((finding) => finding.type === 'pixel_tracking_gap'));

  const low = await funnel.evaluateFunnelFindings({ ...prisma, $queryRaw: async () => days.map((day) => ({ day, sessions: 20, marketing_sessions: 5, consent_known_sessions: 20 })) },
    { store: { id: STORE }, scope, now: NOW, disabledTypes: new Set() });
  const gap = low.findings.find((finding) => finding.type === 'pixel_tracking_gap');
  assert.ok(gap && certified(gap));
  assert.equal(gap.evidence.coverageRatioPct, 20);
  assert.deepEqual(low.cleared, []);
});
