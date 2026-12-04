-- Revenue-leak program, Phase 0: the measuring stick.
--
-- leak_replay_runs
--   One replay of the detectors for one store "as of" an instant, graded
--   against the ground-truth probes (Backend/src/services/leakProgram/
--   groundTruthProbes.js). mode 'evaluate' re-runs the current detector code
--   read-only; mode 'recorded' grades the findings Revluma had actually shown
--   at that instant. Holds the scores and the probe results (aggregates only:
--   counts, rates, amounts, product handles and page paths; no shopper or
--   customer identifiers).
--
-- leak_precision_ledger
--   One row per detector (finding type) per run: true positives, false
--   positives, false negatives, findings that ground truth cannot judge,
--   merchant feedback at that time and, from Phase 8, a verification outcome.
--   Precision and detection rate over time are read from here; a later phase
--   may not lower what an earlier phase recorded.
--
-- Additive: two new tables. Safe to re-run.

CREATE TABLE IF NOT EXISTS "leak_replay_runs" (
  "id"                     UUID             NOT NULL DEFAULT gen_random_uuid(),
  "store_id"               UUID             NOT NULL,
  "mode"                   VARCHAR(16)      NOT NULL,
  "trigger"                VARCHAR(16)      NOT NULL,
  "status"                 VARCHAR(16)      NOT NULL DEFAULT 'running',
  "as_of"                  TIMESTAMPTZ(6)   NOT NULL,
  "probe_set_version"      INTEGER          NOT NULL,
  "code_version"           VARCHAR(64),
  "leak_probes"            INTEGER          NOT NULL DEFAULT 0,
  "present_leaks"          INTEGER          NOT NULL DEFAULT 0,
  "insufficient_probes"    INTEGER          NOT NULL DEFAULT 0,
  "failed_probes"          INTEGER          NOT NULL DEFAULT 0,
  "detected_full"          INTEGER          NOT NULL DEFAULT 0,
  "detected_partial"       INTEGER          NOT NULL DEFAULT 0,
  "detection_rate"         DOUBLE PRECISION,
  "findings_count"         INTEGER          NOT NULL DEFAULT 0,
  "true_positives"         INTEGER          NOT NULL DEFAULT 0,
  "false_positives"        INTEGER          NOT NULL DEFAULT 0,
  "unassessable"           INTEGER          NOT NULL DEFAULT 0,
  "precision"              DOUBLE PRECISION,
  "money_error_mean"       DOUBLE PRECISION,
  "integrity_defects"      INTEGER          NOT NULL DEFAULT 0,
  "summary"                JSONB            NOT NULL DEFAULT '{}'::jsonb,
  "probe_results"          JSONB            NOT NULL DEFAULT '[]'::jsonb,
  "findings"               JSONB            NOT NULL DEFAULT '[]'::jsonb,
  "error_code"             VARCHAR(80),
  "started_at"             TIMESTAMPTZ(6)   NOT NULL DEFAULT now(),
  "completed_at"           TIMESTAMPTZ(6),
  "created_at"             TIMESTAMPTZ(6)   NOT NULL DEFAULT now(),
  CONSTRAINT "leak_replay_runs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "leak_replay_runs_store_id_fkey" FOREIGN KEY ("store_id")
    REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "leak_replay_runs_mode_check" CHECK ("mode" IN ('evaluate', 'recorded')),
  CONSTRAINT "leak_replay_runs_trigger_check" CHECK ("trigger" IN ('scheduled', 'manual', 'test')),
  CONSTRAINT "leak_replay_runs_status_check" CHECK ("status" IN ('running', 'completed', 'failed'))
);

CREATE INDEX IF NOT EXISTS "idx_leak_replay_runs_store_as_of"
  ON "leak_replay_runs" ("store_id", "as_of" DESC);
CREATE INDEX IF NOT EXISTS "idx_leak_replay_runs_created"
  ON "leak_replay_runs" ("created_at");

CREATE TABLE IF NOT EXISTS "leak_precision_ledger" (
  "id"                     UUID             NOT NULL DEFAULT gen_random_uuid(),
  "run_id"                 UUID             NOT NULL,
  "store_id"               UUID             NOT NULL,
  "detector"               VARCHAR(80)      NOT NULL,
  "certainty"              VARCHAR(16)      NOT NULL,
  "findings_count"         INTEGER          NOT NULL DEFAULT 0,
  "true_positives"         INTEGER          NOT NULL DEFAULT 0,
  "false_positives"        INTEGER          NOT NULL DEFAULT 0,
  "false_negatives"        INTEGER          NOT NULL DEFAULT 0,
  "unassessable"           INTEGER          NOT NULL DEFAULT 0,
  "feedback_correct"       INTEGER          NOT NULL DEFAULT 0,
  "feedback_incorrect"     INTEGER          NOT NULL DEFAULT 0,
  "feedback_unsure"        INTEGER          NOT NULL DEFAULT 0,
  "verification_outcome"   VARCHAR(24),
  "money_error_ratio"      DOUBLE PRECISION,
  "details"                JSONB            NOT NULL DEFAULT '{}'::jsonb,
  "created_at"             TIMESTAMPTZ(6)   NOT NULL DEFAULT now(),
  CONSTRAINT "leak_precision_ledger_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "leak_precision_ledger_run_id_fkey" FOREIGN KEY ("run_id")
    REFERENCES "leak_replay_runs"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "leak_precision_ledger_certainty_check" CHECK ("certainty" IN ('deterministic', 'statistical')),
  CONSTRAINT "leak_precision_ledger_verification_check"
    CHECK ("verification_outcome" IS NULL OR "verification_outcome" IN ('confirmed', 'refuted', 'inconclusive'))
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_leak_precision_ledger_run_detector"
  ON "leak_precision_ledger" ("run_id", "detector");
CREATE INDEX IF NOT EXISTS "idx_leak_precision_ledger_detector_created"
  ON "leak_precision_ledger" ("detector", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_leak_precision_ledger_store_created"
  ON "leak_precision_ledger" ("store_id", "created_at" DESC);

-- Only the backend (service role / direct connection) reads these tables.
ALTER TABLE "leak_replay_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "leak_precision_ledger" ENABLE ROW LEVEL SECURITY;
