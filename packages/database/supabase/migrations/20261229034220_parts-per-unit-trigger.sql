-- A material line with parts per unit takes its quantity from it: 1 / partsPerUnit
-- at full precision. A plain BEFORE trigger, not an event-system handler, because
-- handlers get a copy of the row and cannot change it. It runs for every writer,
-- so a line inserted through PostgREST or an import cannot disagree with itself.

CREATE OR REPLACE FUNCTION util.set_quantity_from_parts_per_unit()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW."partsPerUnit" IS NOT NULL THEN
    NEW."quantity" := 1::numeric / NEW."partsPerUnit";
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "methodMaterial_partsPerUnit_quantity" ON "methodMaterial";
CREATE TRIGGER "methodMaterial_partsPerUnit_quantity"
  BEFORE INSERT OR UPDATE OF "partsPerUnit", "quantity" ON "methodMaterial"
  FOR EACH ROW EXECUTE FUNCTION util.set_quantity_from_parts_per_unit();

DROP TRIGGER IF EXISTS "quoteMaterial_partsPerUnit_quantity" ON "quoteMaterial";
CREATE TRIGGER "quoteMaterial_partsPerUnit_quantity"
  BEFORE INSERT OR UPDATE OF "partsPerUnit", "quantity" ON "quoteMaterial"
  FOR EACH ROW EXECUTE FUNCTION util.set_quantity_from_parts_per_unit();

DROP TRIGGER IF EXISTS "jobMaterial_partsPerUnit_quantity" ON "jobMaterial";
CREATE TRIGGER "jobMaterial_partsPerUnit_quantity"
  BEFORE INSERT OR UPDATE OF "partsPerUnit", "quantity" ON "jobMaterial"
  FOR EACH ROW EXECUTE FUNCTION util.set_quantity_from_parts_per_unit();
