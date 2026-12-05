# Revenue-Leak Program: Phased Build Plan and Final Acceptance Guarantee

**Status:** Plan approved for phase-by-phase execution (2026-12-04). Phases 0–4 complete (reports in `implementation/LEAK-PHASE-{0,1,2,3,4}-REPORT.md`). Phase 5 code is complete and gate 5.4 passes. Gates 5.1–5.3 are pending the live pixel rollout, starting with the test store (`implementation/LEAK-PHASE-5-REPORT.md`).
**Owner:** Splendor Benjamin (product); build by agent sessions, one phase at a time.
**Baseline evidence:** deep review of 2026-12-04 against the Casa Carlini pilot (`a251e17b`), read-only.

---

## 1. What we are building (requirement register)

These are the founder's requirements in his own words. They are the test that the final audit (Phase 10) is graded against.

| ID | Requirement |
|---|---|
| **R1** | Cover the **entire store lifecycle**: traffic → products → add to cart → checkout → payment → fulfilment → refunds/returns → repeat purchase. |
| **R2** | Find "things that are **really a problem** that store owners barely even notice". |
| **R3** | Know **why carts are abandoned**, whether it is a **repeated pattern**, and "what is really stopping the traffic from purchasing". |
| **R4** | "Not just conversion alone, BUT **WHERE SINGLE PLACE A STORE CAN BE LOSING MONEY**, and Revluma should know it and know what's going wrong." |
| **R5** | "We can take as much data as we need but we need to be **more accurate**." |
| **R6** | The **Command Center** shows exactly what a merchant needs. |
| **R7** | After the 30-day trial, the merchant feels they **can't run the store without Revluma**. |

Standing product rules that apply to every phase:
- Revluma stays read-only. It never changes a store, sends campaigns or guarantees revenue.
- No invented numbers. Every dollar figure has a method, a range and its evidence.
- Sample or demonstration data is always labelled.
- A blind spot is shown as a blind spot, never as "all clear".

## 2. Baseline (where we are today)

Measured on Casa Carlini, 2026-12-04:
- Revluma shows **2 open findings**: stockouts and an unfulfilled-orders backlog.
- The data already shows at least **9 more real problems**: the Phase 0 ground-truth list starts from these.
  1. 0.09% session → order rate.
  2. 32% of traffic (China) can never buy.
  3. About 1,120 blog visits produced 2 carts.
  4. 1,788 search sessions produced 0 orders.
  5. 47 abandoned checkouts ($709): 0 recovered in 80 days, while 45 of them have a known customer.
  6. 23 of 29 orders were discounted.
  7. The refund policy uses clothing wording on a bookstore.
  8. 404 of 1,027 active products have thin descriptions.
  9. There were 2 `DO_NOT_HONOR` card declines.
- Structural gaps:
  - shipping amounts are 0/35 orders and 0 abandoned checkouts across all stores;
  - the pixel is live on 0 stores;
  - about 10 synced resources feed no detector;
  - detectors compare segments only with each other, never with a baseline;
  - most findings carry no dollar figure.

## 3. How every phase runs (process contract)

1. **One phase at a time.** A phase starts only after the previous one passes its exit gate and the founder says go.
2. Each phase ships as one or more PRs. Every PR follows the same steps:
   - tests are added;
   - CI is green and there is zero migration drift;
   - new migrations are added to `release-candidate-verification.yml`;
   - the PR is merged;
   - the founder triggers the Render deploy;
   - the result is verified in production.
3. **Exit gate.** Each phase has numbered acceptance checks. "Done" means every check passed with evidence: a test name, a query result, a screenshot or a replay report. "Code merged" is not "done".
4. **Phase report.** At the end of each phase, add `docs/mvp-execution/implementation/LEAK-PHASE-<n>-REPORT.md`. It contains:
   - the acceptance table with a PASS or FAIL per check;
   - links to the evidence;
   - anything deferred, with the reason.
5. **Regression rule.** A later phase may not lower the precision or detection rate an earlier phase recorded. The replay harness from Phase 0 is re-run at every exit gate.

---

## 4. The phases

### Phase 0: Ground truth and measurement harness
*Build the measuring stick before building anything it will measure.*

