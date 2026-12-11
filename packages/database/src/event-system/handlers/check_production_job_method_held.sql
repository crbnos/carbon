CREATE OR REPLACE FUNCTION public.check_production_job_method_held(p_table text, p_operation text, p_new jsonb, p_old jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF p_operation = 'DELETE' OR (p_operation = 'UPDATE'
    AND p_new->>'jobOperationId' IS NOT DISTINCT FROM p_old->>'jobOperationId') THEN
    RETURN;
  END IF;

  -- A held job's method is not on it yet: production recorded on it would
  -- block the Get Method that settles it.
  IF EXISTS (
    SELECT 1 FROM "jobOperation" o
    JOIN job j ON j.id = o."jobId" AND j."companyId" = o."companyId"
    WHERE o.id = p_new->>'jobOperationId' AND j."serialSourceMethodPending"
  ) THEN
    RAISE EXCEPTION 'This job''s bill of material is not on it yet: use Get Method on the job before issuing material or recording production on it.'
      USING ERRCODE = 'check_violation';
  END IF;
END;
$function$;
