-- The step a correction sends the unit back to, inside the operation it goes
-- back to: the target operation of 'Earlier Operation', the operation that
-- found the problem for 'Re-inspect'. NULL, or a deleted step, starts that
-- operation from its first step. 'Continue' goes back to nothing.

ALTER TABLE "methodCorrection"
  ADD COLUMN IF NOT EXISTS "targetMethodOperationStepId" TEXT
    REFERENCES "methodOperationStep"("id") ON DELETE SET NULL;

ALTER TABLE "methodCorrection"
  DROP CONSTRAINT IF EXISTS "methodCorrection_target_step_goes_back",
  ADD CONSTRAINT "methodCorrection_target_step_goes_back"
    CHECK ("targetMethodOperationStepId" IS NULL OR "returnTo" <> 'Continue');

CREATE INDEX IF NOT EXISTS "methodCorrection_targetMethodOperationStepId_idx"
  ON "methodCorrection" ("targetMethodOperationStepId")
  WHERE "targetMethodOperationStepId" IS NOT NULL;

ALTER TABLE "jobCorrection"
  ADD COLUMN IF NOT EXISTS "targetJobOperationStepId" TEXT
    REFERENCES "jobOperationStep"("id") ON DELETE SET NULL;

ALTER TABLE "jobCorrection"
  DROP CONSTRAINT IF EXISTS "jobCorrection_target_step_goes_back",
  ADD CONSTRAINT "jobCorrection_target_step_goes_back"
    CHECK ("targetJobOperationStepId" IS NULL OR "returnTo" <> 'Continue');

CREATE INDEX IF NOT EXISTS "jobCorrection_targetJobOperationStepId_idx"
  ON "jobCorrection" ("targetJobOperationStepId")
  WHERE "targetJobOperationStepId" IS NOT NULL;

-- The routing operation a rework's or a correction's repeat was copied from,
-- through any number of repeats; NULL for any other operation. A unit that
-- fails again on a repeat goes back through the routing by it: a repeat has no
-- dependency on the operations before its original, and may hold only the
-- steps from the one it went back to. No foreign key: each one on
-- "jobOperation" is repeated for its views in the generated types, and one more
-- makes their embeds too deep for TypeScript. A reader allows for a deleted
-- original.
ALTER TABLE "jobOperation"
  ADD COLUMN IF NOT EXISTS "sourceOperationId" TEXT;
