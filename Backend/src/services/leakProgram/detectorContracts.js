'use strict';

// Per-detector data contracts (revenue-leak program, Phase 1, exit gate 1.5).
//
// A detector that emits nothing has only proved something when it had the data
// to look. Each contract declares what a detector needs before its silence may
// be read as "nothing found":
//   resources - sync domains that must have succeeded recently (maxAgeHours)
//   requires  - named preconditions the evaluation establishes (facts)
//   minSample - minimum counts (samples) below which no conclusion is possible
// assessDetectors() turns a store's facts, samples and ledger rows into one of:
//   detected       - the detector reported a finding
//   not_detected   - the contract was met and nothing was found
//   cannot_assess  - the contract was not met (or the detector has no contract);
//                    the reasons say what is missing. Never shown as all-clear.
// A detector without a contract is always cannot_assess (no_data_contract).
//
// Pure. Thresholds come from the detectors themselves where they exist, so a
// contract cannot drift from the rule it protects.

const { TYPES } = require('../intelligenceFindingsEngine');
const { FUNNEL_TYPES } = require('../funnelFindingContract');
const { LEAK_TYPES, UNASSESSABLE_TYPES, RULES: LEAK_RULES, WAVE_B_TYPES: B, WAVE_B_RULES: BR } = require('../leakDetectorContract');
const { PIXEL_RULES: PR } = require('../pixelCheckoutDetectors');

const STATES = Object.freeze({ DETECTED: 'detected', NOT_DETECTED: 'not_detected', CANNOT_ASSESS: 'cannot_assess' });
const HOUR = 3600000;

// Mirrors of detector thresholds (intelligenceFindingsEngine defaults and
// funnelLeakDetectors.RULES). detectorContracts.test.js pins them to the source.
const ENGINE_MINIMUMS = Object.freeze({ orders: 10, customers: 20, refunds: 1 });
const FUNNEL_MINIMUMS = Object.freeze({
  segmentSessions: 300,
  stageSessions: 300,
  mobileSessions: 300,
  pixelCheckouts: 30, // shipping shock and checkout errors each need two groups of 15
  paymentOrders: 20,
  searches: 20,
});

const res = (domain, maxAgeHours) => ({ domain, maxAgeHours });
const min = (key, value, label) => ({ key, min: value, label });

