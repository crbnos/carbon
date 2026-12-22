-- A partial ID tag's number (PT000001): every company's sequence row, and
-- the trigger that numbers each new tag from it.

-- The sequence for every existing company. New companies get it from
-- seed-data.ts.
INSERT INTO "sequence" ("table", "name", "prefix", "suffix", "next", "size", "step", "companyId", "updatedBy")
SELECT 'partialIdTag', 'Partial ID Tag', 'PT', NULL, 0, 6, 1, c."id", 'system'
FROM "company" c
ON CONFLICT ("table", "companyId") DO NOTHING;

-- Every insert takes the next number, whatever it sends: only the system
-- numbers a tag, and an import or a service-role caller could send one, so a
-- chosen number (PT2147483647) could push the counter past what it holds and
-- stop every later tag. A backup load keeps the numbers it restores. A company missing
-- its sequence row gets one, so a tag is never left unnumbered.
CREATE OR REPLACE FUNCTION set_partial_id_tag_readable_id_on_insert()
RETURNS TRIGGER AS $$
BEGIN
  IF current_setting('app.backup_load', true) = 'on' THEN
    RETURN NEW;
  END IF;

  INSERT INTO "sequence" ("table", "name", "prefix", "suffix", "next", "size", "step", "companyId", "updatedBy")
  VALUES ('partialIdTag', 'Partial ID Tag', 'PT', NULL, 0, 6, 1, NEW."companyId", 'system')
  ON CONFLICT ("table", "companyId") DO NOTHING;

  NEW."partialIdTagId" := get_next_sequence('partialIdTag', NEW."companyId");
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS set_partial_id_tag_readable_id ON "partialIdTag";
CREATE TRIGGER set_partial_id_tag_readable_id
  BEFORE INSERT ON "partialIdTag"
  FOR EACH ROW
  EXECUTE PROCEDURE set_partial_id_tag_readable_id_on_insert();
