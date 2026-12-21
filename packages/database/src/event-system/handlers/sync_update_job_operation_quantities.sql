CREATE OR REPLACE FUNCTION public.sync_update_job_operation_quantities(p_table text, p_operation text, p_new jsonb, p_old jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_job_operation_id TEXT;
  v_job_id TEXT;
  v_user_id TEXT;
  v_received NUMERIC;
  v_complete NUMERIC;
  v_serial BOOLEAN;
  v_check_receipt BOOLEAN;
BEGIN
  v_user_id := COALESCE(
    p_new->>'updatedBy', p_new->>'createdBy',
    p_old->>'updatedBy', p_old->>'createdBy'
  );

  v_job_operation_id := CASE WHEN p_operation = 'DELETE' THEN p_old->>'jobOperationId'
                             ELSE p_new->>'jobOperationId' END;

  -- A correction reverses the old count on the operation that recorded it.
  IF p_operation = 'UPDATE' AND v_job_operation_id IS DISTINCT FROM (p_old->>'jobOperationId') THEN
    RAISE EXCEPTION 'A production quantity cannot move to another operation.';
  END IF;

  -- A terminal quantity updates both job and operation and can receive the
  -- job. Take the receipt's own lock (FOR UPDATE) first, even for a direct
  -- insert (e.g. inspection scrap), so the receipt never upgrades a weaker
  -- job lock; other operations update only their own counts.
  SELECT j.id, j."quantityReceivedToInventory", method."requiresSerialTracking"
  INTO v_job_id, v_received, v_serial
  FROM "jobOperation" jo
  JOIN "jobMakeMethod" method ON method.id = jo."jobMakeMethodId" AND method."companyId" = jo."companyId"
  JOIN "job" j ON j.id = jo."jobId" AND j."companyId" = jo."companyId"
  WHERE jo.id = v_job_operation_id AND method."parentMaterialId" IS NULL
    AND NOT EXISTS (
      SELECT 1
      FROM "jobOperationDependency" dep
      JOIN "jobOperation" child ON child.id = dep."operationId"
      JOIN "jobMakeMethod" child_method ON child_method.id = child."jobMakeMethodId"
      WHERE dep."dependsOnId" = jo.id AND child_method."parentMaterialId" IS NULL
    )
  FOR UPDATE OF j;

  v_check_receipt := v_received > 0 AND p_operation IN ('UPDATE', 'DELETE')
    AND p_old->>'type' = 'Production'
    AND (p_operation = 'DELETE' OR p_new->>'type' <> 'Production'
         OR (p_new->>'quantity')::numeric < (p_old->>'quantity')::numeric);

  -- Another good serial can keep the count high enough, but it cannot
  -- replace the particular unit this report completed. Match the original
  -- completion as deleteProductionQuantity does, at database precision.
  -- Employee attribution can change after the unit has been received.
  IF v_check_receipt AND v_serial AND EXISTS (
    SELECT 1 FROM "trackedActivity" a
    JOIN "trackedActivityOutput" output ON output."trackedActivityId" = a.id
      AND output."companyId" = a."companyId"
    JOIN util.job_received_single_serials(v_job_id, p_old->>'companyId') received(id)
      ON received.id = output."trackedEntityId"
    WHERE a."companyId" = p_old->>'companyId' AND a.type IN ('Complete', 'Produce')
      AND a."sourceDocument" = 'Job Operation' AND a."sourceDocumentId" = v_job_operation_id
      AND a."createdAt" = (p_old->>'createdAt')::timestamptz
  ) THEN
    RAISE EXCEPTION 'The unit this quantity completed is already received to inventory.';
  END IF;

  -- A count edit cannot undo a specific serial's activity and completion
  -- marker. The delete operation clears both before the unit is re-reported.
  IF p_operation = 'UPDATE' AND p_old->>'type' = 'Production'
     AND (p_new->>'type' <> 'Production' OR (p_new->>'quantity')::numeric <> (p_old->>'quantity')::numeric
          OR p_new->>'createdAt' IS DISTINCT FROM p_old->>'createdAt')
     AND EXISTS (
       SELECT 1 FROM "trackedActivity" a
       JOIN "jobOperation" op ON op.id = a."sourceDocumentId" AND op."companyId" = a."companyId"
       JOIN "jobMakeMethod" method ON method.id = op."jobMakeMethodId" AND method."companyId" = op."companyId"
       JOIN "trackedActivityOutput" output ON output."trackedActivityId" = a.id AND output."companyId" = a."companyId"
       WHERE a."companyId" = p_old->>'companyId' AND a.type IN ('Complete', 'Produce')
         AND a."sourceDocument" = 'Job Operation' AND a."sourceDocumentId" = v_job_operation_id
         AND a."createdAt" = (p_old->>'createdAt')::timestamptz
         AND method."requiresSerialTracking"
     ) THEN
    IF p_new->>'createdAt' IS DISTINCT FROM p_old->>'createdAt' THEN
      RAISE EXCEPTION 'A serial production quantity cannot change its creation timestamp.';
    END IF;
    RAISE EXCEPTION 'Delete the production quantity and record the correct result on the serial at its operation.';
  END IF;

  IF p_operation = 'INSERT' THEN
    UPDATE "jobOperation"
    SET
      "quantityComplete" = "quantityComplete" +
        CASE WHEN (p_new->>'type') = 'Production' THEN (p_new->>'quantity')::numeric ELSE 0 END,
      "quantityReworked" = "quantityReworked" +
        CASE WHEN (p_new->>'type') = 'Rework' THEN (p_new->>'quantity')::numeric ELSE 0 END,
      "quantityScrapped" = "quantityScrapped" +
        CASE WHEN (p_new->>'type') = 'Scrap' THEN (p_new->>'quantity')::numeric ELSE 0 END
    WHERE id = v_job_operation_id;

  ELSIF p_operation = 'UPDATE' THEN
    UPDATE "jobOperation"
    SET
      "quantityComplete" = "quantityComplete"
        - CASE WHEN (p_old->>'type') = 'Production' THEN (p_old->>'quantity')::numeric ELSE 0 END
        + CASE WHEN (p_new->>'type') = 'Production' THEN (p_new->>'quantity')::numeric ELSE 0 END,
      "quantityReworked" = "quantityReworked"
        - CASE WHEN (p_old->>'type') = 'Rework' THEN (p_old->>'quantity')::numeric ELSE 0 END
        + CASE WHEN (p_new->>'type') = 'Rework' THEN (p_new->>'quantity')::numeric ELSE 0 END,
      "quantityScrapped" = "quantityScrapped"
        - CASE WHEN (p_old->>'type') = 'Scrap' THEN (p_old->>'quantity')::numeric ELSE 0 END
        + CASE WHEN (p_new->>'type') = 'Scrap' THEN (p_new->>'quantity')::numeric ELSE 0 END
    WHERE id = v_job_operation_id;

  ELSIF p_operation = 'DELETE' THEN
    UPDATE "jobOperation"
    SET
      "quantityComplete" = "quantityComplete" -
        CASE WHEN (p_old->>'type') = 'Production' THEN (p_old->>'quantity')::numeric ELSE 0 END,
      "quantityReworked" = "quantityReworked" -
        CASE WHEN (p_old->>'type') = 'Rework' THEN (p_old->>'quantity')::numeric ELSE 0 END,
      "quantityScrapped" = "quantityScrapped" -
        CASE WHEN (p_old->>'type') = 'Scrap' THEN (p_old->>'quantity')::numeric ELSE 0 END
    WHERE id = v_job_operation_id;
  END IF;

  IF v_job_id IS NOT NULL THEN
    -- The smallest of the parallel final counts plus completed rework.
    -- A corrected count of zero still participates, even if the operation
    -- was Done. Otherwise its parallel peer could conceal the reduction.
    SELECT COALESCE(MIN(terminal_jo."quantityComplete") FILTER (
             WHERE terminal_jo."reworkId" IS NULL AND (terminal_jo."quantityComplete" > 0
               OR (v_check_receipt AND terminal_jo.id = v_job_operation_id))
           ), 0)
         + COALESCE(SUM(terminal_jo."quantityComplete") FILTER (
             WHERE terminal_jo."reworkId" IS NOT NULL
           ), 0)
    INTO v_complete
    FROM "jobOperation" terminal_jo
    INNER JOIN "jobMakeMethod" terminal_jmm ON terminal_jmm.id = terminal_jo."jobMakeMethodId"
    WHERE terminal_jo."jobId" = v_job_id
      AND terminal_jmm."parentMaterialId" IS NULL
      AND terminal_jo.status <> 'Canceled'
      AND NOT EXISTS (
        SELECT 1
        FROM "jobOperationDependency" dep
        INNER JOIN "jobOperation" child_jo ON child_jo.id = dep."operationId"
        INNER JOIN "jobMakeMethod" child_jmm ON child_jmm.id = child_jo."jobMakeMethodId"
        WHERE dep."dependsOnId" = terminal_jo.id
          AND child_jmm."parentMaterialId" IS NULL
      );

    IF v_check_receipt AND v_complete < v_received THEN
      RAISE EXCEPTION 'Finished production cannot fall below the % units already received to inventory.', v_received;
    END IF;
  END IF;

  UPDATE "jobOperation"
  SET "status" = 'Done',
      "updatedBy" = COALESCE(v_user_id, "updatedBy", "createdBy"),
      "updatedAt" = NOW()
  WHERE id = v_job_operation_id
    AND "status" NOT IN ('Done', 'Canceled')
    AND "targetQuantity" > 0
    AND ("quantityComplete" + "quantityReworked") >= "targetQuantity";

  IF v_job_id IS NOT NULL THEN
    UPDATE "job"
    SET "quantityComplete" = v_complete
    WHERE id = v_job_id
      AND status NOT IN ('Completed', 'Cancelled');
  END IF;
END;
$function$;
