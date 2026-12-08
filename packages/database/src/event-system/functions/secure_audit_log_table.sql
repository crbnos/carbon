CREATE OR REPLACE FUNCTION public.secure_audit_log_table(p_company_id text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  tbl_name TEXT := 'auditLog_' || p_company_id;
  policy TEXT;
BEGIN
  -- Only a policy that is there is dropped: DROP POLICY locks core tables even
  -- when it finds nothing (see create_audit_log_table). A new table has none.
  FOR policy IN
    SELECT p.policyname FROM pg_policies p
    WHERE p.schemaname = 'public' AND p.tablename = tbl_name
      AND NOT (
        p.policyname = 'SELECT' AND p.cmd = 'SELECT'
        AND p.qual LIKE '%' || quote_literal(p_company_id) || '%'
        AND p.qual LIKE '%settings.auditLogs_view%'
      )
  LOOP
    EXECUTE format('DROP POLICY %I ON %I', policy, tbl_name);
  END LOOP;

  EXECUTE format(
    'REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON %I FROM anon, authenticated',
    tbl_name
  );
END;
$function$;
