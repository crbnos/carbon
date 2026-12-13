-- Purchase requisitions: someone asks purchasing for a quantity of a part; a buyer
-- orders it onto a Draft PO from the Purchasing → Requests queue.
--
-- "Ordered" is not a status: a request is ordered while it points at a PO
-- line. Deleting that line (or its PO) nulls the pointer through the foreign
-- key, which puts the request back in the queue with no trigger and no change
-- to the many paths that delete PO lines.
--
-- RLS for "purchaseRequisition" ships through the authz manifest
-- (packages/database/src/authz/manifest.ts), never as a policy statement in a migration.

SET lock_timeout = '5s';

DO $$ BEGIN
  CREATE TYPE "purchaseRequisitionStatus" AS ENUM ('Open', 'Dismissed', 'Cancelled');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "purchaseRequisition" (
  "id" TEXT NOT NULL DEFAULT id('preq'),
  "companyId" TEXT NOT NULL,
  "locationId" TEXT NOT NULL,
  "itemId" TEXT NOT NULL,
  -- In the item's inventory unit; the PO line converts to the supplier's unit.
  "quantity" NUMERIC NOT NULL,
  "neededBy" DATE NOT NULL,
  "jobId" TEXT,
  "note" TEXT,
  -- The supplier the buyer will order from: the item's preferred supplier
  -- when the request is made, then whatever the buyer picks.
  "supplierId" TEXT,
  "status" "purchaseRequisitionStatus" NOT NULL DEFAULT 'Open',
  "purchaseOrderLineId" TEXT,
  "dismissedReason" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,

  CONSTRAINT "purchaseRequisition_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "purchaseRequisition_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "purchaseRequisition_locationId_fkey" FOREIGN KEY ("locationId", "companyId")
    REFERENCES "location"("id", "companyId") ON DELETE CASCADE,
  CONSTRAINT "purchaseRequisition_itemId_fkey" FOREIGN KEY ("itemId")
    REFERENCES "item"("id") ON DELETE CASCADE,
  CONSTRAINT "purchaseRequisition_jobId_fkey" FOREIGN KEY ("jobId")
    REFERENCES "job"("id") ON DELETE SET NULL,
  CONSTRAINT "purchaseRequisition_supplierId_fkey" FOREIGN KEY ("supplierId")
    REFERENCES "supplier"("id") ON DELETE SET NULL,
  CONSTRAINT "purchaseRequisition_purchaseOrderLineId_fkey" FOREIGN KEY ("purchaseOrderLineId")
    REFERENCES "purchaseOrderLine"("id") ON DELETE SET NULL,
  CONSTRAINT "purchaseRequisition_createdBy_fkey" FOREIGN KEY ("createdBy")
    REFERENCES "user"("id") ON DELETE RESTRICT,
  CONSTRAINT "purchaseRequisition_updatedBy_fkey" FOREIGN KEY ("updatedBy")
    REFERENCES "user"("id") ON DELETE SET NULL,
  CONSTRAINT "purchaseRequisition_quantity_check" CHECK ("quantity" > 0),
  -- Only an open request is ordered; a dismissed one says why.
  CONSTRAINT "purchaseRequisition_ordered_check"
    CHECK ("purchaseOrderLineId" IS NULL OR "status" = 'Open'),
  CONSTRAINT "purchaseRequisition_dismissedReason_check"
    CHECK (("status" = 'Dismissed') = ("dismissedReason" IS NOT NULL))
);

-- The buyer queue: requests still to order, soonest first (keyset on neededBy, id).
CREATE INDEX IF NOT EXISTS "purchaseRequisition_queue_idx"
  ON "purchaseRequisition" ("companyId", "neededBy", "id")
  WHERE "status" = 'Open' AND "purchaseOrderLineId" IS NULL;
-- My requests, newest first.
CREATE INDEX IF NOT EXISTS "purchaseRequisition_createdBy_idx"
  ON "purchaseRequisition" ("companyId", "createdBy", "createdAt" DESC);
-- One request per PO line; also serves the ON DELETE SET NULL lookup.
CREATE UNIQUE INDEX IF NOT EXISTS "purchaseRequisition_purchaseOrderLineId_key"
  ON "purchaseRequisition" ("purchaseOrderLineId") WHERE "purchaseOrderLineId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "purchaseRequisition_locationId_idx" ON "purchaseRequisition" ("locationId");
CREATE INDEX IF NOT EXISTS "purchaseRequisition_itemId_idx" ON "purchaseRequisition" ("itemId");
CREATE INDEX IF NOT EXISTS "purchaseRequisition_jobId_idx"
  ON "purchaseRequisition" ("jobId") WHERE "jobId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "purchaseRequisition_supplierId_idx"
  ON "purchaseRequisition" ("supplierId") WHERE "supplierId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "purchaseRequisition_updatedBy_idx"
  ON "purchaseRequisition" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

ALTER TABLE "public"."purchaseRequisition" ENABLE ROW LEVEL SECURITY;

NOTIFY pgrst, 'reload schema';

RESET lock_timeout;
