# Seeded-fault test plan: `revluma-test-store-v1`

Phase 0 deliverable of the [revenue-leak program](../revenue-leak-program.md), exit gate 0.3. The faults are **injected just before Phase 10** (acceptance audit), not now. Injecting them early would let detectors be tuned to a known answer.

The real-merchant register ([GROUND-TRUTH-REGISTER.md](GROUND-TRUTH-REGISTER.md)) only shows the leaks one store happens to have. This plan adds leaks we cause ourselves on a store we control. We then know exactly what is wrong, when it started and when it was removed.

## Ground rules

- **Revluma stays read-only.** A person injects every fault by hand in Shopify Admin on the dev store. No fault is created through the Revluma app, its API or its access token.
- **Store:** `revluma-test-store-v1` (Revluma store id `3ed79446-cb6d-4a1c-b174-9ec1ab91fe15`). It is a development store with test data only. Payments use Shopify's Bogus Gateway; there are no real customers or cards.
- **One log row per fault.** Record the injection time (UTC) to the minute and the person, then the revert time. The scoring below depends on those timestamps.
- **Inject in two batches** of about eight faults, a day apart, so faults that touch the same data (for example price and stock on one product) do not mask each other. Use a different product for every product-level fault.
- **Do not revert** until the deadline has passed and the replay has been recorded.

## What counts as "detected"

**One detection cycle** is one completed store sync covering the fault's data domain, followed by one findings evaluation. At the current defaults (`STORE_SYNC_INTERVAL_MS` = 15 min, `INTELLIGENCE_FINDINGS_INTERVAL_MS` = 15 min) a cycle is about 30 minutes. Domains that sync less often set their own cycle length.

A fault is **detected** when, within **2 cycles** of injection:
1. a finding of the expected type is open for the store;
2. its evidence points at the injected object (the product, discount, page or order), not merely the same category;
3. the replay harness grades it a true positive against the probe or fault record (`POST /api/admin/leak-program/replay`, mode `recorded`).

Scorecard target R2: **100% of seeded faults detected within 2 cycles**, and no new false positive on the store in the same window. A fault whose detector belongs to a phase that has not shipped is reported as **missed**, not excused. The plan is the acceptance test for those phases.

After revert, the finding must leave the open set within 2 cycles: `cleared` for allow-listed types (REV-DEC-0035), or no longer re-emitted for the others.

## The faults

"Data" is the synchronized source the detector needs. **Synced today** means Revluma already syncs it. **Phase N** means the sync is added in that phase. "Detector" names the existing finding type, or the planned type and phase.

