-- Revenue-leak program, Phase 1: order money foundations.
--
-- orders
--   gross_total ....... order total before returns and refunds (Shopify
--                       totalPriceSet). `total` stays the net value.
--   shipping_discount . shipping lines' original minus discounted price
--   taxes_included .... prices include tax (subtotal and shipping then do too)
--   duties_included ... prices include duties
--   ship_country ...... ISO 3166-1 alpha-2 ship-to country; NULL when the order
--                       has no shipping address (digital, pickup)
--   shipping_lines .... [{title, code, source, carrier, is_removed,
--                       original_price, discounted_price}]; NULL = not captured
--   Shipping, tax and duties already had columns but were never filled: the
--   enrichment query selected Order.totalDutiesSet, which does not exist, so
--   Shopify rejected the whole query for every order. The order sync now
--   selects them directly; the next sync of each store backfills its history
--   (the sync re-reads every order).
--
-- abandoned_carts.ship_country: ship-to country of the checkout, when known.
--
-- order_money_audits: a sample of recent orders re-read from the Shopify Admin
--   API and compared to the cent with the stored columns (exit gate 1.2).
--
-- discount_pct correction (data). It was discount / subtotal, but the subtotal
--   is already after discounts, so $40 off $100 was stored as 66.7%. It is now
--   the merchandise discount over the pre-discount merchandise price: for
--   Shopify stores, the sum of line discount allocations over the sum of line
--   pre-discount totals (shipping discounts excluded); otherwise, and when a
--   Shopify order's lines are incomplete, discount / (subtotal + discount).
--   Idempotent: a second run computes the same values.
--
-- Additive columns and one new table. Safe to re-run.

ALTER TABLE "orders"
  ADD COLUMN IF NOT EXISTS "gross_total"       DECIMAL(12, 2),
  ADD COLUMN IF NOT EXISTS "shipping_discount" DECIMAL(12, 2),
  ADD COLUMN IF NOT EXISTS "taxes_included"    BOOLEAN,
  ADD COLUMN IF NOT EXISTS "duties_included"   BOOLEAN,
  ADD COLUMN IF NOT EXISTS "ship_country"      VARCHAR(2),
  ADD COLUMN IF NOT EXISTS "shipping_lines"    JSONB;

ALTER TABLE "abandoned_carts"
  ADD COLUMN IF NOT EXISTS "ship_country" VARCHAR(2);

CREATE TABLE IF NOT EXISTS "order_money_audits" (
  "id"          UUID            NOT NULL DEFAULT gen_random_uuid(),
  "store_id"    UUID            NOT NULL,
  "status"      VARCHAR(16)     NOT NULL,
  "sampled"     INTEGER         NOT NULL DEFAULT 0,
  "matched"     INTEGER         NOT NULL DEFAULT 0,
  "reconciled"  INTEGER         NOT NULL DEFAULT 0,
  "details"     JSONB           NOT NULL DEFAULT '{}'::jsonb,
  "error_code"  VARCHAR(80),
  "created_at"  TIMESTAMPTZ(6)  NOT NULL DEFAULT now(),
  CONSTRAINT "order_money_audits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "order_money_audits_store_id_fkey" FOREIGN KEY ("store_id")
    REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "order_money_audits_status_check" CHECK ("status" IN ('completed', 'failed', 'skipped'))
);

CREATE INDEX IF NOT EXISTS "idx_order_money_audits_store_created"
  ON "order_money_audits" ("store_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_order_money_audits_created"
  ON "order_money_audits" ("created_at");

-- Only the backend (service role / direct connection) reads this table.
ALTER TABLE "order_money_audits" ENABLE ROW LEVEL SECURITY;

-- discount_pct: Shopify orders whose every line has a pre-discount total.
UPDATE "orders" AS o
SET "discount_pct" = CASE
    WHEN li.original > 0 THEN LEAST(100, GREATEST(0, li.discounted / li.original * 100))
    ELSE 0
  END
FROM (
  SELECT i."order_id",
         SUM(i."original_line_total")::double precision AS original,
         SUM(COALESCE(i."discount_amount", 0))::double precision AS discounted
  FROM "order_items" AS i
  GROUP BY i."order_id"
  HAVING BOOL_AND(i."original_line_total" IS NOT NULL)
) AS li, "stores" AS s
WHERE li."order_id" = o."id"
  AND s."id" = o."store_id"
  AND s."platform" = 'shopify';

-- Everything else: the order-level fallback.
UPDATE "orders" AS o
SET "discount_pct" = CASE
    WHEN COALESCE(o."subtotal", 0) + GREATEST(COALESCE(o."discount_amount", 0), 0) > 0
      THEN LEAST(100, GREATEST(COALESCE(o."discount_amount", 0), 0)::double precision
        / (COALESCE(o."subtotal", 0) + GREATEST(COALESCE(o."discount_amount", 0), 0))::double precision * 100)
    ELSE 0
  END
WHERE NOT EXISTS (
    SELECT 1 FROM "stores" AS s
    WHERE s."id" = o."store_id" AND s."platform" = 'shopify'
      AND EXISTS (SELECT 1 FROM "order_items" AS i WHERE i."order_id" = o."id")
      AND NOT EXISTS (SELECT 1 FROM "order_items" AS i WHERE i."order_id" = o."id" AND i."original_line_total" IS NULL)
  );
