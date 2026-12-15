-- A job moving into Paused, or inserted Paused, opens a jobPause row; any
-- move out of Paused (a resume, a cancel, a completion) closes it, or records
-- an estimated one when none was open (sync_job_pause_history). The OEE
-- sync reads these periods, since it runs after the machine time it records.
-- A pause is stamped with the wall clock when the status changes, not the
-- transaction's start: a pause can wait behind a Start's job-row lock.
-- Isolated fixture company; no existing business data is read or edited. Always rolls back.
-- Run: pnpm exec oxnode scripts/run-local-accounting-check.ts psql -X -f tests/integration/sql/job-pause-history.test.sql
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '60s';

-- An In Progress job for p_item_id (from work-center-loaded-operation.test.sql).
CREATE FUNCTION pg_temp.make_job(
  p_company_id text, p_location_id text, p_item_id text, p_readable_id text
) RETURNS text LANGUAGE plpgsql AS $fn$
DECLARE
  v_job_id text;
BEGIN
  INSERT INTO job ("jobId", "itemId", quantity, "locationId", "companyId", "createdBy", "unitOfMeasureCode")
    VALUES (p_readable_id, p_item_id, 1, p_location_id, p_company_id, 'system', 'EA')
    RETURNING id INTO v_job_id;
  UPDATE job SET status = 'In Progress' WHERE id = v_job_id;
  RETURN v_job_id;
END;
$fn$;

-- The job's pauses, oldest first: "open" or "closed" each.
CREATE FUNCTION pg_temp.pauses(p_job_id text) RETURNS text LANGUAGE sql AS $fn$
  SELECT COALESCE(string_agg(
    CASE WHEN "resumedAt" IS NULL THEN 'open' ELSE 'closed' END,
    ',' ORDER BY "pausedAt", "createdAt"), 'none')
  FROM "jobPause" WHERE "jobId" = p_job_id;
$fn$;

DO $cases$
DECLARE
  v_group_id text; v_company_id text; v_location_id text; v_item text;
  v_job text; v_cancelled text; v_completed text; v_inserted text; v_restored text;
  v_before timestamptz; v_paused_at timestamptz; v_resumed_at timestamptz;
  v_state text;
