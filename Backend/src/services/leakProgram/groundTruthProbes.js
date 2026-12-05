'use strict';

/**
 * Ground-truth probes for the revenue-leak program (Phase 0).
 *
 * A probe is an independent, reproducible check for one kind of revenue leak
 * (or one Revluma data-integrity problem). Probes are deliberately written as
 * plain SQL against the synchronized tables and share no code with the
 * detectors they grade, so a detector bug cannot hide itself from its own
 * measuring stick.
 *
 * Every probe query
 *   - takes exactly two parameters: $1 = store id (uuid), $2 = as-of instant
 *     (timestamptz). Replace them and the query runs in any SQL client;
 *   - only reads data recorded before the as-of instant where the data is
 *     timestamped (fidelity `point_in_time`). Current-state data (catalogue,
 *     stock, policies, fulfilment status) is read as it is today and the probe
 *     says so (fidelity `current_state`);
 *   - returns exactly one row with `present` (boolean), `sufficient` (boolean,
 *     whether the data was adequate to decide) and aggregate metrics only. No
 *     customer identifiers, emails or per-customer codes ever leave a probe.
 *
 * Thresholds live in the SQL itself so the query alone reproduces the result.
 * A probe joins the set only after its result on the pilot store was checked
 * by hand against the source data (docs/mvp-execution/leak-program/
 * GROUND-TRUTH-REGISTER.md records each check, including rejected
 * candidates). A present, sufficient probe then counts as ground truth.
 *
 * `matches` says which detector finding types would surface the leak:
 *   coverage `full`    the finding states the leak itself;
 *   coverage `partial` the finding points at the symptom but not the leak.
 * Detection rate counts full coverage only.
 */

// 2: Phase 3 detector wave A matchers (measurement SQL unchanged).
// 3: Phase 4 detector wave B matchers.
// 4: Phase 5 pixel probes (refused store discount code, recurring checkout error).
const PROBE_SET_VERSION = 4;

const KINDS = Object.freeze({ LEAK: 'leak', DATA_INTEGRITY: 'data_integrity' });
const CERTAINTY = Object.freeze({ DETERMINISTIC: 'deterministic', STATISTICAL: 'statistical' });
const FIDELITY = Object.freeze({ POINT_IN_TIME: 'point_in_time', CURRENT_STATE: 'current_state' });
const STAGES = Object.freeze([
  'traffic', 'landing_content', 'product', 'cart', 'checkout', 'payment',
  'fulfilment', 'refunds_returns', 'retention', 'pricing_discounts', 'inventory', 'trust_policy', 'data_integrity',
]);
const MONEY_BASIS = Object.freeze({
  RECORDED_CART_VALUE: 'recorded_cart_value',
  RECORDED_DISCOUNT_AMOUNT: 'recorded_discount_amount',
  RECORDED_REFUND_AMOUNT: 'recorded_refund_amount',
  RECORDED_ORDER_VALUE: 'recorded_order_value',
  ESTIMATE_LOWER_BOUND: 'estimate_lower_bound',
});

const LIVE_ORDER = String.raw`coalesce(o.test_flag, false) = false AND o.cancel_reason IS NULL
    AND lower(coalesce(o.recovery_status, '')) NOT IN ('cancelled', 'canceled', 'voided', 'deleted')`;

// The 28 complete reported days before the as-of instant. ShopifyQL reports
// a day late, so the window ends at the latest reported day, not at as-of.
const FUNNEL_WINDOW = String.raw`bounds AS (
  SELECT max(day) + 1 AS end_day
  FROM funnel_daily_snapshots
  WHERE store_id = $1::uuid AND dimension = 'total'
    AND day < ($2::timestamptz AT TIME ZONE 'UTC')::date
), w AS (
  SELECT end_day - 28 AS start_day, end_day FROM bounds
), tot AS (
  SELECT coalesce(sum(f.sessions), 0)::int AS sessions,
         coalesce(sum(f.cart_sessions), 0)::int AS carts,
         coalesce(sum(f.checkout_sessions), 0)::int AS checkouts,
         coalesce(sum(f.completed_sessions), 0)::int AS orders,
         count(DISTINCT f.day)::int AS days
  FROM w LEFT JOIN funnel_daily_snapshots f
    ON f.store_id = $1::uuid AND f.dimension = 'total' AND f.day >= w.start_day AND f.day < w.end_day
)`;

const recordedMoney = (amount, currency, currencies, basis) => (
  Number.isFinite(amount) && amount > 0 && currencies === 1 && typeof currency === 'string'
    ? { low: round2(amount), likely: round2(amount), high: round2(amount), currency, basis }
    : null
);
function round2(value) { return Math.round(value * 100) / 100; }

// A matcher names the finding type it accepts and, optionally, an evidence
// condition: where(evidence, probeMetrics) -> boolean.
const full = (type, where) => Object.freeze({ coverage: 'full', type, ...(where ? { where } : {}) });
const partial = (type, where) => Object.freeze({ coverage: 'partial', type, ...(where ? { where } : {}) });
const segment = (dimension, valueTest) => (evidence, metrics) =>
  evidence.dimension === dimension && valueTest(String(evidence.dimensionValue || ''), metrics || {});

