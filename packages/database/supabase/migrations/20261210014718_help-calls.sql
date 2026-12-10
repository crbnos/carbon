-- "Call for help": an operator's call for a responder, and the reasons a
-- company offers on the MES Help sheet.
-- RLS for both tables ships through the authz manifest
-- (packages/database/src/authz/manifest.ts), never as a policy statement here.

SET lock_timeout = '5s';

DO $$ BEGIN
  CREATE TYPE "helpCallReasonAction" AS ENUM ('Call', 'Material', 'Maintenance', 'Quality');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "helpCallStatus" AS ENUM ('Open', 'Acknowledged', 'Resolved', 'Cancelled');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "helpCallReason" (
  "id" TEXT NOT NULL DEFAULT id('hcr'),
  "companyId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "action" "helpCallReasonAction" NOT NULL DEFAULT 'Call',
  -- A key of the MES icon map; null shows the default icon.
  "icon" TEXT,
  -- A theme token name, never a hex value.
  "color" TEXT,
  "notifyGroupIds" TEXT[] NOT NULL DEFAULT '{}',
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE SET NULL,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "helpCallReason_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "helpCallReason_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

DO $$ BEGIN
  ALTER TABLE "helpCallReason"
    ADD CONSTRAINT "helpCallReason_name_unique" UNIQUE ("companyId", "name");
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "helpCallReason_companyId_idx" ON "helpCallReason" ("companyId");
CREATE INDEX IF NOT EXISTS "helpCallReason_createdBy_idx" ON "helpCallReason" ("createdBy");
CREATE INDEX IF NOT EXISTS "helpCallReason_updatedBy_idx" ON "helpCallReason" ("updatedBy");

CREATE TABLE IF NOT EXISTS "helpCall" (
  "id" TEXT NOT NULL DEFAULT id('hc'),
  "companyId" TEXT NOT NULL,
  "reasonId" TEXT NOT NULL,
  "locationId" TEXT NOT NULL,
  "workCenterId" TEXT,
  "jobOperationId" TEXT REFERENCES "jobOperation"("id") ON DELETE SET NULL,
  "note" TEXT,
  "status" "helpCallStatus" NOT NULL DEFAULT 'Open',
  "acknowledgedBy" TEXT REFERENCES "user"("id") ON DELETE SET NULL,
  "acknowledgedAt" TIMESTAMP WITH TIME ZONE,
  "resolvedBy" TEXT REFERENCES "user"("id") ON DELETE SET NULL,
  "resolvedAt" TIMESTAMP WITH TIME ZONE,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE SET NULL,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "helpCall_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "helpCall_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  -- A call keeps its reason, so the reason list offers Active, not delete.
  CONSTRAINT "helpCall_reasonId_fkey" FOREIGN KEY ("reasonId", "companyId")
    REFERENCES "helpCallReason"("id", "companyId") ON DELETE RESTRICT,
  CONSTRAINT "helpCall_locationId_fkey" FOREIGN KEY ("locationId", "companyId")
    REFERENCES "location"("id", "companyId") ON DELETE CASCADE,
  CONSTRAINT "helpCall_workCenterId_fkey" FOREIGN KEY ("workCenterId", "companyId")
    REFERENCES "workCenter"("id", "companyId") ON DELETE SET NULL ("workCenterId"),
  -- Open has no acknowledgement; Acknowledged and Resolved have one. A caller
  -- may cancel before or after a responder acknowledges, so Cancelled keeps
  -- what it had. Only Resolved carries the resolution.
  CONSTRAINT "helpCall_stamps_check" CHECK (
    CASE "status"
      WHEN 'Open' THEN "acknowledgedAt" IS NULL
      WHEN 'Cancelled' THEN true
      ELSE "acknowledgedAt" IS NOT NULL
    END
    AND ("status" = 'Resolved') = ("resolvedAt" IS NOT NULL)
  )
);

-- One active call per caller, reason, location and work center: a second tap
-- returns the first call (createHelpCall's ON CONFLICT). A null work center
-- counts as one value, so a call with no station is one per location.
CREATE UNIQUE INDEX IF NOT EXISTS "helpCall_active_unique"
  ON "helpCall" ("companyId", "createdBy", "reasonId", "locationId", "workCenterId") NULLS NOT DISTINCT
  WHERE "status" IN ('Open', 'Acknowledged');
-- The board: the active calls of one location, oldest first.
CREATE INDEX IF NOT EXISTS "helpCall_active_location_idx"
  ON "helpCall" ("companyId", "locationId", "createdAt")
  WHERE "status" IN ('Open', 'Acknowledged');
-- The board's history tabs: one closed status at one location, newest first.
-- Every move stamps updatedAt, so a closed call always has one.
CREATE INDEX IF NOT EXISTS "helpCall_history_idx"
  ON "helpCall" ("companyId", "locationId", "status", "updatedAt" DESC, "id" DESC)
  WHERE "status" IN ('Resolved', 'Cancelled');
CREATE INDEX IF NOT EXISTS "helpCall_reasonId_idx" ON "helpCall" ("reasonId", "companyId");
CREATE INDEX IF NOT EXISTS "helpCall_locationId_idx" ON "helpCall" ("locationId", "companyId");
CREATE INDEX IF NOT EXISTS "helpCall_workCenterId_idx" ON "helpCall" ("workCenterId") WHERE "workCenterId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "helpCall_jobOperationId_idx" ON "helpCall" ("jobOperationId") WHERE "jobOperationId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "helpCall_createdBy_idx" ON "helpCall" ("createdBy");
CREATE INDEX IF NOT EXISTS "helpCall_acknowledgedBy_idx" ON "helpCall" ("acknowledgedBy") WHERE "acknowledgedBy" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "helpCall_resolvedBy_idx" ON "helpCall" ("resolvedBy") WHERE "resolvedBy" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "helpCall_updatedBy_idx" ON "helpCall" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

ALTER TABLE "public"."helpCallReason" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."helpCall" ENABLE ROW LEVEL SECURITY;

-- The seed reasons for every existing company; a new company gets them from
-- the bootstrap (seed-data.ts `helpCallReasons`).
INSERT INTO "helpCallReason" ("companyId", "name", "action", "sortOrder", "createdBy")
SELECT c."id", r."name", r."action"::"helpCallReasonAction", r."sortOrder", 'system'
FROM "company" c
CROSS JOIN (VALUES
  ('Need a tool', 'Material', 1),
  ('Don''t know what to do', 'Call', 2),
  ('Need a supervisor', 'Call', 3),
  ('Machine problem', 'Maintenance', 4),
  ('Quality problem', 'Quality', 5)
) AS r("name", "action", "sortOrder")
ON CONFLICT ("companyId", "name") DO NOTHING;

NOTIFY pgrst, 'reload schema';

RESET lock_timeout;
