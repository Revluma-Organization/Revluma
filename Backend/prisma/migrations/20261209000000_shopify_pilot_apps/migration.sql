-- Custom-distribution Shopify "pilot" apps, one per live merchant store.
--
-- Until the main Revluma app is approved for the App Store, a real merchant
-- store can only run Revluma through a separate custom-distribution app made
-- for that one store. Each row maps a store to that app's credentials, so a
-- new pilot store can be added without editing Render settings or redeploying.
-- The SHOPIFY_PILOT_APPS environment variable keeps working alongside this.
--
-- The client secret is stored encrypted by the application (the same v2
-- AES-256-GCM format used for store access tokens), never in plain text.
-- Removing a pilot sets revoked_at; rows are kept for the audit trail.
--
-- Additive: one new table, nothing existing changes.

CREATE TABLE IF NOT EXISTS "shopify_pilot_apps" (
  "shop_domain"          TEXT        NOT NULL,
  "api_key"              TEXT        NOT NULL,
  "api_secret_encrypted" TEXT        NOT NULL,
  "note"                 TEXT,
  "created_at"           TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"           TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "revoked_at"           TIMESTAMPTZ(6),
  CONSTRAINT "shopify_pilot_apps_pkey" PRIMARY KEY ("shop_domain"),
  CONSTRAINT "shopify_pilot_apps_shop_domain_check"
    CHECK ("shop_domain" ~ '^[a-z0-9][a-z0-9-]*\.myshopify\.com$'),
  CONSTRAINT "shopify_pilot_apps_api_key_check"
    CHECK ("api_key" ~ '^[A-Za-z0-9_-]{16,128}$'),
  CONSTRAINT "shopify_pilot_apps_secret_format_check"
    CHECK ("api_secret_encrypted" LIKE 'v2:%'),
  CONSTRAINT "shopify_pilot_apps_note_check"
    CHECK ("note" IS NULL OR length("note") <= 200)
);

CREATE UNIQUE INDEX IF NOT EXISTS "shopify_pilot_apps_api_key_key"
  ON "shopify_pilot_apps" ("api_key");

-- Only the backend (service role / direct connection) reads this table.
ALTER TABLE "shopify_pilot_apps" ENABLE ROW LEVEL SECURITY;
