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
