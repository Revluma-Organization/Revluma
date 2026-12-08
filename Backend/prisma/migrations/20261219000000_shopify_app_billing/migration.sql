-- Shopify App Store Billing migration: replace Paystack billing schema with
-- Shopify App Billing (Managed Pricing + GraphQL appSubscriptionCreate).

DROP TABLE IF EXISTS "paystack_plans";

DROP INDEX IF EXISTS "idx_subscriptions_next_payment";

ALTER TABLE "subscriptions"
  DROP COLUMN IF EXISTS "paystack_customer_id",
  DROP COLUMN IF EXISTS "paystack_subscription_code",
  DROP COLUMN IF EXISTS "paystack_plan_code",
  DROP COLUMN IF EXISTS "paystack_email_token",
  DROP COLUMN IF EXISTS "amount_kobo",
  DROP COLUMN IF EXISTS "next_payment_at",
  DROP COLUMN IF EXISTS "credit_balance_minor",
  DROP COLUMN IF EXISTS "paystack_authorization",
  ADD COLUMN IF NOT EXISTS "billing_provider" TEXT NOT NULL DEFAULT 'shopify',
  ADD COLUMN IF NOT EXISTS "shopify_subscription_gid" TEXT,
  ADD COLUMN IF NOT EXISTS "shopify_charge_id" TEXT,
  ADD COLUMN IF NOT EXISTS "shopify_shop_domain" TEXT,
  ADD COLUMN IF NOT EXISTS "shopify_plan_name" TEXT,
  ADD COLUMN IF NOT EXISTS "test" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "amount_cents" INTEGER;

CREATE INDEX IF NOT EXISTS "idx_subscriptions_shopify_gid" ON "subscriptions"("shopify_subscription_gid");
CREATE INDEX IF NOT EXISTS "idx_subscriptions_shopify_shop" ON "subscriptions"("shopify_shop_domain");

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'payment_transactions' AND column_name = 'paystack_reference'
  ) THEN
    ALTER TABLE "payment_transactions" RENAME COLUMN "paystack_reference" TO "external_reference";
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'payment_transactions' AND column_name = 'paystack_event'
  ) THEN
    ALTER TABLE "payment_transactions" RENAME COLUMN "paystack_event" TO "event_type";
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'payment_transactions' AND column_name = 'amount_kobo'
  ) THEN
    ALTER TABLE "payment_transactions" RENAME COLUMN "amount_kobo" TO "amount_cents";
  END IF;
END $$;

ALTER TABLE "payment_transactions"
  ADD COLUMN IF NOT EXISTS "provider" TEXT NOT NULL DEFAULT 'shopify';

ALTER INDEX IF EXISTS "payment_transactions_paystack_reference_key"
  RENAME TO "payment_transactions_external_reference_key";

DROP INDEX IF EXISTS "idx_payment_tx_ref";
CREATE INDEX IF NOT EXISTS "idx_payment_tx_ref" ON "payment_transactions"("external_reference");

ALTER TABLE "webhook_events"
  ALTER COLUMN "provider" SET DEFAULT 'shopify';
