-- Partial ID tags (ENG-424): one row per container of a finished quantity,
-- with its own number (PT000001), printed as a 4x6 label from the MES.
-- job, jobOperation, item and trackedEntity have a single-column key, so the
-- foreign keys are single-column; the authz rule checks that each reference
-- is in the tag's company.

DO $$ BEGIN
  CREATE TYPE "partialIdTagStatus" AS ENUM ('Active', 'Void');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "partialIdTag" (
  "id" TEXT NOT NULL DEFAULT id('pt'),
  "partialIdTagId" TEXT,
  "companyId" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "jobOperationId" TEXT,
  "itemId" TEXT,
  "trackedEntityId" TEXT,
  "quantity" NUMERIC NOT NULL,
  "unitOfMeasureCode" TEXT,
  "containerNumber" INTEGER NOT NULL,
  "containerCount" INTEGER NOT NULL,
  "remarks" TEXT,
  "status" "partialIdTagStatus" NOT NULL DEFAULT 'Active',
  "voidedBy" TEXT,
  "voidedAt" TIMESTAMP WITH TIME ZONE,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "partialIdTag_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "partialIdTag_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "partialIdTag_jobId_fkey" FOREIGN KEY ("jobId")
    REFERENCES "job"("id") ON DELETE CASCADE,
  CONSTRAINT "partialIdTag_jobOperationId_fkey" FOREIGN KEY ("jobOperationId")
    REFERENCES "jobOperation"("id") ON DELETE SET NULL,
  CONSTRAINT "partialIdTag_itemId_fkey" FOREIGN KEY ("itemId")
    REFERENCES "item"("id") ON DELETE SET NULL,
  CONSTRAINT "partialIdTag_trackedEntityId_fkey" FOREIGN KEY ("trackedEntityId")
    REFERENCES "trackedEntity"("id") ON DELETE SET NULL,
  CONSTRAINT "partialIdTag_createdBy_fkey" FOREIGN KEY ("createdBy")
    REFERENCES "user"("id") ON DELETE RESTRICT,
  CONSTRAINT "partialIdTag_updatedBy_fkey" FOREIGN KEY ("updatedBy")
    REFERENCES "user"("id") ON DELETE SET NULL,
  CONSTRAINT "partialIdTag_voidedBy_fkey" FOREIGN KEY ("voidedBy")
    REFERENCES "user"("id") ON DELETE SET NULL,
  CONSTRAINT "partialIdTag_quantity_check" CHECK ("quantity" > 0),
  CONSTRAINT "partialIdTag_containerNumber_check" CHECK ("containerNumber" >= 1),
  CONSTRAINT "partialIdTag_containerCount_check" CHECK ("containerCount" >= "containerNumber"),
  -- A void tag records when; an active one does not.
  CONSTRAINT "partialIdTag_voidedAt_check" CHECK (("status" = 'Void') = ("voidedAt" IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS "partialIdTag_companyId_idx" ON "partialIdTag" ("companyId");
CREATE INDEX IF NOT EXISTS "partialIdTag_jobId_idx" ON "partialIdTag" ("jobId");
CREATE INDEX IF NOT EXISTS "partialIdTag_companyId_jobId_idx" ON "partialIdTag" ("companyId", "jobId");
CREATE INDEX IF NOT EXISTS "partialIdTag_createdBy_idx" ON "partialIdTag" ("createdBy");
-- The nullable foreign keys are partial: many rows hold NULL there.
CREATE INDEX IF NOT EXISTS "partialIdTag_jobOperationId_idx"
  ON "partialIdTag" ("jobOperationId") WHERE "jobOperationId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "partialIdTag_itemId_idx"
  ON "partialIdTag" ("itemId") WHERE "itemId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "partialIdTag_trackedEntityId_idx"
  ON "partialIdTag" ("trackedEntityId") WHERE "trackedEntityId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "partialIdTag_updatedBy_idx"
  ON "partialIdTag" ("updatedBy") WHERE "updatedBy" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "partialIdTag_voidedBy_idx"
  ON "partialIdTag" ("voidedBy") WHERE "voidedBy" IS NOT NULL;

ALTER TABLE "partialIdTag" DROP CONSTRAINT IF EXISTS "partialIdTag_partialIdTagId_companyId_key";
ALTER TABLE "partialIdTag" ADD CONSTRAINT "partialIdTag_partialIdTagId_companyId_key"
  UNIQUE ("companyId", "partialIdTagId");

-- The sequence for every existing company. New companies get it from
-- seed-data.ts.
INSERT INTO "sequence" ("table", "name", "prefix", "suffix", "next", "size", "step", "companyId", "updatedBy")
SELECT 'partialIdTag', 'Partial ID Tag', 'PT', NULL, 0, 6, 1, c."id", 'system'
FROM "company" c
ON CONFLICT ("table", "companyId") DO NOTHING;

-- Every insert takes the next number: the MES, the demo datasets and test
-- fixtures all insert without one. A company missing its sequence row gets
-- one, so a tag is never left unnumbered. Copied from
-- 20261028191437_kanban-readable-id.sql, step 4.
CREATE OR REPLACE FUNCTION set_partial_id_tag_readable_id_on_insert()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW."partialIdTagId" IS NULL OR NEW."partialIdTagId" = '' THEN
    INSERT INTO "sequence" ("table", "name", "prefix", "suffix", "next", "size", "step", "companyId", "updatedBy")
    VALUES ('partialIdTag', 'Partial ID Tag', 'PT', NULL, 0, 6, 1, NEW."companyId", 'system')
    ON CONFLICT ("table", "companyId") DO NOTHING;

    NEW."partialIdTagId" := get_next_sequence('partialIdTag', NEW."companyId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS set_partial_id_tag_readable_id ON "partialIdTag";
CREATE TRIGGER set_partial_id_tag_readable_id
  BEFORE INSERT ON "partialIdTag"
  FOR EACH ROW
  EXECUTE PROCEDURE set_partial_id_tag_readable_id_on_insert();

ALTER TABLE "partialIdTag" ENABLE ROW LEVEL SECURITY;
