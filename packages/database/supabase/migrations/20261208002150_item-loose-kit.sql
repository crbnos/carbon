-- A kit: a container of loose parts (a tote) whose parts are scrapped and
-- replaced one by one at an operation. Not jobMaterial.kit / methodMaterial.kit,
-- which explode a Make to Order line on the same job.
ALTER TABLE "item" ADD COLUMN IF NOT EXISTS "looseKit" BOOLEAN NOT NULL DEFAULT FALSE;