const CONTRACTS = Object.freeze({
  // ---- intelligenceFindingsEngine ----------------------------------------
  [TYPES.INTEGRATION_FAILURE]: {
    description: 'Store connection, sync recency and webhook registration state.',
    resources: [], requires: ['store_connected'], minSample: [],
  },
  [TYPES.REVENUE_CHANGE]: {
    description: 'Net revenue, last 7 days against the 7 before, from certified order history.',
    resources: [res('orders', 48)],
    requires: ['sync_verified', 'order_coverage_certified', 'single_currency_orders'],
    minSample: [min('orders_current', ENGINE_MINIMUMS.orders, 'orders in the last 7 days'), min('orders_previous', ENGINE_MINIMUMS.orders, 'orders in the 7 days before')],
  },
  [TYPES.ORDER_VOLUME_CHANGE]: {
    description: 'Order count, last 7 days against the 7 before, from certified order history.',
    resources: [res('orders', 48)],
    requires: ['sync_verified', 'order_coverage_certified', 'single_currency_orders'],
    minSample: [min('orders_current', ENGINE_MINIMUMS.orders, 'orders in the last 7 days'), min('orders_previous', ENGINE_MINIMUMS.orders, 'orders in the 7 days before')],
  },
  [TYPES.RETURNING_CUSTOMER_CHANGE]: {
    description: 'Share of returning buyers, last 7 days against the 7 before.',
    resources: [res('orders', 48), res('customers', 72)],
    requires: ['sync_verified', 'order_coverage_certified', 'single_currency_orders', 'customer_lifetime_verified'],
    minSample: [min('buyers_current', ENGINE_MINIMUMS.customers, 'buyers in the last 7 days'), min('buyers_previous', ENGINE_MINIMUMS.customers, 'buyers in the 7 days before')],
  },
  [TYPES.REFUND_INCREASE]: {
    description: 'Refund count and value, last 7 days against the 7 before.',
    resources: [res('refunds', 48)],
    requires: ['sync_verified', 'order_coverage_certified', 'refund_history_complete', 'single_currency_refunds'],
    minSample: [min('refunds_current', ENGINE_MINIMUMS.refunds, 'refunds in the last 7 days'), min('refunds_previous', ENGINE_MINIMUMS.refunds, 'refunds in the 7 days before')],
  },
  [TYPES.NO_RECENT_ORDERS]: {
    description: 'No orders in a certified 7-day window.',
    resources: [res('orders', 48)],
    requires: ['sync_verified', 'order_coverage_certified'],
    minSample: [],
  },
  [TYPES.STOREFRONT_DOMAIN_UNCONFIGURED]: {
    description: 'Primary domain still on myshopify.com.',
    resources: [res('store_domains', 72)],
    requires: ['sync_verified', 'store_profile_present'],
    minSample: [],
  },
  [TYPES.PRODUCTS_UNPUBLISHED_OR_UNAVAILABLE]: {
    description: 'Share of the catalog that is not active.',
    resources: [res('products', 48)],
    requires: ['sync_verified'],
    minSample: [min('products_total', 1, 'products')],
  },
  [TYPES.NO_RECORDED_TRAFFIC]: {
    description: 'Zero human sessions in a covered window (ShopifyQL).',
    resources: [res('analytics.reports', 48)],
    requires: ['sync_verified', 'traffic_evaluated'],
    minSample: [],
  },
  [TYPES.TRAFFIC_WITHOUT_ORDERS]: {
    description: 'Human sessions recorded alongside zero orders in a certified window.',
    resources: [res('analytics.reports', 48), res('orders', 48)],
    requires: ['sync_verified', 'traffic_evaluated', 'order_coverage_certified'],
    minSample: [],
  },
  [TYPES.ABANDONED_CHECKOUTS_OPEN]: {
    description: 'Open abandoned checkouts in the last 30 days.',
    resources: [res('abandoned_checkouts', 48)],
    requires: ['sync_verified'],
    minSample: [],
  },
  [TYPES.INVENTORY_STOCKOUTS]: {
    description: 'Tracked physical variants at or below zero available.',
    resources: [res('inventory', 48), res('products', 48)],
    requires: ['sync_verified'],
    minSample: [min('products_total', 1, 'products')],
  },
  [TYPES.UNFULFILLED_ORDERS_BACKLOG]: {
    description: 'Paid orders unfulfilled for more than 48 hours.',
    resources: [res('fulfillments', 48), res('orders', 48)],
    requires: ['sync_verified', 'order_coverage_certified'],
    minSample: [],
  },
  [TYPES.NO_STOREFRONT_EVENTS]: {
    description: 'No storefront events received. Not run by the findings pass.',
    resources: [], requires: ['storefront_events_evaluated'], minSample: [],
  },
  [TYPES.ACTIVE_PRODUCTS_ZERO_PRICE]: {
    description: 'Active products with a variant priced at zero.',
    resources: [res('products', 48)],
    requires: ['sync_verified'],
    minSample: [min('products_total', 1, 'products')],
  },

  // ---- funnelLeakDetectors -------------------------------------------------
  [FUNNEL_TYPES.SEGMENT_CONVERSION_GAP]: {
    description: 'A traffic segment converting clearly below the rest of the store (28 days).',
    resources: [res('analytics.reports', 48)],
    requires: ['sync_verified', 'funnel_snapshots_ok'],
    minSample: [min('qualified_sessions_28d', FUNNEL_MINIMUMS.segmentSessions, 'qualified sessions in 28 days')],
  },
  [FUNNEL_TYPES.STAGE_RATE_DROP]: {
    description: 'A funnel stage rate below the store\'s own 35-day baseline.',
    resources: [res('analytics.reports', 48)],
    requires: ['sync_verified', 'funnel_snapshots_ok', 'funnel_baseline_available'],
    minSample: [min('qualified_sessions_28d', FUNNEL_MINIMUMS.stageSessions, 'qualified sessions in 28 days')],
  },
  [FUNNEL_TYPES.MOBILE_ENGAGEMENT_GAP]: {
    description: 'Mobile bounce rate clearly above desktop.',
    resources: [res('analytics.reports', 48)],
    requires: ['sync_verified', 'funnel_snapshots_ok', 'device_split_available'],
    minSample: [min('mobile_sessions_28d', FUNNEL_MINIMUMS.mobileSessions, 'mobile sessions in 28 days'), min('desktop_sessions_28d', FUNNEL_MINIMUMS.mobileSessions, 'desktop sessions in 28 days')],
  },
  [FUNNEL_TYPES.SHIPPING_COST_SHOCK]: {
    description: 'Checkouts abandoned after the shipping rate appears (Revluma Web Pixel).',
    resources: [],
    requires: ['sync_verified', 'pixel_live'],
    minSample: [min('pixel_checkouts', FUNNEL_MINIMUMS.pixelCheckouts, 'checkouts observed by the pixel')],
  },
  [FUNNEL_TYPES.CHECKOUT_ERRORS]: {
    description: 'Checkout alerts or extension errors followed by abandonment (Revluma Web Pixel).',
    resources: [],
    requires: ['sync_verified', 'pixel_live'],
    minSample: [min('pixel_checkouts', FUNNEL_MINIMUMS.pixelCheckouts, 'checkouts observed by the pixel')],
  },
  [FUNNEL_TYPES.PAYMENT_FAILURES]: {
    description: 'Failed payment attempts (order transactions, plus the pixel payment step when live).',
    resources: [res('transactions', 48)],
    requires: ['sync_verified'],
    minSample: [min('orders_with_payment_attempt', FUNNEL_MINIMUMS.paymentOrders, 'orders with a payment attempt in 28 days')],
  },
  [FUNNEL_TYPES.OUT_OF_STOCK_ITEMS]: {
    description: 'Open abandoned checkouts containing out-of-stock variants.',
    resources: [res('abandoned_checkouts', 48), res('inventory', 48)],
    requires: ['sync_verified', 'stock_state_known'],
    minSample: [],
  },
  [FUNNEL_TYPES.ZERO_RESULT_SEARCHES]: {
    description: 'Storefront searches returning no results (Revluma Web Pixel).',
    resources: [],
    requires: ['sync_verified', 'pixel_live'],
    minSample: [min('pixel_searches', FUNNEL_MINIMUMS.searches, 'searches observed by the pixel')],
  },
  // ---- Phase 5 pixel checkout detectors (pixelCheckoutDetectors) ----------
  [FUNNEL_TYPES.CHECKOUT_STEP_DROPOFF]: {
    description: 'Continuation from each checkout step to the next, last 28 days against the previous 28 (Revluma Web Pixel).',
    resources: [],
    requires: ['sync_verified', 'pixel_live', 'pixel_baseline_available'],
    minSample: [min('pixel_checkouts', PR.stepDropoff.minPerArm, 'checkouts observed by the pixel in 28 days'),
      min('pixel_checkouts_previous', PR.stepDropoff.minPerArm, 'checkouts observed by the pixel in the previous 28 days')],
  },
  [FUNNEL_TYPES.PRODUCT_VIEW_TO_CART_GAP]: {
    description: 'Per product, visitors who viewed it against those who added it to the cart, compared with the rest of the store (Revluma Web Pixel).',
    resources: [],
    requires: ['sync_verified', 'pixel_live', 'product_view_events_available'],
    minSample: [min('pixel_product_view_events', PR.productView.minProductViewers, 'product page views observed by the pixel in 28 days')],
  },
  [FUNNEL_TYPES.CART_REMOVALS]: {
    description: 'Per product, cart adds removed again in the same visit, compared with the rest of the store (Revluma Web Pixel).',
    resources: [],
    requires: ['sync_verified', 'pixel_live'],
    minSample: [min('pixel_cart_adds', PR.cartRemoval.minProductAdds + PR.cartRemoval.minRestAdds, 'cart adds observed by the pixel in 28 days')],
  },
  [FUNNEL_TYPES.CHECKOUT_DEVICE_FRICTION]: {
    description: 'Checkout completion on mobile against desktop (Revluma Web Pixel).',
    resources: [],
    requires: ['sync_verified', 'pixel_live'],
    minSample: [min('pixel_mobile_checkouts', PR.deviceFriction.minPerArm, 'mobile checkouts observed by the pixel'),
      min('pixel_desktop_checkouts', PR.deviceFriction.minPerArm, 'desktop checkouts observed by the pixel')],
  },
  [FUNNEL_TYPES.PAYMENT_METHOD_DEVICE_GAP]: {
    description: 'Payment method type of completed orders, share by device (Revluma Web Pixel).',
    resources: [],
    requires: ['sync_verified', 'pixel_live'],
    minSample: [min('pixel_mobile_orders_with_method', PR.paymentMethod.minPerArm, 'mobile orders with a recorded payment method'),
      min('pixel_desktop_orders_with_method', PR.paymentMethod.minPerArm, 'desktop orders with a recorded payment method')],
  },
  [FUNNEL_TYPES.DISCOUNT_CODE_REJECTED]: {
    description: 'One of the store\'s own discount codes refused at checkout in 3 or more checkouts (Revluma Web Pixel).',
    resources: [],
    requires: ['sync_verified', 'pixel_live'],
    minSample: [],
  },
  [FUNNEL_TYPES.CHECKOUT_ERROR_RECURRING]: {
    description: 'The same store-side checkout error (delivery, inventory, merchandise, checkout or extension) in 3 or more checkouts (Revluma Web Pixel).',
    resources: [],
    requires: ['sync_verified', 'pixel_live'],
    minSample: [],
  },
  [FUNNEL_TYPES.PIXEL_TRACKING_GAP]: {
    description: 'Pixel silent, no events after install, or pixel sessions below 60% of Shopify sessions over 7 full days.',
    resources: [],
    requires: ['pixel_installed'],
    minSample: [],
  },
  // ---- Phase 3 detector wave A (leakWaveADetectors) -----------------------
  [LEAK_TYPES.CHECKOUT_RECOVERY_GAP]: {
    description: 'Abandoned checkouts with a known customer over 90 days that never became an order (completion, checkout token or same customer within 14 days).',
    resources: [res('abandoned_checkouts', 48), res('orders', 48)],
    requires: ['sync_verified', 'order_coverage_certified', 'abandoned_checkout_history_read'],
    minSample: [min('known_customer_checkouts', LEAK_RULES.recovery.minKnownCustomer, 'abandoned checkouts with a known customer in 90 days')],
  },
  [LEAK_TYPES.PAYMENT_DECLINES]: {
    description: 'Failed sale and authorization attempts by gateway and decline code over 60 days, and single-day failure spikes.',
    resources: [res('transactions', 48)],
    requires: ['sync_verified', 'order_coverage_certified'],
    minSample: [min('payment_attempts', LEAK_RULES.payment.minAttempts, 'payment attempts in 60 days')],
  },
  [LEAK_TYPES.DISCOUNT_DEPENDENCE]: {
    description: 'Share of live orders over 60 days carrying a discount.',
    resources: [res('orders', 48)],
    requires: ['sync_verified', 'order_coverage_certified', 'discount_history_read'],
    minSample: [min('orders_60d', LEAK_RULES.discount.minOrders, 'live orders in 60 days')],
  },
  [LEAK_TYPES.DISCOUNT_CODE_SPIKE]: {
    description: 'Discount code uses in the last 7 days against the code\'s own previous 8 weeks.',
    resources: [res('orders', 48)],
    requires: ['sync_verified', 'order_coverage_certified', 'discount_history_read'],
    minSample: [],
  },
  [LEAK_TYPES.POLICY_CATALOGUE_MISMATCH]: {
    description: 'Refund policy wording against the share of active variants that need no shipping.',
    resources: [res('shop.policies', 48), res('products', 48)],
    requires: ['sync_verified', 'refund_policy_present'],
    minSample: [min('shipping_flag_variants', LEAK_RULES.policy.minVariants, 'active variants with a shipping setting')],
  },
  [LEAK_TYPES.POLICIES_MISSING]: {
    description: 'Refund, privacy, terms and (for physical goods) shipping policies set in Shopify.',
    resources: [res('shop.policies', 48), res('products', 48)],
    requires: ['sync_verified', 'policies_read'],
    minSample: [],
  },
  [LEAK_TYPES.TRAFFIC_TO_UNAVAILABLE]: {
    description: 'Landing sessions over 28 reported days on product pages with no active product and no URL redirect.',
    resources: [res('analytics.reports', 48), res('products', 48), res('content.redirects', 48)],
    requires: ['sync_verified'],
    minSample: [min('landing_days', LEAK_RULES.landing.minDaysCovered, 'reported days of landing-page sessions')],
  },
  [LEAK_TYPES.BROKEN_LINKS]: {
    description: 'URL redirects (followed hop by hop, stopping at pages that resolve) and store content links that end on a product not for sale, and redirect loops.',
    resources: [res('content.redirects', 48), res('products', 48), res('content.pages', 48), res('content.blogs', 48), res('collections', 48)],
    requires: ['sync_verified', 'redirects_read'],
    minSample: [],
  },
  [LEAK_TYPES.LATE_FULFILLMENT]: {
    description: 'Business days from order to last fulfilment against the processing time promised in the shipping policy, over 60 days.',
    resources: [res('fulfillments', 48), res('orders', 48), res('shop.policies', 48)],
    requires: ['sync_verified', 'order_coverage_certified', 'shipping_promise_known'],
    minSample: [min('fulfilled_orders_60d', LEAK_RULES.fulfillment.minFulfilled, 'fulfilled orders in 60 days')],
  },
  [LEAK_TYPES.HIGH_RISK_FULFILLED]: {
    description: 'Orders from the last 60 days that Shopify assessed as high risk and that were fulfilled.',
    resources: [res('order.risk', 48), res('orders', 48)],
    requires: ['sync_verified', 'order_coverage_certified', 'risk_assessments_read'],
    minSample: [],
  },
  [LEAK_TYPES.PRODUCT_REFUNDS]: {
    description: 'Refunded units per product against units sold over 90 days.',
    resources: [res('refunds', 48), res('orders', 48)],
    requires: ['sync_verified', 'order_coverage_certified', 'refund_lines_read'],
    minSample: [],
  },
  [LEAK_TYPES.DEMAND_STOCKOUTS]: {
    description: 'Tracked variants out of stock everywhere that sold in the last 60 days.',
    resources: [res('inventory', 48), res('orders', 48)],
    requires: ['sync_verified', 'order_coverage_certified', 'stock_state_known'],
    minSample: [],
  },
  [LEAK_TYPES.THEME_CHANGE_DROP]: {
    description: 'Session-to-order rate in the days after the last live-theme change against the 14 days before.',
    resources: [res('themes', 48), res('analytics.reports', 48)],
    requires: ['sync_verified', 'theme_comparison_possible'],
    minSample: [],
  },
  // ---- Phase 4 detector wave B (leakWaveBDetectors) -----------------------
  [B.NON_BUYING_TRAFFIC]: {
    description: 'Sessions over 28 reported days from countries that never added to cart over 8 weeks, as a share of all sessions.',
    resources: [res('analytics.reports', 48)],
    requires: ['sync_verified', 'funnel_window_current', 'traffic_classified'],
    minSample: [min('funnel_days_28d', BR.window.minDaysCovered, 'reported days of sessions in the last 28')],
  },
  [B.TRAFFIC_DECLINE]: {
    description: 'Average daily qualified sessions, last 28 reported days against the 28 before, with the referrer source that fell most.',
    resources: [res('analytics.reports', 48)],
    requires: ['sync_verified', 'funnel_window_current'],
    minSample: [min('previous_sessions_28d', BR.decline.minPreviousSessions, 'qualified sessions in the previous 28 days'),
      min('decline_days_min', BR.decline.minDays, 'reported days in each 28-day window')],
  },
  [B.DEAD_END_SOURCE]: {
    description: 'Referrer sources and non-content landing pages with at least 500 sessions whose add-to-cart rate is under a quarter of the rest of the store.',
    resources: [res('analytics.reports', 48)],
    requires: ['sync_verified', 'funnel_window_current'],
    minSample: [min('funnel_days_28d', BR.window.minDaysCovered, 'reported days of sessions in the last 28')],
  },
  [B.DEVICE_GAP]: {
    description: 'Mobile against desktop add-to-cart rate over 28 reported days.',
    resources: [res('analytics.reports', 48)],
    requires: ['sync_verified', 'funnel_window_current', 'device_split_consistent'],
    minSample: [min('mobile_sessions_28d_b', BR.device.minMobileSessions, 'mobile sessions in 28 days'),
      min('desktop_carts_28d', BR.device.minDesktopCarts, 'desktop cart sessions in 28 days')],
  },
  [B.CART_TO_CHECKOUT]: {
    description: 'Share of cart sessions that reached checkout over 28 reported days on qualified sessions, against a 30% review line.',
    resources: [res('analytics.reports', 48)],
    requires: ['sync_verified', 'funnel_window_current'],
    minSample: [min('cart_sessions_28d', BR.cartToCheckout.minCarts, 'cart sessions in 28 days'),
      min('funnel_days_28d', BR.window.minDaysCovered, 'reported days of sessions in the last 28')],
  },
  [B.STORE_CONVERSION_LOW]: {
    description: 'Share of qualified sessions that became orders over 28 reported days, against a 0.5% review line.',
    resources: [res('analytics.reports', 48)],
    requires: ['sync_verified', 'funnel_window_current'],
    minSample: [min('qualified_sessions_28d_b', BR.storeConversion.minSessions, 'qualified sessions in 28 days'),
      min('funnel_days_28d', BR.window.minDaysCovered, 'reported days of sessions in the last 28')],
  },
  [B.CONTENT_GAP]: {
    description: 'Sessions landing on blog articles over 28 reported days, their add-to-cart rate, and whether the visited articles link a product for sale.',
    resources: [res('analytics.reports', 48), res('content.blogs', 48), res('products', 48)],
    requires: ['sync_verified', 'content_links_read'],
    minSample: [min('landing_days_28d', BR.window.minDaysCovered, 'reported days of landing-page sessions')],
  },
  [B.PRODUCT_CONTENT_GAP]: {
    description: 'Active products with under 80 characters of description or no images, weighted by landing sessions on their pages.',
    resources: [res('products', 48), res('product.media', 48)],
    requires: ['sync_verified', 'product_descriptions_read'],
    minSample: [min('active_products', BR.productContent.minProducts, 'active products')],
  },
  [B.PRICE_ANOMALY]: {
    description: 'Active variants with a compare-at price below the price, or a price 10 times off the median of their product type.',
    resources: [res('products', 48), res('variants', 48)],
    requires: ['sync_verified', 'variant_prices_read'],
    minSample: [min('priced_variants', 1, 'priced variants on active products')],
  },
  [B.ONE_AND_DONE]: {
    description: 'Share of buyers whose first order was 90 days to 12 months ago who never ordered again.',
    resources: [res('orders', 48)],
    requires: ['sync_verified', 'order_coverage_certified', 'customer_order_history_read'],
    minSample: [min('matured_buyers', BR.oneAndDone.minBuyers, 'buyers whose first order was 90 days to 12 months ago')],
  },
  [B.LAPSING_BUYERS]: {
    description: 'Repeat buyers whose time since their last order is more than twice their usual gap and at least 90 days.',
    resources: [res('orders', 48)],
    requires: ['sync_verified', 'order_coverage_certified', 'customer_order_history_read'],
    minSample: [min('repeat_buyers', BR.lapsing.minLapsing, 'customers with two or more orders')],
  },
  [B.COHORT_DECLINE]: {
    description: '90-day repeat rate of the latest matured first-order cohort against the two before it.',
    resources: [res('orders', 48)],
    requires: ['sync_verified', 'order_coverage_certified', 'customer_order_history_read'],
    minSample: [min('cohort_buyers_min', BR.cohort.minBuyers, 'first-time buyers in each cohort')],
  },
  // Wave A detectors without the data to run today: always cannot_assess.
  [UNASSESSABLE_TYPES.SHIPPING_ZONE_GAP]: {
    description: 'Countries with sessions or carts but no shipping zone. Revluma reads only the number of zone countries per delivery profile, not the country list.',
    resources: [res('shop.shipping_configuration', 48)],
    requires: ['sync_verified', 'shipping_zone_countries_available'],
    minSample: [],
  },
  [UNASSESSABLE_TYPES.PAYMENT_DISPUTES]: {
    description: 'Disputes and chargebacks. Shopify Payments disputes are not synchronized yet.',
    resources: [],
    requires: ['sync_verified', 'dispute_records_available'],
    minSample: [],
  },
  [UNASSESSABLE_TYPES.RECORDED_SHIPPING_COST_SHOCK]: {
    description: 'Shipping as a share of cart value for abandoned against completed checkouts. Abandoned checkouts carry no shipping amount in the synchronized data (the pixel-based shipping comparison is abandonment_shipping_cost_shock).',
    resources: [res('abandoned_checkouts', 48)],
    requires: ['sync_verified', 'checkout_shipping_amounts_available'],
    minSample: [],
  },
});

