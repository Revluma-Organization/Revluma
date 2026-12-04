-- Findings whose condition is no longer present.
--
-- A finding stays open until something closes it. Detectors only report
-- conditions that are present, so when a condition went away (for example the
-- last open abandoned checkout aged out of the 30-day window) the old row kept
-- showing stale evidence indefinitely.
--
-- `cleared` is a system status: the condition was re-evaluated on fresh,
-- complete synchronized data and is no longer present. It is deliberately not
-- `resolved` (a merchant decision, counted as a resolution in the Command
-- Center and merchant health) or `dismissed`. A cleared finding reopens if
-- the condition is observed again.
--
-- Additive: one nullable column and a wider status check.

ALTER TABLE "intelligence_findings"
  ADD COLUMN IF NOT EXISTS "cleared_at" TIMESTAMPTZ(6);

ALTER TABLE "intelligence_findings" DROP CONSTRAINT IF EXISTS "intelligence_findings_status_check";
ALTER TABLE "intelligence_findings" ADD CONSTRAINT "intelligence_findings_status_check"
  CHECK ("status" IN ('open', 'acknowledged', 'resolved', 'dismissed', 'cleared'));
