# Leak program, Phase 5 report: pixel rollout and checkout "why" detectors

Plan: [revenue-leak program](../revenue-leak-program.md), §4, Phase 5. Decision: REV-DEC-0043.

Status: **code complete; live rollout pending.**

- Gate 5.4 (privacy) passes.
- Gate 5.3 (seeded check) passes in code. Its live run on the test store waits for the app release below.
- Gates 5.1 and 5.2 need the pixel live: 5.2 needs 14 days of events, and 5.1 also needs the Casa Carlini merchant to approve `write_pixels`.

The work goes ahead on the test store (`revluma-test-store-v1`, store id prefix `3ed79446`, main app) instead of waiting for that approval.

## What shipped

### Pixel health monitoring

`buildPixelHealth` lives in `pixelCheckoutDetectors.js`; `loadPixelHealth` lives in `funnelEvidenceService.js`. It reports one status per store:

| Status | Meaning |
|---|---|
| `not_installed` / `failed` | No pixel, or Shopify refused it. |
| `awaiting_events` | Turned on less than 48 hours ago, no event yet. |
| `no_events_after_install` | 48 hours after turning on, still no event. Usually the app embed is off in the theme, or no app version with the extension has been released. |
| `silent` | No event for 3 days. |
| `low_coverage` | Pixel page-view sessions are below 60% of ShopifyQL sessions over at least 7 full days and at least 200 Shopify sessions. |
| `healthy` | Coverage is measured and at or above 60%. |
| `healthy_coverage_unmeasured` | Events are arriving, but there are too few days or sessions to judge coverage. |

How coverage and consent are measured:

- **Coverage** counts distinct pixel `session_id`s with a `PAGE_VIEW` per UTC day. It is aggregated in SQL, so no event rows load. It is compared with the ShopifyQL `total` sessions of the same days. Only full days after the pixel was turned on count, and today is excluded.
- **Consent share** is the share of pixel sessions with marketing consent, out of the sessions that carry a consent state. The pixel only runs for shoppers who allow analytics, so this is what separates "missing pages" from "shoppers declined" when coverage is low (gate 5.1).
- **Where it shows.** Health appears in the funnel evidence, and in the pixel status endpoint (`GET /funnel/pixel`, field `health`). The Store pixel card shows it in one plain line: "Seen in 70% of Shopify sessions over the last 14 days (7,000 of 10,000)". The line is amber below 60%, and says so when there is not enough traffic to judge.
- **Alert.** `no_events_after_install`, `silent` and `low_coverage` raise a `pixel_tracking_gap` finding. A healthy pixel clears it.

### Detectors

All eight are in `Backend/src/services/pixelCheckoutDetectors.js` and are pure. `funnelEvidenceService.buildPixelEvidence` and `buildProductEvidence` aggregate the events. None of them states money: they report rates and counts.

| Plan row | Type | Rule (`PIXEL_RULES`) | Certainty |
|---|---|---|---|
| Drop-off by checkout step | `checkout_step_dropoff` | Continuation rate from one step to the next (started → contact → address → shipping → payment → completed), this 28 days against the store's previous 28. Needs ≥ 30 per arm, z ≥ 2.58, relative drop ≥ 20%. Needs the pixel live for the whole previous window. | Statistical: Newcombe interval |
| Product viewed, never added | `product_view_to_cart_gap` | A product's viewer-to-adder rate against all other products. Needs ≥ 50 viewers, ≥ 200 for the rest, z ≥ 2.58, rate ≤ half the rest. Up to 5 listed. | Statistical |
| Cart removals | `cart_removal_concentration` | Share of a product's cart adds later removed, against the rest. Needs ≥ 20 adds, ≥ 50 for the rest, z ≥ 2.58, relative gap ≥ 30%. | Statistical |
| Mobile and desktop friction | `checkout_device_friction` | Checkout completion, mobile against desktop. Needs ≥ 30 per arm, z ≥ 2.58, relative gap ≥ 20%. Names the step with the widest gap. | Statistical |
| Payment method by device | `payment_method_device_gap` | A payment method's share of completed orders, by device. Needs ≥ 20 orders per arm, z ≥ 2.58, share gap ≥ 15 points. With several methods it reports the one with the lowest share ratio (z breaks ties): with two methods the shares mirror each other, so z alone would pick arbitrarily. | Statistical |
| Discount code rejected | `discount_code_rejected` | One of the store's own codes refused in ≥ 3 checkouts. States the code's status from the synced discounts (for example `EXPIRED`), and how many refusals were for values that are not store codes. | Recorded |
| Checkout alerts and errors | `checkout_error_recurring` | The same store-side alert in ≥ 3 checkouts. Store-side means `CHECKOUT_ERROR`, `DELIVERY_ERROR`, `INVENTORY_ERROR`, `MERCHANDISE_ERROR`, or a checkout extension error. Shopper input errors are not counted. | Recorded |
| (health) | `pixel_tracking_gap` | See above. | Recorded (data gap) |
| Zero-result search | `search_zero_results` | Existing detector, now fed. | Unchanged |

