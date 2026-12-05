# Leak program, Phase 4 report: detector wave B (traffic, content, product and retention)

Plan: [revenue-leak-program.md](../revenue-leak-program.md) §4, Phase 4. Decision: REV-DEC-0042 (detector wave B).

Status: **COMPLETE.** Merged in PR #639 (`5a2721d`), deployed to Node (`node_build` `5a2721dcc5b7`) and Python (`build` `5a2721dcc5b7…`) on 2026-12-05. All four gates pass.

## What shipped

12 new finding types, each with one pure analysis function and one detector (`Backend/src/services/leakWaveBDetectors.js`). They are orchestrated per store by `leakWaveBService.js` (aggregator section I, after wave A) and described by `leakWaveBContract.js`, which `leakDetectorContract.js` merges. Every leak-contract consumer therefore sees wave B: certification, bounded evidence keys, observations, limitations, recommendations, priority projection and the Rev merchant context. None of the 12 states money (REV-DEC-0042 §1).

| Plan row | Finding type | Rule (thresholds in `RULES`) | Certainty and interval |
|---|---|---|---|
| Non-buying traffic segments | `non_buying_traffic` | Over 28 reported days (≥ 21 covered), sessions from countries classified non-buying over 8 weeks with no cart and no order: ≥ 300 sessions and ≥ 10% of all. | Deterministic |
| Real traffic decline, by source | `traffic_decline` | Average daily qualified sessions over the last 28 reported days ≤ 75% of the 28 before. Both windows ≥ 21 days, previous ≥ 1,000 sessions, whole interval below 1. Names the referrer that fell most. | Statistical: log ratio of daily means, delta-method 95% interval |
| Dead-end landing pages and search | `dead_end_traffic_source` | Referrer sources and non-content landing pages with ≥ 500 sessions, rest of store ≥ 20 carts, add-to-cart rate < ¼ of the rest, z ≥ 2.58, lower bound > 0. Blog and product landings are left to their own detectors. Up to 3 per store. | Statistical: Newcombe interval against the rest of the store |
| (re-tuned segment detector) | `device_conversion_gap` | Mobile ≥ 500 sessions, desktop ≥ 20 carts, mobile add-to-cart rate < ½ of desktop, z ≥ 2.58, lower bound > 0. | Statistical: Newcombe interval |
| (re-tuned stage detector) | `cart_to_checkout_drop` | ≥ 50 cart sessions, < 30% reached checkout (review line). | Statistical: Wilson interval; "a rate to watch" while the interval reaches the line |
| (re-tuned stage detector) | `store_conversion_low` | ≥ 1,000 qualified sessions, < 0.5% became orders (review line). | Statistical: Wilson interval |
| Content-to-commerce gap | `content_to_commerce_gap` | ≥ 300 sessions landing on blog articles, cart rate < 0.5%. Counts visited articles that link to no product for sale (product links come from the synced article bodies). | Deterministic |
| Product page leaks | `product_page_content_gap` | ≥ 20 and ≥ 20% of active top-level products under 80 characters of plain-text description, or without media. Weighted by landing sessions on those pages. | Deterministic |
| Price anomalies | `price_anomaly` | Active variants with a compare-at price below the price, or a price ≥ 10× off the median of their product type (types with ≥ 10 variants; gift cards excluded). Prices shown in the store currency. | Deterministic |
| Retention: one-and-done | `one_and_done_rate` | ≥ 50 buyers whose first order was 90 days to 12 months ago; ≥ 85% never ordered again (review line). | Statistical: Wilson interval |
| Retention: lapsing repeat buyers | `repeat_buyers_lapsing` | ≥ 10 and ≥ 20% of repeat buyers past twice their own median gap and ≥ 90 days. Shows their recorded past spend in the store currency. | Deterministic |
| Retention: cohort decay | `cohort_repeat_decline` | 90-day repeat rate of the latest matured 90-day cohort against the two before: ≥ 50 buyers each, z ≥ 2.58, relative drop ≥ 20%, lower bound > 0. | Statistical: Newcombe interval |

The three retention detectors read orders only under certified order coverage. One plan row cannot run on today's data and always reports **cannot_assess**:

