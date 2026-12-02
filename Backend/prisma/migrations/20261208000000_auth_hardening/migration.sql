-- Authentication hardening (December 2026 security review).
--
-- Email codes (verification and password reset) become purpose-bound and
-- guess-limited: each code records what it is for and how many wrong guesses
-- it has absorbed (it is destroyed at 5). Codes are stored as keyed hashes by
-- the application; pending plaintext codes are accepted until they expire.
--
-- Lockout reads recent attempts for one email newest-first, so it gets a
-- composite index.
--
-- Additive and backward compatible: one nullable column, one column with a
-- default, one index. Safe to apply before or after the new backend is live.

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "verification_purpose" TEXT,
  ADD COLUMN IF NOT EXISTS "verification_attempts" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_verification_purpose_check";
ALTER TABLE "users" ADD CONSTRAINT "users_verification_purpose_check"
  CHECK ("verification_purpose" IS NULL OR "verification_purpose" IN ('email_verification', 'password_reset'));

CREATE INDEX IF NOT EXISTS "idx_login_attempts_email_time"
  ON "login_attempts" ("email", "attempted_at" DESC);