Common rules:

- Statistical checkouts count only once they are 6 hours old, so a checkout in progress is never counted as abandoned. Record checks use every checkout in the window, because their outcome (a refusal, an error) has already happened.
- A checkout that spans the window boundary is counted once, by its first event.
- The 8 existing pixel-fed funnel detectors (shipping-cost shock, checkout errors, payment failures, zero-result search and the others) read the same evidence. They become active as soon as events arrive.

`product_view_to_cart_gap` was declared in Phase 4 as cannot_assess (REV-DEC-0042 §6). It is now a live detector with a real data contract: `pixel_live` plus `product_view_events_available`.

### Pixel and ingestion changes

- **Payments.** The collector sends the first three payment transactions of a completed checkout, as provider and method labels only. The normalizer keeps the first one.
- **Discount codes.** For `DISCOUNT_ERROR` alerts the collector sends the typed code. The server keeps it only if it is one of the store's own codes (spec §6.3).
- **Checkout token.** Shopify's `alert_displayed` and `ui_extension_errored` events carry no checkout (checked in `@shopify/web-pixels-extension` 2.18.0). The collector therefore attaches the last checkout token seen on the page. If there is none, the backend joins the alert to the latest checkout in the same pixel session.
- **Redaction** of alert messages, extension error messages and search queries, in the pixel and again on the server (spec §6.4).

### Contract and parity

- 8 types were added to finding contract v2: 56 types in total. Each has a minimum sample, profile, cause links and verification.
- The funnel contract was updated, along with the detector data contracts, the leak wave B contract (no more unassessable pixel types) and Python parity (`finding_contract.py`, `finding_evidence.py`).
- The v2 sample fixtures were regenerated. The Python golden file did not change.

### Ground-truth probes (probe set v4)

Two independent SQL probes grade the seeded check. They read `events` directly and share no code with the detectors. Each counts once per checkout, by hashed token, or by session when Shopify sent the alert without one.

- `pixel_discount_code_refused` has a full matcher: `discount_code_rejected`.
- `pixel_checkout_error_recurring` has a full matcher, `checkout_error_recurring`, and a partial one, `abandonment_checkout_errors`.
- Both count as sufficient only when the pixel recorded at least 3 checkouts in the window.

`integrity_pixel_not_live` (DI-04) gains a partial matcher: `pixel_tracking_gap`.

Both new probes were run read-only against production on the test store (`/*p5a06*/`, `/*p5a07*/`). The SQL parses, and both are absent and insufficient (0 pixel checkouts). This is correct, because no pixel is live yet. On the pilot store they stay insufficient, so the Phase 4 detection figure (16/16) is unchanged.

## Acceptance

| Gate | Result | Evidence |
|---|---|---|
| 5.1 Pixel live on Casa Carlini and every consenting active store, coverage ≥ 60% or the gap explained by consent | **Pending** | Health monitoring and coverage are built and tested. It needs the app release, then the test store first, then Casa Carlini after the merchant approves `write_pixels`. |
| 5.2 Each checkout step measured over 14 days | **Pending (time)** | The step funnel (contact, address, shipping, payment) is measured from the first event. 14 days of events are needed after the pixel goes live. |
| 5.3 Seeded broken discount code and forced checkout error detected within one cycle | **Pass in code; live run pending** | `pixelCheckoutDetectors.test.js` → "seeded check". Real collector output for 3 checkouts, each with a refused store code (`EXPIRED`) and a delivery error, goes through the normalizer. One `evaluateFunnelFindings` pass (the 15-minute `intelligence-findings` cycle) returns both findings, certified. The live run is described below. |
| 5.4 No PII stored beyond the documented spec; privacy review recorded | **Pass** | The spec is in `docs/PIXEL_EVENT_SPEC.md` §6. The review is below, and tests pin it. |

## Privacy review (gate 5.4)

Reviewed on 2026-11-18 against the code in this phase. It covers every field the pixel can send and every field the server stores.

**Method.** Each field in `collector.js` was traced to `pixelEventNormalizer.js` and the `events` row, and the result compared with spec §6. Every free-text path was checked for typed shopper input: alert messages, extension error messages, search queries, discount codes and payment labels.

**Findings, and what was done:**

