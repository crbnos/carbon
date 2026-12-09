-- MES idle check: after this many minutes without input on an operation
-- screen while the operator's Setup or Labor timer runs, the screen asks
-- "Are you still working?" and ends that time if nobody answers.
-- NULL (the default) turns the check off. Nullable with no default, so adding
-- it rewrites nothing.
ALTER TABLE "companySettings"
  ADD COLUMN IF NOT EXISTS "operationIdleTimeoutMinutes" INTEGER
    CONSTRAINT "companySettings_operationIdleTimeoutMinutes_check"
    CHECK ("operationIdleTimeoutMinutes" BETWEEN 1 AND 1440);

-- When each operator last touched an MES screen while their timer ran: the
-- screen stamps it, throttled, on real input. The idle sweep ends the Setup
-- and Labor time of an operator silent past the timeout (a closed tab, a
-- sleeping tablet, a screen left on another page). One row per operator, kept
-- apart from productionEvent so a heartbeat fires no realtime change there.
-- Service role only: no policies.
CREATE TABLE IF NOT EXISTS "operatorActivity" (
  "companyId" TEXT NOT NULL REFERENCES "company"("id") ON DELETE CASCADE,
  "employeeId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "lastActiveAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY ("companyId", "employeeId")
);
ALTER TABLE "operatorActivity" ENABLE ROW LEVEL SECURITY;
