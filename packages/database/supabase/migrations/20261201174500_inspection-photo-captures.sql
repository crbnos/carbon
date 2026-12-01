-- Photo capture on Inspection steps (.ai/specs/2026-12-01-inspection-photo-capture.md).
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

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'procedureStep',
    'methodOperationStep',
    'quoteOperationStep',
    'jobOperationStep',
    'assemblyInstructionStep'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS "photoCaptures" JSONB', t);
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT IF EXISTS %I', t, t || '_photoCaptures_check');
    EXECUTE format(
      'ALTER TABLE %I ADD CONSTRAINT %I CHECK ("photoCaptures" IS NULL OR jsonb_typeof("photoCaptures") = ''object'')',
      t,
      t || '_photoCaptures_check'
    );
  END LOOP;
END $$;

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
CREATE INDEX IF NOT EXISTS "jobOperationStepRecordFile_companyId_idx"
  ON "jobOperationStepRecordFile" ("companyId");
CREATE INDEX IF NOT EXISTS "jobOperationStepRecordFile_createdBy_idx"
  ON "jobOperationStepRecordFile" ("createdBy");
CREATE INDEX IF NOT EXISTS "jobOperationStepRecordFile_updatedBy_idx"
  ON "jobOperationStepRecordFile" ("updatedBy");

ALTER TABLE "jobOperationStepRecordFile" ENABLE ROW LEVEL SECURITY;

-- Move each existing Inspection photo into a step file, then clear "value".
-- A function so a database test can run it on rows it seeds; this migration
-- calls it once. The MES stored a path under the company's folder; any other
-- value (an API caller's text) is not a photo and stays where it is. The
-- unique index makes a second run insert nothing, and "value" is cleared only
-- where its step file exists, so no photo is lost. Returns the rows moved.
CREATE OR REPLACE FUNCTION move_inspection_values_to_step_files()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  moved INTEGER;
BEGIN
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
  GET DIAGNOSTICS moved = ROW_COUNT;

  UPDATE "jobOperationStepRecord" r
  SET "value" = NULL
  FROM "jobOperationStep" s
  WHERE s."id" = r."jobOperationStepId"
    AND s."type" = 'Inspection'
    AND r."value" IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM "jobOperationStepRecordFile" f WHERE f."stepRecordId" = r."id"
    );

  RETURN moved;
END;
$$;

-- Not an API: only a migration or the service role runs it.
REVOKE EXECUTE ON FUNCTION move_inspection_values_to_step_files() FROM PUBLIC, anon, authenticated;

SELECT move_inspection_values_to_step_files();
