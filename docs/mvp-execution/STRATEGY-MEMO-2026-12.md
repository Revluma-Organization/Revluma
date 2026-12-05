# Revluma: a brutal strategy memo

**To:** Splendor Benjamin (founder)
**From:** engineering
**Date:** December 2026
**Basis:** `dc94299` on `main`, the Phase 0 and Phase 1 leak-program reports, the ground-truth register, and a read of the detector contracts.
**Status:** advisory. Nothing here is implemented.

---

## 0. The one-line version

Revluma is a well-engineered product with a **19% recall problem**, and the missing 81% is not a reasoning problem — it is that **twelve of the sixteen leaks you can prove exist have no detector and never had one.** You are building reasoning intelligence on top of a sensor layer that is looking at about a fifth of the store.

---

## 1. What you said, and why it's the right frame

> "Help merchants uncover where their store is losing revenue — no matter where it is. Revluma needs to know every single possible place a merchant can be losing revenue. It doesn't fix it, it only surfaces its findings. If this is all it's doing right now, we need it to be more accurate, with great reasoning intelligence to spot revenue leakage that is unclear — the things merchants don't know are slowly costing them."

That is a précis, a searchlight problem: **find everything, and be right about it.** Two properties, and they pull against each other. Cheap. Expensive. Everything you do should be judged on recall and precision, and nothing else.

Which makes the number below the only number that matters.

---

## 2. The number

From the Phase 0 report and the Phase 1 replay:

| | |
|---|---|
| Ground-truth leaks present on the pilot store | **16** |
| Detected | **3** |
| **Detection rate** | **18.75%** |
| Precision (of what it did say) | **3/3, 100%** |

High precision, low recall. Revluma is currently a very careful witness who answers about one question in five.

Here is the breakdown nobody has pulled out, and it is the most important table in this memo:

| | Of 16 | Detected | Rate |
|---|---|---|---|
| **Deterministic** leaks ("something is broken") | **11** | 3 | 27% |
| **Statistical** leaks ("a rate is off") | **5** | 0 | **0%** |

**Zero statistical detections.** Every one of the five rate-anomaly leaks — cart→checkout drop, 0.099% conversion, search traffic dead end, mobile cart gap, −29.7% traffic decline — is undetected. These are precisely the "slowly costing them" leaks you described in your own words. They are the product's thesis, and the product currently cannot see a single one of them.

---

## 3. The finding that should change your roadmap

Of the sixteen ground-truth leaks, **four have a detector that already claims full coverage of that leak type:**

| Leak | Detector that claims coverage | Fired? |
|---|---|---|
| GT-01 open abandoned checkouts | `abandoned_checkouts_open` | **No** — killed by a sync bug (DI-02) |
| GT-12 inventory stockouts | `inventory_stockouts` | Yes |
| GT-14 payment declines | `abandonment_payment_failures` | **No** — never explained |
| GT-15 unfulfilled backlog | `unfulfilled_orders_backlog` | Yes |

**Two of four.** Your existing detectors fire on **50%** of the leaks they were explicitly built for.

So the honest statement of your position is not "we detect 3 of 16 with 4 detectors." It is:

> **We have 4 detectors. Half of them do not work. We have never diagnosed why one of them doesn't.**

GT-14 is the crux. `payment_declines` — 2 of 31 payment attempts failed over 60 days, a `DO_NOT_HONOR` card decline — is a textbook deterministic leak, has a detector assigned to it, and is silently missing. The Phase 0 report files it as "Phase 0 miss `payment_declines`: a detector change, Phase 3." **It should have been a P0 incident.** A detector that claims coverage and produces nothing is worse than no detector, because it is the reason you believe you have coverage you don't.

That is the single highest-leverage bug in the product right now, and it is not on any critical path.

---

## 4. Why the "reasoning intelligence" is not the bottleneck

You asked for better reasoning to spot unclear leakage. You are right that this is the long-term moat. But be precise about where you are:

