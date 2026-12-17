CREATE OR REPLACE FUNCTION public.check_production_record_lock(p_table text, p_operation text, p_new jsonb, p_old jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  -- A demo dataset re-apply and a company restore clear and reload the whole
  -- company under these flags. Every other write is checked, system writes too.
  IF current_setting('app.dataset_apply', true) = 'true'
     OR current_setting('app.backup_load', true) = 'on' THEN
    RETURN;
  END IF;

  IF p_operation = 'INSERT' THEN
    RETURN;
  END IF;

  IF (p_old->>'status') IS NULL OR (p_old->>'status') NOT IN ('Confirmed', 'Superseded') THEN
    RETURN;
  END IF;

  IF p_operation = 'DELETE' THEN
    -- Inside a company delete's cascade the company row is already gone.
    IF NOT EXISTS (SELECT 1 FROM "company" WHERE id = (p_old->>'companyId')) THEN
      RETURN;
    END IF;
    RAISE EXCEPTION 'A confirmed production record cannot be deleted.';
  END IF;

  -- The only change allowed: a Confirmed version becomes Superseded when the
  -- next version is confirmed.
  IF (p_old->>'status') = 'Confirmed'
     AND (p_new->>'status') = 'Superseded'
     AND (p_new - 'status' - 'updatedBy' - 'updatedAt')
         IS NOT DISTINCT FROM (p_old - 'status' - 'updatedBy' - 'updatedAt') THEN
    RETURN;
  END IF;

  RAISE EXCEPTION 'A confirmed production record cannot be changed. Review the Job again to make a new version.';
END;
$function$;
