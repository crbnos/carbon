-- One job at a time: a work center that refuses a Machine start while
-- another job's machine time runs there (startMachineProductionEvent, under
-- the press lock). Off by default: a press keeps ending the other time.
ALTER TABLE "workCenter"
  ADD COLUMN IF NOT EXISTS "oneJobAtATime" BOOLEAN NOT NULL DEFAULT false;

-- Busy is derived, never stored: one row per open Machine event on a work
-- center (an operator's or the sensor's). LEFT JOINs, so a job or person the
-- caller cannot read still leaves the work center busy, with a null name.
-- Served by productionEvent_workCenterId_open_idx.
CREATE OR REPLACE VIEW "workCenterOccupancy" WITH(SECURITY_INVOKER=true) AS
SELECT
  pe."workCenterId",
  pe."companyId",
  pe."id" AS "productionEventId",
  pe."jobOperationId",
  pe."jobOperationBatchId",
  jo."jobId",
  j."jobId" AS "jobReadableId",
  jo."description" AS "operationDescription",
  pe."employeeId",
  NULLIF(BTRIM(u."fullName"), '') AS "employeeName",
  (pe."createdBy" = 'system') AS "isSensor",
  pe."startTime"
FROM "productionEvent" pe
LEFT JOIN "jobOperation" jo
  ON jo."id" = pe."jobOperationId" AND jo."companyId" = pe."companyId"
LEFT JOIN "job" j
  ON j."id" = jo."jobId" AND j."companyId" = jo."companyId"
LEFT JOIN "user" u
  ON u."id" = pe."employeeId"
WHERE pe."type" = 'Machine'
  AND pe."endTime" IS NULL
  AND pe."workCenterId" IS NOT NULL;
