-- Trial versions, trial jobs and operation versions.
--
-- makeMethod.trialName: set, the Draft is a trial: a named variant kept beside
-- the item's one draft, for a test or a controlled run. A trial is never
-- released as it is: it is promoted to the draft, or discarded. Only a job
-- that names it is made from it.
--
-- job.trialName: the trial (or "Draft") the job's method was made from; null
-- for a job made from a released version. It marks the job on the shop floor.
--
-- operationVersion: how many releases of the item's method have changed this
-- operation (itself, or its steps, tools, parameters, parts or points of use).
-- A release raises it for each operation the version changed against the one
-- it replaces; a copy onto a quote or a job carries it, so the shop floor can
-- say which version of an operation it is running. Nothing else writes it.

SET lock_timeout = '5s';

ALTER TABLE "makeMethod" ADD COLUMN IF NOT EXISTS "trialName" TEXT;
ALTER TABLE "job" ADD COLUMN IF NOT EXISTS "trialName" TEXT;

ALTER TABLE "methodOperation" ADD COLUMN IF NOT EXISTS "operationVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "quoteOperation" ADD COLUMN IF NOT EXISTS "operationVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "jobOperation" ADD COLUMN IF NOT EXISTS "operationVersion" INTEGER NOT NULL DEFAULT 1;

NOTIFY pgrst, 'reload schema';

RESET lock_timeout;
