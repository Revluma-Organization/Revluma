-- Funnel intelligence: the data Revluma needs to see where shoppers stop on the
-- way from a visit to an order, and to measure how often its findings are right.
--
-- funnel_daily_snapshots
--   Daily ShopifyQL `FROM sessions` metrics for human sessions only: sessions,
--   cart sessions, checkout sessions, completed checkouts, bounces. One row per
--   store, shop-timezone day, dimension ('total', referrer_source, device type,
--   browser, OS, country, landing page) and value. Aggregates only; no shopper
--   identifiers.
--
-- store_pixel_connections
--   The Revluma Web Pixel registered on a store with webPixelCreate. The pixel
--   only observes consented storefront and checkout events.
--
-- finding_feedback
--   The merchant's "Was this right?" answer on a finding.
--
-- detector_accuracy
--   Per-detector precision from that feedback. Counts only.
--
-- Additive: four new tables and one index on events. Safe to re-run.

CREATE TABLE IF NOT EXISTS "funnel_daily_snapshots" (
  "id"                  UUID           NOT NULL DEFAULT gen_random_uuid(),
  "store_id"            UUID           NOT NULL,
  "day"                 DATE           NOT NULL,
  "dimension"           VARCHAR(40)    NOT NULL,
  "dimension_value"     VARCHAR(200)   NOT NULL,
  "sessions"            INTEGER        NOT NULL DEFAULT 0,
  "visitors"            INTEGER,
  "cart_sessions"       INTEGER        NOT NULL DEFAULT 0,
  "checkout_sessions"   INTEGER        NOT NULL DEFAULT 0,
  "completed_sessions"  INTEGER        NOT NULL DEFAULT 0,
  "bounces"             INTEGER,
  "pageviews"           INTEGER,
  "avg_session_seconds" DOUBLE PRECISION,
  "source"              VARCHAR(24)    NOT NULL DEFAULT 'shopifyql',
  "fetched_at"          TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "funnel_daily_snapshots_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "funnel_daily_snapshots_store_id_fkey" FOREIGN KEY ("store_id")
    REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_funnel_daily_snapshot"
  ON "funnel_daily_snapshots" ("store_id", "day", "dimension", "dimension_value");
CREATE INDEX IF NOT EXISTS "idx_funnel_daily_store_dimension_day"
  ON "funnel_daily_snapshots" ("store_id", "dimension", "day");

CREATE TABLE IF NOT EXISTS "store_pixel_connections" (
  "store_id"        UUID           NOT NULL,
  "organization_id" UUID           NOT NULL,
  "web_pixel_id"    VARCHAR(120),
  "status"          VARCHAR(32)    NOT NULL DEFAULT 'not_installed',
  "last_error"      VARCHAR(300),
  "enabled_at"      TIMESTAMPTZ(6),
  "last_event_at"   TIMESTAMPTZ(6),
  "created_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "store_pixel_connections_pkey" PRIMARY KEY ("store_id"),
  CONSTRAINT "store_pixel_connections_store_id_fkey" FOREIGN KEY ("store_id")
    REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);

CREATE INDEX IF NOT EXISTS "idx_store_pixel_connections_org"
  ON "store_pixel_connections" ("organization_id");

CREATE TABLE IF NOT EXISTS "finding_feedback" (
  "id"              UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID           NOT NULL,
  "finding_id"      UUID           NOT NULL,
  "store_id"        UUID           NOT NULL,
  "finding_type"    VARCHAR(80)    NOT NULL,
  "user_id"         UUID           NOT NULL,
  "verdict"         VARCHAR(16)    NOT NULL,
  "note"            VARCHAR(500),
  "created_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "finding_feedback_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "finding_feedback_organization_id_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "finding_feedback_finding_id_fkey" FOREIGN KEY ("finding_id")
    REFERENCES "intelligence_findings"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_finding_feedback_finding_user"
  ON "finding_feedback" ("finding_id", "user_id");
CREATE INDEX IF NOT EXISTS "idx_finding_feedback_type_verdict"
  ON "finding_feedback" ("finding_type", "verdict");
CREATE INDEX IF NOT EXISTS "idx_finding_feedback_org_time"
  ON "finding_feedback" ("organization_id", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "detector_accuracy" (
  "finding_type"      VARCHAR(80)    NOT NULL,
  "correct_count"     INTEGER        NOT NULL DEFAULT 0,
  "incorrect_count"   INTEGER        NOT NULL DEFAULT 0,
  "unsure_count"      INTEGER        NOT NULL DEFAULT 0,
  "precision"         DOUBLE PRECISION,
  "status"            VARCHAR(24)    NOT NULL DEFAULT 'active',
  "status_reason"     VARCHAR(300),
  "status_changed_at" TIMESTAMPTZ(6),
  "updated_at"        TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "detector_accuracy_pkey" PRIMARY KEY ("finding_type")
);

-- Web Pixel funnel queries read one store's pixel events by time.
CREATE INDEX IF NOT EXISTS "idx_events_store_source_created"
  ON "events" ("store_id", "source", "created_at" DESC);

-- Only the backend (service role / direct connection) reads these tables.
ALTER TABLE "funnel_daily_snapshots" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "store_pixel_connections" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "finding_feedback" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "detector_accuracy" ENABLE ROW LEVEL SECURITY;
