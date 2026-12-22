-- Partial ID tags: one row per container of a finished quantity,
-- with its own number (PT000001), printed as a 4x6 label from the MES.
-- job, jobOperation, item and trackedEntity have a single-column key, so the
-- foreign keys are single-column. Only the server writes a tag: the MES save
-- reads each reference in the tag's company before it inserts.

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

ALTER TABLE "partialIdTag" ENABLE ROW LEVEL SECURITY;
