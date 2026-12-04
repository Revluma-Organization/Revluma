# Leak program, Phase 2 report: money and confidence standard (finding contract v2)

Plan: [revenue-leak-program.md](../revenue-leak-program.md) §4, Phase 2. Decision: REV-DEC-0039 (finding contract v2).

Status: **COMPLETE.** All four exit gates pass. PR #629 merged as `dc94299` at 2026-12-04 20:44 UTC, with all 7 CI checks green. Both backend services (Node and Python) were deployed on Render on 2026-12-04. The production checks were read-only and ran on 2026-12-04 between 20:57 and 21:25 UTC. The first post-deploy pilot sync finished at 21:13:53 UTC and the findings were re-detected at 21:18 UTC.

## Acceptance

| Gate | Check | Result | Evidence |
|---|---|---|---|
| 2.1 | 100% of open money-type findings carry a v2 money range and method; non-money findings are explicitly typed | **PASS.** In production, **16/16** open findings carry `evidence.contract_v2`: 2 money and 14 non-money. **2/2** money findings have `low ≤ likely ≤ high`, a currency and a `method_id`. **14/14** non-money findings carry a `non_money_type`, and none is `unquantified_*` after the re-detect. The 2 money findings are `abandoned_checkouts_open`, 20.13 USD (`recorded_open_checkout_value_v1`, group `conversion_loss`), and `unfulfilled_orders_backlog`, 667.47 USD (`recorded_unfulfilled_order_value_v1`, group `unfulfilled_order_value`). The non-money types are integration_health ×2, outcome_observation ×5, configuration ×2, catalog_state ×2 and availability_state ×3. | `findingContractV2.js` (builder and validator). It is persisted by `intelligenceFindingsRepository.persist`, and the scheduler's `backfillFindingContracts` gave contracts to the rows recorded before v2 (0/16 before the deploy, 16/16 at 20:57 UTC). Test: `every detector type emits a valid v2 contract; money types state range and method` covers all 23 types (15 engine, 8 funnel). Before the re-detect, the backlog finding had no stored value, so it was typed `unquantified_recorded_value`. The new detector stores `unfulfilledOrdersValue`. After the re-detect it is a money finding with 10 orders and 667.47 USD, which equals the ground-truth probe (10 orders, 667.47 USD, one currency). |
| 2.2 | A test proves overlapping findings never double count in the aggregate | **PASS** | Node: `gate 2.2: overlapping findings never double count in the aggregate` (`findingContractV2.test.js`). Python: `test_overlapping_findings_never_double_count` (`test_finding_contract.py`). The aggregate is `max_per_overlap_group_sum_across_groups_v1`. It counts only open or acknowledged findings, groups them by store, then currency, then overlap group, and keeps the largest finding in each group. It works in integer cents and reports `uncounted_overlap_low`. 11 aggregate golden cases are shared by both languages. Production (pilot): money at risk is **687.60 USD** (20.13 in `conversion_loss` + 667.47 in `unfulfilled_order_value`) with `uncounted_overlap_low` 0. This was computed by the merged `moneyAtRisk` over the 3 open production rows. |
| 2.3 | Node/Python parity tests pass; Python golden fixtures updated deliberately | **PASS.** CI on PR #629 passed the `backend`, `python-regressions` and `Backend test suite` checks. | `findingContractV2.golden.json` is generated only by `python/scripts/gen_finding_contract_golden.py` and records 45 validator cases, 11 aggregate cases, interval statistics and recurrence. Node asserts that it reproduces every case (5 `golden:` tests). Python re-generates the file and requires an exact match (`test_golden_is_reproduced_exactly`). Python also validates all 26 Node detector samples (`samples.json`) and recomputes the same aggregate over them. `rev-python-tests.yml` runs `test_finding_contract.py`. |
| 2.4 | Replay precision ≥ Phase 0 baseline (3/3) | **PASS.** Precision is **3/3** (deterministic 3/3, no statistical findings). Detection is 3/16 full plus 1 partial, the same as the floor. Money error is **0** on **2** comparisons (it was 1 before: the backlog money error was `null` and is now 0). There are 0 insufficient probes and 0 failed probes. | The 22 ground-truth probes (`groundTruthProbes.js`, probe set v1) ran read-only against production for the pilot store at the findings' `as_of` (2026-12-04 21:18:27 UTC). The merged `scoreReplay` and `summarizeContracts` then scored them against the 3 open findings. `contract_v2` summary: 3 findings, 2 money, 1 non-money, 0 invalid, 0 missing. `insufficient_probes` now counts leak probes only (Phase 1 deferral closed). The only integrity defect present is `integrity_pixel_not_live` (Phase 5). |

## Deliverables

