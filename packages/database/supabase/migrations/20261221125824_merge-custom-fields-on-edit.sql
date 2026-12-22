-- Both SQL and PostgREST merge against the row locked by the UPDATE.
CREATE OR REPLACE FUNCTION util.merge_custom_fields(saved jsonb, changes jsonb)
RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  IF changes = '{}'::jsonb THEN RETURN saved; END IF;
  IF jsonb_typeof(changes) IS DISTINCT FROM 'object'
     OR jsonb_typeof(saved) NOT IN ('object', 'null') THEN
    RAISE EXCEPTION 'Custom fields must be an object' USING ERRCODE = '22023';
  END IF;
  RETURN COALESCE(NULLIF(saved, 'null'::jsonb), '{}'::jsonb) || changes;
END;
$$;

CREATE OR REPLACE FUNCTION util.apply_custom_field_patch()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog
AS $$
-- The caller can fire this trigger but cannot resolve names in util.
DECLARE
  saved jsonb := OLD."customFields"::jsonb;
  changes jsonb := NEW."customFields"::jsonb;
BEGIN
  IF changes = '{}'::jsonb THEN
    NEW."customFields" := OLD."customFields";
  ELSIF jsonb_typeof(changes) IS DISTINCT FROM 'object'
     OR jsonb_typeof(saved) NOT IN ('object', 'null') THEN
    RAISE EXCEPTION 'Custom fields must be an object' USING ERRCODE = '22023';
  ELSE
    NEW."customFields" := COALESCE(NULLIF(saved, 'null'::jsonb), '{}'::jsonb) || changes;
  END IF;
  RETURN NEW;
END;
$$;

-- PostgREST clients check the target before sending a partial value. A server
-- deployed before this migration has no such RPC and must refuse the write.
CREATE OR REPLACE FUNCTION public.supports_custom_field_merge(p_table text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE c.relnamespace = 'public'::regnamespace AND c.relname = p_table
      AND p.pronamespace = 'util'::regnamespace AND p.proname = 'apply_custom_field_patch'
      AND t.tgenabled IN ('O', 'A') AND t.tgtype = 19 -- BEFORE UPDATE, FOR EACH ROW
  );
$$;

-- CREATE OR REPLACE lets readers continue. Bound waits on active writers.
-- Some API-only fields have no entry in the settings registry.
DO $$
DECLARE
  target text;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  FOR target IN
    SELECT c.table_name
    FROM information_schema.columns c
    JOIN information_schema.tables t USING (table_schema, table_name)
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
      AND c.column_name = 'customFields' AND c.data_type IN ('json', 'jsonb')
    ORDER BY c.table_name
  LOOP
    EXECUTE format($trigger$
      CREATE OR REPLACE TRIGGER apply_custom_field_patch
      BEFORE UPDATE OF "customFields" ON public.%I
      FOR EACH ROW
      WHEN (current_setting('request.method', true) = 'PATCH'
        AND NULLIF(current_setting('request.headers', true), '')::json
          ->> 'x-carbon-custom-fields' = 'merge')
      EXECUTE FUNCTION util.apply_custom_field_patch()
    $trigger$, target);
  END LOOP;
END;
$$;
