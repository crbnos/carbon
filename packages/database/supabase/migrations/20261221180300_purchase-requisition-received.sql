-- Received: the requisition's PO line is received. It keeps the line while
-- the line exists, so a voided receipt can move it back to Ordered; a line
-- replaced under it (an accounting sync) leaves it Received with no line.

SET lock_timeout = '5s';

ALTER TABLE "purchaseRequisition"
  DROP CONSTRAINT IF EXISTS "purchaseRequisition_ordered_check";

UPDATE "purchaseRequisition" pr
SET "status" = 'Received'
FROM "purchaseOrderLine" pol
WHERE pol."id" = pr."purchaseOrderLineId"
  AND pr."status" = 'Ordered'
  AND pol."quantityReceived" > 0
  AND (pol."receivedComplete" OR pol."quantityReceived" >= pol."purchaseQuantity");

ALTER TABLE "purchaseRequisition"
  ADD CONSTRAINT "purchaseRequisition_ordered_check"
  CHECK (
    "status" = 'Received'
    OR ("status" = 'Ordered') = ("purchaseOrderLineId" IS NOT NULL)
  ) NOT VALID;
ALTER TABLE "purchaseRequisition"
  VALIDATE CONSTRAINT "purchaseRequisition_ordered_check";

NOTIFY pgrst, 'reload schema';

RESET lock_timeout;