| Deliverable | State | Evidence |
|---|---|---|
| `money` (low, likely, high, currency, period, `method_id`, inputs) | Done | Recorded methods (open checkouts, out-of-stock checkouts, unfulfilled orders, refund excess) state the recorded value as low = likely = high. Statistical funnel types use `affected_x_rate_gap_interval_x_aov_v2`, which turns the rate-gap interval (Newcombe, recomputed from the counts) into a money range. |
| `certainty_class` | Done | Each type has one in `TYPE_PROFILES`; the replay harness reads it from there (`certaintyOf`). |
| `confidence` (interval, sample size, test) | Done | Wilson intervals for a single rate, Newcombe for a gap, a rate ratio for refunds. Levels: `recorded`, `high` (\|z\| ≥ 3.29), `moderate`, `descriptive`, `not_significant`. Only high or moderate statistical findings carry money. |
| Minimum samples | Done | `MIN_SAMPLE` per type (for example a segment gap needs 300, a stage drop 30, revenue 10). Test: `statistics: below-minimum or non-significant comparisons never carry money`. |
| Own baseline first, benchmark as context | Done | `confidence.baseline` names the store's own comparison. `benchmark` is `null` or labelled `context_only` and never feeds money. |
| Conservative headline | Done | `headline = low`; the aggregate and `headline_amount` use low. |
| `recurrence` | Done | Seen in N of the last M UTC days, with a 28-day lookback, merged on each persist. The production rows show 1/1 (2026-12-04), because history starts at the deploy. |
| `overlap_group`, `cause_links`, `verification_plan` | Done | Groups: `conversion_loss`, `unfulfilled_order_value`, `refund_excess`. Production rows show observed cause links (backlog ↔ stockouts) and a per-type verification plan. |
| All detectors on v2 | Done | 23/23 types (8 funnel + 15 engine). |
| Deduplicated money at risk per store | Done | `GET /api/v1/rev/findings/money-at-risk[?store_id=]` (404 `STORE_NOT_FOUND` when the store is not in the organization). `GET /findings` adds `data.money_at_risk` and `GET /findings/:id` adds `finding.contract`. Tests: `findingsMoneyAtRiskRoute.test.js` and `getMoneyAtRisk: organization and store scoped`. |

## Post-deploy verification (done 2026-12-04, read-only)

1. 20:57 UTC: 16/16 open findings carry `contract_v2` (backfill). Before the deploy, 0/16 did.
2. 21:02 UTC: the deploy restart interrupted the pilot's `abandoned_checkouts` domain (`SYNC_INTERRUPTED`, transient). It retried by itself and every domain was `ok` when the sync completed at 21:13:53 UTC.
3. 21:18 UTC: the findings were re-detected. The backlog finding has `unfulfilledOrdersCount` 10 and `unfulfilledOrdersValue` 667.47, and its contract is money, 667.47 USD. The open-checkout finding is still 20.13 USD.
4. 21:20 UTC: across all stores, 16/16 findings have contracts, 2/2 money findings have a range and method, 14/14 non-money findings are typed, and 0 are unquantified.
5. Replay scored as in gate 2.4: precision 3/3, money error 0.

## Deferred

- **Persisted replay record.** The `leak-replay` job keeps a 20-hour gap per store, so its next `leak_replay_runs` row for the pilot is due around 2026-12-05 17:53 UTC. A root-admin `POST /api/v1/admin/leak-program/replay` writes one at once. Gate 2.4 was measured with the same merged scoring code over production probe results (above).
- **The `money-at-risk` endpoint was not called against production.** No merchant session is available from here. The figure (687.60 USD) comes from the same `moneyAtRisk` function the endpoint uses, over the production rows. The route is covered by `findingsMoneyAtRiskRoute.test.js`.
- **Funnel detectors raise nothing on the pilot, though 9 funnel, traffic and catalog probes are present** (for example the mobile cart-rate gap, z = 3.97). This is a detection gap, not a v2 regression: detection equals the Phase 0 floor. It is the work of Phase 3 (Wave A) and Phase 4 (Wave B). `payment_declines`, `discount_dependence` and `refund_policy_omits_digital_goods` are also still missed (12 missed in all, as at the floor).
- **Money-at-risk display in the Command Center:** the API returns it; the screen is Phase 7.
- **Recurrence history** begins at the deploy (seen 1/1). It fills as daily windows pass.
- **Local-only test failures:** 4 Python tests (`test_api` ×2 `DatabaseNotConfigured`, `test_db_diagnostics` ×2) and 12 Prisma-environment Node files fail only in the sandbox. They pass in CI.
- **Carried over from Phase 1:** the next daily money audit (expected `matched` 10/10), the test store's resync, and the Render `shopify_order_money_fields_rejected` log check.