const PROBES = [
  // ---------------------------------------------------------------- checkout
  {
    id: 'open_abandoned_checkouts',
    version: 1,
    kind: KINDS.LEAK,
    title: 'Abandoned checkouts from the last 30 days that never became orders',
    lifecycleStage: 'checkout',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.POINT_IN_TIME,
    plannedPhase: null,
    matches: [full('abandoned_checkouts_open')],
    limitations: 'Completion is checked against completed_at, recovered_at and orders carrying the same checkout token or id. It deliberately ignores source_state, which the checkout sync can set incorrectly.',
    sql: String.raw`WITH c AS (
  SELECT a.cart_value, a.currency, a.source_state
  FROM abandoned_carts a
  WHERE a.store_id = $1::uuid AND a.source_resource = 'abandonedCheckouts'
    AND a.abandoned_at >= $2::timestamptz - interval '30 days' AND a.abandoned_at < $2::timestamptz
    AND (a.completed_at IS NULL OR a.completed_at >= $2::timestamptz)
    AND (a.recovered_at IS NULL OR a.recovered_at >= $2::timestamptz)
    AND NOT EXISTS (
      SELECT 1 FROM orders o
      WHERE o.store_id = a.store_id AND o.ordered_at < $2::timestamptz
        AND ((a.source_checkout_token IS NOT NULL AND o.source_checkout_token = a.source_checkout_token)
          OR (a.source_checkout_id IS NOT NULL AND o.source_checkout_id = a.source_checkout_id)))
)
SELECT coalesce(count(*) >= 1, false) AS present,
       EXISTS (SELECT 1 FROM store_sync_domain_states s
               WHERE s.store_id = $1::uuid AND s.domain = 'abandoned_checkouts' AND s.status = 'ok') AS sufficient,
       count(*)::int AS open_checkouts,
       coalesce(sum(cart_value), 0)::float8 AS open_value,
       count(DISTINCT currency)::int AS currencies,
       min(currency) AS currency,
       count(*) FILTER (WHERE source_state = 'unavailable')::int AS marked_unavailable
FROM c`,
    money: (m) => recordedMoney(m.open_value, m.currency, m.currencies, MONEY_BASIS.RECORDED_CART_VALUE),
    summary: (m) => `${m.open_checkouts} abandoned checkouts from the last 30 days have no completed order (recorded cart value ${m.open_value} ${m.currency || ''}).`.trim(),
  },
  {
    id: 'abandoned_checkout_recovery_gap',
    version: 1,
    kind: KINDS.LEAK,
    title: 'Abandoned checkouts with a known customer are almost never recovered',
    lifecycleStage: 'checkout',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.POINT_IN_TIME,
    plannedPhase: 3,
    plannedFindingType: 'abandoned_checkout_recovery_gap',
    matches: [full('abandoned_checkout_recovery_gap'), partial('abandoned_checkouts_open')],
    limitations: 'Recovery counts completion, a matching checkout token or id on an order, or an order by the same customer within 14 days. Revluma cannot see whether the merchant sends recovery emails.',
    sql: String.raw`WITH c AS (
  SELECT a.customer_id, a.cart_value, a.currency,
    ((a.completed_at IS NOT NULL AND a.completed_at < $2::timestamptz)
      OR (a.recovered_at IS NOT NULL AND a.recovered_at < $2::timestamptz)
      OR EXISTS (
        SELECT 1 FROM orders o
        WHERE o.store_id = a.store_id AND o.ordered_at < $2::timestamptz
          AND ((a.source_checkout_token IS NOT NULL AND o.source_checkout_token = a.source_checkout_token)
            OR (a.source_checkout_id IS NOT NULL AND o.source_checkout_id = a.source_checkout_id)
            OR (a.customer_id IS NOT NULL AND o.customer_id = a.customer_id
                AND o.ordered_at > a.abandoned_at AND o.ordered_at <= a.abandoned_at + interval '14 days')))) AS recovered
  FROM abandoned_carts a
  WHERE a.store_id = $1::uuid AND a.source_resource = 'abandonedCheckouts'
    AND a.abandoned_at >= $2::timestamptz - interval '90 days'
    AND a.abandoned_at < $2::timestamptz - interval '3 days'
)
SELECT coalesce(count(*) FILTER (WHERE customer_id IS NOT NULL) >= 10
         AND count(*) FILTER (WHERE recovered)::float8 / nullif(count(*), 0) < 0.05, false) AS present,
       (count(*) FILTER (WHERE customer_id IS NOT NULL) >= 10) AS sufficient,
       count(*)::int AS abandoned_checkouts,
       count(*) FILTER (WHERE customer_id IS NOT NULL)::int AS with_known_customer,
       count(*) FILTER (WHERE recovered)::int AS recovered,
       round(coalesce(count(*) FILTER (WHERE recovered)::numeric / nullif(count(*), 0), 0), 4)::float8 AS recovery_rate,
       coalesce(sum(cart_value) FILTER (WHERE NOT recovered AND customer_id IS NOT NULL), 0)::float8 AS unrecovered_contactable_value,
       count(DISTINCT currency)::int AS currencies,
       min(currency) AS currency
FROM c`,
    money: (m) => recordedMoney(m.unrecovered_contactable_value, m.currency, m.currencies, MONEY_BASIS.RECORDED_CART_VALUE),
    summary: (m) => `${m.recovered} of ${m.abandoned_checkouts} abandoned checkouts in the last 90 days were recovered (${m.with_known_customer} had a known customer).`,
  },
  {
    id: 'cart_to_checkout_drop',
    version: 1,
    kind: KINDS.LEAK,
    title: 'Most shoppers who add to cart never reach checkout',
    lifecycleStage: 'cart',
    certainty: CERTAINTY.STATISTICAL,
    fidelity: FIDELITY.POINT_IN_TIME,
    plannedPhase: 4,
    plannedFindingType: 'cart_to_checkout_drop',
    matches: [full('cart_to_checkout_drop'), partial('funnel_stage_rate_drop', (evidence) => evidence.stage === 'reach_checkout')],
    limitations: 'Fewer than 30% of cart sessions reaching checkout over 28 days with at least 50 cart sessions. The 30% line is a review threshold, not a benchmark claim.',
    sql: String.raw`WITH ${FUNNEL_WINDOW}
SELECT coalesce(tot.days >= 21 AND tot.carts >= 50 AND tot.checkouts::float8 / nullif(tot.carts, 0) < 0.30, false) AS present,
       (tot.days >= 21 AND tot.carts >= 50) AS sufficient,
       w.start_day::text AS window_start, w.end_day::text AS window_end, tot.days AS days_covered,
       tot.carts AS cart_sessions, tot.checkouts AS checkout_sessions,
       round(coalesce(tot.checkouts::numeric / nullif(tot.carts, 0), 0), 4)::float8 AS cart_to_checkout_rate
FROM tot, w`,
    money: () => null,
    summary: (m) => `${m.checkout_sessions} of ${m.cart_sessions} cart sessions reached checkout over 28 days (${Math.round(m.cart_to_checkout_rate * 1000) / 10}%).`,
  },
  // ----------------------------------------------------------------- traffic
  {
    id: 'store_conversion_critically_low',
    version: 1,
    kind: KINDS.LEAK,
    title: 'Very few visits become orders',
    lifecycleStage: 'traffic',
    certainty: CERTAINTY.STATISTICAL,
    fidelity: FIDELITY.POINT_IN_TIME,
    plannedPhase: 4,
    plannedFindingType: 'store_conversion_low',
    matches: [
      full('store_conversion_low'),
      partial('traffic_without_orders'),
      partial('funnel_stage_rate_drop'),
    ],
    limitations: 'Fewer than 0.5% of human sessions completing checkout over 28 days with at least 1,000 sessions. Raw sessions include traffic that can never buy, so this is a symptom to decompose, not a cause.',
    sql: String.raw`WITH ${FUNNEL_WINDOW}
SELECT coalesce(tot.days >= 21 AND tot.sessions >= 1000 AND tot.orders::float8 / nullif(tot.sessions, 0) < 0.005, false) AS present,
       (tot.days >= 21 AND tot.sessions >= 1000) AS sufficient,
       w.start_day::text AS window_start, w.end_day::text AS window_end, tot.days AS days_covered,
       tot.sessions AS sessions, tot.carts AS cart_sessions, tot.checkouts AS checkout_sessions, tot.orders AS completed_sessions,
       round(coalesce(tot.orders::numeric / nullif(tot.sessions, 0), 0), 5)::float8 AS session_conversion_rate
FROM tot, w`,
    money: () => null,
    summary: (m) => `${m.completed_sessions} of ${m.sessions} sessions completed checkout over 28 days (${Math.round(m.session_conversion_rate * 10000) / 100}%).`,
  },
  {
    id: 'non_buying_traffic_segment',
    version: 1,
    kind: KINDS.LEAK,
    title: 'A large share of traffic comes from a country that never buys',
    lifecycleStage: 'traffic',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.POINT_IN_TIME,
    plannedPhase: 1,
    plannedFindingType: 'non_buying_traffic',
    matches: [full('non_buying_traffic'), partial('funnel_segment_conversion_gap', segment('session_country', (value, m) => (m.segments || []).some((s) => s.value === value)))],
    limitations: 'A country with at least 300 sessions and at least 10% of all sessions over 28 days with no cart and no order. It may be bot or out-of-market traffic; either way it inflates the session count.',
    sql: String.raw`WITH ${FUNNEL_WINDOW}, seg AS (
  SELECT f.dimension_value AS value, sum(f.sessions)::int AS sessions, sum(f.cart_sessions)::int AS carts,
         sum(f.completed_sessions)::int AS orders, sum(f.bounces)::int AS bounces
  FROM w JOIN funnel_daily_snapshots f
    ON f.store_id = $1::uuid AND f.dimension = 'session_country' AND f.day >= w.start_day AND f.day < w.end_day
  GROUP BY f.dimension_value
), hits AS (
  SELECT seg.* FROM seg, tot
  WHERE seg.sessions >= 300 AND seg.carts = 0 AND seg.orders = 0
    AND seg.sessions >= 0.10 * tot.sessions
    AND lower(seg.value) NOT IN ('', '(not set)', 'unknown', 'other')
)
SELECT coalesce(tot.days >= 21 AND EXISTS (SELECT 1 FROM hits), false) AS present,
       (tot.days >= 21) AS sufficient,
       w.start_day::text AS window_start, w.end_day::text AS window_end, tot.days AS days_covered,
       tot.sessions AS total_sessions,
       coalesce((SELECT sum(sessions) FROM hits), 0)::int AS affected_sessions,
       round(coalesce((SELECT sum(sessions) FROM hits)::numeric / nullif(tot.sessions, 0), 0), 4)::float8 AS affected_share,
       coalesce((SELECT json_agg(json_build_object(
           'value', value, 'sessions', sessions, 'carts', carts, 'orders', orders,
           'bounce_rate', CASE WHEN sessions > 0 AND bounces IS NOT NULL THEN round(bounces::numeric / sessions, 3)::float8 END)
         ORDER BY sessions DESC) FROM hits), '[]'::json) AS segments
FROM tot, w`,
    money: () => null,
    summary: (m) => `${m.affected_sessions} of ${m.total_sessions} sessions over 28 days (${Math.round(m.affected_share * 100)}%) came from ${(m.segments || []).map((s) => s.value).join(', ')} with no carts or orders.`,
  },
  {
    id: 'search_referral_dead_end',
    version: 1,
    kind: KINDS.LEAK,
    title: 'Visitors from search engines almost never add to cart',
    lifecycleStage: 'traffic',
    certainty: CERTAINTY.STATISTICAL,
    fidelity: FIDELITY.POINT_IN_TIME,
    plannedPhase: 4,
    plannedFindingType: 'dead_end_traffic_source',
    matches: [full('dead_end_traffic_source', segment('referrer_source', (value) => value.toLowerCase() === 'search')),
      partial('funnel_segment_conversion_gap', segment('referrer_source', (value) => value.toLowerCase() === 'search'))],
    limitations: 'Search-referred sessions (at least 500 over 28 days) add to cart at under a quarter of the rate of all other sessions, with at least 20 cart sessions in the comparison group.',
    sql: String.raw`WITH ${FUNNEL_WINDOW}, ref AS (
  SELECT lower(f.dimension_value) AS v, sum(f.sessions)::int AS s, sum(f.cart_sessions)::int AS c, sum(f.completed_sessions)::int AS o
  FROM w JOIN funnel_daily_snapshots f
    ON f.store_id = $1::uuid AND f.dimension = 'referrer_source' AND f.day >= w.start_day AND f.day < w.end_day
  GROUP BY 1
), s AS (
  SELECT coalesce(sum(s), 0)::int AS s, coalesce(sum(c), 0)::int AS c, coalesce(sum(o), 0)::int AS o FROM ref WHERE v = 'search'
), r AS (
  SELECT coalesce(sum(s), 0)::int AS s, coalesce(sum(c), 0)::int AS c, coalesce(sum(o), 0)::int AS o FROM ref WHERE v <> 'search'
)
SELECT coalesce(tot.days >= 21 AND s.s >= 500 AND r.c >= 20
         AND s.c::float8 / nullif(s.s, 0) < 0.25 * (r.c::float8 / nullif(r.s, 0)), false) AS present,
       (tot.days >= 21 AND s.s >= 500 AND r.c >= 20) AS sufficient,
       w.start_day::text AS window_start, w.end_day::text AS window_end, tot.days AS days_covered,
       s.s AS search_sessions, s.c AS search_cart_sessions, s.o AS search_orders,
       r.s AS other_sessions, r.c AS other_cart_sessions, r.o AS other_orders,
       round(coalesce(s.c::numeric / nullif(s.s, 0), 0), 5)::float8 AS search_cart_rate,
       round(coalesce(r.c::numeric / nullif(r.s, 0), 0), 5)::float8 AS other_cart_rate
FROM tot, w, s, r`,
    money: () => null,
    summary: (m) => `${m.search_sessions} search-referred sessions over 28 days produced ${m.search_cart_sessions} cart sessions and ${m.search_orders} orders (cart rate ${Math.round(m.search_cart_rate * 10000) / 100}% against ${Math.round(m.other_cart_rate * 10000) / 100}% for other sessions).`,
  },
  {
    id: 'mobile_cart_rate_gap',
    version: 1,
    kind: KINDS.LEAK,
    title: 'Mobile visitors add to cart far less often than desktop visitors',
    lifecycleStage: 'product',
    certainty: CERTAINTY.STATISTICAL,
    fidelity: FIDELITY.POINT_IN_TIME,
    plannedPhase: 4,
    plannedFindingType: 'device_conversion_gap',
    matches: [
      full('device_conversion_gap'),
      partial('mobile_engagement_gap'),
      partial('funnel_segment_conversion_gap', segment('session_device_type', (value) => value.toLowerCase() === 'mobile')),
    ],
    limitations: 'Over 28 reported days with at least 500 mobile sessions and 20 desktop carts, the mobile session-to-cart rate is below half the desktop rate and the gap is significant (pooled two-proportion z >= 2.58). Shows where buying breaks on phones, not why.',
    sql: String.raw`WITH ${FUNNEL_WINDOW}, d AS (
  SELECT lower(f.dimension_value) AS v, sum(f.sessions)::int AS s, sum(f.cart_sessions)::int AS c, sum(f.completed_sessions)::int AS o
  FROM w JOIN funnel_daily_snapshots f
    ON f.store_id = $1::uuid AND f.dimension = 'session_device_type' AND f.day >= w.start_day AND f.day < w.end_day
  GROUP BY 1
), m AS (
  SELECT coalesce(sum(s), 0)::int AS s, coalesce(sum(c), 0)::int AS c, coalesce(sum(o), 0)::int AS o FROM d WHERE v = 'mobile'
), dk AS (
  SELECT coalesce(sum(s), 0)::int AS s, coalesce(sum(c), 0)::int AS c, coalesce(sum(o), 0)::int AS o FROM d WHERE v = 'desktop'
), z AS (
  SELECT CASE WHEN m.s > 0 AND dk.s > 0 AND (m.c + dk.c) > 0 AND (m.c + dk.c) < (m.s + dk.s) THEN
           (dk.c::float8 / dk.s - m.c::float8 / m.s)
           / sqrt(((m.c + dk.c)::float8 / (m.s + dk.s)) * (1 - (m.c + dk.c)::float8 / (m.s + dk.s)) * (1.0 / m.s + 1.0 / dk.s))
         END AS z
  FROM m, dk
)
SELECT coalesce(tot.days >= 21 AND m.s >= 500 AND dk.c >= 20
         AND m.c::float8 / m.s < 0.5 * (dk.c::float8 / dk.s) AND z.z >= 2.58, false) AS present,
       (tot.days >= 21 AND m.s >= 500 AND dk.c >= 20) AS sufficient,
       w.start_day::text AS window_start, w.end_day::text AS window_end, tot.days AS days_covered,
       m.s AS mobile_sessions, m.c AS mobile_cart_sessions, m.o AS mobile_orders,
       dk.s AS desktop_sessions, dk.c AS desktop_cart_sessions, dk.o AS desktop_orders,
       round(coalesce(m.c::numeric / nullif(m.s, 0), 0), 5)::float8 AS mobile_cart_rate,
       round(coalesce(dk.c::numeric / nullif(dk.s, 0), 0), 5)::float8 AS desktop_cart_rate,
       round(coalesce(z.z, 0)::numeric, 2)::float8 AS z_score
FROM tot, w, m, dk, z`,
    money: () => null,
    summary: (m) => `Mobile cart rate ${(m.mobile_cart_rate * 100).toFixed(2)}% (${m.mobile_cart_sessions} of ${m.mobile_sessions}) against desktop ${(m.desktop_cart_rate * 100).toFixed(2)}% (${m.desktop_cart_sessions} of ${m.desktop_sessions}); z = ${m.z_score}.`,
  },
  {
    id: 'traffic_decline',
    version: 1,
    kind: KINDS.LEAK,
    title: 'Daily traffic fell by a quarter or more against the previous 28 days',
    lifecycleStage: 'traffic',
    certainty: CERTAINTY.STATISTICAL,
    fidelity: FIDELITY.POINT_IN_TIME,
    plannedPhase: 4,
    plannedFindingType: 'traffic_decline',
    matches: [full('traffic_decline')],
    limitations: 'Average daily human sessions over the last 28 reported days at most 75% of the previous 28 days, both windows at least 21 reported days and the earlier one at least 1,000 sessions. Averaging per reported day keeps partial periods from looking like drops. Bot traffic in either window can create or hide a decline.',
    sql: String.raw`WITH bounds AS (
  SELECT max(day) + 1 AS end_day FROM funnel_daily_snapshots
  WHERE store_id = $1::uuid AND dimension = 'total' AND day < ($2::timestamptz AT TIME ZONE 'UTC')::date
), w2 AS (
  SELECT end_day - 56 AS prev_start, end_day - 28 AS cur_start, end_day FROM bounds
), c AS (
  SELECT coalesce(sum(f.sessions) FILTER (WHERE f.day >= w2.cur_start), 0)::int AS cur,
         coalesce(sum(f.sessions) FILTER (WHERE f.day < w2.cur_start), 0)::int AS prev,
         count(DISTINCT f.day) FILTER (WHERE f.day >= w2.cur_start)::int AS cur_days,
         count(DISTINCT f.day) FILTER (WHERE f.day < w2.cur_start)::int AS prev_days
  FROM w2 LEFT JOIN funnel_daily_snapshots f
    ON f.store_id = $1::uuid AND f.dimension = 'total' AND f.day >= w2.prev_start AND f.day < w2.end_day
)
SELECT coalesce(cur_days >= 21 AND prev_days >= 21 AND prev >= 1000
         AND cur::float8 / nullif(cur_days, 0) <= 0.75 * (prev::float8 / nullif(prev_days, 0)), false) AS present,
       (cur_days >= 21 AND prev_days >= 21 AND prev >= 1000) AS sufficient,
       w2.prev_start::text AS previous_start, w2.cur_start::text AS current_start, w2.end_day::text AS current_end,
       cur AS current_sessions, prev AS previous_sessions, cur_days AS current_days, prev_days AS previous_days,
       round(coalesce(cur::numeric / nullif(cur_days, 0), 0), 1)::float8 AS current_daily_sessions,
       round(coalesce(prev::numeric / nullif(prev_days, 0), 0), 1)::float8 AS previous_daily_sessions
FROM c, w2`,
    money: () => null,
    summary: (m) => `Average daily sessions were ${m.current_daily_sessions} over the last 28 reported days against ${m.previous_daily_sessions} over the previous 28.`,
  },
  // ---------------------------------------------------------- landing/content
  {
    id: 'content_traffic_without_commerce',
    version: 1,
    kind: KINDS.LEAK,
    title: 'Blog articles draw traffic that never reaches a product',
    lifecycleStage: 'landing_content',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.POINT_IN_TIME,
    plannedPhase: 4,
    plannedFindingType: 'content_to_commerce_gap',
    matches: [full('content_to_commerce_gap'), partial('funnel_segment_conversion_gap', segment('landing_page_path', (value) => value.startsWith('/blogs/')))],
    limitations: 'Sessions landing on /blogs/ pages: at least 300 over 28 days with a cart rate under 0.5%. Landing-page data must cover at least 21 of the 28 days.',
    sql: String.raw`WITH ${FUNNEL_WINDOW}, blog AS (
  SELECT f.dimension_value AS path, sum(f.sessions)::int AS sessions, sum(f.cart_sessions)::int AS carts,
         sum(f.completed_sessions)::int AS orders, count(DISTINCT f.day)::int AS days
  FROM w JOIN funnel_daily_snapshots f
    ON f.store_id = $1::uuid AND f.dimension = 'landing_page_path' AND f.day >= w.start_day AND f.day < w.end_day
  WHERE f.dimension_value LIKE '/blogs/%'
  GROUP BY f.dimension_value
), lp_days AS (
  SELECT count(DISTINCT f.day)::int AS days
  FROM w JOIN funnel_daily_snapshots f
    ON f.store_id = $1::uuid AND f.dimension = 'landing_page_path' AND f.day >= w.start_day AND f.day < w.end_day
), agg AS (
  SELECT coalesce(sum(sessions), 0)::int AS sessions, coalesce(sum(carts), 0)::int AS carts,
         coalesce(sum(orders), 0)::int AS orders, count(*)::int AS paths
  FROM blog
)
SELECT coalesce(lp_days.days >= 21 AND agg.sessions >= 300 AND agg.carts::float8 / nullif(agg.sessions, 0) < 0.005, false) AS present,
       (lp_days.days >= 21 AND agg.sessions >= 300) AS sufficient,
       w.start_day::text AS window_start, w.end_day::text AS window_end, lp_days.days AS landing_days_covered,
       agg.sessions AS content_sessions, agg.carts AS content_cart_sessions, agg.orders AS content_orders, agg.paths AS content_paths,
       round(coalesce(agg.sessions::numeric / nullif(tot.sessions, 0), 0), 4)::float8 AS share_of_sessions,
       coalesce((SELECT json_agg(json_build_object('path', left(path, 160), 'sessions', sessions, 'carts', carts) ORDER BY sessions DESC)
                 FROM (SELECT * FROM blog ORDER BY sessions DESC LIMIT 5) top), '[]'::json) AS top_paths
FROM tot, w, agg, lp_days`,
    money: () => null,
    summary: (m) => `${m.content_sessions} sessions landed on ${m.content_paths} blog pages over 28 days and produced ${m.content_cart_sessions} cart sessions.`,
  },
  {
    id: 'traffic_to_unavailable_products',
    version: 1,
    kind: KINDS.LEAK,
    title: 'Visitors land on product pages that are no longer for sale',
    lifecycleStage: 'landing_content',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.CURRENT_STATE,
    plannedPhase: 3,
    plannedFindingType: 'traffic_to_unavailable_products',
    matches: [full('traffic_to_unavailable_products'), partial('products_unpublished_or_unavailable')],
    limitations: 'Landing sessions over 28 days (at least 10) on /products/<handle> where no active product has that handle and no URL redirect exists for the path. Product status is today\'s, so a replay may count a product archived after the window.',
    sql: String.raw`WITH ${FUNNEL_WINDOW}, lp_days AS (
  SELECT count(DISTINCT f.day)::int AS days
  FROM w JOIN funnel_daily_snapshots f
    ON f.store_id = $1::uuid AND f.dimension = 'landing_page_path' AND f.day >= w.start_day AND f.day < w.end_day
), lph AS (
  SELECT lower(substring(f.dimension_value FROM '^/products/([^/?#]+)')) AS handle,
         sum(f.sessions)::int AS sessions, sum(f.cart_sessions)::int AS carts
  FROM w JOIN funnel_daily_snapshots f
    ON f.store_id = $1::uuid AND f.dimension = 'landing_page_path' AND f.day >= w.start_day AND f.day < w.end_day
  WHERE f.dimension_value LIKE '/products/%'
  GROUP BY 1
), dead AS (
  SELECT lph.handle, lph.sessions, lph.carts, p.status AS product_status
  FROM lph
  LEFT JOIN LATERAL (
    SELECT pr.status FROM products pr
    WHERE pr.store_id = $1::uuid AND lower(pr.slug) = lph.handle
    ORDER BY (pr.status = 'active') DESC LIMIT 1
  ) p ON true
  WHERE lph.handle IS NOT NULL AND (p.status IS NULL OR p.status <> 'active')
    AND NOT EXISTS (
      SELECT 1 FROM commerce_resource_records r
      WHERE r.store_id = $1::uuid AND r.resource_id = 'content.redirects' AND r.active
        AND lower(r.payload->>'path') = '/products/' || lph.handle)
)
SELECT coalesce(lp_days.days >= 21 AND (SELECT coalesce(sum(sessions), 0) FROM dead) >= 10, false) AS present,
       (lp_days.days >= 21) AS sufficient,
       w.start_day::text AS window_start, w.end_day::text AS window_end, lp_days.days AS landing_days_covered,
       (SELECT count(*) FROM dead)::int AS unavailable_handles,
       (SELECT coalesce(sum(sessions), 0) FROM dead)::int AS unavailable_sessions,
       (SELECT count(*) FROM dead WHERE product_status IS NULL)::int AS missing_handles,
       coalesce((SELECT json_agg(json_build_object('handle', left(handle, 120), 'sessions', sessions, 'status', coalesce(product_status, 'missing')) ORDER BY sessions DESC)
                 FROM (SELECT * FROM dead ORDER BY sessions DESC LIMIT 5) top), '[]'::json) AS top_handles
FROM w, lp_days`,
    money: () => null,
    summary: (m) => `${m.unavailable_sessions} landing sessions over 28 days went to ${m.unavailable_handles} product pages that are not active and have no redirect.`,
  },
  // ----------------------------------------------------------------- product
  {
    id: 'empty_product_descriptions',
    version: 1,
    kind: KINDS.LEAK,
    title: 'Many active products have no real description',
    lifecycleStage: 'product',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.CURRENT_STATE,
    plannedPhase: 4,
    plannedFindingType: 'product_page_content_gap',
    matches: [full('product_page_content_gap', (evidence) => Number(evidence.thinDescriptionCount) >= 20)],
    limitations: 'Active top-level products whose description has under 80 characters of text after removing HTML: at least 20 products and 20% of the catalogue. Landing traffic on those pages is reported as weight, not as a condition.',
    sql: String.raw`WITH ${FUNNEL_WINDOW}, p AS (
  SELECT lower(slug) AS handle,
         length(btrim(regexp_replace(regexp_replace(coalesce(description, ''), '<[^>]*>', ' ', 'g'), '\s+', ' ', 'g'))) AS text_len
  FROM products
  WHERE store_id = $1::uuid AND status = 'active' AND parent_external_id IS NULL
), lp AS (
  SELECT lower(substring(f.dimension_value FROM '^/products/([^/?#]+)')) AS handle, sum(f.sessions)::int AS sessions
  FROM w JOIN funnel_daily_snapshots f
    ON f.store_id = $1::uuid AND f.dimension = 'landing_page_path' AND f.day >= w.start_day AND f.day < w.end_day
  WHERE f.dimension_value LIKE '/products/%'
  GROUP BY 1
), agg AS (
  SELECT count(*)::int AS active_products,
         count(*) FILTER (WHERE text_len < 80)::int AS thin_products,
         count(*) FILTER (WHERE text_len = 0)::int AS empty_products
  FROM p
)
SELECT coalesce(agg.thin_products >= 20 AND agg.thin_products::float8 / nullif(agg.active_products, 0) >= 0.20, false) AS present,
       (agg.active_products >= 20) AS sufficient,
       agg.active_products, agg.thin_products, agg.empty_products,
       round(coalesce(agg.thin_products::numeric / nullif(agg.active_products, 0), 0), 4)::float8 AS thin_share,
       coalesce((SELECT sum(lp.sessions) FROM lp JOIN p ON p.handle = lp.handle WHERE p.text_len < 80), 0)::int AS thin_page_landing_sessions,
       coalesce((SELECT sum(lp.sessions) FROM lp), 0)::int AS product_page_landing_sessions
FROM agg`,
    money: () => null,
    summary: (m) => `${m.thin_products} of ${m.active_products} active products (${Math.round(m.thin_share * 100)}%) have under 80 characters of description; ${m.empty_products} have none.`,
  },
  // --------------------------------------------------------------- inventory
  {
    id: 'inventory_stockouts',
    version: 1,
    kind: KINDS.LEAK,
    title: 'Active products with tracked stock are sold out',
    lifecycleStage: 'inventory',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.CURRENT_STATE,
    plannedPhase: null,
    matches: [full('inventory_stockouts')],
    limitations: 'Tracked, shippable variants of active products with a known available quantity at or below zero at every active location. Stock is today\'s; there is no stock history.',
    sql: String.raw`WITH items AS (
  SELECT external_id FROM inventory_items
  WHERE store_id = $1::uuid AND tracked IS TRUE AND requires_shipping IS TRUE
), v AS (
  SELECT pv.inventory_item_external_id AS item_id, p.external_id AS product_id, p.name
  FROM product_variants pv
  JOIN products p ON p.store_id = pv.store_id AND p.external_id = pv.product_external_id AND p.status = 'active'
  WHERE pv.store_id = $1::uuid AND pv.inventory_item_external_id IN (SELECT external_id FROM items)
), lv AS (
  SELECT l.inventory_item_external_id AS item_id,
         CASE WHEN l.quantities->>'available' ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (l.quantities->>'available')::numeric END AS available
  FROM inventory_levels l
  LEFT JOIN locations loc ON loc.store_id = l.store_id AND loc.external_id = l.location_external_id
  WHERE l.store_id = $1::uuid AND loc.is_active IS DISTINCT FROM false
), per AS (
  SELECT item_id, count(available)::int AS known, count(*) FILTER (WHERE available > 0)::int AS positive
  FROM lv GROUP BY item_id
), oos AS (
  SELECT DISTINCT v.item_id, v.product_id, v.name FROM v JOIN per ON per.item_id = v.item_id
  WHERE per.known > 0 AND per.positive = 0
)
SELECT coalesce((SELECT count(*) FROM oos) > 0, false) AS present,
       EXISTS (SELECT 1 FROM per) AS sufficient,
       $2::timestamptz::text AS current_state_read_at_or_after,
       (SELECT count(DISTINCT item_id) FROM v)::int AS tracked_variants,
       (SELECT count(DISTINCT item_id) FROM oos)::int AS out_of_stock_variants,
       (SELECT count(DISTINCT product_id) FROM oos)::int AS affected_products,
       coalesce((SELECT json_agg(left(name, 120)) FROM (SELECT DISTINCT name FROM oos ORDER BY name LIMIT 5) s), '[]'::json) AS sample_products`,
    money: () => null,
    summary: (m) => `${m.out_of_stock_variants} tracked variants across ${m.affected_products} active products are out of stock everywhere.`,
  },
  // ------------------------------------------------------- pricing/discounts
  {
    id: 'discount_dependence',
    version: 1,
    kind: KINDS.LEAK,
    title: 'Most orders only happen with a discount',
    lifecycleStage: 'pricing_discounts',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.POINT_IN_TIME,
    plannedPhase: 3,
    plannedFindingType: 'discount_dependence',
    matches: [full('discount_dependence')],
    limitations: 'At least 60% of at least 10 live orders over 60 days carried a discount. The money figure is the recorded discount given away, not a loss estimate. Codes used once are grouped so per-customer codes are never stored.',
    sql: String.raw`WITH o AS (
  SELECT o.total, o.discount_amount, o.coupon_code, o.currency
  FROM orders o
  WHERE o.store_id = $1::uuid AND o.ordered_at >= $2::timestamptz - interval '60 days' AND o.ordered_at < $2::timestamptz
    AND ${LIVE_ORDER}
), agg AS (
  SELECT count(*)::int AS orders,
         count(*) FILTER (WHERE discount_amount > 0)::int AS discounted,
         coalesce(sum(discount_amount) FILTER (WHERE discount_amount > 0), 0)::float8 AS discount_total,
         coalesce(sum(total), 0)::float8 AS revenue,
         count(DISTINCT currency)::int AS currencies, min(currency) AS currency
  FROM o
), codes AS (
  SELECT coalesce(coupon_code, '(automatic or unrecorded)') AS code, count(*)::int AS orders,
         round(sum(discount_amount)::numeric, 2)::float8 AS discount
  FROM o WHERE discount_amount > 0 GROUP BY 1
)
SELECT coalesce(agg.orders >= 10 AND agg.discounted::float8 / agg.orders >= 0.60, false) AS present,
       (agg.orders >= 10) AS sufficient,
       agg.orders, agg.discounted,
       round(coalesce(agg.discounted::numeric / nullif(agg.orders, 0), 0), 4)::float8 AS discounted_share,
       round(agg.discount_total::numeric, 2)::float8 AS discount_total,
       round(agg.revenue::numeric, 2)::float8 AS revenue,
       agg.currency, agg.currencies,
       coalesce((SELECT json_agg(json_build_object('code', code, 'orders', orders, 'discount', discount) ORDER BY orders DESC, code)
                 FROM (SELECT * FROM codes WHERE orders >= 2 OR code = '(automatic or unrecorded)' ORDER BY orders DESC LIMIT 5) top), '[]'::json) AS top_codes,
       coalesce((SELECT count(*) FROM codes WHERE orders < 2 AND code <> '(automatic or unrecorded)'), 0)::int AS single_use_codes
FROM agg`,
    money: (m) => recordedMoney(m.discount_total, m.currency, m.currencies, MONEY_BASIS.RECORDED_DISCOUNT_AMOUNT),
    summary: (m) => `${m.discounted} of ${m.orders} orders over 60 days used a discount, giving away ${m.discount_total} ${m.currency || ''}.`.trim(),
  },
  {
    id: 'zero_price_active_variants',
    version: 1,
    kind: KINDS.LEAK,
    title: 'Active products have variants priced at zero',
    lifecycleStage: 'pricing_discounts',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.CURRENT_STATE,
    plannedPhase: null,
    matches: [full('active_products_zero_price')],
    limitations: 'Variants with a recorded price of exactly 0 on active products. Prices are today\'s.',
    sql: String.raw`SELECT coalesce(count(*) > 0, false) AS present,
       true AS sufficient,
       $2::timestamptz::text AS current_state_read_at_or_after,
       count(*)::int AS zero_price_variants,
       count(DISTINCT p.external_id)::int AS zero_price_products
FROM product_variants pv
JOIN products p ON p.store_id = pv.store_id AND p.external_id = pv.product_external_id AND p.status = 'active'
WHERE pv.store_id = $1::uuid AND pv.price = 0`,
    money: () => null,
    summary: (m) => `${m.zero_price_variants} variants on ${m.zero_price_products} active products are priced at zero.`,
  },
  // ----------------------------------------------------------------- payment
  {
    id: 'payment_declines',
    version: 1,
    kind: KINDS.LEAK,
    title: 'Card payments are being declined',
    lifecycleStage: 'payment',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.POINT_IN_TIME,
    plannedPhase: 3,
    plannedFindingType: 'payment_decline_pattern',
    matches: [full('payment_decline_pattern'), full('abandonment_payment_failures')],
    limitations: 'At least 2 failed sale or authorization attempts over 60 days and at least 5% of attempts. Declines are often legitimate bank decisions; shoppers who gave up after a decline leave no order, so this undercounts.',
    sql: String.raw`WITH t AS (
  SELECT upper(kind) AS kind, upper(status) AS status, external_order_id, coalesce(gateway, 'unknown') AS gateway, error_code
  FROM order_transactions
  WHERE store_id = $1::uuid AND processed_at >= $2::timestamptz - interval '60 days' AND processed_at < $2::timestamptz
    AND upper(kind) IN ('SALE', 'AUTHORIZATION')
), agg AS (
  SELECT count(*)::int AS attempts,
         count(*) FILTER (WHERE status IN ('FAILURE', 'ERROR'))::int AS failed,
         count(DISTINCT external_order_id) FILTER (WHERE status IN ('FAILURE', 'ERROR'))::int AS orders_with_failure,
         count(DISTINCT external_order_id)::int AS orders_with_attempt
  FROM t
)
SELECT coalesce(agg.failed >= 2 AND agg.failed::float8 / nullif(agg.attempts, 0) >= 0.05, false) AS present,
       (agg.attempts >= 10) AS sufficient,
       agg.attempts, agg.failed, agg.orders_with_failure, agg.orders_with_attempt,
       round(coalesce(agg.failed::numeric / nullif(agg.attempts, 0), 0), 4)::float8 AS failure_share,
       coalesce((SELECT json_agg(json_build_object('code', code, 'count', n) ORDER BY n DESC)
                 FROM (SELECT coalesce(error_code, 'unrecorded') AS code, count(*)::int AS n FROM t
                       WHERE status IN ('FAILURE', 'ERROR') GROUP BY 1 ORDER BY 2 DESC LIMIT 5) e), '[]'::json) AS error_codes,
       coalesce((SELECT json_agg(json_build_object('gateway', gateway, 'failed', n) ORDER BY n DESC)
                 FROM (SELECT gateway, count(*)::int AS n FROM t
                       WHERE status IN ('FAILURE', 'ERROR') GROUP BY 1 ORDER BY 2 DESC LIMIT 5) g), '[]'::json) AS gateways
FROM agg`,
    money: () => null,
    summary: (m) => `${m.failed} of ${m.attempts} payment attempts over 60 days failed (${(m.error_codes || []).map((e) => `${e.code} x${e.count}`).join(', ')}).`,
  },
  // -------------------------------------------------------------- fulfilment
  {
    id: 'unfulfilled_orders_backlog',
    version: 1,
    kind: KINDS.LEAK,
    title: 'Paid orders are waiting more than 48 hours to be fulfilled',
    lifecycleStage: 'fulfilment',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.CURRENT_STATE,
    plannedPhase: null,
    matches: [full('unfulfilled_orders_backlog')],
    limitations: 'Live orders from the last 60 days placed more than 48 hours before as-of whose fulfilment status is unfulfilled, partial, in progress or on hold. Fulfilment status is today\'s. Digital-only orders that never need shipping can appear here.',
    sql: String.raw`SELECT coalesce(count(*) >= 1, false) AS present,
       EXISTS (SELECT 1 FROM store_sync_domain_states s
               WHERE s.store_id = $1::uuid AND s.domain = 'fulfillments' AND s.status = 'ok') AS sufficient,
       count(*)::int AS waiting_orders,
       coalesce(sum(o.total), 0)::float8 AS waiting_value,
       count(DISTINCT o.currency)::int AS currencies, min(o.currency) AS currency,
       coalesce(round(max(extract(epoch FROM ($2::timestamptz - o.ordered_at)) / 86400)::numeric, 1), 0)::float8 AS oldest_wait_days
FROM orders o
WHERE o.store_id = $1::uuid
  AND o.ordered_at >= $2::timestamptz - interval '60 days' AND o.ordered_at <= $2::timestamptz - interval '48 hours'
  AND upper(coalesce(o.display_fulfillment_status, '')) IN ('UNFULFILLED', 'PARTIALLY_FULFILLED', 'IN_PROGRESS', 'ON_HOLD')
  AND ${LIVE_ORDER}`,
    money: (m) => recordedMoney(m.waiting_value, m.currency, m.currencies, MONEY_BASIS.RECORDED_ORDER_VALUE),
    summary: (m) => `${m.waiting_orders} live orders have waited more than 48 hours for fulfilment (oldest ${m.oldest_wait_days} days).`,
  },
  // --------------------------------------------------------- refunds/returns
  {
    id: 'refund_rate_elevated',
    version: 1,
    kind: KINDS.LEAK,
    title: 'A tenth or more of revenue is being refunded',
    lifecycleStage: 'refunds_returns',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.POINT_IN_TIME,
    plannedPhase: 3,
    plannedFindingType: 'refund_rate_elevated',
    matches: [partial('refund_increase'), partial('refunds_concentrated_by_product')],
    limitations: 'Successful refund transactions over 60 days of at least 10% of the gross value of at least 10 live orders placed in the same 60 days.',
    sql: String.raw`WITH o AS (
  SELECT count(*)::int AS orders, coalesce(sum(o.total), 0)::float8 AS revenue,
         count(DISTINCT o.currency)::int AS currencies, min(o.currency) AS currency
  FROM orders o
  WHERE o.store_id = $1::uuid AND o.ordered_at >= $2::timestamptz - interval '60 days' AND o.ordered_at < $2::timestamptz
    AND ${LIVE_ORDER}
), r AS (
  SELECT count(*)::int AS refunds, coalesce(sum(abs(amount)), 0)::float8 AS refunded
  FROM order_transactions
  WHERE store_id = $1::uuid AND upper(kind) = 'REFUND' AND upper(status) IN ('SUCCESS', 'SUCCEEDED')
    AND processed_at >= $2::timestamptz - interval '60 days' AND processed_at < $2::timestamptz
)
SELECT coalesce(o.orders >= 10 AND o.revenue > 0 AND r.refunded >= 0.10 * o.revenue, false) AS present,
       (o.orders >= 10) AS sufficient,
       o.orders, round(o.revenue::numeric, 2)::float8 AS revenue, r.refunds, round(r.refunded::numeric, 2)::float8 AS refunded,
       round(coalesce(r.refunded::numeric / nullif(o.revenue, 0)::numeric, 0), 4)::float8 AS refund_share,
       o.currency, o.currencies
FROM o, r`,
    money: (m) => recordedMoney(m.refunded, m.currency, m.currencies, MONEY_BASIS.RECORDED_REFUND_AMOUNT),
    summary: (m) => `${m.refunds} refunds over 60 days returned ${m.refunded} of ${m.revenue} ${m.currency || ''} in order value.`.trim(),
  },
  // ------------------------------------------------------------ trust/policy
  {
    id: 'refund_policy_omits_digital_goods',
    version: 1,
    kind: KINDS.LEAK,
    title: 'The refund policy never mentions digital goods, but much of the catalogue is digital',
    lifecycleStage: 'trust_policy',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.CURRENT_STATE,
    plannedPhase: 3,
    plannedFindingType: 'policy_catalogue_mismatch',
    matches: [full('policy_catalogue_mismatch')],
    limitations: 'At least 20% of variants of active products need no shipping (digital or downloadable) and the refund policy contains no digital, e-book, download or electronic wording. Buyers of digital items cannot tell whether they can get a refund.',
    sql: String.raw`WITH pol AS (
  SELECT payload->>'body' AS body FROM commerce_resource_records
  WHERE store_id = $1::uuid AND resource_id = 'shop.policies' AND active AND upper(payload->>'type') = 'REFUND_POLICY'
    AND length(coalesce(payload->>'body', '')) > 0
  ORDER BY synced_at DESC
  LIMIT 1
), v AS (
  SELECT coalesce(pv.requires_shipping, ii.requires_shipping) AS requires_shipping
  FROM product_variants pv
  JOIN products p ON p.store_id = pv.store_id AND p.external_id = pv.product_external_id AND p.status = 'active'
  LEFT JOIN inventory_items ii ON ii.store_id = pv.store_id AND ii.external_id = pv.inventory_item_external_id
  WHERE pv.store_id = $1::uuid AND coalesce(pv.requires_shipping, ii.requires_shipping) IS NOT NULL
), agg AS (
  SELECT count(*)::int AS variants, count(*) FILTER (WHERE requires_shipping IS FALSE)::int AS digital_variants FROM v
)
SELECT coalesce(EXISTS (SELECT 1 FROM pol) AND agg.variants >= 20
         AND agg.digital_variants::float8 / agg.variants >= 0.20
         AND NOT ((SELECT body FROM pol) ~* '(digital|e-?books?|download|electronic|pdf|epub|audiobook)'), false) AS present,
       (EXISTS (SELECT 1 FROM pol) AND agg.variants >= 20) AS sufficient,
       $2::timestamptz::text AS current_state_read_at_or_after,
       agg.variants AS active_variants_with_shipping_flag,
       agg.digital_variants,
       round(coalesce(agg.digital_variants::numeric / nullif(agg.variants, 0), 0), 4)::float8 AS digital_share,
       coalesce((SELECT body FROM pol) ~* '(digital|e-?books?|download|electronic|pdf|epub|audiobook)', false) AS policy_mentions_digital,
       coalesce((SELECT length(body) FROM pol), 0)::int AS policy_length
FROM agg`,
    money: () => null,
    summary: (m) => `${m.digital_variants} of ${m.active_variants_with_shipping_flag} active variants need no shipping; the refund policy ${m.policy_mentions_digital ? 'mentions' : 'never mentions'} digital goods.`,
  },
  // ----------------------------------------------------- Revluma data integrity
  {
    id: 'integrity_shipping_amount_not_captured',
    version: 1,
    kind: KINDS.DATA_INTEGRITY,
    title: 'Shipping amounts are not being recorded on orders',
    lifecycleStage: 'data_integrity',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.POINT_IN_TIME,
    plannedPhase: 1,
    matches: [],
    limitations: 'At least 90% of at least 5 live orders over 90 days have no recorded shipping amount (null, not zero). Shipping-cost detectors cannot run without it.',
    sql: String.raw`SELECT coalesce(count(*) >= 5 AND count(*) FILTER (WHERE o.shipping_amount IS NULL)::float8 / count(*) >= 0.90, false) AS present,
       (count(*) >= 5) AS sufficient,
       count(*)::int AS orders,
       count(*) FILTER (WHERE o.shipping_amount IS NULL)::int AS orders_without_shipping_amount
FROM orders o
WHERE o.store_id = $1::uuid AND o.ordered_at >= $2::timestamptz - interval '90 days' AND o.ordered_at < $2::timestamptz
  AND ${LIVE_ORDER}`,
    money: () => null,
    summary: (m) => `${m.orders_without_shipping_amount} of ${m.orders} orders over 90 days have no recorded shipping amount.`,
  },
  {
    id: 'integrity_abandoned_checkout_state',
    version: 1,
    kind: KINDS.DATA_INTEGRITY,
    title: 'The checkout sync marks every checkout it just retrieved as no longer available',
    lifecycleStage: 'data_integrity',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.CURRENT_STATE,
    plannedPhase: 1,
    matches: [],
    limitations: 'The latest successful abandoned-checkout sync discovered checkouts and marked at least as many as unavailable. Detectors that read only available checkouts then see none.',
    sql: String.raw`SELECT coalesce(s.records_discovered > 0
         AND coalesce((s.checkpoint->>'source_unavailable')::int, 0) >= s.records_discovered, false) AS present,
       coalesce(s.status = 'ok', false) AS sufficient,
       $2::timestamptz::text AS current_state_read_at_or_after,
       s.records_discovered AS discovered,
       coalesce((s.checkpoint->>'source_unavailable')::int, 0) AS marked_unavailable,
       s.last_succeeded_at::text AS last_succeeded_at
FROM (SELECT 1) one
LEFT JOIN store_sync_domain_states s ON s.store_id = $1::uuid AND s.domain = 'abandoned_checkouts'`,
    money: () => null,
    summary: (m) => `The last checkout sync discovered ${m.discovered} checkouts and marked ${m.marked_unavailable} unavailable.`,
  },
  {
    id: 'integrity_refund_transactions_unread',
    version: 1,
    kind: KINDS.DATA_INTEGRITY,
    title: 'Refund transactions are stored in a form the refund detector does not read',
    lifecycleStage: 'data_integrity',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.POINT_IN_TIME,
    plannedPhase: 1,
    matches: [],
    limitations: 'Successful refund transactions over 365 days (any letter case) exist, but fewer of them match the exact kind and status values the refund detector filters on (REFUND/refund with SUCCESS, SUCCEEDED or their lower case). Until the Phase 0 fix the detector read lower case only while the order sync stores upper case.',
    sql: String.raw`SELECT coalesce(count(*) FILTER (WHERE upper(kind) = 'REFUND' AND upper(status) IN ('SUCCESS', 'SUCCEEDED')) > 0
         AND count(*) FILTER (WHERE kind IN ('REFUND', 'refund') AND status IN ('SUCCESS', 'SUCCEEDED', 'success', 'succeeded'))
           < count(*) FILTER (WHERE upper(kind) = 'REFUND' AND upper(status) IN ('SUCCESS', 'SUCCEEDED')), false) AS present,
       true AS sufficient,
       count(*) FILTER (WHERE upper(kind) = 'REFUND' AND upper(status) IN ('SUCCESS', 'SUCCEEDED'))::int AS refund_transactions,
       count(*) FILTER (WHERE kind IN ('REFUND', 'refund') AND status IN ('SUCCESS', 'SUCCEEDED', 'success', 'succeeded'))::int AS readable_by_detector
FROM order_transactions
WHERE store_id = $1::uuid AND processed_at >= $2::timestamptz - interval '365 days' AND processed_at < $2::timestamptz`,
    money: () => null,
    summary: (m) => `${m.readable_by_detector} of ${m.refund_transactions} successful refund transactions match what the refund detector reads.`,
  },
  // Phase 5 pixel probes. Independent of the detectors: an alert counts once
  // per checkout (its hashed token, or its pixel session when Shopify sent the
  // alert without one). Sufficient = the pixel recorded checkouts in the window.
  {
    id: 'pixel_discount_code_refused',
    version: 1,
    kind: KINDS.LEAK,
    title: 'One of the store\'s own discount codes is refused at checkout',
    lifecycleStage: 'pricing_discounts',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.POINT_IN_TIME,
    plannedPhase: 5,
    plannedFindingType: 'discount_code_rejected',
    matches: [full('discount_code_rejected')],
    limitations: 'Counts only codes that match the store\'s own synced discount codes (the pixel keeps no other typed value), in checkouts by shoppers who allowed analytics, over the 28 days before as-of. The code itself is not returned.',
    sql: String.raw`WITH a AS (
  SELECT upper(e.payload->>'discount_code') AS code,
         coalesce(e.payload->>'checkout_token_hash', 'session:' || e.session_id) AS checkout_key
  FROM events e
  WHERE e.store_id = $1::uuid AND e.source = 'web_pixel' AND e.event_type = 'CHECKOUT_ALERT'
    AND upper(e.payload->>'alert_type') = 'DISCOUNT_ERROR' AND e.payload->>'discount_code' IS NOT NULL
    AND e.created_at >= $2::timestamptz - interval '28 days' AND e.created_at < $2::timestamptz
), per_code AS (
  SELECT code, count(DISTINCT checkout_key)::int AS checkouts FROM a GROUP BY code
), started AS (
  SELECT count(DISTINCT e.payload->>'checkout_token_hash')::int AS checkouts
  FROM events e
  WHERE e.store_id = $1::uuid AND e.source = 'web_pixel' AND e.event_type = 'CHECKOUT_STARTED'
    AND e.created_at >= $2::timestamptz - interval '28 days' AND e.created_at < $2::timestamptz
)
SELECT coalesce((SELECT max(checkouts) FROM per_code), 0) >= 3 AS present,
       (SELECT checkouts FROM started) >= 3 AS sufficient,
       (SELECT checkouts FROM started) AS pixel_checkouts,
       (SELECT count(*)::int FROM per_code) AS store_codes_refused,
       coalesce((SELECT max(checkouts) FROM per_code), 0)::int AS top_code_checkouts`,
    money: () => null,
    summary: (m) => `${m.store_codes_refused} of the store's own codes were refused; the most refused in ${m.top_code_checkouts} checkouts (pixel saw ${m.pixel_checkouts} checkouts in 28 days).`,
  },
  {
    id: 'pixel_checkout_error_recurring',
    version: 1,
    kind: KINDS.LEAK,
    title: 'The same store-side checkout error is shown in several checkouts',
    lifecycleStage: 'checkout',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.POINT_IN_TIME,
    plannedPhase: 5,
    plannedFindingType: 'checkout_error_recurring',
    matches: [full('checkout_error_recurring'), partial('abandonment_checkout_errors')],
    limitations: 'Store-side alerts only (checkout, delivery, inventory and merchandise errors) and checkout extension errors; shopper input errors such as a mistyped email are not counted. Shoppers who declined analytics are not observed.',
    sql: String.raw`WITH a AS (
  SELECT CASE WHEN e.event_type = 'CHECKOUT_EXTENSION_ERROR' THEN 'EXTENSION_ERROR' ELSE upper(e.payload->>'alert_type') END AS error_type,
         coalesce(e.payload->>'alert_message', e.payload->>'extension_name', '') AS error_text,
         coalesce(e.payload->>'checkout_token_hash', 'session:' || e.session_id) AS checkout_key
  FROM events e
  WHERE e.store_id = $1::uuid AND e.source = 'web_pixel'
    AND (e.event_type = 'CHECKOUT_EXTENSION_ERROR'
      OR (e.event_type = 'CHECKOUT_ALERT' AND upper(e.payload->>'alert_type') IN ('CHECKOUT_ERROR', 'DELIVERY_ERROR', 'INVENTORY_ERROR', 'MERCHANDISE_ERROR')))
    AND e.created_at >= $2::timestamptz - interval '28 days' AND e.created_at < $2::timestamptz
), per_error AS (
  SELECT error_type, error_text, count(DISTINCT checkout_key)::int AS checkouts FROM a GROUP BY error_type, error_text
), started AS (
  SELECT count(DISTINCT e.payload->>'checkout_token_hash')::int AS checkouts
  FROM events e
  WHERE e.store_id = $1::uuid AND e.source = 'web_pixel' AND e.event_type = 'CHECKOUT_STARTED'
    AND e.created_at >= $2::timestamptz - interval '28 days' AND e.created_at < $2::timestamptz
)
SELECT coalesce((SELECT max(checkouts) FROM per_error), 0) >= 3 AS present,
       (SELECT checkouts FROM started) >= 3 AS sufficient,
       (SELECT checkouts FROM started) AS pixel_checkouts,
       (SELECT count(*)::int FROM per_error) AS distinct_errors,
       coalesce((SELECT max(checkouts) FROM per_error), 0)::int AS top_error_checkouts,
       (SELECT error_type FROM per_error ORDER BY checkouts DESC, error_type LIMIT 1) AS top_error_type`,
    money: () => null,
    summary: (m) => `${m.distinct_errors} distinct store-side checkout errors; the most frequent (${m.top_error_type || 'none'}) in ${m.top_error_checkouts} checkouts (pixel saw ${m.pixel_checkouts} checkouts in 28 days).`,
  },
  {
    id: 'integrity_pixel_not_live',
    version: 1,
    kind: KINDS.DATA_INTEGRITY,
    title: 'The Revluma pixel is not sending events',
    lifecycleStage: 'data_integrity',
    certainty: CERTAINTY.DETERMINISTIC,
    fidelity: FIDELITY.POINT_IN_TIME,
    plannedPhase: 5,
    matches: [partial('pixel_tracking_gap')],
    limitations: 'No pixel event recorded in the 7 days before as-of. Every pixel-fed detector (checkout steps, errors, searches) is dormant until it is live.',
    sql: String.raw`SELECT NOT EXISTS (
         SELECT 1 FROM store_pixel_connections c
         WHERE c.store_id = $1::uuid AND c.last_event_at IS NOT NULL
           AND c.last_event_at >= $2::timestamptz - interval '7 days' AND c.last_event_at < $2::timestamptz + interval '1 minute') AS present,
       true AS sufficient,
       (SELECT c.status FROM store_pixel_connections c WHERE c.store_id = $1::uuid) AS connection_status,
       (SELECT c.last_event_at::text FROM store_pixel_connections c WHERE c.store_id = $1::uuid) AS last_event_at`,
    money: () => null,
    summary: (m) => `Pixel connection status: ${m.connection_status || 'not installed'}; last event: ${m.last_event_at || 'never'}.`,
  },
];

