-- Photo capture on Inspection steps (.ai/specs/implemented/2026-12-01-inspection-photo-capture.md).
--
-- 1. "photoCaptures" on the step tables: the named photos an Inspection step
--    asks for, as { "items": [{ id, label, required, referenceImagePath }],
--    "keepFullResolution": bool }. An object, not a bare array: the Kysely step
--    copies spread whole rows, and the driver sends a JS array as a Postgres
--    array literal, which jsonb rejects. An object goes over as JSON text.
-- 2. "jobOperationStepRecordFile": one photo of one step record. It becomes the
--    only home of an Inspection photo, so the existing ones move out of
--    jobOperationStepRecord."value" below.
-- RLS ships through the authz manifest (packages/database/src/authz/manifest.ts).

SET lock_timeout = '5s';

ALTER TABLE "procedureStep" ADD COLUMN IF NOT EXISTS "photoCaptures" JSONB;
ALTER TABLE "methodOperationStep" ADD COLUMN IF NOT EXISTS "photoCaptures" JSONB;
ALTER TABLE "quoteOperationStep" ADD COLUMN IF NOT EXISTS "photoCaptures" JSONB;
ALTER TABLE "jobOperationStep" ADD COLUMN IF NOT EXISTS "photoCaptures" JSONB;
ALTER TABLE "assemblyInstructionStep" ADD COLUMN IF NOT EXISTS "photoCaptures" JSONB;

CREATE TABLE IF NOT EXISTS "jobOperationStepRecordFile" (
  "id" TEXT NOT NULL DEFAULT id('srf'),
  "companyId" TEXT NOT NULL,
  "stepRecordId" TEXT NOT NULL,
  -- The photo capture this file answers; null for the single optional photo of
  -- a step with none.
  "photoCaptureId" TEXT,
  -- The photo capture's label when the photo was taken: a later rename of the
  -- step must not rewrite history.
  "label" TEXT NOT NULL,
  "path" TEXT NOT NULL,
  "fileName" TEXT NOT NULL,
  "contentType" TEXT,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "jobOperationStepRecordFile_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "jobOperationStepRecordFile_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "jobOperationStepRecordFile_stepRecordId_fkey" FOREIGN KEY ("stepRecordId")
    REFERENCES "jobOperationStepRecord"("id") ON DELETE CASCADE
);

-- One file per photo capture per record. Also serves the stepRecordId FK.
CREATE UNIQUE INDEX IF NOT EXISTS "jobOperationStepRecordFile_stepRecordId_photoCaptureId_key"
  ON "jobOperationStepRecordFile" ("stepRecordId", COALESCE("photoCaptureId", ''));
-- A stored object belongs to one step file: two records can never share a
-- photo, so removing one record's photo cannot take another's.
CREATE UNIQUE INDEX IF NOT EXISTS "jobOperationStepRecordFile_companyId_path_key"
  ON "jobOperationStepRecordFile" ("companyId", "path");
-- The user FKs are ON DELETE RESTRICT: a user delete checks this table.
CREATE INDEX IF NOT EXISTS "jobOperationStepRecordFile_createdBy_idx"
  ON "jobOperationStepRecordFile" ("createdBy");
CREATE INDEX IF NOT EXISTS "jobOperationStepRecordFile_updatedBy_idx"
  ON "jobOperationStepRecordFile" ("updatedBy");

ALTER TABLE "jobOperationStepRecordFile" ENABLE ROW LEVEL SECURITY;

RESET lock_timeout;

-- Move each existing Inspection photo into a step file, then clear "value".
-- The MES stored a path under the company's folder; any other value (an API
-- caller's text) is not a photo and stays where it is. The unique indexes make
-- a second run insert nothing, and "value" is cleared only where its step
-- file exists, so no photo is lost.
INSERT INTO "jobOperationStepRecordFile" (
  "companyId", "stepRecordId", "photoCaptureId", "label", "path", "fileName",
  "sortOrder", "createdBy", "createdAt"
)
SELECT
  r."companyId", r."id", NULL, 'Photo', r."value",
  regexp_replace(r."value", '^.*/', ''), 0, r."createdBy", r."createdAt"
FROM "jobOperationStepRecord" r
JOIN "jobOperationStep" s ON s."id" = r."jobOperationStepId"
WHERE s."type" = 'Inspection'
  AND r."value" LIKE r."companyId" || '/%'
ON CONFLICT DO NOTHING;

UPDATE "jobOperationStepRecord" r
SET "value" = NULL
FROM "jobOperationStep" s
WHERE s."id" = r."jobOperationStepId"
  AND s."type" = 'Inspection'
  AND EXISTS (
    SELECT 1 FROM "jobOperationStepRecordFile" f
    WHERE f."stepRecordId" = r."id" AND f."path" = r."value"
  );
