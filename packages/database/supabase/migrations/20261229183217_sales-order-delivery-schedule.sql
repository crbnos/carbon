-- Sales order delivery schedules: one order line split into dated delivery
-- lines. Each delivery stays an ordinary salesOrderLine (its own promisedDate
-- and saleQuantity), so MRP, the delivery date check, jobs, shipments and
-- invoices read it unchanged. The schedule row groups the lines and keeps how
-- they were generated; its total is the sum of its lines, never stored.

DO $$ BEGIN
  CREATE TYPE "deliveryScheduleFrequency" AS ENUM ('Week', '2 Weeks', 'Month', 'Quarter');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "salesOrderDeliverySchedule" (
  "id" TEXT NOT NULL DEFAULT id('sods'),
  "companyId" TEXT NOT NULL,
  "salesOrderId" TEXT NOT NULL,
  "frequency" "deliveryScheduleFrequency" NOT NULL,
  "startDate" DATE NOT NULL,
  "endDate" DATE,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,

  CONSTRAINT "salesOrderDeliverySchedule_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "salesOrderDeliverySchedule_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "salesOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "salesOrderDeliverySchedule_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "salesOrderDeliverySchedule_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "salesOrderDeliverySchedule_updatedBy_fkey" FOREIGN KEY ("updatedBy") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "salesOrderDeliverySchedule_salesOrderId_idx"
  ON "salesOrderDeliverySchedule" ("salesOrderId", "companyId");
CREATE INDEX IF NOT EXISTS "salesOrderDeliverySchedule_companyId_idx"
  ON "salesOrderDeliverySchedule" ("companyId");
CREATE INDEX IF NOT EXISTS "salesOrderDeliverySchedule_createdBy_idx"
  ON "salesOrderDeliverySchedule" ("createdBy");
CREATE INDEX IF NOT EXISTS "salesOrderDeliverySchedule_updatedBy_idx"
  ON "salesOrderDeliverySchedule" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

ALTER TABLE "salesOrderDeliverySchedule" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "salesOrderLine" ADD COLUMN IF NOT EXISTS "deliveryScheduleId" TEXT;

-- SET NULL on the id column only: the composite key shares "companyId" with
-- the line, which must never be nulled.
DO $$ BEGIN
  ALTER TABLE "salesOrderLine"
    ADD CONSTRAINT "salesOrderLine_deliveryScheduleId_fkey"
    FOREIGN KEY ("deliveryScheduleId", "companyId")
    REFERENCES "salesOrderDeliverySchedule"("id", "companyId")
    ON DELETE SET NULL ("deliveryScheduleId") ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "salesOrderLine_deliveryScheduleId_idx"
  ON "salesOrderLine" ("deliveryScheduleId", "companyId") WHERE "deliveryScheduleId" IS NOT NULL;

-- The view selects sl.*, which Postgres expands when the view is created, so
-- the new column needs a fresh view. Copied from
-- 20261121061712_customer-part-number-display.sql, the newest definition.
DROP VIEW IF EXISTS "salesOrderLines";
CREATE VIEW "salesOrderLines" WITH(SECURITY_INVOKER=true) AS (
  SELECT
    sl.*,
    i."readableIdWithRevision" as "itemReadableId",
    CASE
      WHEN i."thumbnailPath" IS NULL AND mu."thumbnailPath" IS NOT NULL THEN mu."thumbnailPath"
      WHEN i."thumbnailPath" IS NULL AND imu."thumbnailPath" IS NOT NULL THEN imu."thumbnailPath"
      ELSE i."thumbnailPath"
    END as "thumbnailPath",
    COALESCE(mu.id, imu.id) as "modelId",
    COALESCE(mu."autodeskUrn", imu."autodeskUrn") as "autodeskUrn",
    COALESCE(mu."modelPath", imu."modelPath") as "modelPath",
    COALESCE(mu."name", imu."name") as "modelName",
    COALESCE(mu."size", imu."size") as "modelSize",
    ic."unitCost" as "unitCost",
    cp."customerPartId" AS "customerPartIdFromCustomer",
    cp."customerPartRevision" AS "customerPartRevisionFromCustomer",
    so."orderDate",
    so."customerId",
    so."salesOrderId" as "salesOrderReadableId",
    fa."fixedAssetId" as "assetReadableId",
    fa."name" as "assetName"
  FROM "salesOrderLine" sl
  INNER JOIN "salesOrder" so ON so.id = sl."salesOrderId"
  LEFT JOIN "modelUpload" mu ON sl."modelUploadId" = mu."id"
  LEFT JOIN "item" i ON i.id = sl."itemId"
  LEFT JOIN "itemCost" ic ON ic."itemId" = i.id
  LEFT JOIN "modelUpload" imu ON imu.id = i."modelUploadId"
  LEFT JOIN "customerPartToItem" cp ON cp."customerId" = so."customerId" AND cp."itemId" = i.id
  LEFT JOIN "fixedAsset" fa ON fa.id = sl."assetId"
);
