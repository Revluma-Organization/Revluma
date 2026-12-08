-- Payout reports: monthly Shopify Payments payout reports for the accountant.
--
-- payout_report_profiles (one per store)
--   The company details printed on every page (legal name, org. number, VAT
--   number, address), the report language, the last month of the fiscal year
--   (that month's report carries the year-end cut-off section), and the
--   monthly e-mail delivery settings. auto_email_enabled_at bounds automatic
--   delivery: only months that end after it are e-mailed.
--
-- payout_reports (issued reports, immutable)
--   One row per issued version. `content` is the frozen, reconciled report
--   the PDF is rendered from, so a download months later is byte-for-byte the
--   same document. A new version is only created when Shopify's data for the
--   month changed (different fingerprint); the earlier version is then
--   marked superseded, never edited or deleted.
--
-- payout_report_runs (audit trail)
--   Every generation attempt with its outcome: ready, pending (month not
--   over, or a payout still in transit) or blocked (the data did not
--   reconcile to the cent; `problems` says exactly why).
--
-- New tables only. Safe to re-run.

CREATE TABLE IF NOT EXISTS "payout_report_profiles" (
  "store_id"              UUID            NOT NULL,
  "organization_id"       UUID            NOT NULL,
  "legal_name"            VARCHAR(200)    NOT NULL,
  "org_number"            VARCHAR(64),
  "vat_number"            VARCHAR(64),
  "address_lines"         JSONB           NOT NULL DEFAULT '[]'::jsonb,
  "country"               VARCHAR(80),
  "report_language"       VARCHAR(2)      NOT NULL DEFAULT 'en',
  "fiscal_year_end_month" SMALLINT        NOT NULL DEFAULT 12,
  "report_prefix"         VARCHAR(12),
  "auto_email"            BOOLEAN         NOT NULL DEFAULT false,
  "auto_email_enabled_at" TIMESTAMPTZ(6),
  "recipients"            JSONB           NOT NULL DEFAULT '[]'::jsonb,
  "last_auto_attempt_at"  TIMESTAMPTZ(6),
  "created_at"            TIMESTAMPTZ(6)  NOT NULL DEFAULT now(),
  "updated_at"            TIMESTAMPTZ(6)  NOT NULL DEFAULT now(),
  CONSTRAINT "payout_report_profiles_pkey" PRIMARY KEY ("store_id"),
  CONSTRAINT "payout_report_profiles_store_id_fkey" FOREIGN KEY ("store_id")
    REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "payout_report_profiles_language_check" CHECK ("report_language" IN ('en', 'sv')),
  CONSTRAINT "payout_report_profiles_fye_check" CHECK ("fiscal_year_end_month" BETWEEN 1 AND 12)
);

CREATE INDEX IF NOT EXISTS "idx_payout_report_profiles_org"
  ON "payout_report_profiles" ("organization_id");
CREATE INDEX IF NOT EXISTS "idx_payout_report_profiles_auto"
  ON "payout_report_profiles" ("auto_email");

CREATE TABLE IF NOT EXISTS "payout_reports" (
  "id"            UUID            NOT NULL DEFAULT gen_random_uuid(),
  "store_id"      UUID            NOT NULL,
  "period"        VARCHAR(7)      NOT NULL,
  "version"       INTEGER         NOT NULL DEFAULT 1,
  "status"        VARCHAR(16)     NOT NULL DEFAULT 'ready',
  "report_number" VARCHAR(40)     NOT NULL,
  "fingerprint"   VARCHAR(64)     NOT NULL,
  "payout_count"  INTEGER         NOT NULL DEFAULT 0,
  "totals"        JSONB           NOT NULL DEFAULT '[]'::jsonb,
  "content"       JSONB           NOT NULL,
  "generated_at"  TIMESTAMPTZ(6)  NOT NULL,
  "emailed_at"    TIMESTAMPTZ(6),
  "emailed_to"    JSONB,
  "created_at"    TIMESTAMPTZ(6)  NOT NULL DEFAULT now(),
  CONSTRAINT "payout_reports_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payout_reports_store_id_fkey" FOREIGN KEY ("store_id")
    REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "payout_reports_status_check" CHECK ("status" IN ('ready', 'superseded')),
  CONSTRAINT "payout_reports_period_check" CHECK ("period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_payout_reports_store_period_version"
  ON "payout_reports" ("store_id", "period", "version");
CREATE INDEX IF NOT EXISTS "idx_payout_reports_store_period"
  ON "payout_reports" ("store_id", "period" DESC);

CREATE TABLE IF NOT EXISTS "payout_report_runs" (
  "id"          UUID            NOT NULL DEFAULT gen_random_uuid(),
  "store_id"    UUID            NOT NULL,
  "period"      VARCHAR(7)      NOT NULL,
  "trigger"     VARCHAR(16)     NOT NULL,
  "status"      VARCHAR(16)     NOT NULL,
  "problems"    JSONB           NOT NULL DEFAULT '[]'::jsonb,
  "error_code"  VARCHAR(80),
  "report_id"   UUID,
  "created_at"  TIMESTAMPTZ(6)  NOT NULL DEFAULT now(),
  CONSTRAINT "payout_report_runs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payout_report_runs_store_id_fkey" FOREIGN KEY ("store_id")
    REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "payout_report_runs_status_check" CHECK ("status" IN ('ready', 'unchanged', 'pending', 'blocked', 'failed')),
  CONSTRAINT "payout_report_runs_trigger_check" CHECK ("trigger" IN ('manual', 'scheduled'))
);

CREATE INDEX IF NOT EXISTS "idx_payout_report_runs_store_period"
  ON "payout_report_runs" ("store_id", "period", "created_at" DESC);

-- Only the backend (service role / direct connection) reads these tables.
ALTER TABLE "payout_report_profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payout_reports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payout_report_runs" ENABLE ROW LEVEL SECURITY;
