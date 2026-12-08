-- Device results on Inspection steps (.ai/specs/2026-12-08-inspection-device-results.md).
--
-- 1. "key" on the step tables: a stable name an outside system uses to find a
--    job's step (e.g. 'seating-torque'). Copied with the step.
-- 2. "inspectionSpec" on the step tables: the metrics, result files and
--    positions an Inspection step records per attempt, and who may record them.
-- 3. "jobOperationStepResult": one attempt at one position of one unit. The
--    unit's step record is written once every position has a result.
-- 4. "jobOperationStepResultFile": the files of one attempt.
-- RLS ships through the authz manifest (packages/database/src/authz/manifest.ts).

SET lock_timeout = '5s';

ALTER TABLE "procedureStep" ADD COLUMN IF NOT EXISTS "key" TEXT;
ALTER TABLE "methodOperationStep" ADD COLUMN IF NOT EXISTS "key" TEXT;
ALTER TABLE "quoteOperationStep" ADD COLUMN IF NOT EXISTS "key" TEXT;
ALTER TABLE "jobOperationStep" ADD COLUMN IF NOT EXISTS "key" TEXT;
ALTER TABLE "assemblyInstructionStep" ADD COLUMN IF NOT EXISTS "key" TEXT;

ALTER TABLE "procedureStep" ADD COLUMN IF NOT EXISTS "inspectionSpec" JSONB;
ALTER TABLE "methodOperationStep" ADD COLUMN IF NOT EXISTS "inspectionSpec" JSONB;
ALTER TABLE "quoteOperationStep" ADD COLUMN IF NOT EXISTS "inspectionSpec" JSONB;
ALTER TABLE "jobOperationStep" ADD COLUMN IF NOT EXISTS "inspectionSpec" JSONB;
ALTER TABLE "assemblyInstructionStep" ADD COLUMN IF NOT EXISTS "inspectionSpec" JSONB;

DO $$ BEGIN
  CREATE TYPE "inspectionResultVerdict" AS ENUM ('Pass', 'Fail');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "inspectionResultVerdictSource" AS ENUM ('Caller', 'Limits');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "jobOperationStepResult" (
  "id" TEXT NOT NULL DEFAULT id('sres'),
  "companyId" TEXT NOT NULL,
  "jobOperationStepId" TEXT NOT NULL,
  -- The unit's place in the make method's unit axis: the key of its step
  -- record. The step record is written once every position is decided.
  "unitIndex" INTEGER NOT NULL DEFAULT 0,
  "jobId" TEXT NOT NULL,
  -- The step's key when the result was recorded: exports filter on it across
  -- jobs, and a later rename must not move history.
  "stepKey" TEXT,
  "trackedEntityId" TEXT,
  -- A position key of the step's spec; null when the step has none.
  "position" TEXT,
  "attempt" INTEGER NOT NULL,
  "verdict" "inspectionResultVerdict" NOT NULL,
  "verdictSource" "inspectionResultVerdictSource" NOT NULL,
  -- { "<metric key>": { "value", "min", "max", "unit" } }: the limits in force
  -- when the result was recorded.
  "metrics" JSONB NOT NULL DEFAULT '{}',
  "data" JSONB,
  -- Why a failed result failed, for the operator: the caller's words, or the
  -- metrics outside their limits. Null on a pass.
  "failureReason" TEXT CHECK (char_length("failureReason") <= 500),
  "source" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "occurredAt" TIMESTAMP WITH TIME ZONE NOT NULL,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "jobOperationStepResult_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "jobOperationStepResult_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "jobOperationStepResult_jobOperationStepId_fkey" FOREIGN KEY ("jobOperationStepId")
    REFERENCES "jobOperationStep"("id") ON DELETE CASCADE,
  CONSTRAINT "jobOperationStepResult_jobId_fkey" FOREIGN KEY ("jobId")
    REFERENCES "job"("id") ON DELETE CASCADE,
  CONSTRAINT "jobOperationStepResult_trackedEntityId_fkey" FOREIGN KEY ("trackedEntityId")
    REFERENCES "trackedEntity"("id") ON DELETE SET NULL,
  CONSTRAINT "jobOperationStepResult_createdBy_fkey" FOREIGN KEY ("createdBy")
    REFERENCES "user"("id") ON DELETE RESTRICT,
  CONSTRAINT "jobOperationStepResult_updatedBy_fkey" FOREIGN KEY ("updatedBy")
    REFERENCES "user"("id") ON DELETE RESTRICT,
  CONSTRAINT "jobOperationStepResult_attempt_check" CHECK ("attempt" >= 1),
  CONSTRAINT "jobOperationStepResult_unitIndex_check" CHECK ("unitIndex" >= 0)
);

