-- Operation versions.
--
-- operationVersion: how many releases of the item's method have changed this
-- operation (itself, or its steps, tools, parameters, parts or points of use).
-- A release raises it for each operation the version changed against the one
-- it replaces; a copy onto a quote or a job carries it, so the shop floor can
-- say which version of an operation it is running. Nothing else writes it.

SET lock_timeout = '5s';

ALTER TABLE "methodOperation" ADD COLUMN IF NOT EXISTS "operationVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "quoteOperation" ADD COLUMN IF NOT EXISTS "operationVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "jobOperation" ADD COLUMN IF NOT EXISTS "operationVersion" INTEGER NOT NULL DEFAULT 1;

NOTIFY pgrst, 'reload schema';

RESET lock_timeout;
