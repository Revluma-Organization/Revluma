# Leak program, Phase 0 report: ground truth and measurement harness

Plan: [revenue-leak-program.md](../revenue-leak-program.md) §4, Phase 0. Decision: REV-DEC-0036.

## Acceptance

| Gate | Check | Result | Evidence |
|---|---|---|---|
| 0.1 | Ground-truth register with ≥10 entries for the pilot store, each with a reproducible query | **PASS** | [GROUND-TRUTH-REGISTER.md](../leak-program/GROUND-TRUTH-REGISTER.md): 16 present leaks plus 4 data-integrity defects. Every entry is a probe in `groundTruthProbes.js`, reproducible by CLI, admin API or plain SQL. Each was checked by hand against production rows (read-only). Test `leakGroundTruthProbes.test.js` (15) pins the registry contract. |
| 0.2 | The replay harness runs the current detectors and produces the baseline score | **PASS in code and CI; production run after deploy** | Harness `replayHarness.js`, `leakReplayHarness.test.js` (21), `leakReplay.integration.js` (6, real PostgreSQL, real detectors, run in the release-candidate workflow). Recorded baseline at 2026-12-04 15:30 UTC below. The production `evaluate` baseline is written by the first scheduled `leak-replay` pass after deploy and checked by hand. |
| 0.3 | Seeded-fault plan written (injection just before Phase 10) | **PASS** | [SEEDED-FAULT-PLAN.md](../leak-program/SEEDED-FAULT-PLAN.md): 16 faults with injection steps, expected finding, detector, data dependency, scoring and fault log. |
| 0.4 | Precision-ledger migration deployed | **PASS in CI; production on deploy** | `20261213000000_leak_precision_ledger`, applied by Render `prestart` (`prisma migrate deploy`). The release-candidate workflow applies it on top of the bootstrapped schema and re-asserts zero drift. Verify after deploy: `SELECT count(*) FROM leak_replay_runs` succeeds and `_prisma_migrations` lists the migration. |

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
