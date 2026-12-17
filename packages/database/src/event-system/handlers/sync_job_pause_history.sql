CREATE OR REPLACE FUNCTION public.sync_job_pause_history(p_table text, p_operation text, p_new jsonb, p_old jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_now timestamptz;
BEGIN
  IF p_operation = 'INSERT' THEN
    -- A job inserted Paused (a demo dataset's) is paused from its insert. A
    -- restore or import brings its own pause history, so it opens none.
    IF (p_new->>'status') IS DISTINCT FROM 'Paused'
       OR current_setting('app.backup_load', true) = 'on' THEN
      RETURN;
    END IF;
  ELSIF p_operation != 'UPDATE'
     OR (p_old->>'status') IS NOT DISTINCT FROM (p_new->>'status') THEN
    RETURN;
  END IF;

  -- The wall clock, not NOW(): a pause waits for the machine press and job
  -- locks first, and the transaction's start would come before them.
  v_now := clock_timestamp();
  IF (p_new->>'status') = 'Paused' THEN
    -- A pause that stopped the job's timers in this transaction
    -- (pauseJobAndStopTimers) says the instant they ended: it begins there.
    INSERT INTO "jobPause" ("companyId", "jobId", "pausedAt")
    VALUES (
      p_new->>'companyId',
      p_new->>'id',
      COALESCE(
        NULLIF(current_setting('app.paused_at', true), '')::timestamptz,
        v_now
      )
    )
    ON CONFLICT ("jobId", "companyId") WHERE "resumedAt" IS NULL DO NOTHING;
  ELSIF (p_old->>'status') = 'Paused' THEN
    -- Any move out of Paused ends the pause: a resume, a cancel, a completion.
    UPDATE "jobPause"
    SET "resumedAt" = GREATEST(v_now, "pausedAt")
    WHERE "jobId" = p_new->>'id'
      AND "companyId" = p_new->>'companyId'
      AND "resumedAt" IS NULL;
    -- A job Paused with no pause recorded (restored from a backup taken
    -- before pauses were) records the pause it can estimate, from its last
    -- change before this one, so the sensor sync sees where it resumed.
    IF NOT FOUND THEN
      INSERT INTO "jobPause" ("companyId", "jobId", "pausedAt", "resumedAt")
      VALUES (
        p_new->>'companyId',
        p_new->>'id',
        LEAST(
          COALESCE(
            (p_old->>'updatedAt')::timestamptz,
            (p_old->>'createdAt')::timestamptz,
            v_now
          ),
          v_now
        ),
        v_now
      );
    END IF;
  END IF;
END;
$function$;