**Deliverables**
- **Ground-truth leak register** for Casa Carlini: every known leak, with its evidence query, lifecycle stage and a $ estimate where one is possible. It is compiled independently of the detectors and starts from the 9 problems in §2.
- **Seeded-fault test plan** for the dev store `revluma-test-store-v1`, which we control. It covers about 15 deliberate faults that a person injects in Shopify Admin (Revluma stays read-only). Examples:
  - remove the shipping zone for a country;
  - stock out a top seller;
  - create a broken or expired discount;
  - add a mismatched policy;
  - add a redirect chain or a dead link;
  - publish a blog post with no product links;
  - set a zero or extreme price;
  - change the theme;
  - create an unfulfilled order past its promised time.
- **Replay harness**:
  - runs any detector "as of" a past date over stored snapshots and records;
  - outputs what it would have flagged;
  - compares that against the ground truth to give precision, detection rate and the $ error.
- **Precision ledger table**: one row per detector per run, with true and false positives, merchant feedback, and a verification outcome when one exists.

**Exit gate**
- 0.1 The ground-truth register exists, with at least 10 entries for Casa Carlini, and each entry has a reproducible query.
- 0.2 The replay harness runs the current detectors and produces the baseline score. Today we expect a detection rate of about 2/11.
- 0.3 The seeded-fault plan is written; the injections themselves happen just before Phase 10.
- 0.4 The precision ledger migration is deployed.

### Phase 1: Data foundations
*Fix the data before trusting any conclusion drawn from it.*

**Deliverables**
- **Shipping, tax and duties amounts**:
  - fix the sync mapping for orders and abandoned checkouts;
  - backfill history;
  - capture shipping lines (method and price) and the ship-to country.
- **Money-field definitions pinned by tests**:
  - whether subtotal is before or after discounts;
  - how discounts are allocated per code and per line;
  - net revenue after refunds.
  - (The "66% off" mistake from the review must be impossible.)
- **Traffic-quality model**:
  - classify non-buying and suspected-bot segments (country, referrer, bounce, zero carts across N weeks);
  - produce a "qualified sessions" denominator next to the raw count.
- **Partial-period normalisation**: the current week is compared pro rata, so partial weeks stop producing fake drops.
- **Store-own baselines**: rolling 4- and 8-week baselines per funnel stage and segment.
- **Per-detector data contract**:
  - each detector declares the resources, freshness and minimum sample it needs;
  - when the contract is not met, the result is "can't assess" rather than "nothing found".
- **Product-level traffic**: product views and cart adds per product from ShopifyQL. Verify availability first.
- **Content bodies**: blog articles and pages, with the product links they contain. Verify what is already synced.

**Exit gate**
- 1.1 After backfill, at least 98% of shipped orders in the last 90 days have a non-null `shipping_amount`, cross-checked against Shopify Admin for 10 sampled orders.
- 1.2 Money definitions are covered by tests, and 10 sampled orders reconcile to Shopify Admin to the cent.
- 1.3 Qualified and raw sessions reconcile with ShopifyQL totals within ±1%. Casa Carlini's China segment is classified as non-buying.
- 1.4 Partial-period normalisation is tested. Replaying the 4-day final week no longer reports a −40% drop.
- 1.5 Every existing detector has a data contract, and a missing contract renders "can't assess".

### Phase 2: Money and confidence standard (finding contract v2)
*Every finding speaks in dollars, with an honest confidence level.*

**Deliverables**
- Contract v2 fields:
  - `money` with low, likely and high values, currency, period, `method_id` and inputs;
  - `certainty_class`: deterministic (something is broken) or statistical (a rate is off);
  - `confidence` with an interval, sample size and test used;
  - `recurrence`: seen in N of the last M windows;
  - `overlap_group`, so two findings never count the same lost dollar;
  - `cause_links`;
  - `verification_plan`.
- Statistical rules:
  - minimum sample sizes;
  - Wilson or Beta intervals;
  - the store's own baseline first, with industry benchmarks only as labelled context;
  - the conservative estimate is the headline number.
- All existing detectors move to v2: the 8 funnel detectors plus the engine detectors with urgency 0–14.
- A deduplicated "money at risk" aggregate per store.

**Exit gate**
- 2.1 100% of open money-type findings carry a v2 money range and method. Non-money findings are explicitly typed.
- 2.2 A test proves that overlapping findings never double count in the aggregate.
- 2.3 Node and Python parity tests pass. The Python golden fixtures are updated deliberately.
- 2.4 Replaying the existing detectors gives precision at least as high as the Phase 0 baseline.

