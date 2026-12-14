CREATE OR REPLACE FUNCTION public.sync_job_pause_history(p_table text, p_operation text, p_new jsonb, p_old jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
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

  -- The wall clock, not NOW(): a pause can wait behind a Start that holds
  -- the job's row lock, and the transaction's start time would then come
  -- before that Start's timer, which the pause stops at this instant.
  IF (p_new->>'status') = 'Paused' THEN
    INSERT INTO "jobPause" ("companyId", "jobId", "pausedAt")
    VALUES (p_new->>'companyId', p_new->>'id', clock_timestamp())
    ON CONFLICT ("jobId", "companyId") WHERE "resumedAt" IS NULL DO NOTHING;
  ELSIF (p_old->>'status') = 'Paused' THEN
    -- Any move out of Paused ends the pause: a resume, a cancel, a completion.
    UPDATE "jobPause"
    SET "resumedAt" = GREATEST(clock_timestamp(), "pausedAt")
    WHERE "jobId" = p_new->>'id'
      AND "companyId" = p_new->>'companyId'
      AND "resumedAt" IS NULL;
  END IF;
END;
$function$;
