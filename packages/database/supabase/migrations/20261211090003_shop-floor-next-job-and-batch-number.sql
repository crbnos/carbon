-- Shop-floor sequencing, part "schedule filters, Next up, batch number".

-- 1. Workers must take their work center's next job (off by default).
ALTER TABLE "companySettings"
  ADD COLUMN IF NOT EXISTS "requireNextJob" BOOLEAN NOT NULL DEFAULT false;

-- 2. The MES schedule's Today / This week filters read the operation's placed
--    start day. RETURNS TABLE changes, so the function is dropped first.
--    Forked from 20261006021134_mes-hide-outside-processing.sql (newest). Changes:
--    the "startDate" output column, and every row is the location's company's:
--    the service role calls it, and single-column foreign keys let another
--    company's row name this location.
DROP FUNCTION IF EXISTS get_active_job_operations_by_location(TEXT, TEXT[]);
CREATE OR REPLACE FUNCTION get_active_job_operations_by_location(
  location_id TEXT,
  work_center_ids TEXT[]
)
RETURNS TABLE (
  "id" TEXT,
  "jobId" TEXT,
  "jobMakeMethodId" TEXT,
  "operationOrder" DOUBLE PRECISION,
  "priority" DOUBLE PRECISION,
  "processId" TEXT,
  "workCenterId" TEXT,
  "description" TEXT,
  "setupTime" NUMERIC,
  "setupUnit" factor,
  "laborTime" NUMERIC,
  "laborUnit" factor,
  "machineTime" NUMERIC,
  "machineUnit" factor,
  "operationOrderType" "methodOperationOrder",
  "jobReadableId" TEXT,
  "jobStatus" "jobStatus",
  "jobDueDate" DATE,
  "jobDeadlineType" "deadlineType",
  "jobCustomerId" TEXT,
  "customerName" TEXT,
  "parentMaterialId" TEXT,
  "itemReadableId" TEXT,
  "itemDescription" TEXT,
  "operationStatus" "jobOperationStatus",
  "targetQuantity" NUMERIC,
  "operationQuantity" NUMERIC,
  "quantityComplete" NUMERIC,
  "quantityReworked" NUMERIC,
  "quantityScrapped" NUMERIC,
  "salesOrderId" TEXT,
  "salesOrderLineId" TEXT,
  "salesOrderReadableId" TEXT,
  "assignee" TEXT,
  "tags" TEXT[],
  "thumbnailPath" TEXT,
  "operationDueDate" DATE,
  "reworkId" TEXT,
  "hasConflict" BOOLEAN,
  "conflictReason" TEXT,
  "projectedCompletionAt" TIMESTAMP WITH TIME ZONE,
  "processBatchable" BOOLEAN,
  "jobOperationBatchId" TEXT,
  "batchReadableId" TEXT,
  "startDate" DATE
)
SECURITY INVOKER
AS $$
BEGIN
  RETURN QUERY
  WITH relevant_jobs AS (
    SELECT *
    FROM "job"
    WHERE "locationId" = location_id
    -- "=", not IN: location.id is unique, and IN scans every company's jobs.
    AND "companyId" = (SELECT l."companyId" FROM "location" l WHERE l."id" = location_id)
    AND (
      ("status" = 'Ready' OR "status" = 'In Progress' OR "status" = 'Paused')
      -- A Released batch pulls its members' jobs onto the floor even when the
      -- job itself is not yet released; the op-level handoff filter below
      -- keeps such a job's NON-batched operations hidden.
      OR "job"."id" IN (
        SELECT jo2."jobId"
        FROM "jobOperation" jo2
        JOIN "jobOperationBatch" b2
          ON b2."id" = jo2."jobOperationBatchId"
         AND b2."companyId" = jo2."companyId"
        WHERE b2."status" IN ('Active', 'Completing')
          -- Not correlated to the outer job, so the IN runs once, hashed.
          AND jo2."companyId" = (SELECT l."companyId" FROM "location" l WHERE l."id" = location_id)
      )
    )
  )
  SELECT
    jo."id",
    jo."jobId",
    jo."jobMakeMethodId",
    jo."order" AS "operationOrder",
    jo."priority",
    jo."processId",
    jo."workCenterId",
    jo."description",
    jo."setupTime",
    jo."setupUnit",
    jo."laborTime",
    jo."laborUnit",
    jo."machineTime",
    jo."machineUnit",
    jo."operationOrder" AS "operationOrderType",
    rj."jobId" AS "jobReadableId",
    rj."status" AS "jobStatus",
    rj."dueDate" AS "jobDueDate",
    rj."deadlineType" AS "jobDeadlineType",
    rj."customerId" AS "jobCustomerId",
    c."name" AS "customerName",
    jmm."parentMaterialId",
    i."readableId" as "itemReadableId",
    i."name" as "itemDescription",
    CASE
      WHEN rj."status" = 'Paused' THEN 'Paused'
      ELSE jo."status"
    END AS "operationStatus",
    jo."targetQuantity"::NUMERIC,
    jo."operationQuantity",
    jo."quantityComplete",
    jo."quantityReworked",
    jo."quantityScrapped",
    rj."salesOrderId",
    rj."salesOrderLineId",
    so."salesOrderId" as "salesOrderReadableId",
    jo."assignee",
    jo."tags",
    COALESCE(mu."thumbnailPath", i."thumbnailPath") as "thumbnailPath",
    jo."dueDate" AS "operationDueDate",
    jo."reworkId",
    COALESCE(jo."hasConflict", FALSE) AS "hasConflict",
    jo."conflictReason",
    jo."projectedCompletionAt",
    p."batchable" AS "processBatchable",
    jo."jobOperationBatchId",
    b."readableId" AS "batchReadableId",
    jo."startDate"
  FROM "jobOperation" jo
  JOIN relevant_jobs rj ON rj.id = jo."jobId" AND rj."companyId" = jo."companyId"
  LEFT JOIN "jobMakeMethod" jmm
    ON jo."jobMakeMethodId" = jmm.id AND jmm."companyId" = jo."companyId"
  LEFT JOIN "item" i ON jmm."itemId" = i.id AND i."companyId" = jo."companyId"
  LEFT JOIN "customer" c ON rj."customerId" = c.id AND c."companyId" = jo."companyId"
  LEFT JOIN "salesOrder" so
    ON rj."salesOrderId" = so.id AND so."companyId" = jo."companyId"
  LEFT JOIN "modelUpload" mu
    ON i."modelUploadId" = mu.id AND mu."companyId" = jo."companyId"
  LEFT JOIN "process" p ON p."id" = jo."processId" AND p."companyId" = jo."companyId"
  LEFT JOIN "jobOperationBatch" b
    ON b."id" = jo."jobOperationBatchId" AND b."companyId" = jo."companyId"
   WHERE (CASE
    WHEN array_length(work_center_ids, 1) > 0 THEN
      jo."workCenterId" = ANY(work_center_ids) AND jo."status" != 'Done' AND jo."status" != 'Canceled'
    ELSE jo."status" != 'Done' AND jo."status" != 'Canceled'
  END)
  -- Membership handoff: a batched op is governed by its BATCH's release
  -- state; an unbatched op by its JOB's (the pre-batching rule).
  AND (
    (jo."jobOperationBatchId" IS NOT NULL AND b."status" IN ('Active', 'Completing'))
    OR
    (jo."jobOperationBatchId" IS NULL AND rj."status" IN ('Ready', 'In Progress', 'Paused'))
  )
  -- Subcontracted work is done at the supplier, not on the shop floor.
  AND jo."operationType" <> 'Outside Processing'
  ORDER BY jo."startDate", jo."priority";

END;
$$ LANGUAGE plpgsql;

-- 3. The company Batch Number sequence, for every existing company. New
--    companies get it from seed-data.ts. next = 0: get_next_sequence adds the
--    step before it formats, so the first lot is LOT000001.
INSERT INTO "sequence" ("table", "name", "prefix", "suffix", "next", "size", "step", "companyId", "updatedBy")
SELECT 'batchNumber', 'Batch Number', 'LOT', NULL, 0, 6, 1, c."id", 'system'
FROM "company" c
ON CONFLICT ("table", "companyId") DO NOTHING;
