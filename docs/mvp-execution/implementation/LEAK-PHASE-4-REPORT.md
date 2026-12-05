# Leak program, Phase 4 report: detector wave B (traffic, content, product and retention)

Plan: [revenue-leak-program.md](../revenue-leak-program.md) §4, Phase 4. Decision: REV-DEC-0042 (detector wave B).

Status: **IMPLEMENTED; production verification pending deploy.** Gate 4.1 passes in tests. Gates 4.2 to 4.4 are verified on production after the Render (Node) and Python deploys; their results are added to this report.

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
| High-view products with low add-to-cart | `product_view_to_cart_gap` | ShopifyQL has no product-level views or adds. Waits for the Web Pixel (Phase 5). |

Integration: finding contract v2 (JS builder and Python mirror) now has 48 types, each with a minimum sample, profile, cause links and verification plan. Detector data contracts cover all 12 types plus the pixel type. Python evidence retrieval knows the new evidence keys, and the session-rate comparisons never attach order rows. The priority service gives the statistical types the statistical confidence wording, rates review-line findings whose interval still reaches the line as `low`, and probe set v3 adds the full matchers.

## Acceptance

| Gate | Check | Result | Evidence |
|---|---|---|---|
| 4.1 | Statistical detectors fire only above their minimum sample; every finding carries a confidence interval | **PASS** (tests) | `leakWaveBDetectors.test.js` (10 tests): thresholds pinned to the probe rules and to `MIN_SAMPLE`; each statistical detector stays silent one unit below its minimum (49 carts, 999 sessions, 20 days, 499 mobile sessions, 999 previous sessions, 49 buyers); every emitted statistical finding has a 95% interval in its contract and its text with n ≥ minimum; certification, guardrail wording and valid contracts; per-day reading of the decline; store-currency money (₦, never `$`). `leakWaveBService.test.js` (5 tests): freshness and stale-snapshot gating, no order reads without certified coverage, clearing only on fresh data, per-detector failure isolation. `findingContractV2` samples: 51 (12 new) built by the real detectors and validated by the Python mirror; golden validator cases 51 (2 new). |
| 4.2 | Statistical precision ≥ 85% on replay | Pending production replay | |
| 4.3 | Replay detects 100% of the remaining Casa Carlini entries existing data can cover | Pending production replay | Targets: GT-03, 04, 05, 06, 07, 08, 09, 11 (8 entries). With them all 16 leaks have a full matcher (probe set v3). No ground-truth entry is pixel-only; DI-04 (pixel not live) stays a Phase 5 integrity item. |
| 4.4 | Production spot-check on Casa Carlini plus at least one other active store | Pending deploy | Second store: `3ed79446` (test store, 0 sessions in the last 28 days, 15 products), where every wave B detector must stay silent or report cannot_assess. |

### Pre-deploy check against production data (read-only SQL)

Pilot, 28 reported days to 2026-12-03:
- The referrer, device, country and landing-page splits each sum exactly to the total (5,063 sessions, 103 carts, 25 checkouts, 5 orders), so the split-consistency precondition holds.
- `content.blogs` payloads have the parsed shape: 5 blogs, 821 articles, each with `handle` and `productLinks`.

The test store has 28 reported days with 0 sessions.

## Deliverables

- `Backend/src/services/leakWaveBContract.js`, `leakWaveBDetectors.js`, `leakWaveBService.js` (new).
- `leakDetectorContract.js` (wave B merged), `intelligenceFindingsAggregator.js` (section I), `findingContractV2.js` (12 types), `leakProgram/detectorContracts.js` (13 contracts), `leakProgram/groundTruthProbes.js` (v3), `priorityFindingService.js`.
- `python/src/intelligence/finding_contract.py`, `finding_evidence.py`; golden generator case.
- Tests: `leakWaveBDetectors.test.js`, `leakWaveBService.test.js`; updated `findingContractV2`, `detectorContracts`, `leakGroundTruthProbes`, `leakWaveADetectors`, `test_finding_contract.py`.
- Docs: REV-DEC-0042, register change log (v3), this report.

## Deferred

- `product_view_to_cart_gap` and every product-level view rate: Phase 5 (pixel).
- Ad spend is not synced, so "share of spend that can never convert" is reported as a share of sessions only.
- Device and referrer splits cannot exclude non-buying countries (ShopifyQL reports one dimension at a time).
- Seasonality is not removed from the decline and cohort comparisons.