### Phase 3: Detector wave A, deterministic "broken things" (existing data, no pixel)
*Certain problems that small stores can act on today.*

| Detector | Data |
|---|---|
| Abandoned-checkout recovery not working (known customer, never recovered) | `abandoned_carts`, customers |
| Shipping zone gap: countries with qualified sessions or carts but no zone or rate | shipping_configuration, ShopifyQL country |
| Shipping cost shock: shipping as % of cart against completed orders | Phase 1 shipping amounts |
| Payment decline patterns by gateway and error code; gateway outage spike | order transactions |
| Demand-weighted stockouts (a seller is out; $ from velocity) | inventory, orders, product traffic |
| High-risk orders that were fulfilled; disputes and chargebacks | order.risk, disputes |
| Late fulfilment against the promised window | fulfillments, shipping policy |
| Policy mismatch and missing policies (wording that contradicts the catalogue) | shop.policies, product types |
| Dead URLs, redirect chains, internal links to removed products | content.redirects, landing paths, products, menus |
| Discount leakage: code-volume spikes, stacking, depth, dependence | discount-nodes, orders |
| Returns and refunds by product and reason | order.returns, refunds |
| Theme or settings change followed by a conversion drop | themes, funnel snapshots |

**Exit gate**
- 3.1 Every detector has unit tests, a data contract and v2 money and certainty fields.
- 3.2 Replay on Casa Carlini detects every ground-truth entry that wave A covers.
- 3.3 Deterministic precision is at least 95% on replay: each flag is checked by hand against the store.
- 3.4 In production after deploy, Casa Carlini shows the new findings with correct dollars. They are spot-checked against Shopify Admin.

### Phase 4: Detector wave B, traffic, content, product and retention (existing data, no pixel)
*The quiet leaks merchants never notice.*

- Non-buying traffic segments: what share of traffic and spend can never convert.
- A real traffic decline against the store's own baseline, by source.
- Dead-end landing pages and search traffic: high sessions, near-zero carts.
- Content-to-commerce gap: high-traffic articles that link to no product.
- Product page leaks: high-view products with low add-to-cart, linked to thin descriptions, missing media, price or stock problems.
- Price anomalies: outliers within a collection or type, and sale-price errors.
- Retention: one-and-done rate, lapsing repeat buyers, cohort decay.
- Segment and stage detectors re-tuned onto qualified sessions and baselines.

**Exit gate**
- 4.1 Statistical detectors fire only above their minimum sample, and every finding carries a confidence interval.
- 4.2 Statistical precision is at least 85% on replay.
- 4.3 Replay detects 100% of the remaining Casa Carlini ground-truth entries that existing data can cover. Pixel-only items are tracked for Phase 5.
- 4.4 Production spot-check on Casa Carlini plus at least one other active store.

### Phase 5: Pixel rollout and checkout "why" detectors
*See inside the session: which step, which error, which product.*

**Dependencies**
- The merchant approves `write_pixels`. Charles is pending.
- The main app version with the pixel extension is released.
- Consent handling is verified.

**Deliverables**
- Pixel activation per store (`webPixelCreate`), with health monitoring:
  - event volume against ShopifyQL sessions, giving a coverage ratio;
  - consent share;
  - alert when the pixel goes silent.
- Detectors:
  - drop-off by checkout step (contact → address → shipping → payment);
  - product viewed but never added;
  - cart removals;
  - discount code rejected at checkout;
  - checkout alerts and errors;
  - payment method availability by device;
  - mobile and desktop friction;
  - search with zero results (existing detector, now fed with data).
- The 8 existing pixel-fed funnel detectors become active with real data.

**Exit gate**
- 5.1 The pixel is live on Casa Carlini and every consenting active store. Pixel `page_viewed` sessions are at least 60% of ShopifyQL sessions, or the gap is explained by measured consent.
- 5.2 Each checkout step is measured for a 14-day window.
- 5.3 Seeded check: a broken discount code and a forced checkout error on the dev store are detected within one detection cycle.
- 5.4 No PII is stored beyond the documented pixel event spec. A privacy review is recorded.

### Phase 6: Abandonment-reason engine and root cause
*Answer "why", and say whether it keeps happening.*

