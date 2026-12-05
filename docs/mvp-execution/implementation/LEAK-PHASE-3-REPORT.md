# Leak program, Phase 3 report: detector wave A (deterministic "broken things")

Plan: [revenue-leak-program.md](../revenue-leak-program.md) §4, Phase 3. Decision: REV-DEC-0040 (detector wave A).

Status: **COMPLETE.** All four exit gates (3.1 to 3.4) pass. Gate 3.4 passes against the synced production data and against Shopify Admin: the founder's Admin spot-check on 2026-12-05 matched every value (see *Shopify Admin spot-check*). PR #632 merged as `91a2e11` on 2026-12-05 with all 7 CI checks green. It was deployed on Render (`revluma-backend-lqve`) and the pilot's findings were re-detected at 07:58 UTC on 2026-12-05. The hand check found one wording defect in `broken_internal_links` (an inflated redirect-chain count). It was fixed and deployed in PR #634 (see *Post-deploy fix*); the corrected count is verified in production.

## What shipped

13 new finding types, one pure analysis function and one detector each (`Backend/src/services/leakWaveADetectors.js`). They are orchestrated per store by `leakWaveAService.js` (aggregator section H) and described by `leakDetectorContract.js` (certification, bounded evidence keys, observations, limitations, recommendations).

| Plan row | Finding type | Rule (thresholds in `RULES`) | Money (contract v2) |
|---|---|---|---|
| Abandoned-checkout recovery not working | `abandoned_checkout_recovery_gap` | Checkouts abandoned 90 → 3 days ago; converted = completed, recovered, an order with its checkout token/id, or the same customer ordering within 14 days. ≥ 10 with a known customer and < 5% converted. | Recorded unconverted cart value of known-customer checkouts (`recorded_unrecovered_checkout_value_v1`, `conversion_loss`), an upper bound |
| Payment declines by gateway and code; outage spike | `payment_decline_pattern` | Sale/authorization attempts in 60 days: ≥ 10 attempts, ≥ 2 failed, ≥ 5% failed. Spike day: ≥ 3 failures and ≥ 50% of that day's attempts. | Non-money |
| Demand-weighted stockouts | `demand_weighted_stockouts` | Tracked physical variants out of stock everywhere (same set as `inventory_stockouts`) that sold ≥ 2 units in 60 days. | Recorded 60-day sales of those variants (`recorded_out_of_stock_variant_sales_v1`, `conversion_loss`) |
| High-risk orders fulfilled | `high_risk_orders_fulfilled` | Shopify risk recommendation CANCEL or a HIGH assessment, order (partly) fulfilled, 60 days. | Recorded order value (`recorded_high_risk_order_value_v1`, `chargeback_exposure`) |
| Late fulfilment against the promise | `late_fulfillment_against_promise` | Longest processing promise in business days parsed from the shipping policy (processing/dispatch sentences only). Orders fulfilled later than that: ≥ 5 fulfilled, ≥ 2 late, ≥ 10% late. | Non-money |
| Policy mismatch | `policy_catalogue_mismatch` | Refund policy has no digital wording while ≥ 20% of ≥ 20 active variants need no shipping. | Non-money |
| Missing policies | `store_policies_missing` | Refund, privacy, terms; shipping when any variant needs shipping. | Non-money |
| Dead URLs | `traffic_to_unavailable_products` | ≥ 10 landing sessions over 28 reported days (≥ 21 covered) on `/products/<handle>` with no active product and no redirect. | Non-money |
| Redirect chains, links to removed products | `broken_internal_links` | Redirects followed hop by hop (stopping at pages that resolve) that end on a product not for sale, redirect loops, and page/article links to unavailable products; ≥ 3 in total. | Non-money |
| Discount leakage: dependence, depth | `discount_dependence` | ≥ 60% of ≥ 10 live orders in 60 days carry a discount; reports average depth, top code, automatic discounts. | Recorded discount (`recorded_discount_amount_v1`, `discount_given`) |
| Discount leakage: code-volume spike | `discount_code_volume_spike` | A code used ≥ 5 times in 7 days and ≥ 3× its previous 8-week weekly average. | Recorded discount of that code (`discount_given`) |
| Refunds by product | `refunds_concentrated_by_product` | A product with ≥ 3 refunded units and a ≥ 20% unit refund rate over 90 days. | Recorded refund amount (`recorded_product_refund_amount_v1`, `refund_excess`) |
| Theme change, then conversion drop | `theme_change_conversion_drop` (statistical) | Live theme's last change; ≥ 7 full days after, 14 before, ≥ 300 sessions per arm, z ≥ 2.58, relative drop ≥ 20%, Newcombe lower bound > 0. | Non-money |

Three plan rows cannot run on the data Revluma reads today. They are declared as detectors whose contract is never met, so they always report **cannot_assess**, never "nothing found":

| Plan row | Type | Missing data |
|---|---|---|
| Shipping zone gap | `shipping_zone_gap` | Only the number of zone countries per delivery profile is synced, not the list. |
| Disputes and chargebacks | `payment_disputes` | Shopify Payments disputes are not synced. |
| Shipping cost shock (recorded) | `recorded_shipping_cost_shock` | `abandoned_carts.shipping_amount` is NULL for all 48 pilot carts. The pixel-based comparison (`abandonment_shipping_cost_shock`, Phase 2) stays. |

