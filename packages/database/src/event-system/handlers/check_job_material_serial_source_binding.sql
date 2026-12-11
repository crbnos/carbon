CREATE OR REPLACE FUNCTION public.check_job_material_serial_source_binding(p_table text, p_operation text, p_new jsonb, p_old jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF p_operation <> 'UPDATE' OR NOT COALESCE((p_old->>'isSerialSource')::boolean, false) THEN
    RETURN;
  END IF;
  IF (p_new->>'itemId', p_new->>'isSerialSource', p_new->>'jobMakeMethodId', p_new->>'jobId', p_new->>'companyId')
     IS NOT DISTINCT FROM
     (p_old->>'itemId', p_old->>'isSerialSource', p_old->>'jobMakeMethodId', p_old->>'jobId', p_old->>'companyId') THEN
    RETURN;
  END IF;

  -- The pack-out issue takes the job lock before it binds a component to this
  -- material, so waiting for it here sees every binding it committed.
  PERFORM 1 FROM "job" j
  WHERE j.id = p_old->>'jobId' AND j."companyId" = p_old->>'companyId'
  FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM "jobUnitPairing" p
    WHERE p."companyId" = p_old->>'companyId' AND p."jobMaterialId" = p_old->>'id'
      AND p."releasedAt" IS NULL
  ) THEN
    RAISE EXCEPTION 'A finished unit carries this component''s serial number. Undo that issue before changing the serial-source material.'
      USING ERRCODE = 'check_violation';
  END IF;
END;
$function$;
