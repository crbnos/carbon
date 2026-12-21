-- Form edits carry only the fields the editor showed. Apply them to the row
-- locked by this write, so a concurrent save of a different key survives.
-- Unmarked writes (including API replacements and properties-panel deletes)
-- keep their existing semantics.
CREATE OR REPLACE FUNCTION util.apply_custom_field_patch()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  patch jsonb := NEW."customFields"::jsonb - '$carbon:customFields';
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW."customFields" := patch;
  ELSIF patch = '{}'::jsonb THEN
    -- Keep SQL NULL and legacy values exactly as they were.
    NEW."customFields" := OLD."customFields";
  ELSIF jsonb_typeof(OLD."customFields"::jsonb) = 'object' THEN
    NEW."customFields" := OLD."customFields"::jsonb || patch;
  ELSE
    NEW."customFields" := patch;
  END IF;
  RETURN NEW;
END;
$$;

-- The settings registry omits tables with API-only fields. Cover their edit
-- forms too, including the older json columns. Only marked values run the
-- trigger, and the marker is consumed before other row handlers see the data.
DO $$
DECLARE
  target text;
BEGIN
  FOR target IN
    SELECT c.table_name
    FROM information_schema.columns c
    JOIN information_schema.tables t USING (table_schema, table_name)
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
      AND c.column_name = 'customFields' AND c.data_type IN ('json', 'jsonb')
    ORDER BY c.table_name
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS apply_custom_field_patch ON public.%I', target);
    EXECUTE format($trigger$
      CREATE TRIGGER apply_custom_field_patch
      BEFORE INSERT OR UPDATE OF "customFields" ON public.%I
      FOR EACH ROW
      WHEN (NEW."customFields" ->> '$carbon:customFields' = 'patch-v1')
      EXECUTE FUNCTION util.apply_custom_field_patch()
    $trigger$, target);
  END LOOP;
END;
$$;
