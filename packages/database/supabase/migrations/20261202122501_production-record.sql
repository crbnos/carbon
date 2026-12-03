-- Only service functions write it; check_production_record_lock keeps Confirmed
-- and Superseded versions unchanged. "factsHash" covers only the facts the Job owns,
-- so a rename elsewhere or a time zone change does not flag a Confirmed version.
SET lock_timeout = '5s';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'productionRecordStatus') THEN
    CREATE TYPE "productionRecordStatus" AS ENUM ('Reviewed', 'Confirmed', 'Superseded');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "productionRecord" (
  "id" TEXT NOT NULL DEFAULT id('prec'),
  "companyId" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "status" "productionRecordStatus" NOT NULL DEFAULT 'Reviewed',
  "formatVersion" INTEGER NOT NULL DEFAULT 1,
  "snapshot" JSONB NOT NULL,
  "snapshotHash" TEXT NOT NULL,
  "factsHash" TEXT NOT NULL,
  "correctionReason" TEXT,
  "previousRecordId" TEXT,
  "reviewedBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "reviewedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
  "confirmedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "confirmedAt" TIMESTAMP WITH TIME ZONE,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  PRIMARY KEY ("id", "companyId"),
  FOREIGN KEY ("companyId") REFERENCES "company"("id") ON DELETE CASCADE,
  -- NO ACTION is checked at the end of the statement: a Job with a record
  -- cannot be deleted, but a company delete cascades through both tables.
  FOREIGN KEY ("jobId") REFERENCES "job"("id") ON DELETE NO ACTION,
  FOREIGN KEY ("previousRecordId", "companyId") REFERENCES "productionRecord"("id", "companyId") ON DELETE NO ACTION,
  CONSTRAINT "productionRecord_jobId_version_key" UNIQUE ("jobId", "version", "companyId"),
  CONSTRAINT "productionRecord_correction_check"
    CHECK ("version" = 1 OR "correctionReason" IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS "productionRecord_companyId_idx"
  ON "productionRecord" ("companyId");
CREATE INDEX IF NOT EXISTS "productionRecord_jobId_idx"
  ON "productionRecord" ("jobId");
CREATE INDEX IF NOT EXISTS "productionRecord_previousRecordId_idx"
  ON "productionRecord" ("previousRecordId", "companyId") WHERE "previousRecordId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "productionRecord_reviewedBy_idx"
  ON "productionRecord" ("reviewedBy");
CREATE INDEX IF NOT EXISTS "productionRecord_confirmedBy_idx"
  ON "productionRecord" ("confirmedBy") WHERE "confirmedBy" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "productionRecord_createdBy_idx"
  ON "productionRecord" ("createdBy");
CREATE INDEX IF NOT EXISTS "productionRecord_updatedBy_idx"
  ON "productionRecord" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "productionRecord_oneReviewedPerJob_idx"
  ON "productionRecord" ("jobId", "companyId") WHERE "status" = 'Reviewed';

CREATE UNIQUE INDEX IF NOT EXISTS "productionRecord_oneConfirmedPerJob_idx"
  ON "productionRecord" ("jobId", "companyId") WHERE "status" = 'Confirmed';

ALTER TABLE "public"."productionRecord" ENABLE ROW LEVEL SECURITY;

-- Presentation only: read at print time, never in the snapshot.
ALTER TABLE "companySettings"
  ADD COLUMN IF NOT EXISTS "productionRecordTitle" TEXT,
  ADD COLUMN IF NOT EXISTS "productionRecordSubtitle" TEXT;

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

NOTIFY pgrst, 'reload schema';

RESET lock_timeout;
