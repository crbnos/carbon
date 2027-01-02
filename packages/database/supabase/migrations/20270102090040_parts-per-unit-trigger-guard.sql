-- A BEFORE trigger runs ahead of the CHECK, so a partsPerUnit of 0 divided by
-- zero instead of failing the "partsPerUnit >= 1" check. The trigger now derives
-- the quantity only from a valid value and leaves the refusal to the CHECK.

-- Forked from 20270102090020_parts-per-unit-trigger.sql
CREATE OR REPLACE FUNCTION util.set_quantity_from_parts_per_unit()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW."partsPerUnit" >= 1 THEN
    NEW."quantity" := 1::numeric / NEW."partsPerUnit";
  END IF;
  RETURN NEW;
END;
$$;
