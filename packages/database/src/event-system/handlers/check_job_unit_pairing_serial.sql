CREATE OR REPLACE FUNCTION public.check_job_unit_pairing_serial(p_table text, p_operation text, p_new jsonb, p_old jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_company text := p_new->>'companyId';
  v_item text := COALESCE(p_new->>'itemId', CASE WHEN p_new->>'sourceDocument' = 'Item' THEN p_new->>'sourceDocumentId' END);
  v_serial text := p_new->>'readableId';
  -- A pack-out frees the label of a scrapped unit, so recovering that unit
  -- (stock Unscrap only changes its status) must check the label again.
  v_recovered boolean := p_operation = 'UPDATE'
    AND p_old->>'status' = 'Scrapped' AND p_new->>'status' IS DISTINCT FROM 'Scrapped';
BEGIN
  IF p_operation = 'DELETE' OR (p_operation = 'UPDATE' AND NOT v_recovered
    AND (p_new->>'readableId', p_new->>'companyId', p_new->>'itemId', p_new->>'sourceDocument', p_new->>'sourceDocumentId')
      IS NOT DISTINCT FROM
        (p_old->>'readableId', p_old->>'companyId', p_old->>'itemId', p_old->>'sourceDocument', p_old->>'sourceDocumentId')) THEN
    RETURN;
  END IF;

  -- Prevent an edit from making an actively paired source or output disagree
  -- with its recorded pairing snapshot.
  IF p_operation = 'UPDATE'
    AND (p_new->>'readableId', p_new->>'companyId', p_new->>'itemId', p_new->>'sourceDocument', p_new->>'sourceDocumentId')
      IS DISTINCT FROM
        (p_old->>'readableId', p_old->>'companyId', p_old->>'itemId', p_old->>'sourceDocument', p_old->>'sourceDocumentId')
    AND EXISTS (
      SELECT 1 FROM "jobUnitPairing" p
      WHERE p."companyId" = p_old->>'companyId' AND p."releasedAt" IS NULL
        AND (p."sourceId" = p_old->>'id' OR p."outputId" = p_old->>'id')
    ) THEN
    RAISE EXCEPTION 'This unit is paired to a packing job. Correct the issue before changing the serial or item.';
  END IF;

  IF v_item IS NULL OR NULLIF(btrim(v_serial), '') IS NULL THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM "jobMaterial" m WHERE m."companyId" = v_company AND m."isSerialSource")
    AND NOT EXISTS (SELECT 1 FROM "jobUnitPairing" p WHERE p."companyId" = v_company) THEN
    RETURN;
  END IF;

  -- Serialize competing writers of the same (company, item, serial) — including
  -- manual edits — with the issue posting's advisory lock, even when they lock
  -- different physical trackedEntity rows.
  PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(v_company, v_item, v_serial)::text, 0));
  IF EXISTS (
    SELECT 1 FROM "trackedEntity" output
    JOIN "jobUnitPairing" p ON p."companyId" = output."companyId" AND p."outputId" = output.id
    WHERE output."companyId" = v_company AND output."readableId" = v_serial
      AND output."itemId" = v_item AND output.id <> p_new->>'id' AND p."releasedAt" IS NULL
      AND output.status <> 'Scrapped'
  ) THEN
    RAISE EXCEPTION 'This sales item already has a packed unit with serial %.', v_serial;
  END IF;
END;
$function$;
