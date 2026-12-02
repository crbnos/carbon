-- Forked from 20261201231904_job_receipt_status.sql.
-- One newly received pairing keeps the confirmation and result of its posting.
ALTER TABLE public."jobUnitPairing" ADD COLUMN IF NOT EXISTS "receiptConfirmation" jsonb;

DROP FUNCTION IF EXISTS public.receive_job_to_inventory(text, numeric, text, text, text, text, text[]);
CREATE OR REPLACE FUNCTION public.receive_job_to_inventory(
  p_job_id text, p_quantity_complete numeric, p_company_id text, p_user_id text,
  p_location_id text DEFAULT NULL, p_storage_unit_id text DEFAULT NULL,
  p_expected_serials text[] DEFAULT NULL, p_expected_preview text DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_completed boolean;
  v_job_location_id text;
  v_confirmation_hash text;
  v_receipt_pair_id text;
BEGIN
  -- Production staff can receive jobs even when their role cannot read itemLedger.
  PERFORM public.assert_company_access(p_company_id, 'production.jobs_update');
  IF p_expected_preview IS NOT NULL OR (p_expected_serials IS NOT NULL AND p_location_id IS NOT NULL) THEN
    SELECT "locationId" INTO STRICT v_job_location_id FROM public.job
      WHERE id = p_job_id AND "companyId" = p_company_id FOR UPDATE;
    IF p_expected_preview IS NOT NULL THEN
      v_confirmation_hash := encode(sha256(convert_to(jsonb_build_array(
        p_expected_preview, p_expected_serials, p_quantity_complete, p_location_id, p_storage_unit_id
      )::text, 'UTF8')), 'hex');
      IF p_expected_preview IS DISTINCT FROM md5(util.job_receipt_preview_state(p_job_id, p_company_id)::text) THEN
        -- The posting itself changes the preview. Return its recorded result
        -- only for the same request on a unit this job actually received.
        SELECT (p."receiptConfirmation"->>'completed')::boolean INTO v_completed
          FROM public."jobUnitPairing" p JOIN public."itemLedger" l
            ON l."companyId" = p."companyId" AND l."documentId" = p."jobId"
            AND l."trackedEntityId" = p."outputId" AND l."documentType" = 'Job Receipt'
            AND l."entryType" = 'Assembly Output' AND l.quantity = 1
          WHERE p."companyId" = p_company_id AND p."jobId" = p_job_id
            AND p."receiptConfirmation"->>'hash' = v_confirmation_hash;
        IF FOUND THEN RETURN v_completed; END IF;
        RAISE EXCEPTION 'The job receipt changed. Reopen the Complete dialog and confirm the destination and serials.';
      END IF;
      -- The posting verifies every confirmed serial and can include units from
      -- previous receipts. Put its confirmation only on a newly posted unit.
      SELECT p.id INTO v_receipt_pair_id FROM public."jobUnitPairing" p
        WHERE p."companyId" = p_company_id AND p."jobId" = p_job_id
          AND p."releasedAt" IS NULL AND p.serial = ANY(p_expected_serials)
          AND NOT EXISTS (SELECT 1 FROM public."itemLedger" l
            WHERE l."companyId" = p."companyId" AND l."documentId" = p."jobId"
              AND l."documentType" = 'Job Receipt' AND l."trackedEntityId" = p."outputId")
        ORDER BY p.id LIMIT 1;
    ELSIF p_location_id IS DISTINCT FROM v_job_location_id THEN
      -- Older dialogs sent the displayed location and serials without a preview.
      RAISE EXCEPTION 'The receipt location differs from the job. Reopen the Complete dialog or provide a current receipt preview.';
    END IF;
  END IF;

  PERFORM util.post_job_receipt(
    p_job_id, p_quantity_complete, p_storage_unit_id, p_location_id, p_company_id, p_user_id, p_expected_serials, false, NULL, NULL
  );
  SELECT status IN ('Completed', 'Closed') INTO STRICT v_completed
    FROM public.job WHERE id = p_job_id AND "companyId" = p_company_id;
  IF v_receipt_pair_id IS NOT NULL THEN
    UPDATE public."jobUnitPairing" SET "receiptConfirmation" = jsonb_build_object(
      'hash', v_confirmation_hash, 'completed', v_completed
    ) WHERE "companyId" = p_company_id AND id = v_receipt_pair_id AND "receiptConfirmation" IS NULL;
  END IF;
  RETURN v_completed;
END;
$$;

REVOKE ALL ON FUNCTION public.receive_job_to_inventory(text, numeric, text, text, text, text, text[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.receive_job_to_inventory(text, numeric, text, text, text, text, text[], text) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