const FACT_LABELS = Object.freeze({
  store_connected: 'the store is connected',
  sync_verified: 'a verified sync with all webhooks registered',
  order_coverage_certified: 'certified order history covering both windows',
  single_currency_orders: 'orders in a single currency',
  single_currency_refunds: 'refunds in a single currency',
  customer_lifetime_verified: 'verified customer purchase history',
  refund_history_complete: 'a complete refund sync',
  store_profile_present: 'the store profile',
  traffic_evaluated: 'covered ShopifyQL session days',
  funnel_snapshots_ok: 'fresh and complete ShopifyQL funnel snapshots',
  funnel_baseline_available: 'a complete 35-day funnel baseline',
  device_split_available: 'a complete device split with bounce data',
  pixel_live: 'the Revluma Web Pixel receiving events',
  pixel_installed: 'the Revluma Web Pixel connected to the store',
  pixel_baseline_available: 'the Revluma Web Pixel live for the whole previous 28 days',
  stock_state_known: 'the current stock state of tracked variants',
  storefront_events_evaluated: 'this detector being run by the findings pass',
  abandoned_checkout_history_read: 'abandoned checkouts and orders read for the last 90 days',
  discount_history_read: 'order discounts read for the window',
  refund_policy_present: 'a refund policy set in Shopify',
  policies_read: 'the store policies read from Shopify',
  redirects_read: 'the store\'s URL redirects read from Shopify',
  shipping_promise_known: 'a processing time in business days stated in the shipping policy',
  risk_assessments_read: 'Shopify risk assessments for recent orders',
  refund_lines_read: 'refund line items read for the window',
  theme_comparison_possible: 'a recent live-theme change with at least 7 full days and 300 sessions on each side (or no recent change)',
  shipping_zone_countries_available: 'the list of countries in each shipping zone (not synchronized)',
  dispute_records_available: 'dispute and chargeback records (not synchronized)',
  checkout_shipping_amounts_available: 'shipping amounts on abandoned checkouts (not in the synchronized data)',
  funnel_window_current: 'ShopifyQL session snapshots reported within the last 5 days',
  traffic_classified: 'traffic segments classified over 8 weeks of sessions',
  device_split_consistent: 'a device split that adds up to the store total',
  content_links_read: 'blog articles and their product links read from Shopify',
  product_descriptions_read: 'product descriptions and media read from Shopify',
  variant_prices_read: 'variant prices and compare-at prices read from Shopify',
  customer_order_history_read: 'customer order history read for the last 16 months',
  product_view_events_available: 'product page view events from the Revluma Web Pixel',
});

