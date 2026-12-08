-- Persisted public storefront scan reports for shareable getrevluma.com/scan/<id> links.
-- Additive, idempotent, zero-tenant-data table: stores only public storefront technical diagnostics.

CREATE TABLE IF NOT EXISTS "public_storefront_scans" (
  "id"             TEXT           NOT NULL,
  "domain"         TEXT           NOT NULL,
  "compare_domain" TEXT,
  "is_sample"      BOOLEAN        NOT NULL DEFAULT false,
  "score"          INTEGER        NOT NULL,
  "score_band"     TEXT           NOT NULL,
  "critical_count" INTEGER        NOT NULL DEFAULT 0,
  "warning_count"  INTEGER        NOT NULL DEFAULT 0,
  "pass_count"     INTEGER        NOT NULL DEFAULT 0,
  "report_version" INTEGER        NOT NULL DEFAULT 2,
  "report"         JSONB          NOT NULL,
  "compare_report" JSONB,
  "created_at"     TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "public_storefront_scans_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "idx_public_storefront_scans_domain_created"
  ON "public_storefront_scans" ("domain", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "idx_public_storefront_scans_created"
  ON "public_storefront_scans" ("created_at" DESC);

-- Maintain Supabase Data API lockdown posture: only backend service connection (postgres) accesses this table.
ALTER TABLE "public_storefront_scans" ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "public_storefront_scans" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "public_storefront_scans" FROM authenticated;
  END IF;
END $$;
