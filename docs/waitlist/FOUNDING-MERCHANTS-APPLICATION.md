# Founding Merchants application (/waitlist)

The old waitlist (homepage modal → `POST /waitlist/join` → unauthenticated
`PATCH /waitlist/:id/details`) was replaced by a saved, resumable, multi-step
application at `/waitlist`. It reuses the existing `waitlist_users` table,
`/api/v1/waitlist` router, rate limiter, referral codes and welcome email.

## Pieces

| Layer | Path |
|---|---|
| Page shell (served at `/waitlist` by `cleanUrls`) | `Frontend/waitlist.html` |
| React app (built into `/landing-hero/waitlist.js` by `npm run build:embed`) | `Frontend/Landing/src/waitlist/` |
| Same-origin proxy (Vercel function) | `api/waitlist/application.js`, rewrite in `vercel.json` |
| Routes | `Backend/src/route/waitlistRoute.js` |
| Controller | `Backend/src/controller/waitlistApplicationController.js` |
| Rules, normalisers, token helpers | `Backend/src/utils/waitlistApplication.js` |
| Schema + migration | `Backend/prisma/schema.prisma` (`waitlist_users`), `Backend/prisma/migrations/20261127000000_founding_merchant_applications/` |
| Design override | `design-system/revluma/pages/waitlist.md` |

## Endpoints (`/api/v1/waitlist/application/...`, browser path `/api/waitlist/application/...`)

`POST join` (quick join, `Idempotency-Key`), `POST start` (step 1,
`Idempotency-Key`), `PUT steps/1|2|3`, `GET resume`
(rotates the session token), `GET status`, `POST submit`,
`POST resume/request-code`, `POST resume/verify-code`, `DELETE session`.
Kept: `GET /referral/:code/check`, admin `GET /stats`.

## Session and resume

- `rv_wl_session` cookie: 256-bit random token, HttpOnly, SameSite=Strict,
  Secure behind HTTPS, path `/api`, 30 days. Only its SHA-256 is stored.
- The token rotates on every page load (`GET resume`) and on code verification.
- Another device: a 6 digit code (HMAC stored, 15 min, 5 attempts, single use)
  is emailed; the request always answers 202 so it reveals nothing.
- Nothing sensitive is put in URLs; the only URL parameters are `?ref=` and
  `?src=`.

## Quick join and `?src=` tags (2026-12-07)

- New visitors land on a two field form (work email, store address).
  `POST join` creates the row with status `joined`, `joined_at`, a queue place
  (same advisory lock as submit, so the queue stays gap-free), a referral code
  and the session cookie, credits the referrer, and sends a short "you're on
  the waitlist" email (`sendWaitlistJoinedEmail`). `full_name` and
  `company_name` are stored as empty strings until the full application.
- The full application is optional afterwards: it opens at step 1 with the two
  answers filled in, `joined` rows stay editable (`EDITABLE_STATUSES`), and
  `POST submit` moves them to `submitted` keeping the same place and referral
  code (the referrer is not credited twice). The welcome email then goes out as
  before.
- Someone part way through the full form can `POST join` with no body to take
  a place with what they saved.
- `?src=` (for example `?src=email`, `?src=x`) is captured on the homepage and
  `/waitlist` (first touch wins, kept in sessionStorage `rv_wl_src`), carried
  on the homepage's /waitlist links, and sent with the first save (join or
  start). Stored in `waitlist_users.source`: lower case `[a-z0-9_.-]`, up to 40
  characters, otherwise dropped (never an error). Never returned to the page.
- Migration `20261207000000_waitlist_quick_join` (additive): `source`,
  `joined_at`, `idx_waitlist_source`, the status check widened with `joined`,
  `submitted_at` required only past `joined`, and `source` / `joined_at`
  checks. Count by channel with:
  `select coalesce(source, '(none)') as source, status, count(*) from waitlist_users group by 1, 2 order by 3 desc;`

## Rollout runbook (production database)

The migration is additive and idempotent and runs through Render's
`prestart` (`prisma migrate deploy`) on the next backend deploy.

### Before-state census (recorded 2026-11-26 through the Supabase connector)

| Measure | Value |
|---|---|
| `waitlist_users` rows | 0 |
| Columns | 41 |
| Indexes | `idx_waitlist_country, idx_waitlist_email, idx_waitlist_industry, idx_waitlist_lead_score, idx_waitlist_position, idx_waitlist_status, waitlist_users_pkey, waitlist_users_work_email_key` |
| Constraints | `waitlist_users_pkey, waitlist_users_work_email_key` |
| Latest applied Prisma migration | `20261126000000_apple_sign_in_usd_billing` |

### Backup requirements (adapted from C2 §6.5)

1. Platform backup / PITR for `Revluma-Database`: **not verifiable through the
   connector**; confirm in the Supabase dashboard before deploying.
2. Logical backup immediately before the deploy. Re-run the census; if the
   table has any rows, copy it first:
   `CREATE TABLE public.waitlist_users_backup_r6 AS TABLE public.waitlist_users;`
   With 0 rows there is no data to back up; the schema is in git.
3. After deploy, record: `_prisma_migrations` has
   `20261127000000_founding_merchant_applications` with `finished_at` set and
   `rolled_back_at` null; the four new CHECK constraints and the three new
   unique indexes exist; row count unchanged.

### Pre-merge record (2026-11-26 22:28 UTC, database clock)

- Platform backups / PITR for `Revluma-Database`: confirmed on by the owner in
  the Supabase dashboard.
- Census re-run immediately before merge: 0 rows, 41 columns, latest migration
  `20261126000000_apple_sign_in_usd_billing`, no unfinished or rolled-back
  migrations. With 0 rows there was no data to copy, so no logical backup table
  was created.

### Post-deploy record (2026-11-26 22:46 UTC, database clock)

- Vercel production `dpl_QJfJCpYpDQWJ5mtPddx6qQj3rMTw` (merge `48957cc`)
  READY and promoted; Render backend deployed by the owner afterwards.
- `_prisma_migrations`: `20261127000000_founding_merchant_applications`
  started 22:42:02, finished 22:42:02 (1 step), not rolled back; no unfinished
  or rolled-back migrations.
- `waitlist_users`: 56 columns (was 41), 0 rows (unchanged).
- Constraints added: `waitlist_users_capabilities_check`,
  `waitlist_users_current_step_check`, `waitlist_users_status_check`,
  `waitlist_users_submitted_at_check`.
- Unique indexes added: `waitlist_users_referral_code_key`,
  `waitlist_users_resume_token_hash_key`, `waitlist_users_start_key_hash_key`.
- `status`: default `'in_progress'`, NOT NULL.
- Production `/waitlist` renders step 1 through the Vercel proxy (the session
  check reaches the backend). The write path (start, save, resume) still needs
  a manual browser check: the agent sandbox cannot send POST requests to
  production.

### Order

1. Merge the PR (Vercel deploys the page and proxy).
2. Deploy the backend on Render right away (it applies the migration). Until
   it is live, `/waitlist` shows "We couldn't load the application" with a
   retry; nothing is lost because nothing can be saved yet.
3. Smoke test on production: load `/waitlist`, complete step 1 with a test
   address, reload (resumes at step 2), then delete that test row.

### Rollback

The code can be reverted without touching the database (new columns are
nullable or defaulted). Only if the schema itself must go, after taking a
backup: drop the four `waitlist_users_*_check` constraints, the three new
unique indexes, then the added columns.
