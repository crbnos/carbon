-- Kept apart from 20261204060000_production-record on purpose: the Supabase CLI
-- runs each migration file in one transaction, and the new table's foreign keys
-- lock "job", "user" and "company" until that file commits. Scanning and
-- indexing "trackedActivity" here keeps those locks short.
SET lock_timeout = '5s';

-- Backfills the "Job Material Scrap" link loadProductionRecordData reads. An older
-- activity was written in its row's transaction, so createdAt (NOW()), the job
-- material and the input lot (or its split child) identify the row.
UPDATE "trackedActivity" ta
SET "attributes" = COALESCE(ta."attributes", '{}'::jsonb)
  || jsonb_build_object('Job Material Scrap', jms."id")
FROM "jobMaterialScrap" jms
WHERE ta."companyId" = jms."companyId"
  AND ta."type" = 'Scrap'
  AND ta."sourceDocument" = 'Job Material'
  AND ta."sourceDocumentId" = jms."jobMaterialId"
  AND ta."createdAt" = jms."createdAt"
  AND jms."trackedEntityId" IS NOT NULL
  AND NOT (COALESCE(ta."attributes", '{}'::jsonb) ? 'Job Material Scrap')
  AND EXISTS (
    SELECT 1
    FROM "trackedActivityInput" link
    JOIN "trackedEntity" te
      ON te."id" = link."trackedEntityId" AND te."companyId" = link."companyId"
    WHERE link."trackedActivityId" = ta."id"
      AND link."companyId" = ta."companyId"
      AND (
        te."id" = jms."trackedEntityId"
        OR (
          te."attributes"->>'Split From Entity ID' = jms."trackedEntityId"
          AND te."createdAt" = jms."createdAt"
        )
      )
  );

-- Serves that link. Plain CREATE INDEX: a migration runs in a transaction,
-- where CONCURRENTLY is not allowed.
CREATE INDEX IF NOT EXISTS "trackedActivity_jobMaterialScrap_idx"
  ON "trackedActivity" ("companyId", ("attributes"->>'Job Material Scrap'))
  WHERE "type" = 'Scrap';

RESET lock_timeout;
