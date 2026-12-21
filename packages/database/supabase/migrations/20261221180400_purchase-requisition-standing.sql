-- A received requisition still answers its material request: a second ask
-- for the same request must not buy the part again.

SET lock_timeout = '5s';

DROP INDEX IF EXISTS "purchaseRequisition_materialRequestId_key";
CREATE UNIQUE INDEX "purchaseRequisition_materialRequestId_key"
  ON "purchaseRequisition" ("materialRequestId", "companyId")
  WHERE "materialRequestId" IS NOT NULL
    AND "status" IN ('Open', 'Ordered', 'Received');

-- Received also once the requisition's own quantity came in (a line raised to
-- the supplier's minimum), or something came in before the order was closed.
UPDATE "purchaseRequisition" pr
SET "status" = 'Received'
FROM "purchaseOrderLine" pol, "purchaseOrder" po
WHERE pol."id" = pr."purchaseOrderLineId"
  AND po."id" = pol."purchaseOrderId"
  AND pr."status" = 'Ordered'
  AND pol."quantityReceived" > 0
  AND (
    po."status" = 'Closed'
    OR pol."quantityReceived" * coalesce(pol."conversionFactor", 1) >= pr."quantity"
  );

RESET lock_timeout;