1. **Fixed in this phase: typed values in `alert.value`.** Shopify's `alert_displayed` carries the value the shopper typed in the field that raised the alert. That can be an email address, a phone number, a street address or a gift card number. The pixel now never forwards it, except as the discount code for `DISCOUNT_ERROR`. The server keeps that code only if it is one of the store's own codes; anything else becomes `discount_code_known: false`.
2. **Fixed in this phase: free-text messages.** Alert and extension error messages can echo shopper input, for example "ann@example.se is not valid". They are now redacted in the pixel and on the server, and capped at 160 characters. Emails become `[email]`, and phone or card-length digit runs become `[number]`.
3. **Fixed in this phase: search queries.** A shopper can paste an email or phone number into the search box. Search queries are now redacted on the server the same way. Queries were already lower-cased and truncated, and detectors only surface queries seen repeatedly.
4. **Payment labels** are kept only if they look like labels (letters and short tokens, no run of 4 or more digits, at most 60 characters). Card numbers, last digits and payer data are never read.
5. **Identifiers.** The checkout token is stored only as a salted, store-scoped hash, truncated to 32 hex characters. The `clientId` is Shopify's anonymous id and is never linked to a customer, and `customer_id` is never set from the pixel. Only the URL path is stored (no query string, so no checkout keys), only the host for referrers, and only a device class instead of the user agent.
6. **Consent.** The extension declares `customer_privacy.analytics = true`, with marketing, preferences and sale of data off. Shopify therefore runs it only when the shopper allows analytics, or where the store's privacy settings do not require consent. The consent flags travel with every event and feed the consent share.
7. **Deletion and retention.**
   - Pixel rows are deleted with the store's other events on Shopify's `shop/redact` webhook (`privacyWebhookService.js`).
   - `customers/redact` deletes by customer id. Pixel rows never carry one, so they hold nothing that request could point at.
   - There is no time-based retention limit for `events` today. That is a follow-up, not a gate 5.4 failure: the gate is about what is stored, not how long.

**Tests that pin this:**

- `pixelCheckoutDetectors.test.js` → "privacy":
  - unknown codes, gift card numbers, emails, card numbers and checkout keys never reach a row;
  - a non-discount alert never keeps a typed value;
  - search queries and messages are redacted.
- The seeded check additionally asserts that a typed street address never reaches the database.
- `pixelCollectDiscountCodes.test.js`: if the store codes cannot be read, no code is kept.
- `collector.test.js` (extension): the pixel side of redaction, and the checkout token on alerts.
- `funnelIntelligence.test.js`: collector to normalizer without personal data.

**Residual risk.** A merchant could create a discount code that is itself personal data. That is the merchant's own data, stored as the merchant wrote it. `product_title` and `collection_title` are catalogue data, not shopper data.

Result: **no PII is stored beyond the spec.**

## Live rollout (test store first)

All the code is in this PR. The steps below are done by an operator, and the order matters (REV-DEC-0043 §5).

1. **Release an app version with the extension and `write_pixels`.**
   - Run `npx shopify app config link` for the main app.
   - Then run `npx shopify app deploy`.
   - The Dev Dashboard's "Create a version" cannot add an extension.
2. **Set `SHOPIFY_SCOPES` on Render.** Take the union of the current value and the 26 read scopes, plus `write_pixels`, and never `write_discounts`. The granted scopes are the intersection of the declared scopes and the OAuth request; declaring alone fails silently.
3. **Reconnect the test store** in Revluma. Check that `stores.granted_scopes` now contains `write_pixels`.
4. **Turn on Storefront insight** on the store card. The connection row should go from `awaiting_events` to `active` after the first visit, and the card shows the health line.
5. **Seed gate 5.3:**
   - Make one of the store's discount codes unusable, for example by giving it an end date in the past.
   - Remove the shipping rates for one test country, so checkout shows "Shipping not available" (`DELIVERY_ERROR`).
   - Then run 3 checkouts, each entering the code and using an address in that country.
   - Within one 15-minute cycle, `discount_code_rejected` and `checkout_error_recurring` should open.
   - Grade the result with `node Backend/scripts/leak-replay.js --store <id> --as-of <now> --mode evaluate`. Both probe-set-v4 probes should be present, sufficient and detected.
6. **Coverage and steps.** Browse normally for 14 days. Pixel health then reports measured coverage, and the step funnel covers 14 days (gate 5.2 on the test store).
7. **Casa Carlini.** Once the merchant approves `write_pixels`, repeat steps 1–4 with the pilot app config (`--config casa-carlini`). Gate 5.1 is measured there.

## Deferred

- Gate 5.1 on Casa Carlini waits for merchant approval. The test store shows the path works.
- Payment availability by device reports orders by method that a shopper completed. A method that is offered but never chosen is visible only as a low share, not as "missing". Shopify's pixel events do not list the methods that were offered.
- A time-based retention limit for `events`, which covers pixel rows (privacy review §7).
- Phase 6 (abandonment reasons) builds on these events.