- **Phase 2, merged yesterday (`#629`), already built the reasoning substrate.** Money ranges with low/likely/high, `certainty_class`, confidence intervals with sample size and test, recurrence, `overlap_group` deduplication, `cause_links`, `verification_plan`. All 23 detector types emit contract v2. Node/Python parity is golden-tested.
- **It has almost nothing to reason over.** Feed a reasoning layer 2 findings and it will reason beautifully about 2 findings. The quality of its output is capped by recall, not by its intelligence.
- **Contract v2's `unquantified_*` typing is doing honest work** — when the sample is too small it refuses to print a dollar figure. On the pilot store, that is most of the time. You built a rigorous honesty machine and pointed it at an empty plate.

**You are not blocked on intelligence. You are blocked on sensors.** Phase 2 was worth building — it is the standard every future detector is graded against, and I would build it again. But it is now finished, and going further into Phase 4/5/6 detector *logic* before fixing §3 is building higher on a short foundation.

---

## 5. Why "pixel" is not the answer either, yet

Your instinct — chase `write_pixels`, build the abandonment-reason engine (R3) — is the most exciting thing in the plan and the most differentiated claim you have. It is also, right now, a **distraction**, for one reason:

**Phase 1 proved product-level traffic is unavailable through ShopifyQL.** Shopify returned `Schema Error: Invalid dataset in FROM clause - products`. Your own report records `product_traffic: unsupported`. The pixel is the *only* path to product views and cart adds.

But look at the leak list again. **Ten of the sixteen leaks need no pixel at all.** They need data you already sync and detectors you have not written. If you spend the next month on pixel approval you will come back to a 19% recall problem with a nicer telemetry story.

The order is: **cheap deterministic walls first, then the pixel for the rooms that need it.** §6 shows it's a small number of detectors, not a large one.

---

## 6. What actually fixes recall

The good news, and it is genuinely good: **the 81% is concentrated.** Twelve leaks are missing, but they cluster into ten detectors, and six of them are near-trivial because the data is already in the database.

Ranked by leaks-per-unit-effort:

| Priority | Build | Covers | Why it's cheap |
|---|---|---|---|
| **P0** | Fix `abandonment_payment_failures` | GT-14 | Detector exists; diagnose only |
| **P0** | `abandoned_checkout_recovery_gap` | GT-02 | 45 checkouts with known customers, 0 recovered, 90 days, **$642** already measured |
| **P1** | `discount_dependence` | GT-13 | 23 of 29 orders discounted, $319.79 given, all in `orders` — **$319 already measured** |
| **P1** | `policy_catalogue_mismatch` | GT-16 | 61% digital variants vs a policy that never mentions digital goods. String comparison. |
| **P1** | `product_page_content_gap` | GT-11 | 404 of 1,027 active products under 80 chars. `char_length(description)`. |
| **P1** | `traffic_to_unavailable_products` | GT-10 | Draft products with landing sessions, no redirect |
| **P2** | `funnel_stage_rate_drop` recalibration | GT-03, 04, 05, 06, 07, 09 | Detectors exist for **all six**; all six are silent. Same disease as GT-14. |
| **P2** | `traffic_decline` | GT-08 | The only genuinely new statistical detector |

Count it: **two P0 + four P1 + one recalibration sweep clears eleven of the twelve.**

Two of those carry **recorded dollar figures already measured** — $642.30 in contactable abandoned cart value, $319.79 in discounts given. Phase 2's contract v2 means those figures land as honest ranges on day one.

**Projected recall: 3/16 → 9/16 (56%) on the P0+P1 set alone.** With the P2 sweep, realistically **13–14 of 16 (81–88%)**.

That is achievable in a small number of phases, and it moves the only number that matters from 19% to over 80%.

---

## 7. The uncomfortable truth about P2

The six funnel detectors exist and are all silent. GT-05 (`funnel_segment_conversion_gap`) has partial coverage on a leak that is genuinely loud: **one country, 31.1% of all traffic, 1,572 sessions, zero carts, zero orders.** That is not subtle. A detector built for segment conversion gaps should be screaming.

**Why are six funnel detectors silent?** I don't know, and neither does the register — it says "partial" for each and moves on. My hypothesis, from the Phase 1 work: the qualified-session denominator, the baselines, and the data contracts all landed in Phase 1, and the detectors were never re-tuned against them. Their thresholds were set when sessions were raw and unbounded. Now everything is `insufficient_volume` or below the line.

