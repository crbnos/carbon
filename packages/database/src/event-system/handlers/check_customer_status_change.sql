CREATE OR REPLACE FUNCTION public.check_customer_status_change(p_table text, p_operation text, p_new jsonb, p_old jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_company_id text;
  v_api_key_id text;
  v_api_key_company text;
  v_level public."permissionLevel";
  v_touches_hold boolean := false;
BEGIN
  -- Reads the request role: the dispatcher runs this as the owner, so
  -- current_user is never an API role.
  IF current_setting('role', true) IN ('anon', 'authenticated') IS NOT TRUE THEN
    RETURN;
  END IF;

  v_company_id := COALESCE(p_new->>'companyId', p_old->>'companyId');

  IF p_table = 'customer' THEN
    IF p_operation = 'INSERT' THEN
      IF p_new->>'customerStatusId' IS NOT NULL THEN
        SELECT EXISTS (
          SELECT 1 FROM "customerStatus"
          WHERE id = p_new->>'customerStatusId'
            AND "companyId" = v_company_id
            AND "creditHold" = TRUE
        ) INTO v_touches_hold;
      END IF;
    ELSIF p_operation = 'UPDATE'
      AND (p_new->>'customerStatusId') IS DISTINCT FROM (p_old->>'customerStatusId') THEN
      SELECT EXISTS (
        SELECT 1 FROM "customerStatus"
        WHERE "companyId" = v_company_id
          AND "creditHold" = TRUE
          AND id IN (p_old->>'customerStatusId', p_new->>'customerStatusId')
      ) INTO v_touches_hold;
    END IF;
  ELSIF p_table = 'customerStatus' THEN
    IF p_operation = 'INSERT' THEN
      v_touches_hold := COALESCE((p_new->>'creditHold')::boolean, false);
    ELSIF p_operation = 'UPDATE' THEN
      v_touches_hold := (p_new->>'creditHold') IS DISTINCT FROM (p_old->>'creditHold');
    ELSIF p_operation = 'DELETE' THEN
      v_touches_hold := COALESCE((p_old->>'creditHold')::boolean, false);
    END IF;
  END IF;

  IF NOT v_touches_hold THEN
    RETURN;
  END IF;

  SELECT k.id, k.company_id INTO v_api_key_id, v_api_key_company
  FROM util.request_api_key() k;

  v_level := util.access_level(
    CASE WHEN v_api_key_id IS NULL THEN auth.uid()::text ELSE NULL END,
    v_api_key_id,
    v_company_id,
    'accounting.customerCredit'
  );

  IF v_level IS NULL OR v_level < 'Edit'::public."permissionLevel" THEN
    RAISE EXCEPTION 'Customer credit-hold status changes require Accounting -> Customer Credit Hold (Edit) permission'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$function$;
