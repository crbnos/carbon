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