## Acceptance

| Gate | Check | Result | Evidence |
|---|---|---|---|
| 3.1 | Every detector has unit tests, a data contract and v2 money and certainty fields | **PASS** | Tests: `leakWaveADetectors.test.js` (23: each detector's threshold, the fail-closed paths, guardrail wording and a valid contract), `leakWaveAService.test.js` (6: freshness gating, certified-order gating, cleared only on fresh data, per-detector failure isolation, theme comparison), `leakDetectorContract.test.js` (4: certification, priority projection, recommendations, bounded merchant context), and a wave A case in `detectorContracts.test.js`. Data contracts: 16 entries in `leakProgram/detectorContracts.js` (13 types + 3 cannot_assess). The 8 order-reading types require `order_coverage_certified`. Contract v2: 36 types in the JS builder and the Python mirror, 5 new methods, 2 new overlap groups. Golden: 49 validator cases (4 new), regenerated by `gen_finding_contract_golden.py`; samples: 39. CI on #632: `Backend test suite`, `backend`, `python-regressions`, the Prisma/financial regressions and the dashboard build all passed. |
| 3.2 | Replay on Casa Carlini detects every ground-truth entry wave A covers | **PASS: 5/5.** GT-02, GT-10, GT-13, GT-14 and GT-16 are each fully detected. Overall full detection goes from 3/16 to **8/16** (plus 1 partial). | Probe set v2 adds `full` matchers for the 5 entries (measurement SQL unchanged) and a partial matcher on `refund_rate_elevated`. Production findings at 07:58 UTC: see the table below. The probe figures and the findings agree exactly: 45 checkouts / 0 converted / 642.30 USD; 8 handles / 20 sessions; 23 of 29 orders / 319.79 USD / SWALLOWS40; 2 of 31 attempts / DO_NOT_HONOR; 61.24% digital. |
| 3.3 | Deterministic precision ≥ 95% on replay, each flag hand-checked | **PASS: 10/10 (100%).** The 7 new and the 3 existing deterministic findings are true. | Hand checks (read-only SQL, 2026-12-04/05) are listed under *Hand check*. Two new findings have no ground-truth probe, so the harness scores them `unassessable`; both were checked by hand and are true. One description sentence was not (the chain count) and is fixed. |
| 3.4 | In production after deploy, Casa Carlini shows the new findings with correct dollars | **PASS** (synced data and Shopify Admin spot-check) | 7 new findings open at 07:58 UTC. Dollars: 642.30 (recovery gap) and 319.79 (discount) equal the recorded values in the synced tables and the ground-truth probes. Money at risk is **1,629.56 USD**: 642.30 `conversion_loss` (the 20.13 open-checkout finding overlaps and is not counted again) + 667.47 `unfulfilled_order_value` + 319.79 `discount_given`. It was 687.60 after Phase 2. |

### Production findings (pilot, 2026-12-05 07:58 UTC)

| Finding | Title | Money |
|---|---|---|
| `abandoned_checkout_recovery_gap` (high) | 45 abandoned checkouts with a known customer did not turn into an order | 642.30 USD |
| `discount_dependence` (medium) | 79% of orders in the last 60 days used a discount | 319.79 USD |
| `payment_decline_pattern` (medium) | 6.5% of card payment attempts failed in the last 60 days | — |
| `policy_catalogue_mismatch` (medium) | The refund policy does not mention digital items, but much of the catalogue is digital | — |
| `traffic_to_unavailable_products` (medium) | 20 visits landed on product pages that are not for sale | — |
| `late_fulfillment_against_promise` (high) | 7 orders shipped later than the shipping policy promises | — |
| `broken_internal_links` (medium) | 303 redirects and links send visitors to pages that cannot sell | — |

No finding (cleared or not assessable): `store_policies_missing` (all 4 policies set), `high_risk_orders_fulfilled` (all 29 assessments ACCEPT), `refunds_concentrated_by_product` (3 refunds, at most 1 unit per product), `demand_weighted_stockouts` (the 7 out-of-stock variants have no sales), `discount_code_volume_spike` (no code used in the last 7 days), `theme_change_conversion_drop` (the live theme changed on 2026-12-02; fewer than 7 full days after it, so cannot_assess).

### Hand check

| Finding | Check | Verdict |
|---|---|---|
| Recovery gap | 45 `abandonedCheckouts` rows in the window, all with a customer, all USD. None completed or recovered, no order carries their checkout token or id, and no same-customer order within 14 days. | True |
| Discount dependence | 23 of 29 live orders have `discount_amount > 0`; total 319.79 on 1,068.68; SWALLOWS40 on 9 orders. | True |
| Payment declines | 31 SALE/AUTHORIZATION attempts in 60 days, 2 `FAILURE` with `DO_NOT_HONOR`. | True |
| Policy mismatch | The refund policy (5,427 characters) has no digital, e-book, download, electronic or PDF wording; 61.24% of active variants need no shipping. | True |
| Unavailable products | 9 handles had landing sessions with no active product; 1 has a redirect, leaving 8 drafts with 20 sessions (9, 4, 2, 1×5) over 28 covered days. | True |
| Late fulfilment | The shipping policy says "Most orders ship within 2–3 business days … processing may take up to 4–5 business days". Parsed promise: 5. 19 orders fulfilled in 60 days; 7 took 8–18 business days (#1046, #1047, #1056–#1059, #1061). | True |
| Broken links | Every counted redirect ends on a draft or missing product, either directly or through other dead product URLs (which do redirect onward). No counted chain passes through a page that resolves. **But** the description said "2,662 redirects need more than one hop" and "Of 4,441 URL redirects": both counted redirects *from* live blog articles and the homepage, which Shopify never applies. | Headline true; description fixed |
| Existing: `abandoned_checkouts_open`, `inventory_stockouts`, `unfulfilled_orders_backlog` | Unchanged since Phase 2 (20.13 USD; 7 variants; 10 orders, 667.47 USD). | True |

## Post-deploy fix (PR #634, merged as `f042498`, deployed 2026-12-05)

`analyzeRedirects` treated only active product pages as pages that resolve. Shopify applies a redirect only when its path does not resolve, so a redirect from the homepage, a collection, a published page, a blog or a published article never fires, and a hop through such a page ends there. New `liveContentPaths` builds that set from the synced `collections`, `content.pages` and `content.blogs` (articles are complete on the pilot: `hasNextPage` false for all 5 blogs, 821 articles, 767 published). The description now reads "Of N URL redirects that can take effect". `collections` is added to the detector's freshness gate and data contract. New test: `redirects: hops stop at pages that resolve`.

Production after the deploy (pilot sync finished 08:09 UTC, findings re-detected 08:19:51 UTC):

| Evidence | Before (07:58) | After (08:19) |
|---|---|---|
| Redirects that can take effect | 4,441 | 4,439 |
| Multi-hop chains | 2,662 | **424** |
| Redirects ending on a product not for sale | 277 (111 products) | 277 (111 products) |
| Loops / content links | 24 / 2 | 24 / 2 |
| Headline | 303 | 303 |

Only the chain count was wrong, and the deploy fixed it. A separate read-only recursive SQL walk on the pilot, using the same rules (one entry per source path, store hosts stripped from targets, hops stop at pages that resolve), also gives **424** chains. Only one redirect starts on a published article, so the number of redirects that can take effect and the headline hardly change. The broken count looks only at where a redirect finally lands. A dead product URL with its own redirect is followed onward, as Shopify does, so a redirect counts only if it ends on a product not for sale. A direct read-only count agrees: 283 redirects point straight at a draft (131) or missing (152) product page that has no redirect of its own. That count does not leave out redirects from pages that resolve. The top target is `growth-more-for-less` (a draft, 7 redirects).

Correction to the PR #634 description: its estimate (1,025 redirects that can take effect, 272 broken, 43 chains, headline about 299) came from a faulty replica query and did not match production. The production figures above replace it.

## Shopify Admin spot-check (gate 3.4, merchant side)

On 2026-12-05 the founder compared these values, read from the synced production tables, with Shopify Admin for Casa Carlini. **All matched.** Times are UTC; Admin shows the store's time zone.

| Item | Revluma (synced) | Admin |
|---|---|---|
| Order #1046 | Ordered 2026-10-21, fulfilled 2026-11-05, 20.30 USD | Match |
| Order #1056 | Ordered 2026-11-06, fulfilled 2026-11-22, 51.95 USD | Match |
| Order #1061 | Ordered 2026-11-06, fulfilled 2026-12-03, 28.66 USD | Match |
| SWALLOWS40 | 9 orders (#1043 to #1045, #1056 to #1061), 2026-10-12 to 2026-11-06, 130.11 USD off | Match |
| DO_NOT_HONOR declines | 2 failed Shopify Payments authorizations on #1063, 2026-11-16 18:21 and 18:22, 43.98 USD each | Match |
| `pinochet-chile-s-dictatorship-of-fear` | Product status `draft` | Match |

## Deferred

- **Not covered in wave A:** discount stacking (orders store one code), return reasons (`order.returns` is empty on the pilot), menu links (menus are not synced), shipping zones, disputes, recorded shipping cost shock (see the cannot_assess table).
- **Order history gating.** The 8 order-reading detectors run only while `intelligence_order_coverage` holds a certified row. During a full resync that row is replaced, so those detectors pause (their findings stay open, never cleared) until the sync completes.
- **Two engine findings opened at 07:58 UTC**, `no_recent_orders` and `traffic_without_orders`. They are not from wave A and are accurate for the 14-day window (the last order was 2026-11-17).
- **Probes for the 2 unregistered findings** (late fulfilment, broken links) are candidates for the next register revision, so the harness can score them automatically.
- **Persisted replay record:** the scheduled `leak_replay_runs` row for the pilot, the daily money audit, the Render `shopify_order_money_fields_rejected` log check and the test store resync carry over from Phase 2.
