-- When each job was paused, and when it left Paused. The OEE sync runs after
-- the machine time it records, so the job's status when it runs cannot say
-- whether the job was paused then: the sync reads these periods instead. The
-- job pause interceptor writes this history on every move into or out of
-- Paused (resume, cancel, completion); nothing else writes it.
CREATE TABLE IF NOT EXISTS "jobPause" (
  "id" TEXT NOT NULL DEFAULT id('jp'),
  "companyId" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "pausedAt" TIMESTAMP WITH TIME ZONE NOT NULL,
  "resumedAt" TIMESTAMP WITH TIME ZONE,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  CONSTRAINT "jobPause_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "jobPause_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "jobPause_jobId_fkey" FOREIGN KEY ("jobId")
    REFERENCES "job"("id") ON DELETE CASCADE,
  CONSTRAINT "jobPause_interval_check"
    CHECK ("resumedAt" IS NULL OR "resumedAt" >= "pausedAt")
);

CREATE INDEX IF NOT EXISTS "jobPause_companyId_idx"
  ON "jobPause" ("companyId");
CREATE INDEX IF NOT EXISTS "jobPause_jobId_idx"
  ON "jobPause" ("jobId", "companyId");

-- A job is paused at most once at a time.
CREATE UNIQUE INDEX IF NOT EXISTS "jobPause_one_open_idx"
  ON "jobPause" ("jobId", "companyId")
  WHERE "resumedAt" IS NULL;
