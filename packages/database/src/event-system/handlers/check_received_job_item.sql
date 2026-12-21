CREATE OR REPLACE FUNCTION public.check_received_job_item(p_table text, p_operation text, p_new jsonb, p_old jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF p_operation <> 'UPDATE'
     OR (p_old->>'itemId') IS NOT DISTINCT FROM (p_new->>'itemId') THEN
    RETURN;
  END IF;

  -- The service checks method history before saving. A receipt or floor
  -- report can commit while the save waits for the job lock. OLD sees
  -- the counters that writer committed, even on a stale details form.
  IF (p_old->>'quantityReceivedToInventory')::numeric > 0 THEN
    RAISE EXCEPTION 'This job has already received units into inventory. Its finished item cannot change.';
  END IF;
  IF (p_old->>'quantityComplete')::numeric > 0 THEN
    RAISE EXCEPTION 'Production has been recorded on this job. Its finished item cannot change.';
  END IF;
END;
$function$;