**If that is right, the P2 line item is not six detectors. It is one afternoon of threshold diagnosis on six existing detectors.** It is potentially the highest-leverage afternoon in the company.

That is a hypothesis, not a fact. **It must be tested before it is planned around** — see target 1 below.

---

## 8. The commercial problem I have to name

You asked for brutal. Three things do not survive contact with a paying merchant:

1. **`TRIAL_DAYS = 7` while two documents say 30 days.** You have now specified 30 days for the three email test stores and 7 for everyone else. That is a defensible decision, and it needs to be in code, in the docs, and in R7's wording — R7 grades the whole retention thesis against a 30-day trial that production does not implement. Right now nobody can tell which is true, including the software.
2. **$19/$29/month through Paystack, off-platform.** For a product whose entire promise is *find every leak* — that is cheap enough to be free but priced as if it were a tool. At $19 you need ~500 merchants to make 10k MRR; at $49 you need ~200. Against a 19% recall product, you will have neither. Price is not the problem — **recall is the price.**
3. **Every App Store requirement is still a Gap** (embedded App Bridge, session tokens, Shopify Billing, Shopify-initiated install). That is not a month of work. But **it does not matter yet** — you should not submit a 19%-recall product to review, because the reviews and the early merchants will grade you on exactly the thing that is broken.

---

## 9. What I would do, in order

**This week — diagnose, don't build.**
1. **Why is `abandonment_payment_failures` silent on GT-14?** One detector, real production data, read-only. This is a bug report, not a feature.
2. **Why are all six funnel detectors silent on GT-05?** Test the threshold hypothesis above.
3. Re-run the replay harness after each. The harness exists and is good — use it as the gate, not as a report.

The output of this week is not code. It is **one paragraph per detector explaining why it doesn't fire.** That document is worth more than any phase in the plan, because everything after it is built on the answer.

**Next two weeks — ship the P0/P1 detectors.** Four new deterministic detectors and $962 of already-measured money. Target: **9/16, ~56% recall, precision held at 100%.**

**Then — the recalibration sweep.** Target 13–14/16. If the threshold hypothesis holds, this is cheap. If it doesn't, you have learned something more important than the detectors themselves.

**Only then — the pixel, and the reasoning layer.** The pixel unlocks the product and content rooms. Contract v2 gives the reasoning layer an honest skeleton. But by then you will be feeding it twelve findings instead of two, and the difference in output quality will not be marginal — it will be the difference between a product that works and one that impresses you in a demo.

**Never — the Command Center, again.** It has been rebuilt four times in ten days. Phase 7 specifies a fifth structure. Do not touch it until the detectors can fill the structure you already have. A beautiful screen showing three findings is the most expensive way to advertise that you find three findings.

---

## 10. What would make me wrong

I want to be explicit, because a memo that can't be wrong is propaganda.

- **If the six funnel detectors are silent for a deep reason** — a broken sync, a missing join, a denominator bug — then P2 is not an afternoon, it is a phase, and the order above still holds but the timeline triples.
- **If Casa Carlini is unrepresentative** — one bookstore, one niche, one traffic profile — then 16 ground-truth leaks may not generalise, and the P0/P1 detectors may fire on nothing at the second store. **This is the single biggest risk in the plan and the cheapest to fix: add a second pilot store before the detectors ship, not after.**
- **If the $642.30 and $319.79 are upper bounds rather than losses** — they are labelled that way in the register, and the register is honest about it. Phase 2's `certainty_class` and money ranges will present them conservatively. Do not let them become marketing numbers.
- **If merchants don't care about the leaks you can find** — a merchant may genuinely care more about a beautiful dashboard than a 4% conversion rate. I don't believe it, but if your pilot tells you that, believe the pilot over this memo.

---

## 11. The one thing to hold onto

You built the measuring stick before the product. That is why this memo can be written at all — most founders cannot state their recall with a straight face, and you can state yours to two decimal places, with reproducible SQL behind it.

You are at 18.75% with 100% precision, on one store, with a harness that will tell you the truth after every change.

That is not a bad position. It is an unusually clear one. The work is to move one number from 19% to 80% without moving the other one from 100% to 90%, and the register says exactly where to start.

---

*Next action: diagnose GT-14 and the funnel detectors. Nothing else on this memo is executable until that paragraph exists.*
