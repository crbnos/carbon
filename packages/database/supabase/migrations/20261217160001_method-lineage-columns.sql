-- Methods editor redesign (.ai/specs/2026-12-09-methods-editor-redesign.md).
--
-- lineageId: an opaque id a method row keeps through every copy (new version,
-- quote, job), so "op 20 in v5" pairs with "op 20 in v6" and "op 20 on J-104".
-- It is added nullable here; a later migration backfills it, sets the default
-- and validates NOT NULL.
--
-- revision: the commit counter of a method root (makeMethod, and the root
-- quoteMakeMethod / jobMakeMethod of a quote line or job). Every write to the
-- root's tree moves it by one, in the same transaction.
--
-- sourceSnapshotId: the released snapshot a quote or job root was copied from.
-- Its foreign key comes with the snapshot table.

SET lock_timeout = '5s';

ALTER TABLE "methodOperation" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "methodOperationStep" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "methodOperationStepSlide" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "methodOperationParameter" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "methodOperationTool" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "methodMaterial" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;

ALTER TABLE "quoteOperation" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "quoteOperationStep" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "quoteOperationStepSlide" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "quoteOperationParameter" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "quoteOperationTool" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "quoteMaterial" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;

ALTER TABLE "jobOperation" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "jobOperationStep" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "jobOperationStepSlide" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "jobOperationParameter" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "jobOperationTool" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "jobMaterial" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;

ALTER TABLE "makeMethod" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "quoteMakeMethod" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "jobMakeMethod" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "quoteMakeMethod" ADD COLUMN IF NOT EXISTS "sourceSnapshotId" TEXT;
ALTER TABLE "jobMakeMethod" ADD COLUMN IF NOT EXISTS "sourceSnapshotId" TEXT;
