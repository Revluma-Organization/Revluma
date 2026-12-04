# Leak program, Phase 0 report: ground truth and measurement harness

Plan: [revenue-leak-program.md](../revenue-leak-program.md) §4, Phase 0. Decision: REV-DEC-0036.

## Acceptance

| Gate | Check | Result | Evidence |
|---|---|---|---|
| 0.1 | Ground-truth register with ≥10 entries for the pilot store, each with a reproducible query | **PASS** | [GROUND-TRUTH-REGISTER.md](../leak-program/GROUND-TRUTH-REGISTER.md): 16 present leaks plus 4 data-integrity defects. Every entry is a probe in `groundTruthProbes.js`, reproducible by CLI, admin API or plain SQL. Each was checked by hand against production rows (read-only). Test `leakGroundTruthProbes.test.js` (15) pins the registry contract. |
| 0.2 | The replay harness runs the current detectors and produces the baseline score | **PASS** in CI and production. First production attempt failed behind the pooler; fixed in #615. Production baseline written 2026-12-04 16:34 UTC (see Post-deploy verification). | Harness `replayHarness.js`, `leakReplayHarness.test.js` (21), `leakReplay.integration.js` (6, real PostgreSQL, real detectors, run in the release-candidate workflow). Recorded baseline at 2026-12-04 15:30 UTC below. The production `evaluate` baseline is written by the first scheduled `leak-replay` pass after deploy and checked by hand. |
| 0.3 | Seeded-fault plan written (injection just before Phase 10) | **PASS** | [SEEDED-FAULT-PLAN.md](../leak-program/SEEDED-FAULT-PLAN.md): 16 faults with injection steps, expected finding, detector, data dependency, scoring and fault log. |
| 0.4 | Precision-ledger migration deployed | **PASS** (applied in production 2026-12-04 16:05:50 UTC) | `20261213000000_leak_precision_ledger`, applied by Render `prestart` (`prisma migrate deploy`). The release-candidate workflow applies it on top of the bootstrapped schema and re-asserts zero drift. Verify after deploy: `SELECT count(*) FROM leak_replay_runs` succeeds and `_prisma_migrations` lists the migration. |

## Baseline

### Recorded mode, pilot store, as-of 2026-12-04 15:30 UTC (hand-computed)

| Metric | Value |
|---|---|
| Leak probes present | 16 of 18 (2 absent on sufficient data) |
| Findings open at as-of | 2 (`inventory_stockouts`, `unfulfilled_orders_backlog`) |
| True positives / false positives / unassessable | 2 / 0 / 0 |
| **Precision** | **2/2 = 100%** |
| **Detection rate** (full coverage) | **2/16 = 12.5%** |
| Missed despite an existing full-coverage detector | 2: `open_abandoned_checkouts` (hidden by DI-02), `payment_declines` |
| Integrity defects present | 4 (shipping amount not captured, checkout state, refund transactions unread, pixel not live) |

The plan expected about 2/11. The set has grown to 16 present leaks since then, and detection is the same 2.

### Evaluate mode, synthetic all-leaks store (integration test)

`leakReplay.integration.js` seeds a store where all 18 leak probes and all 4 integrity probes are present, then runs today's real detectors through the harness. Result: 2 findings (`inventory_stockouts`, `active_products_zero_price`), both true positives, so detection is 2/18. Nothing was refuted. The test fails if any finding is graded a false positive on that store, or if the detectors attempt a write inside the read-only snapshot.

### Expected movement after deploy

- **DI-02 fixed** (checkout identity). After the first sync, checkouts Shopify still returns become `available` again. `abandoned_checkouts_open` can then see GT-01, if those checkouts are still inside the 30-day window.
- **DI-03 fixed** (refund reader case). `refund_increase` can now read the pilot store's 3 refund transactions. The pilot's refund rate is low (2.08%), so no finding is expected, and none would be correct.

These are the first numbers Phase 1 must not regress.

## What was built

| Area | Files |
|---|---|
| Probe registry v1 (18 leak, 4 integrity) | `Backend/src/services/leakProgram/groundTruthProbes.js` |
| Replay harness (snapshot, scoring, ledger) | `Backend/src/services/leakProgram/replayHarness.js` |
| Scheduled replays (6 h, both modes, 20 h gap, 180-day retention) | `Backend/src/services/leakProgram/replayJob.js`, `schedulerService.js` (`leak-replay` pass) |
| Admin API (root only) | `GET /api/admin/leak-program/probes`, `GET …/runs`, `GET …/runs/:runId`, `POST …/replay` in `adminLeakProgramController.js` |
| CLI | `Backend/scripts/leak-replay.js` |
| Ledger schema | `leak_replay_runs`, `leak_precision_ledger` (`20261213000000_leak_precision_ledger`; RLS on, no policies) |
| Checkout identity fix (DI-02) | `commerceWebhookService.normalizeCartExternalId`, lookup of both identity forms under the existing advisory locks, backfill `20261214000000_abandoned_cart_identity` |
| Refund reader fix (DI-03) | `intelligenceFindingsAggregator.js` (`REFUND_TRANSACTION_KINDS`, `REFUND_SUCCESS_STATUSES`) |

