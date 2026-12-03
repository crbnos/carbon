-- Every company gets exactly one Admin role (systemType 'Admin'). A company that renamed its admin
-- role before the systemType backfill has none; the renamed role stays a normal role. A company with
-- no "All Employees" group has no people and gets no role: the role's group trigger needs that group.

-- 1. Create the missing Admin role; move the group owner onto it only when they are an active
--    employee. A replay creates nothing, so it moves nobody. Two statements: the role's group comes
--    from an AFTER row trigger that fires at the end of the INSERT.
DO $$
DECLARE
  created_ids TEXT[];
  moved INT;
BEGIN
  WITH created AS (
    INSERT INTO "employeeType" ("name", "companyId", "protected", "systemType")
    SELECT 'Admin', c.id, true, 'Admin'
    FROM "company" c
    WHERE NOT EXISTS (
      SELECT 1 FROM "employeeType" a
      WHERE a."companyId" = c.id AND a."systemType" = 'Admin'
    )
    AND EXISTS (
      SELECT 1 FROM "group" g
      WHERE g."id" = '00000000-0000-' || substring(c.id, 1, 4) || '-'
        || substring(c.id, 5, 4) || '-' || substring(c.id, 9, 12)
    )
    RETURNING "id"
  )
  SELECT COALESCE(array_agg("id"), '{}') INTO created_ids FROM created;

  UPDATE "employee" e
  SET "employeeTypeId" = et."id"
  FROM "employeeType" et
  JOIN "company" c ON c."id" = et."companyId"
  JOIN "companyGroup" cg ON cg."id" = c."companyGroupId"
  JOIN "user" u ON u."id" = cg."ownerId" AND u."active" = true
  JOIN "userToCompany" utc
    ON utc."userId" = cg."ownerId"
   AND utc."companyId" = et."companyId"
   AND utc."role" = 'employee'
  WHERE et."id" = ANY (created_ids)
    AND e."id" = cg."ownerId"
    AND e."companyId" = et."companyId"
    AND e."active" = true;
  GET DIAGNOSTICS moved = ROW_COUNT;
  RAISE NOTICE 'admin-role-per-company: % Admin role(s) created, % owner(s) moved onto one',
    cardinality(created_ids), moved;
END $$;

-- 2. An employee on another company's role moves to the role of the same
--    name in their own company. Skip the employee when the match is the
--    Admin role, a protected role (a renamed admin role keeps its full
--    grants), or when the name matches more than one role: a migration
--    must not create admins, and must not guess. Those stay on the manual list.
DO $$
DECLARE
  moved INT;
BEGIN
  UPDATE "employee" e
  SET "employeeTypeId" = own."id"
  FROM "employeeType" et, "employeeType" own
  WHERE et."id" = e."employeeTypeId"
    AND et."companyId" <> e."companyId"
    AND own."companyId" = e."companyId"
    AND lower(own."name") = lower(et."name")
    AND own."systemType" IS DISTINCT FROM 'Admin'
    AND own."protected" IS NOT TRUE
    AND NOT EXISTS (
      SELECT 1 FROM "employeeType" dup
      WHERE dup."companyId" = e."companyId"
        AND lower(dup."name") = lower(et."name")
        AND dup."id" <> own."id"
    );
  GET DIAGNOSTICS moved = ROW_COUNT;
  -- Each moved person gains the grants of the role they land on.
  RAISE NOTICE 'admin-role-per-company: % employee(s) moved from another company''s role to their own company''s role', moved;
END $$;
