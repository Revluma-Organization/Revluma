# Ground-truth leak register

Phase 0 of the [revenue-leak program](../revenue-leak-program.md). This register is the measuring stick every later phase is graded against: a list of revenue leaks (and Revluma data-integrity defects) that are known to be real, each with the query that reproduces it.

It was compiled **independently of the detectors**: every entry is a probe in `Backend/src/services/leakProgram/groundTruthProbes.js`, written as plain SQL that shares no code with the detector it grades. Each probe was checked by hand against the source rows before it joined the set.

This repository is public. The register records aggregates only: no customer data, product handles, page paths or discount codes.

## How to reproduce an entry

Every probe takes exactly two parameters: `$1` = store id, `$2` = as-of instant. Each one returns one row with `present`, `sufficient` and aggregate metrics.

| Route | Command |
|---|---|
| CLI (read-only unless `--persist`) | `node Backend/scripts/leak-replay.js --store <store-id> --as-of 2026-12-04T15:30:00Z --mode recorded --json` |
| Admin API (root admin) | `POST /api/admin/leak-program/replay` with `{ "storeId": "<store-id>", "asOf": "2026-12-04T15:30:00Z", "mode": "recorded" }` |
| Any SQL client | Copy the probe's `sql`, replace `$1::uuid` and `$2::timestamptz` with literals. Read-only. |
| Probe catalogue | `GET /api/admin/leak-program/probes` |

Store: the pilot merchant (store id prefix `a251e17b`, full id in the operations records). As-of: **2026-12-04 15:30 UTC**. Funnel windows are the 28 complete reported days before as-of.

**Fidelity.** `point_in_time` probes read only rows recorded before as-of. `current_state` probes read catalogue, stock, policy and fulfilment state as it is when the probe runs. Their figures below are as of the check, and a later replay of the same as-of can differ. The harness labels every run accordingly.

## Summary at as-of

| | Count |
|---|---|
| Leak probes in the set | 18 |
| Leak probes present (ground truth) | **16** |
| Leak probes absent on sufficient data | 2 (`zero_price_active_variants`, `refund_rate_elevated`) |
| Data-integrity probes present | 4 of 4 at as-of (two fixed in Phase 0, see DI-02 and DI-03) |
| Entries with a recorded-money figure | 4 |

Phase 0 exit gate 0.1 requires at least 10 entries, each with a reproducible query. There are 16 leak entries plus 4 integrity entries.

## Leak entries

Coverage: **full** means a current detector type states this leak itself. **Partial** means a detector points at the symptom. **None** means no detector exists yet; the planned phase is listed. "Detected at as-of" comes from the recorded-mode baseline (findings Revluma had open at as-of).

