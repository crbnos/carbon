CREATE OR REPLACE FUNCTION public.sync_check_job_rework_from_stock(p_table text, p_operation text, p_new jsonb, p_old jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_operation <> 'UPDATE' THEN RETURN; END IF;
  -- A job that makes and a job that reworks post differently from creation
  -- on: a wrong choice is cancelled and made again.
  IF p_new->'reworkFromStock' IS DISTINCT FROM p_old->'reworkFromStock' THEN
    RAISE EXCEPTION 'A job''s rework choice cannot change'
      USING ERRCODE = 'check_violation';
  END IF;
END;
$function$;