-- A retried request finds its first answer; a concurrent duplicate waits here.
CREATE UNIQUE INDEX IF NOT EXISTS "jobOperationStepResult_companyId_idempotencyKey_key"
  ON "jobOperationStepResult" ("companyId", "idempotencyKey");
-- One attempt number per position per unit. Also serves the
-- jobOperationStepId FK and the read of a unit's results.
CREATE UNIQUE INDEX IF NOT EXISTS "jobOperationStepResult_step_unit_position_attempt_key"
  ON "jobOperationStepResult" ("jobOperationStepId", "unitIndex", COALESCE("position", ''), "attempt");
-- Keyset reads: by step key across jobs, by serial, by job.
CREATE INDEX IF NOT EXISTS "jobOperationStepResult_companyId_stepKey_occurredAt_idx"
  ON "jobOperationStepResult" ("companyId", "stepKey", "occurredAt", "id");
CREATE INDEX IF NOT EXISTS "jobOperationStepResult_companyId_trackedEntityId_occurredAt_idx"
  ON "jobOperationStepResult" ("companyId", "trackedEntityId", "occurredAt", "id");
CREATE INDEX IF NOT EXISTS "jobOperationStepResult_companyId_jobId_occurredAt_idx"
  ON "jobOperationStepResult" ("companyId", "jobId", "occurredAt", "id");
CREATE INDEX IF NOT EXISTS "jobOperationStepResult_companyId_occurredAt_idx"
  ON "jobOperationStepResult" ("companyId", "occurredAt", "id");
CREATE INDEX IF NOT EXISTS "jobOperationStepResult_jobId_idx"
  ON "jobOperationStepResult" ("jobId");
CREATE INDEX IF NOT EXISTS "jobOperationStepResult_trackedEntityId_idx"
  ON "jobOperationStepResult" ("trackedEntityId");
CREATE INDEX IF NOT EXISTS "jobOperationStepResult_createdBy_idx"
  ON "jobOperationStepResult" ("createdBy");
CREATE INDEX IF NOT EXISTS "jobOperationStepResult_updatedBy_idx"
  ON "jobOperationStepResult" ("updatedBy");

ALTER TABLE "jobOperationStepResult" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "jobOperationStepResultFile" (
  "id" TEXT NOT NULL DEFAULT id('srsf'),
  "companyId" TEXT NOT NULL,
  "resultId" TEXT NOT NULL,
  -- A file id of the step's spec.
  "captureId" TEXT NOT NULL,
  -- The file's label when the result was recorded.
  "label" TEXT NOT NULL,
  "path" TEXT NOT NULL,
  "fileName" TEXT NOT NULL,
  "contentType" TEXT,
  "size" BIGINT,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "jobOperationStepResultFile_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "jobOperationStepResultFile_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "jobOperationStepResultFile_resultId_fkey" FOREIGN KEY ("resultId", "companyId")
    REFERENCES "jobOperationStepResult"("id", "companyId") ON DELETE CASCADE,
  CONSTRAINT "jobOperationStepResultFile_createdBy_fkey" FOREIGN KEY ("createdBy")
    REFERENCES "user"("id") ON DELETE RESTRICT,
  CONSTRAINT "jobOperationStepResultFile_updatedBy_fkey" FOREIGN KEY ("updatedBy")
    REFERENCES "user"("id") ON DELETE RESTRICT
);

-- One file per file capture per result. Also serves the resultId FK.
CREATE UNIQUE INDEX IF NOT EXISTS "jobOperationStepResultFile_resultId_captureId_key"
  ON "jobOperationStepResultFile" ("resultId", "captureId");
-- A stored object belongs to one result file.
CREATE UNIQUE INDEX IF NOT EXISTS "jobOperationStepResultFile_companyId_path_key"
  ON "jobOperationStepResultFile" ("companyId", "path");
CREATE INDEX IF NOT EXISTS "jobOperationStepResultFile_createdBy_idx"
  ON "jobOperationStepResultFile" ("createdBy");
CREATE INDEX IF NOT EXISTS "jobOperationStepResultFile_updatedBy_idx"
  ON "jobOperationStepResultFile" ("updatedBy");

ALTER TABLE "jobOperationStepResultFile" ENABLE ROW LEVEL SECURITY;

RESET lock_timeout;