| # | Probe | Stage | Certainty | Fidelity | Measured at as-of | Money (recorded) | Detector coverage | Detected at as-of |
|---|---|---|---|---|---|---|---|---|
| GT-01 | `open_abandoned_checkouts` | checkout | deterministic | point-in-time | 2 checkouts from the last 30 days with no order; both wrongly marked unavailable by the sync (DI-02) | $20.13 cart value | full: `abandoned_checkouts_open` | **No.** Hidden by DI-02. **Detected after the fix** (16:31 UTC, exact match). |
| GT-02 | `abandoned_checkout_recovery_gap` | checkout | deterministic | point-in-time | 45 abandoned checkouts in 90 days, all with a known customer; 0 recovered | $642.30 contactable cart value (upper bound, not a loss estimate) | partial: `abandoned_checkouts_open`; Phase 3 `abandoned_checkout_recovery_gap` | No |
| GT-03 | `cart_to_checkout_drop` | cart | statistical | point-in-time | 103 cart sessions, 25 reached checkout (24.3%) | none | **full: `cart_to_checkout_drop`** (Phase 4); partial: `funnel_stage_rate_drop` (reach_checkout) | **Yes** (Phase 4 production, 2026-12-05 10:14 UTC; probe figures match) |
| GT-04 | `store_conversion_critically_low` | traffic | statistical | point-in-time | 5,063 sessions, 5 completed (0.099%) | none | **full: `store_conversion_low`** (Phase 4); partial: `traffic_without_orders`, `funnel_stage_rate_drop` | **Yes** (Phase 4 production, 2026-12-05 10:14 UTC; probe figures match) |
| GT-05 | `non_buying_traffic_segment` | traffic | deterministic | point-in-time | One country: 1,572 sessions (31.1% of all), 0 carts, 0 orders | none | **full: `non_buying_traffic`** (Phase 4); partial: `funnel_segment_conversion_gap` (session_country) | **Yes** (Phase 4 production, 2026-12-05 10:14 UTC; probe figures match) |
| GT-06 | `search_referral_dead_end` | traffic | statistical | point-in-time | Search-referred: 1,657 sessions, 2 carts, 0 orders | none | **full: `dead_end_traffic_source`** (referrer_source = search, Phase 4); partial: `funnel_segment_conversion_gap` (search) | **Yes** (Phase 4 production, 2026-12-05 10:14 UTC; probe figures match) |
| GT-07 | `mobile_cart_rate_gap` | product | statistical | point-in-time | Mobile cart rate 0.853% vs desktop 2.581%, z = 3.97 | none | **full: `device_conversion_gap`** (Phase 4); partial: `mobile_engagement_gap`, `funnel_segment_conversion_gap` (device) | **Yes** (Phase 4 production, 2026-12-05 10:14 UTC; probe figures match) |
| GT-08 | `traffic_decline` | traffic | statistical | point-in-time | Average daily sessions −29.7% against the previous 28 days | none | **full: `traffic_decline`** (Phase 4) | **Yes** (Phase 4 production, 2026-12-05 10:14 UTC; probe figures match) |
| GT-09 | `content_traffic_without_commerce` | landing/content | deterministic | point-in-time | Blog landings: 44.8% of sessions, 0 orders, cart rate < 0.5% | none | **full: `content_to_commerce_gap`** (Phase 4); partial: `funnel_segment_conversion_gap` (landing path) | **Yes** (Phase 4 production, 2026-12-05 10:14 UTC; probe figures match) |
| GT-10 | `traffic_to_unavailable_products` | landing/content | deterministic | current-state | 8 product pages that are not active (draft) and have no redirect received 20 landing sessions | none | partial: `products_unpublished_or_unavailable`; Phase 3 | No |
| GT-11 | `empty_product_descriptions` | product | deterministic | current-state | 404 of 1,027 active products have under 80 characters of description | none | **full: `product_page_content_gap`** (≥ 20 thin descriptions, Phase 4) | **Yes** (Phase 4 production, 2026-12-05 10:14 UTC; probe figures match) |
| GT-12 | `inventory_stockouts` | inventory | deterministic | current-state | 7 tracked variants across 4 active products sold out everywhere | none | full: `inventory_stockouts` | **Yes** |
| GT-13 | `discount_dependence` | pricing/discounts | deterministic | point-in-time | 23 of 29 orders in 60 days used a discount (79.3%) | $319.79 discount given on $1,068.68 revenue | none; Phase 3 `discount_dependence` | No |
| GT-14 | `payment_declines` | payment | deterministic | point-in-time | 2 of 31 payment attempts in 60 days failed (6.45%) | none | full: `abandonment_payment_failures` | No |
| GT-15 | `unfulfilled_orders_backlog` | fulfilment | deterministic | current-state | 10 live orders waiting more than 48 h, oldest 53 days | $667.47 order value waiting | full: `unfulfilled_orders_backlog` | **Yes** |
| GT-16 | `refund_policy_omits_digital_goods` | trust/policy | deterministic | current-state | 61.24% of active variants need no shipping (digital); the refund policy never mentions digital goods | none | none; Phase 3 `policy_catalogue_mismatch` | No |

### Checked and absent at as-of

These are not ground truth at as-of. They stay in the probe set so a later appearance is caught.

| Probe | Result |
|---|---|
| `zero_price_active_variants` | Absent. A zero-price finding was open earlier the same day and was cleared at 12:59 UTC after the merchant fixed the price. The replay does not grade it, because it was no longer open at as-of. |
| `refund_rate_elevated` | Absent: refunds were 2.08% of order value over 60 days, below the 10% line. |

## Data-integrity entries (Revluma defects)

These are defects in Revluma, not merchant leaks. They are scored separately and never count toward detection rate. Each one blinds or distorts one or more detectors.

| # | Probe | Measured at as-of | Effect | Status |
|---|---|---|---|---|
| DI-01 | `integrity_shipping_amount_not_captured` | 29 of 29 live orders in 90 days have no recorded shipping amount (null, not zero) | Shipping-cost and free-shipping-threshold detectors cannot run | Open. Phase 1 (data foundations) |
| DI-02 | `integrity_abandoned_checkout_state` | The last checkout sync discovered 45 checkouts and marked 45 unavailable | `abandoned_checkouts_open` reads available checkouts only, so it sees none: GT-01 is missed | **Fixed in Phase 0.** Cause: the sync keyed checkouts by raw GID but reconciled availability by numeric id. Fix: one identity form (`normalizeCartExternalId`), lookup of both forms, backfill migration `20261214000000_abandoned_cart_identity`. 45 of 45 pilot rows qualify for the backfill (none has a numeric duplicate). **Verified in production:** after the first sync on the new code, 45 of 45 checkouts are available and the probe is absent. |
| DI-03 | `integrity_refund_transactions_unread` | 3 successful refund transactions in 365 days; the refund detector read 0 of them | `refund_increase` could never fire on Shopify data | **Fixed in Phase 0.** The order sync stores `REFUND`/`SUCCESS`; the detector filtered on lower case. It now accepts both. Against production data the fixed filter reads 3 of 3. The probe is now defined against the fixed filter, so it is absent on the pilot store. |
| DI-04 | `integrity_pixel_not_live` | No pixel event in the 7 days before as-of | Every pixel-fed detector (checkout steps, errors, searches) is dormant | Open. The Phase 5 code is complete; the rollout starts with the test store, and Casa Carlini waits for the merchant to approve `write_pixels`. Partial matcher: `pixel_tracking_gap`. |

