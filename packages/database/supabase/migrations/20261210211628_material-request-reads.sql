-- Reads of material requests, to see what the line asks for and how often:
-- a flat list (materialRequests) that the generic filters and sorts work on,
-- and a summary by the part being built and the item asked for. An item asked
-- for with no job material line is not on the job's bill of materials, the
-- signal that the BOM may need the part.

-- Every join is LEFT: a request stays in the list when the caller cannot read
-- its job, item or work center, or when the operation it named was deleted.
CREATE OR REPLACE VIEW "materialRequests" WITH(SECURITY_INVOKER=true) AS
SELECT
  mr."id",
  mr."companyId",
  mr."status",
  mr."createdAt",
  mr."createdBy",
  creator."fullName" AS "createdByName",
  mr."itemId",
  i."readableIdWithRevision" AS "itemReadableId",
  i."name" AS "itemName",
  i."unitOfMeasureCode" AS "itemUnitOfMeasureCode",
  mr."quantity",
  mr."deliveredQuantity",
  mr."note",
  -- The MES sets the line when the operator picks an item the job lists. A
  -- note-only request names no item, so it is neither on nor off the BOM.
  CASE WHEN mr."itemId" IS NOT NULL THEN mr."jobMaterialId" IS NOT NULL END
    AS "onBom",
  mr."jobMaterialId",
  j."id" AS "jobId",
  j."jobId" AS "jobReadableId",
  j."itemId" AS "jobItemId",
  ji."readableIdWithRevision" AS "jobItemReadableId",
  ji."name" AS "jobItemName",
  mr."jobOperationId",
  jo."description" AS "jobOperationDescription",
  mr."workCenterId",
  wc."name" AS "workCenterName",
  mr."locationId",
  l."name" AS "locationName",
  mr."resolvedAt",
  mr."resolvedBy",
  resolver."fullName" AS "resolvedByName",
  mr."dismissedReason",
  -- Only a Resolved request has resolvedAt: open, dismissed and cancelled
  -- ones have no time to resolve.
  ROUND(EXTRACT(EPOCH FROM (mr."resolvedAt" - mr."createdAt")) / 60, 1)
    AS "minutesToResolve"
FROM "materialRequest" mr
LEFT JOIN "user" creator ON creator."id" = mr."createdBy"
LEFT JOIN "user" resolver ON resolver."id" = mr."resolvedBy"
LEFT JOIN "item" i
  ON i."id" = mr."itemId" AND i."companyId" = mr."companyId"
LEFT JOIN "jobOperation" jo
  ON jo."id" = mr."jobOperationId" AND jo."companyId" = mr."companyId"
LEFT JOIN "job" j
  ON j."id" = jo."jobId" AND j."companyId" = mr."companyId"
LEFT JOIN "item" ji
  ON ji."id" = j."itemId" AND ji."companyId" = mr."companyId"
LEFT JOIN "workCenter" wc
  ON wc."id" = mr."workCenterId" AND wc."companyId" = mr."companyId"
LEFT JOIN "location" l
  ON l."id" = mr."locationId" AND l."companyId" = mr."companyId";

-- Requests raised from p_from to p_to, both inclusive, as days in the
-- company's time zone, grouped by the part the job builds and the item asked
-- for. A note-only request ("something else") has no item: it groups into an
-- item-less row for its part, as does a request whose operation was deleted
-- into a part-less row. Most requested first.
CREATE OR REPLACE FUNCTION get_material_request_summary(
  p_company_id TEXT,
  p_from DATE,
  p_to DATE,
  p_location_id TEXT DEFAULT NULL,
  p_statuses "materialRequestStatus"[] DEFAULT NULL
)
RETURNS TABLE (
  "jobItemId" TEXT,
  "jobItemReadableId" TEXT,
  "jobItemName" TEXT,
  "itemId" TEXT,
  "itemReadableId" TEXT,
  "itemName" TEXT,
  "itemUnitOfMeasureCode" TEXT,
  "requestCount" INTEGER,
  "quantityRequested" NUMERIC,
  "quantityDelivered" NUMERIC,
  "jobCount" INTEGER,
  "offBomCount" INTEGER,
  "lastRequestedAt" TIMESTAMP WITH TIME ZONE
)
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  WITH zone AS (
    -- As company_today reads it: UTC for a company with no time zone.
    SELECT COALESCE(
      (SELECT "timezone" FROM public."company" WHERE "id" = p_company_id),
      'UTC'
    ) AS tz
  ),
  requests AS (
    SELECT
      j."itemId" AS "jobItemId",
      mr."itemId",
      mr."quantity",
      mr."deliveredQuantity",
      jo."jobId",
      mr."jobMaterialId",
      mr."createdAt"
    FROM "materialRequest" mr
    CROSS JOIN zone
    LEFT JOIN "jobOperation" jo
      ON jo."id" = mr."jobOperationId" AND jo."companyId" = mr."companyId"
    LEFT JOIN "job" j
      ON j."id" = jo."jobId" AND j."companyId" = mr."companyId"
    WHERE mr."companyId" = p_company_id
      -- The first instant of p_from and of the day after p_to, in the zone.
      AND mr."createdAt" >= (p_from::timestamp AT TIME ZONE zone.tz)
      AND mr."createdAt" < ((p_to + 1)::timestamp AT TIME ZONE zone.tz)
      AND (p_location_id IS NULL OR mr."locationId" = p_location_id)
      AND (p_statuses IS NULL OR mr."status" = ANY(p_statuses))
  ),
  grouped AS (
    SELECT
      r."jobItemId",
      r."itemId",
      COUNT(*)::INTEGER AS "requestCount",
      SUM(r."quantity") AS "quantityRequested",
      SUM(r."deliveredQuantity") AS "quantityDelivered",
      COUNT(DISTINCT r."jobId")::INTEGER AS "jobCount",
      COUNT(*) FILTER (
        WHERE r."itemId" IS NOT NULL AND r."jobMaterialId" IS NULL
      )::INTEGER AS "offBomCount",
      MAX(r."createdAt") AS "lastRequestedAt"
    FROM requests r
    GROUP BY r."jobItemId", r."itemId"
  )
  SELECT
    g."jobItemId",
    ji."readableIdWithRevision",
    ji."name",
    g."itemId",
    i."readableIdWithRevision",
    i."name",
    i."unitOfMeasureCode",
    g."requestCount",
    g."quantityRequested",
    g."quantityDelivered",
    g."jobCount",
    g."offBomCount",
    g."lastRequestedAt"
  FROM grouped g
  LEFT JOIN "item" ji
    ON ji."id" = g."jobItemId" AND ji."companyId" = p_company_id
  LEFT JOIN "item" i
    ON i."id" = g."itemId" AND i."companyId" = p_company_id
  -- The ids end the order, so an offset page always holds the same rows.
  ORDER BY
    g."requestCount" DESC,
    g."lastRequestedAt" DESC,
    g."jobItemId" NULLS LAST,
    g."itemId" NULLS LAST;
$$;

NOTIFY pgrst, 'reload schema';
