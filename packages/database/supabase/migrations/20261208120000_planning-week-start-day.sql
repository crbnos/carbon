-- The day a planning week starts on. MRP's weekly periods, the planning grids,
-- demand forecasts, planning purchase orders and available-to-promise group
-- dates by this week. Sunday keeps every company's plan as it was; Monday,
-- with useCalendarWeeks on, gives ISO 8601 planning weeks. Timesheets,
-- timecards and the scheduling boards keep their own Monday weeks.
DO $$ BEGIN
  CREATE TYPE "weekStartDay" AS ENUM ('Sunday', 'Monday');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "companySettings"
  ADD COLUMN IF NOT EXISTS "planningWeekStartDay" "weekStartDay" NOT NULL DEFAULT 'Sunday';
