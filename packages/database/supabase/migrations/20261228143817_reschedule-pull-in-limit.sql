-- The pull-in limit: the most days MRP may count on moving an existing order
-- (a PO line, a job, a Firm planned order) earlier to cover a need. Beyond it,
-- MRP plans new supply for the need instead of moving the order earlier. NULL
-- means no limit. SAP's rescheduling horizon.
ALTER TABLE "companySettings"
  ADD COLUMN IF NOT EXISTS "reschedulePullInLimitDays" INTEGER DEFAULT 14;

-- The limit is never shorter than the tolerance: a company that has set a
-- tolerance over the default keeps its rescheduling as it was.
UPDATE "companySettings"
  SET "reschedulePullInLimitDays" = "rescheduleToleranceDays"
  WHERE "reschedulePullInLimitDays" < "rescheduleToleranceDays";

ALTER TABLE "companySettings"
  DROP CONSTRAINT IF EXISTS "companySettings_reschedulePullInLimitDays_check";
ALTER TABLE "companySettings"
  ADD CONSTRAINT "companySettings_reschedulePullInLimitDays_check"
  CHECK ("reschedulePullInLimitDays" IS NULL OR "reschedulePullInLimitDays" >= 0);
