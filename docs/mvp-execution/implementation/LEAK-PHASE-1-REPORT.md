# Leak program, Phase 1 report: data foundations

Plan: [revenue-leak-program.md](../revenue-leak-program.md) §4, Phase 1. Decisions: REV-DEC-0037 (order money), REV-DEC-0038 (traffic quality, baselines, data contracts).

Status: **COMPLETE.** All five exit gates pass. PR #619 merged as `89e61be`, with all 15 CI checks green. Deployed on Render (backend and Python) 2026-12-04; the migration was applied at 17:52:57 UTC. The production checks were read-only and ran 2026-12-04 between 18:00 and 19:55 UTC.

## Acceptance

| Gate | Check | Result | Evidence |
|---|---|---|---|
| 1.1 | ≥98% of shipped orders in the last 90 days have a non-null `shipping_amount`; 10 sampled orders cross-checked against Shopify Admin | **PASS.** 29/29 orders in the last 90 days (100%, all 19 fulfilled ones included) have `shipping_amount` after the first post-deploy sync (orders domain done 18:13 UTC). Shipping lines are captured on 29/29. Ship-to country is on 23/29; the other 6 have no shipping line in Shopify (shipping 0, no address). The 10 Admin-sampled orders match (see 1.2). | Mapping fix and backfill-by-resync in `shopifySync.js`, `commerceWebhookService.js`, `orderEnrichment.js` (`orderMoney.js` defines the fields). Daily Admin audit `leakProgram/orderMoneyAudit.js` writes `order_money_audits`. Tests: `orderMoney.test.js`, `orderMoneyAudit.test.js`, `shopifyQueryFields.test.js` (every selected field exists in the Admin schema). Pre-fix audit: money fields captured on 0/29 orders. |
| 1.2 | Money definitions tested; 10 sampled orders reconcile to Admin to the cent | **PASS.** The first `order_money_audits` run (17:53 UTC, before the backfill) re-read 10 pilot orders from Shopify Admin. Shopify's identity (subtotal + shipping + tax + duties + tip = total) held on 10/10 with a 0.00 difference. Every field that was missing then (gross total, shipping, shipping discount, tax, duties, taxes/duties included, ship-to country) now equals the Admin value to the cent on 10/10 orders (76/76 field comparisons). Stored discount % for the 40%-off codes now reads 40.0% (it was 66.67%). The only 100% value is a fully discounted free item. | `orderMoney.test.js` pins subtotal (after discounts), discount allocation (per code, per line, shipping discounts kept apart), net after refunds, and the "66% off" case (the discount % is taken on merchandise before discounts, so a free-shipping code or the post-discount subtotal can no longer inflate it). Pre-fix: discount % wrong on 23/23 orders, max 66.67%. |
| 1.3 | Qualified and raw sessions reconcile with ShopifyQL within ±1%; the pilot's top non-buying country is classified non-buying | **PASS.** Funnel sync 19:39 UTC, 56 days (2026-10-09 to 2026-12-03). Raw: the country split sums to the ShopifyQL total exactly (12,267). Qualified: raw minus excluded is 10,363, and ShopifyQL's own filtered query (`human`, `session_country != 'China'`) returns 10,363, a **0.000%** difference. Carts (175) and orders (12) also agree. China is classified non-buying: 1,904 sessions, 0 carts, 0 checkouts, 0 orders. | `trafficQuality.js` (`classifyTrafficSegments`, `reconcileQualified`), the sync stores ShopifyQL's own qualified count (`funnelSnapshotService.syncQualifiedReference`). Tests: `trafficQuality.test.js`, `funnelTrafficSync.test.js` (end-to-end sync → reconciliation `reconciled`, diff 0%). On the pilot's production rows (read-only, 8 weeks), the top country has 1,713 sessions, 0 carts, bounce 94.6%, 1.2 s average, in all 8 weeks — this classifies non-buying and bot-like. |
| 1.4 | Partial-period normalisation tested; the 4-day final week no longer reports a −40% drop | **PASS** | `periodNormalisation.js`; `periodNormalisation.test.js` replays the anonymised 5-week pilot series. The naive read (4 days against whole weeks) is −33% against the 4-week mean and −41% against the first week. Normalised (same weekdays of the 4 prior weeks): sessions +11.9%, `flat`; carts `within_range` (8, range 8–36); checkouts and completed `insufficient_volume`. Surfaced as `weekly_trend` on the funnel overview. |
| 1.5 | Every existing detector has a data contract; a missing contract renders "can't assess" | **PASS** | `detectorContracts.js` covers all 23 detector types (15 engine, 8 funnel). `detectorContracts.test.js` fails if a type lacks a contract, pins contract minimums to the detectors' own thresholds, and checks `no_data_contract`, `resource_stale`, `resource_not_synced`, `resource_unavailable`, `sample_below_minimum`, `sample_unknown`, `precondition_not_met`. Every findings pass returns `detector_assessments` (aggregator test), the replay harness records the `cannot_assess` list, and an open finding is never cleared by a detector that cannot assess (`findingsClearedLifecycle.test.js`). |

