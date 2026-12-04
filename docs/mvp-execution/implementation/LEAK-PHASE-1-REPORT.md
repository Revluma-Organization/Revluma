# Leak program, Phase 1 report: data foundations

Plan: [revenue-leak-program.md](../revenue-leak-program.md) §4, Phase 1. Decisions: REV-DEC-0037 (order money), REV-DEC-0038 (traffic quality, baselines, data contracts).

Status: **implemented and tested locally; production verification pending deploy.** Gates 1.1, 1.2 and 1.3 are measured on production data and stay PENDING until the post-deploy checks below are run.

## Acceptance

| Gate | Check | Result | Evidence |
|---|---|---|---|
| 1.1 | ≥98% of shipped orders in the last 90 days have a non-null `shipping_amount`; 10 sampled orders cross-checked against Shopify Admin | **PENDING (production)** — code PASS | Mapping fix and backfill-by-resync in `shopifySync.js`, `commerceWebhookService.js`, `orderEnrichment.js` (`orderMoney.js` defines the fields). Daily Admin audit `leakProgram/orderMoneyAudit.js` writes `order_money_audits`. Tests: `orderMoney.test.js`, `orderMoneyAudit.test.js`, `shopifyQueryFields.test.js` (every selected field exists in the Admin schema). Pre-fix audit: money fields captured on 0/29 orders. |
| 1.2 | Money definitions tested; 10 sampled orders reconcile to Admin to the cent | **PENDING (production)** — tests PASS | `orderMoney.test.js` pins subtotal (after discounts), discount allocation (per code, per line, shipping discounts kept apart), net after refunds, and the "66% off" case (the discount % is taken on merchandise before discounts, so a free-shipping code or the post-discount subtotal can no longer inflate it). Pre-fix: discount % wrong on 23/23 orders, max 66.67%. |
| 1.3 | Qualified and raw sessions reconcile with ShopifyQL within ±1%; the pilot's top non-buying country is classified non-buying | **PENDING (production)** — logic PASS | `trafficQuality.js` (`classifyTrafficSegments`, `reconcileQualified`), the sync stores ShopifyQL's own qualified count (`funnelSnapshotService.syncQualifiedReference`). Tests: `trafficQuality.test.js`, `funnelTrafficSync.test.js` (end-to-end sync → reconciliation `reconciled`, diff 0%). On the pilot's production rows (read-only, 8 weeks), the top country has 1,713 sessions, 0 carts, bounce 94.6%, 1.2 s average, in all 8 weeks — this classifies non-buying and bot-like. |
| 1.4 | Partial-period normalisation tested; the 4-day final week no longer reports a −40% drop | **PASS** | `periodNormalisation.js`; `periodNormalisation.test.js` replays the anonymised 5-week pilot series. The naive read (4 days against whole weeks) is −33% against the 4-week mean and −41% against the first week. Normalised (same weekdays of the 4 prior weeks): sessions +11.9%, `flat`; carts `within_range` (8, range 8–36); checkouts and completed `insufficient_volume`. Surfaced as `weekly_trend` on the funnel overview. |
| 1.5 | Every existing detector has a data contract; a missing contract renders "can't assess" | **PASS** | `detectorContracts.js` covers all 23 detector types (15 engine, 8 funnel). `detectorContracts.test.js` fails if a type lacks a contract, pins contract minimums to the detectors' own thresholds, and checks `no_data_contract`, `resource_stale`, `resource_not_synced`, `resource_unavailable`, `sample_below_minimum`, `sample_unknown`, `precondition_not_met`. Every findings pass returns `detector_assessments` (aggregator test), the replay harness records the `cannot_assess` list, and an open finding is never cleared by a detector that cannot assess (`findingsClearedLifecycle.test.js`). |

## Other deliverables

| Deliverable | State | Evidence |
|---|---|---|
| Store-own 4- and 8-week baselines per stage and segment | Done | `funnelBaselines.js`, `funnelBaselines.test.js` (complete calendar weeks only, qualified denominator, Wilson intervals, weekly spread, non-buying segments skipped). |
| Qualified denominator beside the raw count | Done | Funnel evidence (`buildSnapshotEvidence` with exclusions), funnel overview `traffic_quality`, and `traffic_without_orders` evidence (`qualifiedSessions`, `excludedSessions`). |
| Product-level traffic from ShopifyQL | Probe shipped; availability unverified | The `products` dataset is not in the live-verified catalog. The sync probes it, stores rows when it answers, records `unsupported` otherwise, re-probes weekly, and never fails the funnel sync (`funnelTrafficSync.test.js`). Post-deploy: read the `analytics.reports` checkpoint `product_traffic.status`. |
| Content bodies with product links | Done | Already synced: 29 pages, 821 articles (667 cut at 4 KB). Links are now extracted before the cut (`contentLinks.js`, `authorizedResourceCatalog.js`; `contentLinks.test.js`, `authorizedDataService.test.js`). |

## Replay

Regression floor (Phase 0 production baseline, 2026-12-04 16:34 UTC): precision 3/3, detection 3/16 (+1 partial), money error 0. Phase 1 changes no detector threshold, so no finding is removed; the only behaviour change to findings is that a clear is withheld when the detector cannot assess. To be re-run after deploy and recorded here.

## Post-deploy verification (to run)

1. `_prisma_migrations` lists `20261215000000_order_money_foundations`.
2. After the first full sync: share of shipped orders (90 days) with `shipping_amount` not null ≥ 98% (gate 1.1).
3. The first `order_money_audits` run: 10/10 reconciled (gates 1.1, 1.2). Logs: no `shopify_order_money_fields_rejected`.
4. `analytics.reports` checkpoint: `traffic_quality.status = ok`, reconciliation within ±1%, the top non-buying country listed (gate 1.3); `product_traffic.status`.
5. Re-run the replay; precision and detection not below the floor.

## Deferred

- Integrity probe `integrity_shipping_amount_not_captured` re-baseline: after gate 1.1 is measured.
- Webhook-path shipping tests against live payloads: the unit tests cover the REST shape; a live capture needs a real order.
- Phase 0 miss `payment_declines`: a detector change, Phase 3.
- `insufficient_probes` counts integrity probes: harness scoring, Phase 2 (contract v2).
- "Can't assess" in the Command Center UI: the API returns it; the screen is Phase 7 (gate 7.2 blind-spot states).
- Cleanup of 8 seeded GID rows on the test store: needs a production write, to be agreed.
