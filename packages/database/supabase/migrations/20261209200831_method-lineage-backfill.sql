-- Methods editor redesign (.ai/specs/2026-12-09-methods-editor-redesign.md).
--
-- A lineage id is opaque (id('lin')), not a row id: a backup restore rewrites
-- only foreign-key columns, so a lineage that held a row id would break on
-- restore. Copies made before this change cannot be traced, so every
-- existing row starts its own lineage.

SET lock_timeout = '5s';

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'methodOperation', 'methodOperationStep', 'methodOperationStepSlide',
    'methodOperationParameter', 'methodOperationTool', 'methodMaterial',
    'quoteOperation', 'quoteOperationStep', 'quoteOperationStepSlide',
    'quoteOperationParameter', 'quoteOperationTool', 'quoteMaterial',
    'jobOperation', 'jobOperationStep', 'jobOperationStepSlide',
    'jobOperationParameter', 'jobOperationTool', 'jobMaterial'
  ] LOOP
    EXECUTE format('UPDATE %I SET "lineageId" = id(''lin'') WHERE "lineageId" IS NULL', t);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN "lineageId" SET DEFAULT id(''lin'')', t);
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = t || '_lineageId_not_null') THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I CHECK ("lineageId" IS NOT NULL) NOT VALID',
        t, t || '_lineageId_not_null'
      );
    END IF;
    EXECUTE format('ALTER TABLE %I VALIDATE CONSTRAINT %I', t, t || '_lineageId_not_null');
  END LOOP;
END $$;

-- One row per lineage in a method. A method correction holds its own copy of
-- the rows it changes, so its rows are outside the key.
CREATE UNIQUE INDEX IF NOT EXISTS "methodOperation_makeMethodId_lineageId_key"
  ON "methodOperation" ("makeMethodId", "lineageId") WHERE "methodCorrectionId" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "methodMaterial_makeMethodId_lineageId_key"
  ON "methodMaterial" ("makeMethodId", "lineageId") WHERE "methodCorrectionId" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "quoteOperation_quoteMakeMethodId_lineageId_key"
  ON "quoteOperation" ("quoteMakeMethodId", "lineageId");
CREATE UNIQUE INDEX IF NOT EXISTS "quoteMaterial_quoteMakeMethodId_lineageId_key"
  ON "quoteMaterial" ("quoteMakeMethodId", "lineageId");
CREATE UNIQUE INDEX IF NOT EXISTS "jobOperation_jobMakeMethodId_lineageId_key"
  ON "jobOperation" ("jobMakeMethodId", "lineageId");
CREATE UNIQUE INDEX IF NOT EXISTS "jobMaterial_jobMakeMethodId_lineageId_key"
  ON "jobMaterial" ("jobMakeMethodId", "lineageId");
