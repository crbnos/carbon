-- Forked from 20261201231904_job_receipt_status.sql.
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
BEGIN
  -- Production staff can receive jobs even when their role cannot read itemLedger.
  PERFORM public.assert_company_access(p_company_id, 'production.jobs_update');
  IF p_expected_preview IS NOT NULL OR (p_expected_serials IS NOT NULL AND p_location_id IS NOT NULL) THEN
    SELECT "locationId" INTO STRICT v_job_location_id FROM public.job
      WHERE id = p_job_id AND "companyId" = p_company_id FOR UPDATE;
    IF p_expected_preview IS NOT NULL THEN
      IF p_expected_preview IS DISTINCT FROM md5(util.job_receipt_preview_state(p_job_id, p_company_id)::text) THEN
        RAISE EXCEPTION 'The job receipt changed. Reopen the Complete dialog and confirm the destination and serials.';
      END IF;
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
  RETURN v_completed;
END;
$$;

REVOKE ALL ON FUNCTION public.receive_job_to_inventory(text, numeric, text, text, text, text, text[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.receive_job_to_inventory(text, numeric, text, text, text, text, text[], text) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