**Deliverables**
- **A reason for each abandoned checkout**, with evidence. Possible reasons:
  - shipping shock;
  - out of stock;
  - payment declined;
  - code rejected;
  - checkout error;
  - left at step X;
  - price above typical;
  - unknown.
- **Pattern engine**: recurring reasons by product, country, device, source and time, with recurrence counts and trend.
- **Change timeline**: theme publishes, price changes, stockouts, discount start and end, shipping or policy edits. These are detected from synced diffs and linked as likely causes of metric shifts, labelled "coincides with", never "caused by" unless it is proven.
- **"What is stopping traffic from buying" ranking**: reasons ranked by dollars across the funnel.

**Exit gate**
- 6.1 With the pixel live, at least 70% of abandoned checkouts in a 30-day window get a specific reason. The unknown share is reported and never hidden.
- 6.2 Reason accuracy is at least 85% on a hand-audited sample of 30 checkouts.
- 6.3 Recurring patterns appear only with at least 3 occurrences across at least 2 windows.
- 6.4 Replay: every seeded fault on the dev store is linked to its change event.

### Phase 7: Command Center rebuild
*One screen that tells the merchant where the money is going.*

**Sections**
1. **Money at risk** (deduplicated range) next to **verified recovered** (from Phase 8; empty-state copy until then).
2. **Funnel view**: visits → qualified → product views → cart → checkout → paid → kept after refunds. Each stage shows its rate against the store baseline and the dollars lost there, with a drill-down.
3. **Top 3 leaks** by dollars × confidence. Each shows:
   - what is happening;
   - the evidence;
   - the likely cause;
   - what to do in Shopify Admin;
   - how Revluma will verify the fix.
4. **Traffic quality**: qualified against raw.
5. **Since yesterday**: urgent breaks.
6. **Fixed and proven.**
7. **Blind spots**: what Revluma can't see yet, and how to enable it.

**Exit gate**
- 7.1 Every number on screen reconciles to the API payload. A test asserts no value is computed or invented client-side.
- 7.2 Every section has a correct empty, partial and blind-spot state, each with a test.
- 7.3 It works on mobile. Existing Overview viewport and overflow tests are extended.
- 7.4 Founder sign-off on the live Casa Carlini Command Center.

### Phase 8: Proof loop and alerts
*Show what was fixed, and confirm the fix worked.*

**Deliverables**
- **Fix verification**:
  - when a merchant marks a finding fixed, or the condition clears, Revluma measures before and after against the baseline, with significance;
  - "recovered" counts only when it is verified, and is shown as a conservative range.
- **Recovered-revenue ledger** per store, cumulative since joining.
- **Alerts** for urgent breaks: gateway decline spike, checkout error spike, top-seller stockout, pixel silent, traffic collapse. They go by email and in the app, opt-in, with rate limits.
- **Daily leak digest and weekly summary email**: opt-in, links into the Command Center.
- **Merchant feedback** on each finding ("accurate / not accurate / already knew") feeds the precision ledger. A detector whose precision falls below its threshold is automatically held back for review.

**Exit gate**
- 8.1 The verification method is tested on synthetic before-and-after data: true effects are confirmed and noise is not.
- 8.2 At least one real verified recovery on a pilot store, or a documented reason why none happened yet. Nothing is fabricated.
- 8.3 In replay, alerts fire within 1 detection cycle of a seeded break, with no more than 1 false alert per store per week.
- 8.4 The precision ledger shows live feedback from at least one pilot merchant.

### Phase 9: Trial-to-paid experience
*Value in the first hour, and proof by day 30.*

**Deliverables**
- **First-hour Store Leak Report**: on connect, Revluma runs detectors over history and shows "here's what we found", with dollars and confidence.
- **Trial value moments**:
  - day 1: first report;
  - day 7: first weekly summary;
  - day 14: first verification;
  - day 25: trial summary.
- **Trial-end summary**: "Revluma found $X at risk; you fixed N; $Y is verified recovered; these leaks are still open."
- Hand-off to the existing plan or billing flow. Confirm the current billing state at phase start; do not build billing unless asked.
- No fake urgency or scarcity, and no invented results.

**Exit gate**
- 9.1 A fresh connect on the dev store produces the first report within 60 minutes of sync completing.
- 9.2 The trial summary numbers reconcile with the ledger and the findings.
- 9.3 The founder signs off on the copy.

