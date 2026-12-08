-- Billing details the merchant enters for their invoices: legal name, address,
-- and tax registration. Kept apart from `organizations` because they are not
-- the same thing — a workspace's public name and its invoicing entity diverge
-- the moment anyone has a registered VAT number.
--
-- Applying these to *future* invoices only is deliberate, and matches how every
-- billing system behaves: a historical invoice is a record of what was true on
-- the day it was issued, not a document that silently rewrites itself.
CREATE TABLE IF NOT EXISTS "billing_profiles" (
  "id"             UUID           NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID          NOT NULL,
  "legal_name"     TEXT,
  "email"          TEXT,
  "address_line1"  TEXT,
  "address_line2"  TEXT,
  "city"           TEXT,
  "state_region"   TEXT,
  "postal_code"    TEXT,
  "country"        TEXT,
  "tax_id"         TEXT,
  "tax_id_type"    TEXT,
  "created_at"     TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"     TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

  CONSTRAINT "billing_profiles_pkey" PRIMARY KEY ("id")
);

-- One profile per workspace.
CREATE UNIQUE INDEX IF NOT EXISTS "uniq_billing_profiles_org"
  ON "billing_profiles" ("organization_id");

-- Removing a workspace removes its invoicing details with it.
ALTER TABLE "billing_profiles"
  DROP CONSTRAINT IF EXISTS "billing_profiles_organization_id_fkey";
ALTER TABLE "billing_profiles"
  ADD CONSTRAINT "billing_profiles_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
  ON DELETE CASCADE ON UPDATE NO ACTION;
