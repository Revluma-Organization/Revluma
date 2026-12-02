-- Quick join for the Founding Merchants waitlist, and ?src= link tagging.
--
-- A store can now join the waitlist with only a work email and store address
-- (status 'joined', with a place in the queue straight away). The full
-- application stays optional and moves the row to 'submitted' when sent.
-- `source` keeps the ?src= tag of the link the applicant came from.
-- Additive: two nullable columns, one index, and the status checks widened.

ALTER TABLE "waitlist_users"
  ADD COLUMN IF NOT EXISTS "source" TEXT,
  ADD COLUMN IF NOT EXISTS "joined_at" TIMESTAMPTZ(6);

CREATE INDEX IF NOT EXISTS "idx_waitlist_source" ON "waitlist_users" ("source");

ALTER TABLE "waitlist_users" DROP CONSTRAINT IF EXISTS "waitlist_users_status_check";
ALTER TABLE "waitlist_users" ADD CONSTRAINT "waitlist_users_status_check"
  CHECK ("status" IN ('in_progress', 'joined', 'submitted', 'reviewed', 'accepted', 'rejected'));

-- Submitted (or later) rows always carry a submission time; joined rows a join time.
ALTER TABLE "waitlist_users" DROP CONSTRAINT IF EXISTS "waitlist_users_submitted_at_check";
ALTER TABLE "waitlist_users" ADD CONSTRAINT "waitlist_users_submitted_at_check"
  CHECK ("status" IN ('in_progress', 'joined') OR "submitted_at" IS NOT NULL);

ALTER TABLE "waitlist_users" DROP CONSTRAINT IF EXISTS "waitlist_users_joined_at_check";
ALTER TABLE "waitlist_users" ADD CONSTRAINT "waitlist_users_joined_at_check"
  CHECK ("status" <> 'joined' OR "joined_at" IS NOT NULL);

-- Same shape the API accepts (lower case, up to 40 characters).
ALTER TABLE "waitlist_users" DROP CONSTRAINT IF EXISTS "waitlist_users_source_check";
ALTER TABLE "waitlist_users" ADD CONSTRAINT "waitlist_users_source_check"
  CHECK ("source" IS NULL OR "source" ~ '^[a-z0-9][a-z0-9_.-]{0,39}$');