BEGIN
  INSERT INTO "companyGroup" (name, "createdBy") VALUES ('Job pause test', 'system') RETURNING id INTO v_group_id;
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
    VALUES ('Job pause test', v_group_id, 'USD', 'UTC') RETURNING id INTO v_company_id;
  INSERT INTO location (name, "addressLine1", city, "postalCode", "companyId", "createdBy", timezone)
    VALUES ('Plant', '1 Test Way', 'Testville', '00000', v_company_id, 'system', 'UTC') RETURNING id INTO v_location_id;
  INSERT INTO "unitOfMeasure" (code, name, "companyId", "createdBy")
    VALUES ('EA', 'Each', v_company_id, 'system') ON CONFLICT DO NOTHING;
  INSERT INTO item ("readableId", name, type, "replenishmentSystem", "itemTrackingType", "unitOfMeasureCode", "companyId", "createdBy")
    VALUES ('T-PAUSE', 'Part', 'Part', 'Make', 'Inventory', 'EA', v_company_id, 'system') RETURNING id INTO v_item;

  v_job := pg_temp.make_job(v_company_id, v_location_id, v_item, 'J-PAUSE');
  v_state := pg_temp.pauses(v_job);
  ASSERT v_state = 'none', format('FAIL 1: a job never paused has pauses: %s', v_state);

  -- 0. A job inserted Paused (a dataset's) opens its pause too.
  INSERT INTO job ("jobId", "itemId", quantity, "locationId", "companyId", "createdBy", "unitOfMeasureCode", status)
    VALUES ('J-PAUSE-I', v_item, 1, v_location_id, v_company_id, 'system', 'EA', 'Paused')
    RETURNING id INTO v_inserted;
  v_state := pg_temp.pauses(v_inserted);
  ASSERT v_state = 'open', format('FAIL 0: a job inserted Paused has pauses: %s', v_state);

  -- 0b. A restore or import brings its own pause history: a job it inserts
  -- Paused opens none.
  PERFORM set_config('app.backup_load', 'on', true);
  INSERT INTO job ("jobId", "itemId", quantity, "locationId", "companyId", "createdBy", "unitOfMeasureCode", status)
    VALUES ('J-PAUSE-R', v_item, 1, v_location_id, v_company_id, 'system', 'EA', 'Paused')
    RETURNING id INTO v_restored;
  PERFORM set_config('app.backup_load', 'off', true);
  v_state := pg_temp.pauses(v_restored);
  ASSERT v_state = 'none', format('FAIL 0b: a job a restore inserted Paused has pauses: %s', v_state);

  -- 1. A pause opens one row, stamped when the status changed: after this
  -- transaction began, so not NOW().
  v_before := clock_timestamp();
  UPDATE job SET status = 'Paused' WHERE id = v_job;
  v_state := pg_temp.pauses(v_job);
  ASSERT v_state = 'open', format('FAIL 1: pausing opened %s', v_state);
  SELECT "pausedAt" INTO v_paused_at FROM "jobPause" WHERE "jobId" = v_job;
  ASSERT v_paused_at >= v_before,
    format('FAIL 1: the pause is stamped %s, before the status changed at %s', v_paused_at, v_before);

  -- 2. A change that keeps the status leaves the pause open.
  UPDATE job SET quantity = 2 WHERE id = v_job;
  v_state := pg_temp.pauses(v_job);
  ASSERT v_state = 'open', format('FAIL 2: an edit of a paused job left %s', v_state);

  -- 3. A resume closes it, never before it began.
  UPDATE job SET status = 'Ready' WHERE id = v_job;
  v_state := pg_temp.pauses(v_job);
  ASSERT v_state = 'closed', format('FAIL 3: resuming left %s', v_state);
  SELECT "resumedAt" INTO v_resumed_at FROM "jobPause" WHERE "jobId" = v_job;
  ASSERT v_resumed_at >= v_paused_at,
    format('FAIL 3: resumed at %s, before the pause at %s', v_resumed_at, v_paused_at);

  -- 4. A second pause is a second row; the first stays closed.
  UPDATE job SET status = 'Paused' WHERE id = v_job;
  v_state := pg_temp.pauses(v_job);
  ASSERT v_state = 'closed,open', format('FAIL 4: a second pause left %s', v_state);

  -- 5. Cancelling a paused job ends its pause.
  v_cancelled := pg_temp.make_job(v_company_id, v_location_id, v_item, 'J-PAUSE-C');
  UPDATE job SET status = 'Paused' WHERE id = v_cancelled;
  UPDATE job SET status = 'Cancelled' WHERE id = v_cancelled;
  v_state := pg_temp.pauses(v_cancelled);
  ASSERT v_state = 'closed', format('FAIL 5: cancelling a paused job left %s', v_state);

  -- 6. Completing a paused job ends its pause.
  v_completed := pg_temp.make_job(v_company_id, v_location_id, v_item, 'J-PAUSE-D');
  UPDATE job SET status = 'Paused' WHERE id = v_completed;
  UPDATE job SET status = 'Completed' WHERE id = v_completed;
  v_state := pg_temp.pauses(v_completed);
  ASSERT v_state = 'closed', format('FAIL 6: completing a paused job left %s', v_state);

  -- 7. A resume of a job with no recorded pause (restored from an older
  -- backup) records the pause it can estimate, from the job's last change, so
  -- the sync sees where the job resumed.
  UPDATE job SET "updatedAt" = '2026-12-01T08:00:00Z' WHERE id = v_restored;
  UPDATE job SET status = 'Ready' WHERE id = v_restored;
  v_state := pg_temp.pauses(v_restored);
  ASSERT v_state = 'closed', format('FAIL 7: resuming a job with no recorded pause left %s', v_state);
  SELECT "pausedAt", "resumedAt" INTO v_paused_at, v_resumed_at FROM "jobPause" WHERE "jobId" = v_restored;
  ASSERT v_paused_at = '2026-12-01T08:00:00Z'::timestamptz,
    format('FAIL 7: the estimated pause began %s', v_paused_at);
  ASSERT v_resumed_at >= v_before,
    format('FAIL 7: resumed at %s, before this test ran', v_resumed_at);

  RAISE NOTICE 'ALL job-pause-history TESTS PASSED';
END;
$cases$;

ROLLBACK;
