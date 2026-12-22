-- Console Operator roles and their people, as the shop floor now checks them.

-- 1. Rows at None that locked operators out.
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
  SELECT '20261221190002_console-operator-roles', 'permission', to_jsonb(removed)
  FROM removed;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RAISE NOTICE 'console-operator-none-rows: % permission row(s) deleted and kept in util."migrationDeletedRow"', deleted;
END $$;

-- 2. The page grants a new Console Operator role gets.
-- Console Operator roles made before the MES checked page access get the two page
-- grants a new role gets (CONSOLE_OPERATOR_GRANTS, packages/ee/src/console-grants.ts):
-- Resources › Dispatches and Service › Jobs at Edit. Without them, their operators
-- lose maintenance and service job actions on the shop floor once this release deploys.
-- A role that already names the page keeps its own choice. So does a role whose module
-- row is not the default one (Resources at View, no Service row): a page row beats its
-- module row, so Edit would lower a module an admin raised to Full or lift one an admin
-- set to None. Any Service module row is an admin's choice.
DO $$
DECLARE
  added INT;
BEGIN
  -- defaultLevel: the module row CONSOLE_OPERATOR_GRANTS gives the role, if any.
  WITH grants(module, page, "defaultLevel") AS (
    VALUES
      ('Resources'::"module", 'resources.dispatches', 'View'::"permissionLevel"),
      ('Service'::"module", 'service.jobs', NULL::"permissionLevel")
  ),
  inserted AS (
    INSERT INTO "permission" ("companyId", "employeeTypeId", "module", "page", "level", "createdBy")
    SELECT et."companyId", et.id, g.module, g.page, 'Edit', COALESCE(cg."ownerId", 'system')
    FROM "employeeType" et
    JOIN company co ON co.id = et."companyId"
    JOIN "companyGroup" cg ON cg.id = co."companyGroupId"
    CROSS JOIN grants g
    WHERE et."systemType" = 'Console Operator'
      AND NOT EXISTS (
        SELECT 1 FROM "permission" p
        WHERE p."employeeTypeId" = et.id
          AND p."companyId" = et."companyId"
          AND p.page = g.page
      )
      AND NOT EXISTS (
        SELECT 1 FROM "permission" p
        WHERE p."employeeTypeId" = et.id
          AND p."companyId" = et."companyId"
          AND p.module = g.module
          AND p.page IS NULL
          AND p.level IS DISTINCT FROM g."defaultLevel"
      )
    ON CONFLICT DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO added FROM inserted;
  RAISE NOTICE 'console-operator-page-grants: % grant(s) added to existing Console Operator roles', added;
END $$;

-- 3. The company membership a pin-in needs.
-- A pin-in now needs a userToCompany row with role employee (the pin-in check
-- in packages/auth/src/services/console-pin.server.ts). Adding a console operator
-- used to treat that insert as optional: it logged the failure and still
-- succeeded. Give every active console operator who is an active employee of a
-- company the membership it should have had; a deactivated one has none on
-- purpose and stays without.
DO $$
DECLARE
  added INT;
BEGIN
  WITH inserted AS (
    INSERT INTO "userToCompany" ("userId", "companyId", "role")
    SELECT e.id, e."companyId", 'employee'
    FROM "employee" e
    JOIN "user" u ON u.id = e.id
    WHERE u."isConsoleOperator" = true
      AND u.active = true
      AND e.active = true
      AND NOT EXISTS (
        SELECT 1 FROM "userToCompany" uc
        WHERE uc."userId" = e.id AND uc."companyId" = e."companyId"
      )
    ON CONFLICT ("userId", "companyId") DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO added FROM inserted;
  RAISE NOTICE 'console-operator-memberships: % membership(s) added', added;
END $$;
