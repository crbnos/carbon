-- A service job on a unit out on rent links to its rental line. A job is on a
-- sold unit or a rented one, never both.
ALTER TABLE "serviceJob"
  ADD COLUMN IF NOT EXISTS "rentalAgreementLineId" TEXT;

DO $$ BEGIN
  ALTER TABLE "serviceJob" ADD CONSTRAINT "serviceJob_rentalAgreementLineId_fkey"
    FOREIGN KEY ("rentalAgreementLineId", "companyId")
    REFERENCES "rentalAgreementLine"("id", "companyId") ON DELETE SET NULL ("rentalAgreementLineId");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "serviceJob" ADD CONSTRAINT "serviceJob_one_unit_check"
    CHECK (num_nonnulls("customerAssetId", "rentalAgreementLineId") <= 1);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "serviceJob_rentalAgreementLineId_idx"
  ON "serviceJob" ("rentalAgreementLineId", "companyId")
  WHERE "rentalAgreementLineId" IS NOT NULL;

-- A rented unit's serial is its line's, else its fixed asset's, as a service job
-- on it records it: the pickers, the scan and the job read one rule.
CREATE OR REPLACE VIEW "customerAssets" WITH (security_invoker = true) AS
SELECT
  ca."id",
  ca."companyId",
  'Sale'::TEXT AS "assetType",
  ca."trackedEntityId",
  te."readableId" AS "serialNumber",
  ca."itemId",
  i."readableIdWithRevision" AS "itemReadableIdWithRevision",
  i."name" AS "itemName",
  ca."customerId",
  c."name" AS "customerName",
  ca."customerLocationId",
  cl."name" AS "customerLocationName",
  ca."status"::TEXT AS "status",
  ca."shippedDate",
  ca."laborWarrantyEndDate",
  ca."partsWarrantyEndDate",
  NULL::TEXT AS "rentalAgreementId",
  NULL::TEXT AS "rentalAgreementReadableId",
  ca."createdAt"
FROM "customerAsset" ca
JOIN "trackedEntity" te
  ON te."id" = ca."trackedEntityId" AND te."companyId" = ca."companyId"
LEFT JOIN "item" i
  ON i."id" = ca."itemId" AND i."companyId" = ca."companyId"
LEFT JOIN "customer" c
  ON c."id" = ca."customerId" AND c."companyId" = ca."companyId"
LEFT JOIN "customerLocation" cl
  ON cl."id" = ca."customerLocationId" AND cl."companyId" = ca."companyId"

UNION ALL

SELECT
  ral."id",
  ral."companyId",
  'Rental'::TEXT AS "assetType",
  COALESCE(ral."trackedEntityId", fa."trackedEntityId") AS "trackedEntityId",
  COALESCE(te."readableId", fa."serialNumber") AS "serialNumber",
  ral."itemId",
  i."readableIdWithRevision" AS "itemReadableIdWithRevision",
  i."name" AS "itemName",
  ra."customerId",
  c."name" AS "customerName",
  ra."customerLocationId",
  cl."name" AS "customerLocationName",
  ral."status"::TEXT AS "status",
  ral."deliveredAt" AS "shippedDate",
  NULL::DATE AS "laborWarrantyEndDate",
  NULL::DATE AS "partsWarrantyEndDate",
  ra."id" AS "rentalAgreementId",
  ra."rentalAgreementId" AS "rentalAgreementReadableId",
  ral."createdAt"
FROM "rentalAgreementLine" ral
JOIN "rentalAgreement" ra
  ON ra."id" = ral."rentalAgreementId" AND ra."companyId" = ral."companyId"
LEFT JOIN "fixedAsset" fa
  ON fa."id" = ral."fixedAssetId" AND fa."companyId" = ral."companyId"
LEFT JOIN "trackedEntity" te
  ON te."id" = COALESCE(ral."trackedEntityId", fa."trackedEntityId")
  AND te."companyId" = ral."companyId"
LEFT JOIN "item" i
  ON i."id" = ral."itemId" AND i."companyId" = ral."companyId"
LEFT JOIN "customer" c
  ON c."id" = ra."customerId" AND c."companyId" = ra."companyId"
LEFT JOIN "customerLocation" cl
  ON cl."id" = ra."customerLocationId" AND cl."companyId" = ra."companyId"
WHERE ral."status" = 'On Rent';
