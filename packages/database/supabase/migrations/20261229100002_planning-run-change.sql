-- The planned orders one MRP run created, updated or deleted, for the drawer
-- of the MRP Runs page. Written with the run's `planningRun` row, in the same
-- transaction, at most PLANNING_RUN_CHANGE_LIMIT rows per run (in
-- @carbon/planning); the run's counts stay exact past it. The rows go with
-- their run, so the log's retention prune removes them too.
-- `plannedOrderId` has no foreign key: a deleted planned order is gone, and
-- its row here is the only record of it. A row holds the order's values as
-- the run left them (Created, Updated) or as they were (Deleted); the
-- `previous*` columns are set on an Updated row only.
-- Policies live in packages/database/src/authz/manifest.ts (`planningRunChange`).

DO $$ BEGIN
  CREATE TYPE "planningRunChangeType" AS ENUM ('Created', 'Updated', 'Deleted');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "planningRunChange" (
  "id" TEXT NOT NULL DEFAULT id('prc'),
  "companyId" TEXT NOT NULL,
  "planningRunId" TEXT NOT NULL,
  "change" "planningRunChangeType" NOT NULL,
  "plannedOrderId" TEXT NOT NULL,
  "itemId" TEXT NOT NULL,
  "locationId" TEXT NOT NULL,
  "planningSegmentId" TEXT NOT NULL DEFAULT '',
  "orderType" "plannedOrderType" NOT NULL,
  "quantity" NUMERIC NOT NULL,
  "scrapQuantity" NUMERIC NOT NULL DEFAULT 0,
  "dueDate" DATE NOT NULL,
  "releaseDate" DATE NOT NULL,
  "supplierId" TEXT,
  "previousQuantity" NUMERIC,
  "previousScrapQuantity" NUMERIC,
  "previousDueDate" DATE,
  "previousReleaseDate" DATE,
  "previousSupplierId" TEXT,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "planningRunChange_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "planningRunChange_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE,
  CONSTRAINT "planningRunChange_planningRunId_fkey" FOREIGN KEY ("planningRunId", "companyId")
    REFERENCES "planningRun"("id", "companyId") ON DELETE CASCADE,
  -- the log of an item or location goes with it, as its planned orders do
  CONSTRAINT "planningRunChange_itemId_fkey" FOREIGN KEY ("itemId")
    REFERENCES "item"("id") ON DELETE CASCADE,
  CONSTRAINT "planningRunChange_locationId_fkey" FOREIGN KEY ("locationId")
    REFERENCES "location"("id") ON DELETE CASCADE,
  CONSTRAINT "planningRunChange_supplierId_fkey" FOREIGN KEY ("supplierId")
    REFERENCES "supplier"("id") ON DELETE SET NULL,
  CONSTRAINT "planningRunChange_previousSupplierId_fkey" FOREIGN KEY ("previousSupplierId")
    REFERENCES "supplier"("id") ON DELETE SET NULL
);

-- RLS from the start; the policies come with the authz sync
ALTER TABLE "planningRunChange" ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS "planningRunChange_companyId_idx"
  ON "planningRunChange" ("companyId");
CREATE INDEX IF NOT EXISTS "planningRunChange_planningRunId_idx"
  ON "planningRunChange" ("planningRunId", "companyId");
CREATE INDEX IF NOT EXISTS "planningRunChange_itemId_idx"
  ON "planningRunChange" ("itemId");
CREATE INDEX IF NOT EXISTS "planningRunChange_locationId_idx"
  ON "planningRunChange" ("locationId");
CREATE INDEX IF NOT EXISTS "planningRunChange_supplierId_idx"
  ON "planningRunChange" ("supplierId") WHERE "supplierId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "planningRunChange_previousSupplierId_idx"
  ON "planningRunChange" ("previousSupplierId") WHERE "previousSupplierId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "planningRunChange_createdBy_idx"
  ON "planningRunChange" ("createdBy");
CREATE INDEX IF NOT EXISTS "planningRunChange_updatedBy_idx"
  ON "planningRunChange" ("updatedBy") WHERE "updatedBy" IS NOT NULL;