### Phase 10: Final acceptance audit (the guarantee)
*Independent verification that R1–R7 were achieved.*

1. Inject the seeded faults on the dev store from the Phase 0 plan, then wait 2 detection cycles.
2. Re-run the replay harness across all active stores.
3. Grade every requirement against the scorecard below and publish `LEAK-PROGRAM-ACCEPTANCE.md` with the evidence.
4. Any FAIL goes back to its phase. The program is not "done" while a hard requirement fails.

---

## 5. The guarantee: final acceptance scorecard

This is what we commit to proving. Each line is measured, not asserted.

| Req | Pass criteria (all must pass) | Evidence |
|---|---|---|
| **R1** Full lifecycle | Every one of these 9 stages has at least 1 active detector and a funnel stage in the Command Center: traffic, landing/content, product, cart, checkout, payment, fulfilment, refunds/returns, retention. | Coverage matrix generated from the detector registry |
| **R2** Hidden problems | **≥ 90%** of the Casa Carlini ground-truth leaks are detected, and **100%** of seeded dev-store faults are detected within 2 cycles. | Replay report and seeded-fault report |
| **R3** Why carts are abandoned | **≥ 70%** of abandoned checkouts get a specific reason, with **≥ 85%** accuracy on a 30-checkout hand audit. Recurring patterns are shown with counts. (Requires the pixel live on the store.) | Reason-engine report and audit sheet |
| **R4** Every place money is lost | **100%** of money findings carry a conservative $ range and method. The aggregate is deduplicated. Every lifecycle stage reports $ lost, or "can't assess" with the reason. | Contract test and Command Center screenshot |
| **R5** Accuracy | Deterministic precision **≥ 95%**, statistical **≥ 85%** (replay plus hand check). Money figures reconcile to Shopify Admin or ShopifyQL within **±2%**. Merchant "not accurate" feedback **< 10%**. | Precision ledger and reconciliation sheet |
| **R6** Command Center | All 7 sections are live, reconciled to the API, with empty, partial and blind-spot states, on mobile and desktop. Founder sign-off. | Tests, screenshots and sign-off |
| **R7** Can't live without | The first report arrives within 60 minutes of connect. Alerts work. The verified-recovered ledger is live. The trial summary is accurate. | Phase 8 and 9 evidence |

**What this guarantee covers, and what it can't**
- **Guaranteed:** the product does what R1–R7 describe, at the accuracy levels above, proven with evidence on real and seeded stores. If a line fails, we keep building; we don't relabel it as done.
- **Not something code can guarantee:** that a given merchant will pay, or that their revenue will rise. Those depend on the merchant acting on findings and on traffic volume. Low-traffic stores also limit statistical detectors; deterministic detectors cover them.
- **The commercial test after Phase 10:**
  - pilot merchants act on findings;
  - at least one verified recovery is recorded;
  - we ask them directly whether they would pay.
  - This is tracked as business validation, separate from engineering acceptance.
- **External dependencies that can block a line:**
  - merchant pixel approval (R3);
  - Shopify protected-data and ShopifyQL access;
  - enough traffic for statistical tests.
  - A blocked line is reported as **BLOCKED (external)** with the reason, never as PASS.

## 6. Phase summary

| # | Phase | Pixel needed | Key outcome |
|---|---|---|---|
| 0 | Ground truth and harness | No | We can measure accuracy |
| 1 | Data foundations | No | The data is correct and complete |
| 2 | Money and confidence standard | No | Every finding has honest dollars and confidence |
| 3 | Wave A: broken things | No | Certain, actionable leaks |
| 4 | Wave B: traffic, content, product, retention | No | The quiet leaks |
| 5 | Pixel and checkout "why" | **Yes** | Inside-the-session visibility |
| 6 | Abandonment reasons and root cause | Mostly | "Why" and "is it repeating" |
| 7 | Command Center rebuild | No | One screen for the money |
| 8 | Proof loop and alerts | No | Verified recovered revenue |
| 9 | Trial-to-paid | No | First-hour value, day-30 proof |
| 10 | Final acceptance audit | n/a | The guarantee, graded |

Phases 5 and 6 depend on merchant pixel approval. If approval is still pending when Phase 4 ends, Phase 7 can run first, and Phases 5–6 resume once approval lands.
