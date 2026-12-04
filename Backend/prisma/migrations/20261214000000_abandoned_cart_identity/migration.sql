-- One identity form for abandoned checkouts in external_cart_id.
--
-- The checkout sync stored Shopify's raw GID ("gid://shopify/AbandonedCheckout/123")
-- as external_cart_id, but reconciled availability against the numeric id
-- ("123"). Every checkout it had just retrieved therefore looked absent from
-- Shopify and was marked source_state = 'unavailable'. Writers now store the
-- numeric tail (commerceWebhookService.normalizeCartExternalId).
--
-- This backfill rewrites legacy GID identities to the same form. A row is
-- skipped when another row of the same store already holds the normalised id
-- (a webhook copy of the same checkout); the writer resolves those by
-- preferring the normalised row, and the sync marks the stale GID copy
-- unavailable. source_state is not touched: the next sync sets it from what
-- Shopify actually returns.
--
-- Data-only, idempotent (a second run matches no rows), no schema change.

UPDATE "abandoned_carts" AS a
SET "external_cart_id" = substring(a."external_cart_id" FROM '^gid://shopify/[A-Za-z]+/([^/?#]+)')
WHERE a."external_cart_id" ~ '^gid://shopify/[A-Za-z]+/[^/?#]+'
  AND NOT EXISTS (
    SELECT 1 FROM "abandoned_carts" AS b
    WHERE b."store_id" = a."store_id"
      AND b."id" <> a."id"
      AND (b."external_cart_id" = substring(a."external_cart_id" FROM '^gid://shopify/[A-Za-z]+/([^/?#]+)')
        -- two legacy GIDs with the same numeric tail: leave both for review
        OR substring(b."external_cart_id" FROM '^gid://shopify/[A-Za-z]+/([^/?#]+)')
           = substring(a."external_cart_id" FROM '^gid://shopify/[A-Za-z]+/([^/?#]+)'))
  );
