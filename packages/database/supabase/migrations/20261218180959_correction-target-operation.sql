-- The operation an 'Earlier Operation' correction goes back to.
--
-- Set only for that return; a deleted target leaves NULL, which the flow
-- warns about and the posting refuses, rather than deleting the correction.

ALTER TABLE "methodCorrection"
  ADD COLUMN IF NOT EXISTS "targetMethodOperationId" TEXT
    REFERENCES "methodOperation"("id") ON DELETE SET NULL;

ALTER TABLE "methodCorrection"
  DROP CONSTRAINT IF EXISTS "methodCorrection_target_only_for_earlier_operation",
  ADD CONSTRAINT "methodCorrection_target_only_for_earlier_operation"
    CHECK ("targetMethodOperationId" IS NULL OR "returnTo" = 'Earlier Operation');

CREATE INDEX IF NOT EXISTS "methodCorrection_targetMethodOperationId_idx"
  ON "methodCorrection" ("targetMethodOperationId");

ALTER TABLE "jobCorrection"
  ADD COLUMN IF NOT EXISTS "targetJobOperationId" TEXT
    REFERENCES "jobOperation"("id") ON DELETE SET NULL;

ALTER TABLE "jobCorrection"
  DROP CONSTRAINT IF EXISTS "jobCorrection_target_only_for_earlier_operation",
  ADD CONSTRAINT "jobCorrection_target_only_for_earlier_operation"
    CHECK ("targetJobOperationId" IS NULL OR "returnTo" = 'Earlier Operation');

CREATE INDEX IF NOT EXISTS "jobCorrection_targetJobOperationId_idx"
  ON "jobCorrection" ("targetJobOperationId");