## Tests

| Suite | Result |
|---|---|
| `leakGroundTruthProbes.test.js` | 15/15 |
| `leakReplayHarness.test.js` | 21/21 |
| `adminLeakProgram.test.js` (validation, 404, limit cap, root-only guard order) | 5/5 |
| `intelligenceFindingsAggregator.test.js` (new regression: upper-case refunds) | 7/7; the new case fails on the old code |
| `task028Identifiers.integration.js` (new TC028-45..47: identity form, legacy reuse, normaliser) | 47/47 locally; the new cases fail on the old code |
| `leakReplay.integration.js` (new RC step) | 6/6 locally on PostgreSQL 16 with the full schema and all candidate migrations |
| Backend unit suite | 166/166 files locally |
| Backfill migration | Checked on synthetic rows: plain legacy row rewritten; rows with a numeric copy, or two GIDs with the same tail, left alone; tokens and nulls untouched; second run is a no-op. Production pre-check: 45 of 45 pilot GID rows qualify, 53 GID rows across all stores. |

Local runs used a Prisma client generated with the WASM query compiler (`driverAdapters` + `queryCompiler`, `@prisma/adapter-pg`), because native engines cannot be downloaded in the build sandbox. The task025–027 suites show the same 1–9 failures in that harness before and after this change. They pass in CI, which stays the authority.

## Deferred, with reasons

| Item | Reason | Phase |
|---|---|---|
| Shipping-profile gap probe | `coversAllItems=false` is normal with several profiles; market-driven shipping ignores profiles; the proving fields are not synced (see register, rejected candidates) | 1 (sync), 3 (detector) |
| Abandoned-checkout discount not captured (`totalDiscountSet` queried, `totalDiscountsSet` read) | Nothing graded in Phase 0 depends on it | 1 |
| Shipping amount on orders (DI-01) | Sync-mapping work | 1 |
| Pixel (DI-04) | Merchant approval of `write_pixels` pending | 5 |
| Seeded-fault injection | By design, just before Phase 10 | 10 |

## Post-deploy checklist

1. Migrations `20261213000000_leak_precision_ledger` and `20261214000000_abandoned_cart_identity` are listed in `_prisma_migrations`.
2. Pilot store: no `abandoned_carts` row still has a `gid://` identity unless it has a numeric copy (expected 0).
3. After the next checkout sync, the `integrity_abandoned_checkout_state` probe is absent.
4. The first scheduled `leak-replay` pass writes completed `evaluate` and `recorded` runs for each active store, plus ledger rows (one per detector type).
5. Compare the production recorded baseline with the hand-computed one above. Record both run ids in the Phase 1 report.

## Post-deploy verification

### First deploy (#612, `68d8f07`), 2026-12-04 16:05 UTC

| Check | Result | Evidence |
|---|---|---|
| Both migrations applied | **PASS** | `_prisma_migrations`: `20261213000000_leak_precision_ledger` finished 16:05:50, `20261214000000_abandoned_cart_identity` finished 16:05:51, neither rolled back |
| Checkout identity backfill | **PASS** | GID-form identities went from 53 to 8 (pilot store: 45 to 0). The 8 left are on the seeded-fault store, and each one already has a numeric copy, so the migration skips them as designed. |
| Checkout state corrected (DI-02) | **Pending at the time; PASS after the second deploy** (see below) | The sync running at deploy time was interrupted by the restart and closed by the stall reaper. |
| Startup replay pass | **FAIL** | All 6 runs (3 stores × 2 modes) failed with `P2010` in about 0.8 s, before any probe ran |
| Pilot store graded | **FAIL** | Not attempted: the pilot was `syncing`, and the job took `active` stores only |

**Cause of the P2010 failures (confirmed).**
1. Production connects through Supavisor with `pgbouncer=true`. In that mode, Prisma opens an interactive transaction as `BEGIN`, then its own isolation option, then `DEALLOCATE ALL` (prisma-engines `quaint/src/connector/transaction.rs`, `server_reset_query`).
2. `DEALLOCATE` takes a snapshot. The harness's raw `SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY` came after it, and PostgreSQL rejects an isolation change once a snapshot exists (SQLSTATE 25001).
3. Reproduced read-only on production PostgreSQL 17.6:
   - `BEGIN; DEALLOCATE ALL; SET TRANSACTION ISOLATION LEVEL …` gives 25001;
   - without `DEALLOCATE ALL` it succeeds;
   - `SET TRANSACTION READ ONLY` after `DEALLOCATE ALL` succeeds.
