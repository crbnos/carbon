-- The planning actions one MRP run created, updated or deleted, for the
-- drawer of the MRP Runs page: the worklist's audit trail. Written with the
-- run's `planningRun` row, in the same transaction, at most
-- PLANNING_RUN_CHANGE_LIMIT rows per run (in @carbon/planning); the run's
-- counts stay exact past it. The rows go with their run.
-- `planningActionId`, `plannedOrderId`, `jobId` and `purchaseOrderLineId`
-- have no foreign keys: a deleted action is gone, and its row here is the
-- only record of it and of the order it pointed at.
-- A row holds the action as the run left it (Created, Updated) or as it was
-- (Deleted). An Updated row's `fieldChanges` holds every column the run
-- changed, `{ "<column>": { "from": …, "to": … } }`; `routine` marks an
-- update that moved only the action's week, horizon, order-by date or owner.
-- Policies live in packages/database/src/authz/manifest.ts (`planningRunActionChange`).

CREATE TABLE IF NOT EXISTS "planningRunActionChange" (
  "id" TEXT NOT NULL DEFAULT id('prac'),
  "companyId" TEXT NOT NULL,
  "planningRunId" TEXT NOT NULL,
  "change" "planningRunChangeType" NOT NULL,
  "planningActionId" TEXT NOT NULL,
  "itemId" TEXT NOT NULL,
  "locationId" TEXT NOT NULL,
  "planningSegmentId" TEXT NOT NULL DEFAULT '',
  "type" "planningActionType" NOT NULL,
  "status" "planningActionStatus" NOT NULL,
  "suggestedQuantity" NUMERIC NOT NULL,
  "suggestedDate" DATE NOT NULL,
  "latestOrderDate" DATE,
  "supplierId" TEXT,
  "plannedOrderId" TEXT,
  "jobId" TEXT,
  "purchaseOrderLineId" TEXT,
  "policyName" TEXT,
  "reason" TEXT,
  "routine" BOOLEAN NOT NULL DEFAULT false,
  "fieldChanges" JSONB,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "planningRunActionChange_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "planningRunActionChange_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE,
  CONSTRAINT "planningRunActionChange_planningRunId_fkey" FOREIGN KEY ("planningRunId", "companyId")
    REFERENCES "planningRun"("id", "companyId") ON DELETE CASCADE,
  -- the log of an item or location goes with it, as its actions do
  CONSTRAINT "planningRunActionChange_itemId_fkey" FOREIGN KEY ("itemId")
    REFERENCES "item"("id") ON DELETE CASCADE,
  CONSTRAINT "planningRunActionChange_locationId_fkey" FOREIGN KEY ("locationId")
    REFERENCES "location"("id") ON DELETE CASCADE,
  CONSTRAINT "planningRunActionChange_supplierId_fkey" FOREIGN KEY ("supplierId")
    REFERENCES "supplier"("id") ON DELETE SET NULL,
  -- only an update says what it changed
  CONSTRAINT "planningRunActionChange_fieldChanges_chk"
    CHECK (("change" = 'Updated') = ("fieldChanges" IS NOT NULL))
);

-- RLS from the start; the policies come with the authz sync
ALTER TABLE "planningRunActionChange" ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS "planningRunActionChange_companyId_idx"
  ON "planningRunActionChange" ("companyId");
CREATE INDEX IF NOT EXISTS "planningRunActionChange_planningRunId_idx"
  ON "planningRunActionChange" ("planningRunId", "companyId");
CREATE INDEX IF NOT EXISTS "planningRunActionChange_itemId_idx"
  ON "planningRunActionChange" ("itemId");
CREATE INDEX IF NOT EXISTS "planningRunActionChange_locationId_idx"
  ON "planningRunActionChange" ("locationId");
CREATE INDEX IF NOT EXISTS "planningRunActionChange_supplierId_idx"
  ON "planningRunActionChange" ("supplierId") WHERE "supplierId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "planningRunActionChange_createdBy_idx"
  ON "planningRunActionChange" ("createdBy");
CREATE INDEX IF NOT EXISTS "planningRunActionChange_updatedBy_idx"
  ON "planningRunActionChange" ("updatedBy") WHERE "updatedBy" IS NOT NULL;
