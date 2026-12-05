# Store sync stopped, 5 December 2026

**Symptom.** Two stores completed their first sync at 12:30 and 12:34 UTC, then
no store was synced again. Every other scheduled job kept running, so the
scheduler looked healthy. The test store's domain ledger froze at
38 `ok` / 2 `failed` / 1 `pending`, and the three non-`ok` rows could not be
re-attempted.

**What the job row said.**

```
job_name      store-sync
status        failed
last_error    PrismaClientValidationError
last_result   { considered: 2, succeeded: 2, failed: 0, latency_ms: 445 }
```

The counters were misleading: `releaseDbLock` *merges* `last_result`, so
`succeeded: 2` was left over from a pass that ran before the regression.
Every failing pass wrote only `latency_ms`.

## Cause

`storeSyncEligibility` (`Backend/src/services/shopifySyncRecovery.js`) offered
Prisma a null comparison:

```js
OR: [{ sync_attempt_count: null }, { sync_attempt_count: { lt: MAX_CONSECUTIVE_SYNC_ATTEMPTS } }]
```

`stores.sync_attempt_count` is `Int @default(0)` — **required**. Prisma rejects
`null` against a required field:

```
Argument `sync_attempt_count` must not be null.
```

It validates the whole `where`, not the offending branch, so the throw aborted
`runStoreSyncPass`'s `findMany` **before any store was read**. The branch was
dead code: the column defaults to `0`, so `<` already covers every real row.

The regression entered the running process at a restart around **12:40 UTC**,
after both stores had synced, which is why the damage only showed up as a
ledger that stopped moving.

## Why CI did not catch it

`shopifySyncRecovery.test.js` checks the filter's intent with a hand-written
`matches()` helper that implements its own comparison semantics — it treats
`null` as an ordinary value, so the branch "passed".

A test that restates the contract cannot detect a contract violation. The same
shape of miss produced the two invalid catalog queries fixed in #644.

## Fix

- #645 — drop the null branch.
- New test `Backend/src/tests/storeSyncEligibilitySchema.test.js` reads
  `prisma/schema.prisma` and fails on any null comparison against a required
  `stores` field, and on any field the filter references that the model does
  not declare. Verified to fail on the old filter, naming the exact column.
- #646 — persist the error *message*, not just the class name, so the next
  failure names its own cause instead of requiring schema archaeology.

## Still required: redeploy the backend

Render did not redeploy `main` after #644 merged at 12:28 UTC, or after #645
(13:05) or #646 (~13:55). Evidence that the running process is still the 12:40
build:

- `store-sync` still stores `PrismaClientValidationError` with **no message**,
  which #646 makes impossible.
- The `store-sync` `findMany` still throws, which #645 fixes.

The dashboard (Vercel) redeployed normally; only the Render service is stale.
There is no `render.yaml` and no deploy hook in CI — Render deploys from its
own GitHub integration, so this needs **Manual Deploy → Deploy latest commit**
in the Render dashboard for `Revluma-backend`.

## Expected after the redeploy

1. The first `store-sync` pass succeeds and re-attempts the three stale rows.
2. `markets` → `ok` (#644 fixed the query).
3. `metaobjects` and `online-store.menus` → `blocked_by_auth_or_unsupported`
   — both are `unsupported` per `domainAccess`, and `recordBlocked` writes that
   status with `retry_eligible: false` and `retryCount: 0`.
4. Test store ledger lands at **38 ok / 3 blocked / 0 failed**.
5. `initial_completed_with_limitations` on the test store is *derived* from a
   blocked domain, so it is expected there. Casa Carlini's clean
   `initial_completed` is unaffected.
