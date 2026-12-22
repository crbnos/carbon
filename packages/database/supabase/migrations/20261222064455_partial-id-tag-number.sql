-- A partial ID tag's number (PT000001): every company's sequence row, and
-- the trigger that numbers each new tag from it.

-- The sequence for every existing company. New companies get it from
-- seed-data.ts.
INSERT INTO "sequence" ("table", "name", "prefix", "suffix", "next", "size", "step", "companyId", "updatedBy")
SELECT 'partialIdTag', 'Partial ID Tag', 'PT', NULL, 0, 6, 1, c."id", 'system'
FROM "company" c
ON CONFLICT ("table", "companyId") DO NOTHING;

-- Every insert takes the next number: the MES, the demo datasets and test
-- fixtures all insert without one. A company missing its sequence row gets
-- one, so a tag is never left unnumbered. Copied from
-- 20261028191437_kanban-readable-id.sql, step 4.
CREATE OR REPLACE FUNCTION set_partial_id_tag_readable_id_on_insert()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW."partialIdTagId" IS NULL OR NEW."partialIdTagId" = '' THEN
    INSERT INTO "sequence" ("table", "name", "prefix", "suffix", "next", "size", "step", "companyId", "updatedBy")
    VALUES ('partialIdTag', 'Partial ID Tag', 'PT', NULL, 0, 6, 1, NEW."companyId", 'system')
    ON CONFLICT ("table", "companyId") DO NOTHING;

    NEW."partialIdTagId" := get_next_sequence('partialIdTag', NEW."companyId");
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS set_partial_id_tag_readable_id ON "partialIdTag";
CREATE TRIGGER set_partial_id_tag_readable_id
  BEFORE INSERT ON "partialIdTag"
  FOR EACH ROW
  EXECUTE PROCEDURE set_partial_id_tag_readable_id_on_insert();
