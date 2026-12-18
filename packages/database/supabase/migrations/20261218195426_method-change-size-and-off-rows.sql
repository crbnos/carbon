-- How big a method change is, the label a released version takes from it, and
-- operations and steps that are kept on a method but left off jobs and quotes.

DO $$ BEGIN
  CREATE TYPE "methodChangeSize" AS ENUM ('Patch', 'Minor', 'Major');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Null for a bulk write (a copy, a sync, an import), which no editor change made.
ALTER TABLE "methodRevision"
  ADD COLUMN IF NOT EXISTS "changeSize" "methodChangeSize";

-- Set when a version is made Active: the replaced version's label, bumped by
-- the largest change between the two.
ALTER TABLE "makeMethod"
  ADD COLUMN IF NOT EXISTS "versionLabel" TEXT;

-- Off: the row stays on the method, and a job or quote made from it leaves it out.
ALTER TABLE "methodOperation"
  ADD COLUMN IF NOT EXISTS "active" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "methodOperationStep"
  ADD COLUMN IF NOT EXISTS "active" BOOLEAN NOT NULL DEFAULT true;

-- Released versions so far count as major releases, in version order per item.
UPDATE "makeMethod" m
SET "versionLabel" = ranked.n || '.0.0'
FROM (
  SELECT id, "companyId",
    row_number() OVER (PARTITION BY "itemId", "companyId" ORDER BY version) AS n
  FROM "makeMethod"
  WHERE status IN ('Active', 'Archived')
) ranked
WHERE ranked.id = m.id AND ranked."companyId" = m."companyId"
  AND m."versionLabel" IS NULL;