## Candidates considered and rejected

| Candidate | Why it is not in the set |
|---|---|
| **Shipping profile gap** (`coversAllItems = false` on every delivery profile) | Not evidence of a gap. Shopify's default profile covers every product not assigned elsewhere, so `false` is normal whenever several profiles exist. On market-driven-shipping shops (API 2026-07+), merchant profiles are ignored in favour of `Market.delivery.shipping`. The fields that would prove a real gap (`locationsWithoutRatesCount`, `unassignedLocations`, zone country counts) are not synchronised. Deferred to Phase 1 (sync the fields) and Phase 3 (detector). Source: Shopify Admin GraphQL `DeliveryProfile` reference. |
| **Catalogue-type keyword probe** ("store sells mostly X") | A handful of merchandise items fooled keyword matching. Replaced with share-based thresholds on `requires_shipping` (GT-16). |

## Side findings for later phases

- **Abandoned-checkout discount not captured.** The checkout sync queries `totalDiscountSet` but reads `totalDiscountsSet`, so `discount_amount` is null on every synced checkout. Nothing in Phase 0 depends on it. Phase 1.
- **Shipping amounts on orders** (DI-01) are a sync-mapping gap, not missing data at Shopify. Phase 1.

## Change log

| Date | Probe set | Change |
|---|---|---|
| 2026-12-04 | v1 | Initial register: 18 leak probes, 4 integrity probes; 16 leaks present on the pilot store. DI-02 and DI-03 fixed in the same phase. |
| 2026-12-04 | v1 | First production replay (16:34 UTC): the same 16 leaks present; DI-02 and DI-03 absent after their fixes; detection 3/16, precision 3/3. |
| 2026-12-05 | v2 | Phase 3 (detector wave A): full matchers for GT-02 (`abandoned_checkout_recovery_gap`), GT-10 (`traffic_to_unavailable_products`), GT-13 (`discount_dependence`), GT-14 (`payment_decline_pattern`) and GT-16 (`policy_catalogue_mismatch`); partial `refunds_concentrated_by_product` on `refund_rate_elevated`. Measurement SQL unchanged. Production (07:58 UTC): all 5 detected with the probe's figures; detection 8/16, deterministic precision 10/10 (hand-checked). Two new true findings without a probe: late fulfilment (7 of 19 orders past the 5-business-day promise) and redirects to unavailable products. |
| 2026-12-05 | v3 | Phase 4 (detector wave B): full matchers for GT-03 (`cart_to_checkout_drop`), GT-04 (`store_conversion_low`), GT-05 (`non_buying_traffic`), GT-06 (`dead_end_traffic_source`, search only), GT-07 (`device_conversion_gap`), GT-08 (`traffic_decline`), GT-09 (`content_to_commerce_gap`) and GT-11 (`product_page_content_gap`, ≥ 20 thin descriptions). Existing partial matchers kept. Measurement SQL unchanged. These are the 8 remaining entries existing data can cover; with them every one of the 16 leaks has a full matcher. Production replay results are recorded in LEAK-PHASE-4-REPORT.md. |
| 2026-12-05 | v3 | Phase 4 production replay (10:14 UTC, deployed `5a2721d`): all 8 targets present on sufficient data and detected by their full matchers with the probe's figures; the 8 earlier entries remain open. **Detection 16/16.** Wave B precision 9/9 (statistical 5/5), hand-checked. Second store `3ed79446`: no wave B finding; each silence is correct (insufficient sample). |
| 2026-11-18 | v4 | Phase 5 (pixel): two new leak probes, `pixel_discount_code_refused` (full: `discount_code_rejected`) and `pixel_checkout_error_recurring` (full: `checkout_error_recurring`, partial: `abandonment_checkout_errors`). Each counts once per checkout, by hashed token or by pixel session, over the 28 days before as-of, and is sufficient only with ≥ 3 pixel checkouts. They grade the seeded check (gate 5.3) on the test store. DI-04 gains a partial matcher, `pixel_tracking_gap`. Run read-only on production (test store): both insufficient, 0 pixel checkouts, as expected before the rollout. On the pilot store both are insufficient, so detection stays 16/16. Measurement SQL of the earlier probes is unchanged. |
