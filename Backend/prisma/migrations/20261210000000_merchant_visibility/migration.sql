-- Merchant visibility: so the Revluma team can see what Revluma is really
-- doing for each live merchant without asking for screenshots.
--
-- support_access_grants
--   One row per read-only support view the team opens on a merchant
--   workspace. The support token carries the row id; revoking the row or
--   passing expires_at ends the view on the next request. Rows are kept as
--   the audit trail of who looked, when and why.
--
-- merchant_activity_events
--   First-party product activity and errors: dashboard page views, key
--   actions (finding acknowledged, store connect started...), browser errors,
--   failed API calls and server errors seen by a merchant. Never merchant
--   payloads: names, paths without query strings and small bounded details.
--
-- organizations.support_access_enabled
--   The merchant's switch (Settings > Security). On by default; when off,
--   no support view can be opened and any open one ends immediately.
--
-- Additive: two new tables and one column with a default.

ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "support_access_enabled" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS "support_access_grants" (
  "id"              UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID           NOT NULL,
  "user_id"         UUID           NOT NULL,
  "actor"           VARCHAR(80)    NOT NULL,
  "reason"          VARCHAR(300)   NOT NULL,
  "created_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "expires_at"      TIMESTAMPTZ(6) NOT NULL,
  "revoked_at"      TIMESTAMPTZ(6),
  "last_used_at"    TIMESTAMPTZ(6),
  "request_count"   INTEGER        NOT NULL DEFAULT 0,
  CONSTRAINT "support_access_grants_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "support_access_grants_organization_id_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "support_access_grants_user_id_fkey" FOREIGN KEY ("user_id")
    REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION
);

CREATE INDEX IF NOT EXISTS "idx_support_access_grants_org"
  ON "support_access_grants" ("organization_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_support_access_grants_user"
  ON "support_access_grants" ("user_id");

CREATE TABLE IF NOT EXISTS "merchant_activity_events" (
  "id"              UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID,
  "user_id"         UUID,
  "store_id"        UUID,
  "source"          VARCHAR(16)    NOT NULL,
  "kind"            VARCHAR(24)    NOT NULL,
  "name"            VARCHAR(120)   NOT NULL,
  "path"            VARCHAR(300),
  "detail"          JSONB,
  "client_session"  VARCHAR(64),
  "release"         VARCHAR(64),
  "created_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "merchant_activity_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "merchant_activity_events_organization_id_fkey" FOREIGN KEY ("organization_id")
    REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "merchant_activity_events_user_id_fkey" FOREIGN KEY ("user_id")
    REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "merchant_activity_events_store_id_fkey" FOREIGN KEY ("store_id")
    REFERENCES "stores"("id") ON DELETE SET NULL ON UPDATE NO ACTION
);

CREATE INDEX IF NOT EXISTS "idx_merchant_activity_org_time"
  ON "merchant_activity_events" ("organization_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_merchant_activity_kind_time"
  ON "merchant_activity_events" ("kind", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_merchant_activity_user"
  ON "merchant_activity_events" ("user_id");
CREATE INDEX IF NOT EXISTS "idx_merchant_activity_store"
  ON "merchant_activity_events" ("store_id");

-- Only the backend (service role / direct connection) reads these tables.
ALTER TABLE "support_access_grants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "merchant_activity_events" ENABLE ROW LEVEL SECURITY;