| Plan row | Type | Missing data |
|---|---|---|
| High-view products with low add-to-cart | `product_view_to_cart_gap` | ShopifyQL has no product-level views or adds. Waits for the Web Pixel (Phase 5). *Phase 5: now a live detector on pixel events (REV-DEC-0043).* |

Integration: finding contract v2 (JS builder and Python mirror) now has 48 types, each with a minimum sample, profile, cause links and verification plan. Detector data contracts cover all 12 types plus the pixel type. Python evidence retrieval knows the new evidence keys, and the session-rate comparisons never attach order rows. The priority service gives the statistical types the statistical confidence wording, rates review-line findings whose interval still reaches the line as `low`, and probe set v3 adds the full matchers.

## Acceptance

| Gate | Check | Result | Evidence |
|---|---|---|---|
| 4.1 | Statistical detectors fire only above their minimum sample; every finding carries a confidence interval | **PASS** (tests) | `leakWaveBDetectors.test.js` (10 tests): thresholds pinned to the probe rules and to `MIN_SAMPLE`; each statistical detector stays silent one unit below its minimum (49 carts, 999 sessions, 20 days, 499 mobile sessions, 999 previous sessions, 49 buyers); every emitted statistical finding has a 95% interval in its contract and its text with n ≥ minimum; certification, guardrail wording and valid contracts; per-day reading of the decline; store-currency money (₦, never `$`). `leakWaveBService.test.js` (5 tests): freshness and stale-snapshot gating, no order reads without certified coverage, clearing only on fresh data, per-detector failure isolation. `findingContractV2` samples: 51 (12 new) built by the real detectors and validated by the Python mirror; golden validator cases 51 (2 new). |
| 4.2 | Statistical precision ≥ 85% on replay | **PASS**: 5/5 statistical (100%); 9/9 for all wave B findings | Hand check below: every statistical finding's counts, interval inputs and window re-derived from `funnel_daily_snapshots`; every deterministic finding re-counted from `products`, `product_variants` and the synced blog payload. |
| 4.3 | Replay detects 100% of the remaining Casa Carlini entries existing data can cover | **PASS**: 8/8 | The 8 probes (v3 SQL, run read-only against production with as-of = now) are all present on sufficient data, and each has an open finding of its full-matcher type with the probe's figures. With the 8 entries from Phases 0 to 3 still open in the same run, detection is **16/16**. Targets: GT-03, 04, 05, 06, 07, 08, 09, 11 (8 entries). With them all 16 leaks have a full matcher (probe set v3). No ground-truth entry is pixel-only; DI-04 (pixel not live) stays a Phase 5 integrity item. |
| 4.4 | Production spot-check on Casa Carlini plus at least one other active store | **PASS** | Pilot: 9 wave B findings, all correct (below). Second store `3ed79446`: no wave B finding, and each silence is correct (below). |

### Pre-deploy check against production data (read-only SQL)

Pilot, 28 reported days to 2026-12-03:
- The referrer, device, country and landing-page splits each sum exactly to the total (5,063 sessions, 103 carts, 25 checkouts, 5 orders), so the split-consistency precondition holds.
- `content.blogs` payloads have the parsed shape: 5 blogs, 821 articles, each with `handle` and `productLinks`.

The test store has 28 reported days with 0 sessions.

## Production verification (2026-12-05, after deploy)

The aggregator ran on both stores at 10:14 UTC on the deployed build. Window: the 28 reported days 2026-11-06 to 2026-12-04, with the previous 28 days 2026-10-09 to 2026-11-05.

### Pilot findings and hand check

