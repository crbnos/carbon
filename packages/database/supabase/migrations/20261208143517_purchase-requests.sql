-- Purchase requests: someone asks purchasing for a quantity of a part; a buyer
-- orders it onto a Draft PO from the Purchasing → Requests queue.
--
-- "Ordered" is not a status: a request is ordered while it points at a PO
-- line. Deleting that line (or its PO) nulls the pointer through the foreign
-- key, which puts the request back in the queue with no trigger and no change
-- to the many paths that delete PO lines.
--
-- RLS for "purchaseRequest" ships through the authz manifest
-- (packages/database/src/authz/manifest.ts), never as a policy statement in a migration.

SET lock_timeout = '5s';

DO $$ BEGIN
  CREATE TYPE "purchaseRequestStatus" AS ENUM ('Open', 'Dismissed', 'Cancelled');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "purchaseRequest" (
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
  "status" "purchaseRequestStatus" NOT NULL DEFAULT 'Open',
  "purchaseOrderLineId" TEXT,
  "dismissedReason" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,

  CONSTRAINT "purchaseRequest_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "purchaseRequest_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "purchaseRequest_locationId_fkey" FOREIGN KEY ("locationId", "companyId")
    REFERENCES "location"("id", "companyId") ON DELETE CASCADE,
  CONSTRAINT "purchaseRequest_itemId_fkey" FOREIGN KEY ("itemId")
    REFERENCES "item"("id") ON DELETE CASCADE,
  CONSTRAINT "purchaseRequest_jobId_fkey" FOREIGN KEY ("jobId")
    REFERENCES "job"("id") ON DELETE SET NULL,
  CONSTRAINT "purchaseRequest_supplierId_fkey" FOREIGN KEY ("supplierId")
    REFERENCES "supplier"("id") ON DELETE SET NULL,
  CONSTRAINT "purchaseRequest_purchaseOrderLineId_fkey" FOREIGN KEY ("purchaseOrderLineId")
    REFERENCES "purchaseOrderLine"("id") ON DELETE SET NULL,
  CONSTRAINT "purchaseRequest_createdBy_fkey" FOREIGN KEY ("createdBy")
    REFERENCES "user"("id") ON DELETE RESTRICT,
  CONSTRAINT "purchaseRequest_updatedBy_fkey" FOREIGN KEY ("updatedBy")
    REFERENCES "user"("id") ON DELETE SET NULL,
  CONSTRAINT "purchaseRequest_quantity_check" CHECK ("quantity" > 0),
  -- Only an open request is ordered; a dismissed one says why.
  CONSTRAINT "purchaseRequest_ordered_check"
    CHECK ("purchaseOrderLineId" IS NULL OR "status" = 'Open'),
  CONSTRAINT "purchaseRequest_dismissedReason_check"
    CHECK (("status" = 'Dismissed') = ("dismissedReason" IS NOT NULL))
);

-- The buyer queue: requests still to order, soonest first (keyset on neededBy, id).
CREATE INDEX IF NOT EXISTS "purchaseRequest_queue_idx"
  ON "purchaseRequest" ("companyId", "neededBy", "id")
  WHERE "status" = 'Open' AND "purchaseOrderLineId" IS NULL;
-- My requests, newest first.
CREATE INDEX IF NOT EXISTS "purchaseRequest_createdBy_idx"
  ON "purchaseRequest" ("companyId", "createdBy", "createdAt" DESC);
-- One request per PO line; also serves the ON DELETE SET NULL lookup.
CREATE UNIQUE INDEX IF NOT EXISTS "purchaseRequest_purchaseOrderLineId_key"
  ON "purchaseRequest" ("purchaseOrderLineId") WHERE "purchaseOrderLineId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "purchaseRequest_locationId_idx" ON "purchaseRequest" ("locationId");
CREATE INDEX IF NOT EXISTS "purchaseRequest_itemId_idx" ON "purchaseRequest" ("itemId");
CREATE INDEX IF NOT EXISTS "purchaseRequest_jobId_idx"
  ON "purchaseRequest" ("jobId") WHERE "jobId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "purchaseRequest_supplierId_idx"
  ON "purchaseRequest" ("supplierId") WHERE "supplierId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "purchaseRequest_updatedBy_idx"
  ON "purchaseRequest" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

ALTER TABLE "public"."purchaseRequest" ENABLE ROW LEVEL SECURITY;

NOTIFY pgrst, 'reload schema';

RESET lock_timeout;