const PROBE_BY_ID = new Map(PROBES.map((probe) => [probe.id, probe]));

function getProbe(id) {
  return PROBE_BY_ID.get(id) || null;
}

function listProbes() {
  return PROBES.slice();
}

/** Public description of a probe (no functions), for APIs and documents. */
function describeProbe(probe) {
  return {
    id: probe.id,
    version: probe.version,
    kind: probe.kind,
    title: probe.title,
    lifecycle_stage: probe.lifecycleStage,
    certainty: probe.certainty,
    fidelity: probe.fidelity,
    planned_phase: probe.plannedPhase ?? null,
    planned_finding_type: probe.plannedFindingType ?? null,
    full_coverage_types: fullTypes(probe),
    partial_coverage_types: partialTypes(probe),
    limitations: probe.limitations,
    sql: probe.sql,
  };
}

// Every finding type the engine and funnel detectors can emit. Only the type
// names are shared with the detectors; no detection logic is.
const { TYPES: ENGINE_TYPES } = require('../intelligenceFindingsEngine');
const { FUNNEL_FINDING_TYPES } = require('../funnelFindingContract');
const { LEAK_FINDING_TYPES } = require('../leakDetectorContract');

const KNOWN_FINDING_TYPES = Object.freeze([...new Set([...Object.values(ENGINE_TYPES), ...FUNNEL_FINDING_TYPES, ...LEAK_FINDING_TYPES])]);

const typesFor = (probe, coverage) => [...new Set((probe.matches || []).filter((m) => m.coverage === coverage).map((m) => m.type))];
const fullTypes = (probe) => typesFor(probe, 'full');
const partialTypes = (probe) => typesFor(probe, 'partial');

module.exports = {
  PROBE_SET_VERSION,
  KINDS,
  CERTAINTY,
  FIDELITY,
  STAGES,
  MONEY_BASIS,
  KNOWN_FINDING_TYPES,
  listProbes,
  getProbe,
  describeProbe,
  fullTypes,
  partialTypes,
};
