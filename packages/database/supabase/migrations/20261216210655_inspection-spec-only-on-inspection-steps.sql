-- Only an Inspection step records results. A spec on any other type of step
-- could never be recorded: the MES refuses its ordinary records and the
-- result service refuses the step. An API update that names no type kept a
-- spec it was sent; the database now refuses it.
--
-- Added NOT VALID, then validated: validation does not block writes.

SET lock_timeout = '5s';

UPDATE "procedureStep" SET "inspectionSpec" = NULL
  WHERE "inspectionSpec" IS NOT NULL AND "type" <> 'Inspection';
UPDATE "methodOperationStep" SET "inspectionSpec" = NULL
  WHERE "inspectionSpec" IS NOT NULL AND "type" <> 'Inspection';
UPDATE "quoteOperationStep" SET "inspectionSpec" = NULL
  WHERE "inspectionSpec" IS NOT NULL AND "type" <> 'Inspection';
UPDATE "jobOperationStep" SET "inspectionSpec" = NULL
  WHERE "inspectionSpec" IS NOT NULL AND "type" <> 'Inspection';
UPDATE "assemblyInstructionStep" SET "inspectionSpec" = NULL
  WHERE "inspectionSpec" IS NOT NULL AND "type" <> 'Inspection';

DO $$ BEGIN
  ALTER TABLE "procedureStep"
    ADD CONSTRAINT "procedureStep_inspectionSpec_type_check"
    CHECK ("inspectionSpec" IS NULL OR "type" = 'Inspection') NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "methodOperationStep"
    ADD CONSTRAINT "methodOperationStep_inspectionSpec_type_check"
    CHECK ("inspectionSpec" IS NULL OR "type" = 'Inspection') NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "quoteOperationStep"
    ADD CONSTRAINT "quoteOperationStep_inspectionSpec_type_check"
    CHECK ("inspectionSpec" IS NULL OR "type" = 'Inspection') NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "jobOperationStep"
    ADD CONSTRAINT "jobOperationStep_inspectionSpec_type_check"
    CHECK ("inspectionSpec" IS NULL OR "type" = 'Inspection') NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "assemblyInstructionStep"
    ADD CONSTRAINT "assemblyInstructionStep_inspectionSpec_type_check"
    CHECK ("inspectionSpec" IS NULL OR "type" = 'Inspection') NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "procedureStep"
  VALIDATE CONSTRAINT "procedureStep_inspectionSpec_type_check";
ALTER TABLE "methodOperationStep"
  VALIDATE CONSTRAINT "methodOperationStep_inspectionSpec_type_check";
ALTER TABLE "quoteOperationStep"
  VALIDATE CONSTRAINT "quoteOperationStep_inspectionSpec_type_check";
ALTER TABLE "jobOperationStep"
  VALIDATE CONSTRAINT "jobOperationStep_inspectionSpec_type_check";
ALTER TABLE "assemblyInstructionStep"
  VALIDATE CONSTRAINT "assemblyInstructionStep_inspectionSpec_type_check";
