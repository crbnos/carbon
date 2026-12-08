CREATE OR REPLACE FUNCTION public.attach_audit_log_append_only(p_table_name text)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
BEGIN
  -- OR REPLACE, not DROP TRIGGER: the drop locks core tables even when there is
  -- nothing to drop (see create_audit_log_table).
  EXECUTE format(
    'CREATE OR REPLACE TRIGGER "append_only" BEFORE UPDATE OR DELETE ON %I
       FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation()',
    p_table_name
  );
  EXECUTE format('ALTER TABLE %I ENABLE TRIGGER "append_only"', p_table_name);
END;
$function$;