function domainState(row, maxAgeHours, now) {
  if (!row) return { ok: false, code: 'resource_not_synced' };
  if (row.status === 'blocked_by_auth_or_unsupported') return { ok: false, code: 'resource_unavailable' };
  if (!row.last_succeeded_at) return { ok: false, code: row.status === 'failed' ? 'resource_failed' : 'resource_not_synced' };
  const age = now.getTime() - new Date(row.last_succeeded_at).getTime();
  if (!Number.isFinite(age)) return { ok: false, code: 'resource_not_synced' };
  if (age > maxAgeHours * HOUR) return { ok: false, code: 'resource_stale', ageHours: Math.round(age / HOUR) };
  return { ok: true };
}

/**
 * Check one detector's contract.
 * @param {string} type finding type
 * @param {{ now?: Date, domainByKey?: Map, facts?: object, samples?: object }} context
 * @returns {{ met: boolean, reasons: Array<{ code, ... }> }}
 */
function checkContract(type, { now = new Date(), domainByKey = new Map(), facts = {}, samples = {} } = {}) {
  const contract = CONTRACTS[type];
  if (!contract) return { met: false, reasons: [{ code: 'no_data_contract', detail: 'This detector declares no data contract.' }] };
  const reasons = [];
  for (const { domain, maxAgeHours } of contract.resources) {
    const state = domainState(domainByKey.get(domain), maxAgeHours, now);
    if (!state.ok) reasons.push({ code: state.code, resource: domain, maxAgeHours, ...(state.ageHours ? { ageHours: state.ageHours } : {}) });
  }
  for (const fact of contract.requires) {
    if (facts[fact] === true) continue;
    reasons.push({ code: facts[fact] === false ? 'precondition_not_met' : 'precondition_unknown', precondition: fact, detail: `Needs ${FACT_LABELS[fact] || fact}.` });
  }
  for (const { key, min: minimum, label } of contract.minSample) {
    const value = samples[key];
    if (!Number.isFinite(value)) reasons.push({ code: 'sample_unknown', sample: key, minimum, detail: `Needs at least ${minimum} ${label}; the count is unknown.` });
    else if (value < minimum) reasons.push({ code: 'sample_below_minimum', sample: key, minimum, observed: value, detail: `Needs at least ${minimum} ${label}; ${value} available.` });
  }
  return { met: reasons.length === 0, reasons };
}

