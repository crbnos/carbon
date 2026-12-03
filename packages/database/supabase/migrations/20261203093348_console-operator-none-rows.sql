-- The page-permission conversion stored a Console Operator's empty legacy
-- permissions as module rows at None (convertedFrom = '{}'). Those rows beat
-- every page of the role, so operators were locked out. A row an admin saved
-- since has convertedFrom NULL and stays: an edit is intent.
-- Each deleted row is kept in util."migrationDeletedRow" so it can be restored.
-- util has no API access, so only the service connection reads it.
CREATE TABLE IF NOT EXISTS util."migrationDeletedRow" (
  "migration" TEXT NOT NULL,
  "tableName" TEXT NOT NULL,
  "row" JSONB NOT NULL,
  "deletedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

DO $$
DECLARE
  deleted INT;
BEGIN
  WITH removed AS (
    DELETE FROM "permission" p
    USING "employee" e, "employeeType" et
    WHERE p."userId" = e."id" AND p."companyId" = e."companyId"
      AND et."id" = e."employeeTypeId" AND et."companyId" = e."companyId"
      AND et."systemType" = 'Console Operator'
      AND p."page" IS NULL AND p."level" = 'None' AND p."convertedFrom" = '{}'
    RETURNING p.*
  )
  INSERT INTO util."migrationDeletedRow" ("migration", "tableName", "row")
  SELECT '20261203093348_console-operator-none-rows', 'permission', to_jsonb(removed)
  FROM removed;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RAISE NOTICE 'console-operator-none-rows: % permission row(s) deleted and kept in util."migrationDeletedRow"', deleted;
END $$;