4. CI connected directly, without `pgbouncer=true`, so it never saw this.

**Fix (#615, `811e648`).**
- **Snapshot opening:** REPEATABLE READ is requested through Prisma's `isolationLevel` option, which Prisma sets before `DEALLOCATE ALL`. READ ONLY is set afterwards. Both are read back and verified before any probe runs; otherwise the run fails with `SNAPSHOT_NOT_ISOLATED`.
- **Diagnostics:** a failed run records the SQLSTATE (`P2010:25001`) and the failing stage, but never the error message.
- **Store selection:** the scheduled job also grades stores that are `syncing` after at least one completed sync.
- **Regression coverage:** the RC integration test now runs the replay through a `pgbouncer=true` client, plus a control proving that client reproduces the 25001.

### Second deploy (#615, `811e648`), 2026-12-04 16:33 UTC

| Check | Result | Evidence |
|---|---|---|
| Startup replay pass | **PASS** | 10 of 10 runs `completed` (5 stores × 2 modes) with `code_version` `811e648`, 0 failed probes. Every run recorded `transaction = {isolation: repeatable read, read_only: true}`. |
| Mid-sync stores graded | **PASS** | All five non-disconnected stores graded, including the pilot |
| Precision ledger written | **PASS** | 230 ledger rows = 10 runs × 23 detector types |
| Checkout state corrected (DI-02) | **PASS** | The checkout sync on the new code (16:31:38) set the pilot's checkouts to 45 `available`, 0 `unavailable` (previously 45 unavailable). Probe `integrity_abandoned_checkout_state` is now absent. |
| Detector unblinded by DI-02 | **PASS** | `abandoned_checkouts_open` fired for the first time (16:31:58): 2 checkouts, $20.13 USD. That equals the ground-truth probe exactly (money error 0), and the replay grades it a true positive. |
| Refund reader (DI-03) | **PASS** | Probe `integrity_refund_transactions_unread` absent: the detector reads 3 of 3 refund transactions |

### Production baseline: pilot store, 2026-12-04 16:34 UTC

This is the number later phases must not regress. Recorded and evaluate modes agree.

| Metric | Hand-computed (15:30, before fixes) | **Production replay (16:34)** |
|---|---|---|
| Leak probes present | 16 / 18 | **16 / 18**: the same 16 leaks, the same 2 absent |
| Findings graded | 2 | **3** |
| True / false positives / unassessable | 2 / 0 / 0 | **3 / 0 / 0** |
| **Precision** | 100% | **100% (3/3)** |
| **Detection rate** (full) | 2/16 = 12.5% | **3/16 = 18.75%** (+1 partial: recovery gap via `abandoned_checkouts_open`) |
| Money error (same-currency full matches) | none | **0** (1 comparable finding) |
| Integrity defects present | 4 | **2**: shipping amount not captured, pixel not live |
| Known misses with an existing detector | 2 | **1**: `payment_declines` (ledger: `abandonment_payment_failures`, FN = 1) |

Run ids are in `leak_replay_runs` (store = pilot, `started_at` 16:34:19 evaluate and 16:34:40 recorded). They are not repeated here because the repository is public.

### Other stores, same pass

| Store | Present leaks | Findings | TP / FP / unassessable | Note |
|---|---|---|---|---|
| Seeded-fault store (`3ed79446`) | 2 (14 insufficient) | 4 | 1 / 0 / 3 | Test data. Seeded faults are injected before Phase 10. |
| Internal test store (`6340092e`) | 2 (14 insufficient) | 5 | 2 / 0 / 3 | |
| Never-synced store (`aa269846`) | 0 | 1 | 0 / 0 / 1 | Order scope not granted |
| WooCommerce store (`b072f94c`) | 0 | 1 | 0 / 0 / 1 | No Shopify data |

No false positive on any store.

### Phase 0 status: **COMPLETE**

All four exit gates pass in production. Deferred items for Phase 1:
- **Insufficient-probe count includes integrity probes.** `insufficient_probes` counts integrity probes as well as leak probes, so an empty store shows 19 insufficient out of 18 leak probes. Reporting only; no score depends on it.
- **The 8 seeded-store checkouts kept in GID form.** These are the collision rows. Their numeric copies are canonical. Clean them up before the Phase 10 fault injection.
- The items listed under "Deferred, with reasons" above.