/**
 * Assess every detector type for one store.
 * @param {string[]} types detector types to report (normally every known type)
 * @param {{ findingTypes?: Iterable<string>, now, domainByKey, facts, samples, storeId? }} context
 */
function assessDetectors(types, context = {}) {
  const found = new Set(context.findingTypes || []);
  return [...new Set(types)].map((type) => {
    const { met, reasons } = checkContract(type, context);
    const state = found.has(type) ? STATES.DETECTED : met ? STATES.NOT_DETECTED : STATES.CANNOT_ASSESS;
    return {
      ...(context.storeId ? { storeId: context.storeId } : {}),
      type,
      state,
      contract: CONTRACTS[type] ? 'declared' : 'missing',
      contract_met: met,
      reasons: state === STATES.NOT_DETECTED ? [] : reasons.slice(0, 8),
    };
  });
}

/** Counts by state, for logs and the replay summary. */
function summarizeAssessments(assessments) {
  const summary = { detected: 0, not_detected: 0, cannot_assess: 0, missing_contracts: 0 };
  for (const item of assessments || []) {
    summary[item.state] = (summary[item.state] || 0) + 1;
    if (item.contract === 'missing') summary.missing_contracts += 1;
  }
  return summary;
}

module.exports = {
  STATES,
  CONTRACTS,
  ENGINE_MINIMUMS,
  FUNNEL_MINIMUMS,
  FACT_LABELS,
  checkContract,
  assessDetectors,
  summarizeAssessments,
};
