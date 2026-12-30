-- The MRP run log: one row per MRP run per company, written once at the end
-- of the run, for every outcome (Succeeded, Skipped, Failed). The MRP Runs
-- page reads it. The write keeps the newest 200 rows per company
-- (PLANNING_RUN_RETENTION in @carbon/planning). Policies live in
-- packages/database/src/authz/manifest.ts (`planningRun`).

DO $$ BEGIN
  CREATE TYPE "planningRunTrigger" AS ENUM ('Cron', 'Manual', 'Replan', 'Document');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "planningRunStatus" AS ENUM ('Succeeded', 'Skipped', 'Failed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "planningRun" (
  "id" TEXT NOT NULL DEFAULT id('prun'),
  "companyId" TEXT NOT NULL,
  "trigger" "planningRunTrigger" NOT NULL,
  "triggerReason" TEXT,
  "status" "planningRunStatus" NOT NULL,
  "startedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
  "completedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
  "itemCount" INTEGER NOT NULL DEFAULT 0,
  "plannedOrdersCreated" INTEGER NOT NULL DEFAULT 0,
  "plannedOrdersUpdated" INTEGER NOT NULL DEFAULT 0,
  "plannedOrdersDeleted" INTEGER NOT NULL DEFAULT 0,
  "planningActionsCreated" INTEGER NOT NULL DEFAULT 0,
  "planningActionsUpdated" INTEGER NOT NULL DEFAULT 0,
  "planningActionsDeleted" INTEGER NOT NULL DEFAULT 0,
  -- the company's Open actions as the run left them; NULL when the run
  -- saved nothing (Skipped, Failed), which is not "zero open"
  "openActionCount" INTEGER,
  "errorMessage" TEXT,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "planningRun_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "planningRun_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE
);

-- RLS from the start; the policies come with the authz sync
ALTER TABLE "planningRun" ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS "planningRun_companyId_idx" ON "planningRun" ("companyId");
CREATE INDEX IF NOT EXISTS "planningRun_company_startedAt_idx"
  ON "planningRun" ("companyId", "startedAt" DESC);
CREATE INDEX IF NOT EXISTS "planningRun_createdBy_idx" ON "planningRun" ("createdBy");
CREATE INDEX IF NOT EXISTS "planningRun_updatedBy_idx"
  ON "planningRun" ("updatedBy") WHERE "updatedBy" IS NOT NULL;
