-- Expiring offline access tokens for Shopify.
--
-- Shopify requires every app created on or after 1 December 2026 (custom
-- apps included, so every new pilot app) to use expiring offline access
-- tokens: the access token lasts one hour and comes with a refresh token that
-- lasts 90 days and rotates on every refresh. Public apps must migrate by
-- 1 January 2027.
--
-- access_token keeps holding the current (encrypted) access token, so every
-- existing reader is unchanged. These columns are only set for stores that
-- received an expiring token; NULL means a non-expiring token, as before.
-- The refresh token is encrypted by the application (v2 AES-256-GCM).
--
-- Additive: three nullable columns, nothing existing changes.

ALTER TABLE "stores"
  ADD COLUMN IF NOT EXISTS "access_token_expires_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "refresh_token" TEXT,
  ADD COLUMN IF NOT EXISTS "refresh_token_expires_at" TIMESTAMPTZ(6);

ALTER TABLE "stores" DROP CONSTRAINT IF EXISTS "stores_refresh_token_format_check";
ALTER TABLE "stores" ADD CONSTRAINT "stores_refresh_token_format_check"
  CHECK ("refresh_token" IS NULL OR "refresh_token" LIKE 'v2:%');
