-- The units at a customer: sold or registered ones (customerAsset) and units
-- out on rent to them, which stay company fixed assets. A returned unit is
-- back with the company, so it leaves the list.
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
  -- The closed statuses are the `locked` set of the serviceJob machine.
  (
    SELECT COUNT(*)::INTEGER
    FROM "serviceJob" sj
    WHERE sj."customerAssetId" = ca."id"
      AND sj."companyId" = ca."companyId"
      AND sj."status"::TEXT NOT IN ('Completed', 'Invoiced', 'Cancelled')
  ) AS "openServiceJobs",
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
  ral."trackedEntityId",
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
  0 AS "openServiceJobs",
  ra."id" AS "rentalAgreementId",
  ra."rentalAgreementId" AS "rentalAgreementReadableId",
  ral."createdAt"
FROM "rentalAgreementLine" ral
JOIN "rentalAgreement" ra
  ON ra."id" = ral."rentalAgreementId" AND ra."companyId" = ral."companyId"
LEFT JOIN "trackedEntity" te
  ON te."id" = ral."trackedEntityId" AND te."companyId" = ral."companyId"
LEFT JOIN "fixedAsset" fa
  ON fa."id" = ral."fixedAssetId" AND fa."companyId" = ral."companyId"
LEFT JOIN "item" i
  ON i."id" = ral."itemId" AND i."companyId" = ral."companyId"
LEFT JOIN "customer" c
  ON c."id" = ra."customerId" AND c."companyId" = ra."companyId"
LEFT JOIN "customerLocation" cl
  ON cl."id" = ra."customerLocationId" AND cl."companyId" = ra."companyId"
WHERE ral."status" = 'On Rent';
