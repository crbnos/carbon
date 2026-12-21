-- Ordered becomes a stored status, held exactly while the requisition points
-- at a PO line. The line's foreign key no longer nulls itself on delete: the
-- code that deletes a line moves its requisition back to Open in the same
-- transaction, and a delete that does not is refused rather than leaving an
-- Ordered requisition with no line.

SET lock_timeout = '5s';

ALTER TABLE "purchaseRequisition"
  DROP CONSTRAINT IF EXISTS "purchaseRequisition_ordered_check";

UPDATE "purchaseRequisition"
SET "status" = 'Ordered'
WHERE "status" = 'Open' AND "purchaseOrderLineId" IS NOT NULL;

ALTER TABLE "purchaseRequisition"
  ADD CONSTRAINT "purchaseRequisition_ordered_check"
  CHECK (("status" = 'Ordered') = ("purchaseOrderLineId" IS NOT NULL)) NOT VALID;
ALTER TABLE "purchaseRequisition"
  VALIDATE CONSTRAINT "purchaseRequisition_ordered_check";

ALTER TABLE "purchaseRequisition"
  DROP CONSTRAINT IF EXISTS "purchaseRequisition_purchaseOrderLineId_fkey";
ALTER TABLE "purchaseRequisition"
  ADD CONSTRAINT "purchaseRequisition_purchaseOrderLineId_fkey"
  FOREIGN KEY ("purchaseOrderLineId") REFERENCES "purchaseOrderLine"("id")
  -- Not RESTRICT: checked at the end of the statement, so a cascade that
  -- deletes the line and its requisition together (an item's) still passes.
  ON DELETE NO ACTION NOT VALID;
ALTER TABLE "purchaseRequisition"
  VALIDATE CONSTRAINT "purchaseRequisition_purchaseOrderLineId_fkey";

-- A material request's one live requisition is to order or on order.
DROP INDEX IF EXISTS "purchaseRequisition_materialRequestId_key";
CREATE UNIQUE INDEX "purchaseRequisition_materialRequestId_key"
  ON "purchaseRequisition" ("materialRequestId", "companyId")
  WHERE "materialRequestId" IS NOT NULL AND "status" IN ('Open', 'Ordered');

-- Open now means not yet ordered.
DROP INDEX IF EXISTS "purchaseRequisition_queue_idx";
CREATE INDEX "purchaseRequisition_queue_idx"
  ON "purchaseRequisition" ("companyId", "neededBy", "id")
  WHERE "status" = 'Open';

NOTIFY pgrst, 'reload schema';

RESET lock_timeout;
