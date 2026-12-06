-- Recurring billing.
--
-- Until now every charge was one-off: `/transaction/initialize` sent no `plan`
-- and no `authorization_code`, and `subscriptions.paystack_subscription_code`
-- was never *written* anywhere — only read, in a comment. So nothing renewed a
-- subscription. A merchant's period ended and stayed ended until they came back
-- and paid again by hand. `invoice.payment_failed` and dunning existed but could
-- not fire for a charge nobody attempted.
--
-- This migration adds what a real subscription needs: the code Paystack gives us
-- when a subscription is created, the token required to disable it, the next
-- debit date so a missed renewal is visible, and a credit balance so a downgrade
-- can actually credit forward instead of promising to.

-- Paystack's subscription code (SUB_...) and email token (needed by
-- /subscription/disable, and by the card-update manage link).
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "paystack_email_token" TEXT;
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "next_payment_at" TIMESTAMPTZ(6);

-- Credit carried forward from a downgrade, in minor units.
--
-- `proration.js` already computes this and the UI already tells the merchant
-- "will be applied to your next invoice". Until this column existed that sentence
-- was a promise with nothing behind it. Integer minor units, same as every other
-- money column.
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "credit_balance_minor" INTEGER NOT NULL DEFAULT 0;

-- Paystack plan registry.
--
-- The reusable AUTH_... code, AES-256-GCM encrypted before it reaches this
-- column. Required to charge a card without a browser: a plan-change difference
-- and a dunning retry both need it, and Paystack has no retry of its own.
ALTER TABLE "subscriptions" ADD COLUMN IF NOT EXISTS "paystack_authorization" TEXT;

-- Paystack requires a `plan` code to charge a recurring amount, and a plan code
-- pins an amount and interval. Supplying both `plan` and `amount` is invalid —
-- Paystack documents that `plan` "would invalidate the value provided in amount".
-- So the amount lives in Paystack, not in the request, and this table is the
-- mapping from our plan identifiers to the codes Paystack issued.
--
-- Rows are created on demand by `ensurePaystackPlan` and then reused forever;
-- an amount change needs a new plan, because Paystack plans are immutable.
CREATE TABLE IF NOT EXISTS "paystack_plans" (
  "id"            UUID           NOT NULL DEFAULT gen_random_uuid(),
  "plan"          TEXT           NOT NULL,
  "billing_cycle" TEXT           NOT NULL,
  "currency"      TEXT           NOT NULL DEFAULT 'USD',
  "amount_minor"  INTEGER        NOT NULL,
  "plan_code"     TEXT           NOT NULL,
  "interval"      TEXT           NOT NULL DEFAULT 'monthly',
  "active"        BOOLEAN        NOT NULL DEFAULT true,
  "created_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

  CONSTRAINT "paystack_plans_pkey" PRIMARY KEY ("id")
);

-- One live plan per (plan, cycle, currency, amount). A price change creates a
-- new row rather than mutating an existing Paystack plan.
CREATE UNIQUE INDEX IF NOT EXISTS "uniq_paystack_plans_lookup"
  ON "paystack_plans" ("plan", "billing_cycle", "currency", "amount_minor");

CREATE UNIQUE INDEX IF NOT EXISTS "uniq_paystack_plans_code"
  ON "paystack_plans" ("plan_code");

-- Finding subscriptions whose next debit is overdue.
CREATE INDEX IF NOT EXISTS "idx_subscriptions_next_payment"
  ON "subscriptions" ("next_payment_at");
