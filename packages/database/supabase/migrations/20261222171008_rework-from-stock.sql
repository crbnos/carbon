-- Rework from stock: a job that takes finished units already in stock, runs
-- rework on them and returns the same units. The units are the job's inputs,
-- not job materials, so the rule that a job cannot consume its own item stays.

ALTER TABLE "job" ADD COLUMN IF NOT EXISTS "reworkFromStock" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "jobReworkUnit" (
  "id" TEXT NOT NULL DEFAULT id('jru'),
  "companyId" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "itemId" TEXT NOT NULL,
  -- A serial or a lot; NULL for an untracked item.
  "trackedEntityId" TEXT,
  "locationId" TEXT NOT NULL,
  "storageUnitId" TEXT,
  "quantity" NUMERIC NOT NULL,
  "quantityIssued" NUMERIC NOT NULL DEFAULT 0,
  "quantityReceived" NUMERIC NOT NULL DEFAULT 0,
  "quantityScrapped" NUMERIC NOT NULL DEFAULT 0,
  -- The unit cost the release took from stock; a scrap in rework uses it.
  "issuedUnitCost" NUMERIC,
  "nonConformanceItemId" TEXT,
  "salesReturnOrderLineId" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "jobReworkUnit_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "jobReworkUnit_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "company"("id") ON DELETE CASCADE,
  CONSTRAINT "jobReworkUnit_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "job"("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "jobReworkUnit_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "item"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT "jobReworkUnit_trackedEntityId_fkey" FOREIGN KEY ("trackedEntityId") REFERENCES "trackedEntity"("id") ON DELETE RESTRICT,
  CONSTRAINT "jobReworkUnit_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "location"("id") ON DELETE RESTRICT,
  CONSTRAINT "jobReworkUnit_storageUnitId_fkey" FOREIGN KEY ("storageUnitId") REFERENCES "storageUnit"("id") ON DELETE RESTRICT,
  CONSTRAINT "jobReworkUnit_nonConformanceItemId_fkey" FOREIGN KEY ("nonConformanceItemId") REFERENCES "nonConformanceItem"("id") ON DELETE SET NULL,
  CONSTRAINT "jobReworkUnit_salesReturnOrderLineId_fkey" FOREIGN KEY ("salesReturnOrderLineId", "companyId") REFERENCES "salesReturnOrderLine"("id", "companyId") ON DELETE SET NULL ("salesReturnOrderLineId"),
  CONSTRAINT "jobReworkUnit_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "user"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT "jobReworkUnit_updatedBy_fkey" FOREIGN KEY ("updatedBy") REFERENCES "user"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT "jobReworkUnit_quantity_positive" CHECK ("quantity" > 0),
  CONSTRAINT "jobReworkUnit_issued" CHECK ("quantityIssued" <= "quantity"),
  CONSTRAINT "jobReworkUnit_settled" CHECK ("quantityReceived" + "quantityScrapped" <= "quantityIssued"),
  CONSTRAINT "jobReworkUnit_one_serial_per_job" UNIQUE ("jobId", "trackedEntityId", "companyId")
);

CREATE INDEX IF NOT EXISTS "jobReworkUnit_jobId_idx" ON "jobReworkUnit" ("jobId", "companyId");
CREATE INDEX IF NOT EXISTS "jobReworkUnit_itemId_idx" ON "jobReworkUnit" ("itemId");
CREATE INDEX IF NOT EXISTS "jobReworkUnit_trackedEntityId_idx" ON "jobReworkUnit" ("trackedEntityId") WHERE "trackedEntityId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "jobReworkUnit_locationId_idx" ON "jobReworkUnit" ("locationId");
CREATE INDEX IF NOT EXISTS "jobReworkUnit_storageUnitId_idx" ON "jobReworkUnit" ("storageUnitId") WHERE "storageUnitId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "jobReworkUnit_nonConformanceItemId_idx" ON "jobReworkUnit" ("nonConformanceItemId") WHERE "nonConformanceItemId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "jobReworkUnit_salesReturnOrderLineId_idx" ON "jobReworkUnit" ("salesReturnOrderLineId", "companyId") WHERE "salesReturnOrderLineId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "jobReworkUnit_createdBy_idx" ON "jobReworkUnit" ("createdBy");
CREATE INDEX IF NOT EXISTS "jobReworkUnit_updatedBy_idx" ON "jobReworkUnit" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

ALTER TABLE "jobReworkUnit" ENABLE ROW LEVEL SECURITY;
