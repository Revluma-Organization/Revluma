-- Webhook idempotency, per event rather than per reference.
--
-- Every Paystack event used to be deduplicated only by the unique
-- `payment_transactions.paystack_reference`. That works for `charge.success`,
-- because a reference is unique per charge, but it says nothing about
-- `subscription.disable`, `invoice.payment_failed` or `charge.dispute.*`. Those
-- have no reference at all, so a retried delivery re-ran the write. Mostly
-- harmless when the write is `updateMany` to one value; structurally fragile,
-- and permanently so for anything that will later send an email or move money.
--
-- This table records every delivery Paystack makes, keyed by the event's own
-- identity, and lets the handler claim it exactly once.
--
-- Why `event_id` AND the derived key:
--   - `event_id` is Paystack's integer id. When present it is authoritative.
--   - Older/partial deliveries omit it, so the business key is derived from
--     event name + reference/dispute code + invoice id. That combination is
--     stable across Paystack's retries, which is the only property required.
--
-- Partial refunds need no special handling here: the dedupe key is the event,
-- and each refund event carries its own refund id.
--
-- Retention: rows are small and the dedupe window only needs to outlive
-- Paystack's 72-hour retry schedule. `received_at` is indexed so the cleanup
-- job can drop anything older than 30 days.
--
-- NOTE: this migration must produce exactly the state `prisma db push` creates
-- from schema.prisma, because the release-candidate job asserts zero drift in
-- both directions. Index names therefore match the schema's `map:` values.

CREATE TABLE IF NOT EXISTS "webhook_events" (
  "id"              UUID            NOT NULL DEFAULT gen_random_uuid(),
  "provider"        TEXT            NOT NULL DEFAULT 'paystack',
  "event_id"        TEXT,
  "event_name"      TEXT            NOT NULL,
  "dedupe_key"      TEXT            NOT NULL,
  "status"          TEXT            NOT NULL DEFAULT 'claimed',
  "attempts"        INTEGER         NOT NULL DEFAULT 1,
  "last_error"      TEXT,
  "organization_id" UUID,
  "first_seen_at"   TIMESTAMPTZ(6)  NOT NULL DEFAULT now(),
  "received_at"     TIMESTAMPTZ(6)  NOT NULL DEFAULT now(),
  "completed_at"    TIMESTAMPTZ(6),

  CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- The dedupe guarantee. Two concurrent deliveries of the same event: one wins
-- the insert, the other gets a unique violation and is skipped.
CREATE UNIQUE INDEX IF NOT EXISTS "uniq_webhook_events_dedupe"
  ON "webhook_events" ("provider", "dedupe_key");

-- Paystack's own id must never appear twice either. Postgres treats NULLs as
-- distinct, so deliveries without an id are unaffected.
CREATE UNIQUE INDEX IF NOT EXISTS "uniq_webhook_events_provider_event"
  ON "webhook_events" ("provider", "event_id");

CREATE INDEX IF NOT EXISTS "idx_webhook_events_received"
  ON "webhook_events" ("received_at");

-- Finding the failures worth replaying.
CREATE INDEX IF NOT EXISTS "idx_webhook_events_status"
  ON "webhook_events" ("status", "received_at");