| Finding | Certainty, confidence | Stated | Re-derived from source rows | Correct |
|---|---|---|---|---|
| `traffic_decline` | statistical, high | Qualified daily sessions 124.7 against 245.4 (−49.2%; 95% interval of the fall 38.3% to 58.2%). Social names the largest fall: 1,700 to 66, 76% of the net fall. Carts rose from 72 to 103. | Qualified 3,491 against 6,872; raw 5,063 against 7,204 (−29.7%, the GT-08 figure). Social 1,700 to 66; (1,700 − 66) / (7,204 − 5,063) = 76.3%. | Yes |
| `dead_end_traffic_source` (search) | statistical, high | 1,657 sessions, 2 carts (0.12%) against 2.97% for the rest; gap interval 2.24 to 3.48 points, z = 6.73; 0 orders | Search 1,657 / 2; rest 3,406 / 101 | Yes |
| `device_conversion_gap` | statistical, high | Mobile 13 / 1,524 (0.85%) against desktop 90 / 3,487 (2.58%); gap 0.96 to 2.41 points, z = 3.97 | Same | Yes |
| `store_conversion_low` | statistical, moderate | 5 of 3,491 qualified sessions (0.143%; 0.061% to 0.335%); previous 7 of 6,872 | Same. China (1,572 sessions) has 0 orders, so the order count is unchanged by the exclusion. | Yes |
| `cart_to_checkout_drop` | statistical, not_significant | 25 of 103 (24.3%; 17.0% to 33.4%), worded as "a rate to watch" because the interval reaches the 30% line; previous 17 of 72 | Same | Yes |
| `non_buying_traffic` | deterministic | China, 1,572 of 5,063 sessions (31.05%), 0 carts, 0 orders, 94.5% one-page sessions | Same | Yes |
| `content_to_commerce_gap` | deterministic | 2,269 sessions on 315 blog paths, 5 carts, 0 orders (44.8% of sessions); 48 of 53 visited articles link to no product for sale; the top article (186 sessions) has none | Funnel figures the same. Top article in the synced `content.blogs` payload: 0 product links, no `/products/` link in the body. | Yes |
| `product_page_content_gap` | deterministic | 404 of 1,027 active products under 80 characters, all 404 empty; every product has media; 30 landing sessions on those pages | 1,027 active, 404 thin, 404 empty | Yes |
| `price_anomaly` | deterministic | 12 variants on 5 products with a compare-at price below the price; example $19.99 against $7.99 (store currency USD); no 10× outlier | 12 variants on 5 products (Alice's Adventures in Wonderland ×4, The Trial ×4, Life of Chopin ×2, Dracula, Simply Hemingway) | Yes |

Statistical precision: **5/5**. All wave B findings: **9/9**. No retention finding was emitted. As expected, the pilot has 17 buyers and none older than 90 days, so the three retention detectors report cannot_assess. `product_view_to_cart_gap` reports cannot_assess (no pixel).

`traffic_decline` reads qualified sessions, so its headline (−49%) is larger than the raw figure (−30%) the probe measures. Excluded China traffic grew from 332 to 1,572 sessions between the windows, so human traffic fell more than raw traffic did. Both cross the probe's 25% line.

### Ground-truth replay (gate 4.3)

The 8 target probes from `groundTruthProbes.js` (v3), run read-only with `$1` = pilot store and `$2` = now:

| GT | Probe | Present / sufficient | Probe figures | Matching open finding |
|---|---|---|---|---|
| 03 | `cart_to_checkout_drop` | yes / yes | 25 of 103 (24.27%) | `cart_to_checkout_drop` |
| 04 | `store_conversion_critically_low` | yes / yes | 5 of 5,063 | `store_conversion_low` (5 of 3,491 qualified) |
| 05 | `non_buying_traffic_segment` | yes / yes | China, 1,572 of 5,063 | `non_buying_traffic` |
| 06 | `search_referral_dead_end` | yes / yes | Search 1,657 / 2; others 3,406 / 101 | `dead_end_traffic_source` (referrer_source = search) |
| 07 | `mobile_cart_rate_gap` | yes / yes | 13 / 1,524 against 90 / 3,487, z = 3.97 | `device_conversion_gap` |
| 08 | `traffic_decline` | yes / yes | 5,063 against 7,204 over 28 days each | `traffic_decline` |
| 09 | `content_traffic_without_commerce` | yes / yes | 2,269 sessions, 315 paths, 5 carts, 0 orders, 44.82% | `content_to_commerce_gap` |
| 11 | `empty_product_descriptions` | yes / yes | 404 of 1,027 thin, 404 empty, 30 thin-page landings | `product_page_content_gap` |

The other 8 entries remain open in the same run: GT-01 `abandoned_checkouts_open`, GT-02 `abandoned_checkout_recovery_gap`, GT-10 `traffic_to_unavailable_products`, GT-12 `inventory_stockouts`, GT-13 `discount_dependence`, GT-14 `payment_decline_pattern`, GT-15 `unfulfilled_orders_backlog`, GT-16 `policy_catalogue_mismatch`. Detection: **16/16**.

One figure differs and does not affect any match. The probe counts 578 product-page landing sessions; the finding counts 557. The finding counts landings on active top-level products only (`analyzeProductContent`), while the probe counts every `/products/` path, including draft and removed products. Both give 30 sessions on thin pages.

### Second store (`3ed79446`)

No wave B finding was emitted. Each silence was checked against the source rows:

| Detector group | Data | Why silent is correct |
|---|---|---|
| Traffic, landing and funnel (6 types) | 17 sessions in the last 63 days | Far below every minimum sample (≥ 300 to ≥ 1,000 sessions, ≥ 50 carts) |
| Retention (3 types) | 5 orders in total | Below 50 buyers and 10 repeat buyers; cannot_assess |
| `price_anomaly` | 24 priced variants, 0 compare-at below price. One type has ≥ 10 variants (snowboard, 16): prices 600 to 2,629.95 around a median of 739.95 | No anomaly; the largest ratio to the median is 3.6×, below 10× |
| `product_page_content_gap` | 15 of 15 active products under 80 characters | Below the absolute floor of 20 thin products |
| `content_to_commerce_gap` | No blog landings | Below 300 sessions |

The store already had 4 open findings from earlier detectors (`no_recorded_traffic`, `no_recent_orders`, `inventory_stockouts`, `storefront_domain_unconfigured`), refreshed in the same run.

### Observations for follow-up (not gate failures)

- **Description floor on small catalogues.** The second store has thin descriptions on 100% of its 15 products, but the 20-product floor keeps the detector silent. This is a recall gap on small catalogues, not a precision problem. A proportional rule (for example ≥ 80% of ≥ 5 products) would catch it. Candidate for a later tuning pass.
- **Wave A and wave B findings never clear.** `intelligenceFindingsRepository.clearUnobservedFindings` clears only four legacy types (`abandoned_checkouts_open`, `inventory_stockouts`, `active_products_zero_price`, `storefront_domain_unconfigured`), and only for dedupe keys of the form `type:store:current`. The wave A and wave B services compute their `cleared` lists correctly, but persistence ignores them. A fixed leak therefore stays open until the type fires again with new figures. Per-source keys (`dead_end_traffic_source:…:referrer_source:search`) could not clear even if the type were added. Fix: derive the clearable set from the leak contract and match on the detector's own dedupe keys.

## Deliverables

- `Backend/src/services/leakWaveBContract.js`, `leakWaveBDetectors.js`, `leakWaveBService.js` (new).
- `leakDetectorContract.js` (wave B merged), `intelligenceFindingsAggregator.js` (section I), `findingContractV2.js` (12 types), `leakProgram/detectorContracts.js` (13 contracts), `leakProgram/groundTruthProbes.js` (v3), `priorityFindingService.js`.
- `python/src/intelligence/finding_contract.py`, `finding_evidence.py`; golden generator case.
- Tests: `leakWaveBDetectors.test.js`, `leakWaveBService.test.js`; updated `findingContractV2`, `detectorContracts`, `leakGroundTruthProbes`, `leakWaveADetectors`, `test_finding_contract.py`.
- Docs: REV-DEC-0042, register change log (v3), this report.

## Deferred

- `product_view_to_cart_gap` and every product-level view rate: Phase 5 (pixel). *Done in Phase 5; see LEAK-PHASE-5-REPORT.md.*
- Ad spend is not synced, so "share of spend that can never convert" is reported as a share of sessions only.
- Device and referrer splits cannot exclude non-buying countries (ShopifyQL reports one dimension at a time).
- Seasonality is not removed from the decline and cohort comparisons.