| # | Fault | Inject (Shopify Admin) | Expected finding | Detector | Data |
|---|---|---|---|---|---|
| SF-01 | **Stock out a top seller** | Pick the product with the most test orders. Set available quantity to 0 at every location and keep inventory tracking on. | Tracked variant of an active product sold out everywhere | `inventory_stockouts` (exists) | Inventory: synced today |
| SF-02 | **Zero price** | On a different active product, set one variant's price to 0.00 | Active product with a variant priced at zero | `active_products_zero_price` (exists) | Variants: synced today |
| SF-03 | **Extreme price** | On a third product, set a variant to 100× its usual price (for example 25.00 → 2,500.00) | Price outlier against the product's own history and its siblings | `price_outlier`, Phase 3 | Variants + order history: synced today |
| SF-04 | **Remove a shipping zone** | In the shipping profile, delete the zone for one country that has past test orders (or add a country with no rates) | Customers in a served market cannot check out with shipping | `shipping_coverage_gap`, Phase 3 | Delivery profiles with `locationsWithoutRatesCount`, zone countries and market delivery: Phase 1 (only a partial `shop.shipping_configuration` today) |
| SF-05 | **Expired discount still promoted** | Create code `SEEDED-EXPIRED` with an end date in the past, and put the code in the announcement bar | A promoted code that cannot be redeemed | `broken_discount`, Phase 3 | Discounts: Phase 1 (scope `read_discounts` granted, resource not synced). Theme text: Phase 1 |
| SF-06 | **Unreachable discount** | Create an active code `SEEDED-UNREACHABLE` with a minimum purchase of 10,000.00 | Active discount whose requirement no order has ever met | `broken_discount`, Phase 3 | Discounts: Phase 1 |
| SF-07 | **Mismatched policy** | Replace the refund policy with text that says all sales are final and makes no mention of digital goods, while at least 20% of active variants have shipping turned off | Refund policy that contradicts or omits what the catalogue sells | `policy_catalogue_mismatch`, Phase 3 (probe `refund_policy_omits_digital_goods` already exists) | Policies and variants: synced today |
| SF-08 | **Redirect chain** | Create URL redirects `/products/seeded-a` → `/products/seeded-b` → `/collections/all`, and one redirect to a deleted product | Redirect chain, or a redirect to a dead target | `redirect_defect`, Phase 3 | `content.redirects`: synced today |
| SF-09 | **Dead navigation link** | Add a main-menu item pointing at a page, then delete the page | Navigation link to a missing page | `dead_link`, Phase 3 | Navigation menus: Phase 1 (scope `read_online_store_navigation` granted, not synced) |
| SF-10 | **Blog post with no product links** | Publish a blog post of about 600 words with no product or collection links | Content that cannot lead to a purchase | `content_to_commerce_gap`, Phase 4 (structural variant: no product links; the traffic variant needs real sessions) | `content.blogs`: synced today |
| SF-11 | **Linked product unpublished** | Set a product that is linked from the menu or a page to draft | Linked or landed-on product that is no longer for sale | `products_unpublished_or_unavailable` (exists) | Products: synced today; links via navigation in Phase 1 |
| SF-12 | **Theme change** | Publish a different theme (a duplicate of the live theme with the add-to-cart button removed from the product template) | Theme changed, with a before/after conversion comparison and a "storefront cannot add to cart" warning | `theme_changed`, Phase 8 (alerts); add-to-cart breakage via pixel, Phase 5 | Themes: Phase 1. Pixel: Phase 5, blocked on `write_pixels` approval |
| SF-13 | **Order past its promised time** | Place a test order with Bogus Gateway (success card) and leave it unfulfilled for more than 48 hours | Paid order waiting more than 48 h for fulfilment | `unfulfilled_orders_backlog` (exists) | Orders and fulfilments: synced today |
| SF-14 | **Thin product pages** | Clear the description on 20 active products (at least 20% of the catalogue) | Many active products with no real description | `product_page_content_gap`, Phase 4 (probe `empty_product_descriptions` already exists) | Products: synced today |
| SF-15 | **Payment declines** | Place 3 test orders whose first attempt uses the Bogus Gateway decline card, then retry with the success card | Declined payment attempts above the threshold | `abandonment_payment_failures` (exists) | Order transactions: synced today |
| SF-16 | **Abandoned checkouts** | With a test customer, start 3 checkouts to the payment step and abandon them | Open abandoned checkouts with value | `abandoned_checkouts_open` (exists; it was blind before the Phase 0 cart-identity fix) | Abandoned checkouts: synced today |

That is 16 faults. 6 have a detector today (SF-01, 02, 11, 13, 15, 16); the rest are the acceptance tests for Phases 3, 4, 5 and 8. 9 need only data that is synced today. The other 7 need Phase 1 sync work first: shipping, discounts, navigation and themes.

## Phase 10 procedure

1. **Baseline.** Run `POST /api/admin/leak-program/replay` (mode `evaluate`) for the test store. Record the run id. Every open finding at this point is pre-existing and does not count.
2. **Batch 1** (SF-01, 02, 03, 07, 10, 13, 14, 16). Inject, logging each time. After 2 cycles, run a `recorded` replay and save the run id.
3. **Batch 2** (SF-04, 05, 06, 08, 09, 11, 12, 15). Repeat on the next day.
4. **Score.** For each fault: detected (yes/no), cycles to detection, the finding id, and whether the evidence named the injected object. Count any new finding not explained by a fault as a false positive.
5. **Revert** each fault, then confirm the finding leaves the open set within 2 cycles.
6. Record the table, run ids and timestamps in `LEAK-PHASE-10-REPORT.md`.

## Fault log template

| # | Injected (UTC) | By | Object | Detected (UTC) | Cycles | Finding id | Evidence names object | Reverted (UTC) | Left open set (UTC) |
|---|---|---|---|---|---|---|---|---|---|
| SF-01 | | | | | | | | | |
