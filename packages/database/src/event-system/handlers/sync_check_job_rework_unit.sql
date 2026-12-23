CREATE OR REPLACE FUNCTION public.sync_check_job_rework_unit(p_table text, p_operation text, p_new jsonb, p_old jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row jsonb := CASE WHEN p_operation = 'DELETE' THEN p_old ELSE p_new END;
  v_job RECORD;
  v_entity_item_id TEXT;
  v_tracking_type TEXT;
BEGIN
  SELECT "itemId", "status", "reworkFromStock" INTO v_job
  FROM job
  WHERE "id" = v_row->>'jobId'
    AND "companyId" = v_row->>'companyId';

  -- The units are what the job reworks: they are fixed once it is released.
  IF p_operation = 'DELETE' THEN
    IF v_job."status" IS NOT NULL AND v_job."status" NOT IN ('Draft', 'Planned') THEN
      RAISE EXCEPTION 'Rework units change only while the job is Draft or Planned'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN;
  END IF;

  IF NOT COALESCE(v_job."reworkFromStock", false) THEN
    RAISE EXCEPTION 'Only a rework job takes rework units'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_job."itemId" IS DISTINCT FROM p_new->>'itemId' THEN
    RAISE EXCEPTION 'A rework unit must be the job''s item'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_job."status" NOT IN ('Draft', 'Planned') AND (
    p_operation = 'INSERT'
    OR p_new->'quantity' IS DISTINCT FROM p_old->'quantity'
    OR p_new->>'trackedEntityId' IS DISTINCT FROM p_old->>'trackedEntityId'
    OR p_new->>'locationId' IS DISTINCT FROM p_old->>'locationId'
    OR p_new->>'storageUnitId' IS DISTINCT FROM p_old->>'storageUnitId'
  ) THEN
    RAISE EXCEPTION 'Rework units change only while the job is Draft or Planned'
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_new->>'trackedEntityId' IS NULL THEN RETURN; END IF;
  -- The serial or lot is checked when it is chosen. An update that leaves it
  -- alone (a dataset wipe clearing the storage unit) is not checked again:
  -- the unit's own rows may be half removed by then.
  IF p_operation = 'UPDATE'
    AND p_new->>'trackedEntityId' IS NOT DISTINCT FROM p_old->>'trackedEntityId'
    AND p_new->>'itemId' IS NOT DISTINCT FROM p_old->>'itemId'
    AND p_new->>'jobId' IS NOT DISTINCT FROM p_old->>'jobId'
  THEN
    RETURN;
  END IF;

  SELECT te."itemId", i."itemTrackingType"::text INTO v_entity_item_id, v_tracking_type
  FROM "trackedEntity" te
  JOIN item i ON i."id" = te."itemId"
  WHERE te."id" = p_new->>'trackedEntityId'
    AND te."companyId" = p_new->>'companyId';
  IF v_entity_item_id IS DISTINCT FROM p_new->>'itemId' THEN
    RAISE EXCEPTION 'A rework unit''s serial or lot must be the job''s item'
      USING ERRCODE = 'check_violation';
  END IF;

  -- A lot may be split across jobs; one serial is reworked by one job at a time.
  IF v_tracking_type = 'Serial' AND EXISTS (
    SELECT 1
    FROM "jobReworkUnit" u
    JOIN job j ON j."id" = u."jobId"
    WHERE u."trackedEntityId" = p_new->>'trackedEntityId'
      AND u."companyId" = p_new->>'companyId'
      AND u."jobId" <> p_new->>'jobId'
      AND j."status" NOT IN ('Completed', 'Closed', 'Cancelled')
  ) THEN
    RAISE EXCEPTION 'This serial is already on an open rework job'
      USING ERRCODE = 'check_violation';
  END IF;
END;
$function$;