## Other deliverables

| Deliverable | State | Evidence |
|---|---|---|
| Store-own 4- and 8-week baselines per stage and segment | Done | `funnelBaselines.js`, `funnelBaselines.test.js` (complete calendar weeks only, qualified denominator, Wilson intervals, weekly spread, non-buying segments skipped). |
| Qualified denominator beside the raw count | Done | Funnel evidence (`buildSnapshotEvidence` with exclusions), funnel overview `traffic_quality`, and `traffic_without_orders` evidence (`qualifiedSessions`, `excludedSessions`). |
| Product-level traffic from ShopifyQL | **Verified unavailable** | Shopify answered `Schema Error: Invalid dataset in FROM clause - products` (API 2026-07, pilot store, 19:39 UTC). The checkpoint records `unsupported` and the sync re-probes weekly. Product-level views and cart adds therefore have to come from the Web Pixel (Phase 5, `product_viewed` / `product_added_to_cart`). ShopifyQL `sales` still gives per-product orders. |
| Content bodies with product links | Done, verified in production | Synced: 29 pages and 821 articles. After the 18:14 UTC sync all 821 articles carry `productLinks`: **97 articles link 123 products**. Before, only 14 links could be seen because 667 bodies were cut at 4 KB. None of the 29 pages links a product. |

## Replay

Regression floor (Phase 0 production baseline, 2026-12-04 16:34 UTC): precision 3/3, detection 3/16 (+1 partial), money error 0.

After deploy (19:49 UTC post-sync findings pass, on backfilled data): the open findings are the same three true positives (`abandoned_checkouts_open`, `inventory_stockouts`, `unfulfilled_orders_backlog`). There are no new findings and none was cleared, so precision stays **3/3** and detection **3/16**, with no regression. Integrity defect DI-01 (shipping amount not captured) is resolved: the probe's condition (≥90% of orders without shipping) is now 0/29.

The scheduled `leak-replay` job keeps a 20-hour gap per store, so its next run record is written about 2026-12-05 17:53 UTC. A root-admin `POST /api/v1/admin/leak-program/replay` writes one at once. That run record is a formality; the gate is measured above.

## Post-deploy verification (done 2026-12-04, read-only)

1. `_prisma_migrations`: `20261215000000_order_money_foundations` finished 17:52:57 UTC, not rolled back.
2. Gate 1.1: 29/29 orders in 90 days have shipping after the 18:09–18:16 UTC sync.
3. Gates 1.1/1.2: 10/10 Admin-sampled orders equal the stored values to the cent. The full field tier was accepted: ship-to country is captured on every order with a shipping line, so Shopify did not refuse the protected address field. Render logs were not read from here.
4. Gate 1.3: `traffic_quality` status `ok`, variant `ne_chain`, exclusion `China`, 0.000% difference. `product_traffic` is `unsupported`.
5. Findings: the same 3 true positives, no regression (see Replay).

## Deferred

- Next daily money audit (20-hour gap): expected `matched` 10/10 now that the columns are filled. If not, it gets a follow-up.
- The test store's audited orders still show the pre-backfill gaps until that store's next full sync.
- Webhook-path shipping tests against live payloads: the unit tests cover the REST shape; a live capture needs a real order.
- Phase 0 miss `payment_declines`: a detector change, Phase 3.
- `insufficient_probes` counts integrity probes: harness scoring, Phase 2 (contract v2).
- "Can't assess" in the Command Center UI: the API returns it; the screen is Phase 7 (gate 7.2 blind-spot states).
- Cleanup of 8 seeded GID rows on the test store: needs a production write, to be agreed.
