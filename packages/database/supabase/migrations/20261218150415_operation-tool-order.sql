-- A tool's place in its operation's list of parts and tools.
--
-- An operation's materials and tools share one line of numbers: the editor
-- lists them together by "order", ties by id. A material's "order" already
-- exists; this adds the tool's.
--
-- The column stays nullable, like "purchaseOrderLine"."partNumberDisplay": an
-- insert that names no order is stamped by the trigger below (after the
-- operation's parts and tools), and a backup from before this column restores.
-- A NOT NULL column with no default would refuse those backups, and a default
-- would hide the missing value from the trigger.

SET lock_timeout = '5s';

ALTER TABLE "methodOperationTool" ADD COLUMN IF NOT EXISTS "order" DOUBLE PRECISION;
ALTER TABLE "quoteOperationTool" ADD COLUMN IF NOT EXISTS "order" DOUBLE PRECISION;
ALTER TABLE "jobOperationTool" ADD COLUMN IF NOT EXISTS "order" DOUBLE PRECISION;

-- Existing tools go after their operation's parts, in the order the editor
-- listed them (by tool item, then id).
UPDATE "methodOperationTool" t
SET "order" = n."order"
FROM (
  SELECT t2.id,
    COALESCE((
      SELECT max(m."order") FROM "methodMaterial" m
      WHERE m."methodOperationId" = t2."operationId"
    ), 0) + row_number() OVER (
      PARTITION BY t2."operationId" ORDER BY t2."toolId", t2.id
    ) AS "order"
  FROM "methodOperationTool" t2
) n
WHERE n.id = t.id AND t."order" IS NULL;

UPDATE "quoteOperationTool" t
SET "order" = n."order"
FROM (
  SELECT t2.id,
    COALESCE((
      SELECT max(m."order") FROM "quoteMaterial" m
      WHERE m."quoteOperationId" = t2."operationId"
    ), 0) + row_number() OVER (
      PARTITION BY t2."operationId" ORDER BY t2."toolId", t2.id
    ) AS "order"
  FROM "quoteOperationTool" t2
) n
WHERE n.id = t.id AND t."order" IS NULL;

UPDATE "jobOperationTool" t
SET "order" = n."order"
FROM (
  SELECT t2.id,
    COALESCE((
      SELECT max(m."order") FROM "jobMaterial" m
      WHERE m."jobOperationId" = t2."operationId"
    ), 0) + row_number() OVER (
      PARTITION BY t2."operationId" ORDER BY t2."toolId", t2.id
    ) AS "order"
  FROM "jobOperationTool" t2
) n
WHERE n.id = t.id AND t."order" IS NULL;

-- A tool inserted with no order goes last in its operation's parts and tools,
-- whichever screen or copy added it. Rows of the same insert see the earlier
-- ones, so a many-row insert keeps its sequence. A backup load brings its own
-- values. A trigger function is not callable as an RPC.
CREATE OR REPLACE FUNCTION stamp_operation_tool_order()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
BEGIN
  IF NEW."order" IS NOT NULL
    OR current_setting('app.backup_load', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'methodOperationTool' THEN
    NEW."order" := 1 + COALESCE(GREATEST(
      (SELECT max(m."order") FROM "methodMaterial" m
        WHERE m."methodOperationId" = NEW."operationId"),
      (SELECT max(t."order") FROM "methodOperationTool" t
        WHERE t."operationId" = NEW."operationId")
    ), 0);
  ELSIF TG_TABLE_NAME = 'quoteOperationTool' THEN
    NEW."order" := 1 + COALESCE(GREATEST(
      (SELECT max(m."order") FROM "quoteMaterial" m
        WHERE m."quoteOperationId" = NEW."operationId"),
      (SELECT max(t."order") FROM "quoteOperationTool" t
        WHERE t."operationId" = NEW."operationId")
    ), 0);
  ELSIF TG_TABLE_NAME = 'jobOperationTool' THEN
    NEW."order" := 1 + COALESCE(GREATEST(
      (SELECT max(m."order") FROM "jobMaterial" m
        WHERE m."jobOperationId" = NEW."operationId"),
      (SELECT max(t."order") FROM "jobOperationTool" t
        WHERE t."operationId" = NEW."operationId")
    ), 0);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "methodOperationTool_stamp_order" ON "methodOperationTool";
CREATE TRIGGER "methodOperationTool_stamp_order"
  BEFORE INSERT ON "methodOperationTool"
  FOR EACH ROW EXECUTE FUNCTION stamp_operation_tool_order();

DROP TRIGGER IF EXISTS "quoteOperationTool_stamp_order" ON "quoteOperationTool";
CREATE TRIGGER "quoteOperationTool_stamp_order"
  BEFORE INSERT ON "quoteOperationTool"
  FOR EACH ROW EXECUTE FUNCTION stamp_operation_tool_order();

DROP TRIGGER IF EXISTS "jobOperationTool_stamp_order" ON "jobOperationTool";
CREATE TRIGGER "jobOperationTool_stamp_order"
  BEFORE INSERT ON "jobOperationTool"
  FOR EACH ROW EXECUTE FUNCTION stamp_operation_tool_order();
