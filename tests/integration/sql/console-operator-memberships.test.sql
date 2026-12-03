-- The console operator membership migration (migrations/20261203093354_console-operator-memberships.sql),
-- run twice over four console operators: one with no membership, one already a member,
-- one deactivated in the company, and one whose user is inactive.
-- Run from the repository root as supabase_admin, as CI does:
-- psql "${SUPABASE_DB_URL/postgres:/supabase_admin:}" -X -v ON_ERROR_STOP=1 -f tests/integration/sql/console-operator-memberships.test.sql
-- All fixtures are confined to the rolled-back transaction.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL "app.sync_in_progress" = 'true';
SET LOCAL statement_timeout = '60s';

CREATE TEMP TABLE fixture (key text PRIMARY KEY, value text NOT NULL) ON COMMIT DROP;

DO $fixtures$
DECLARE
  grp text; company text; role text; operator text; key text;
BEGIN
  INSERT INTO "companyGroup" (name, "createdBy") VALUES ('Operator memberships ' || id(), 'system') RETURNING id INTO grp;
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
    VALUES ('Operator memberships', grp, 'USD', 'America/New_York') RETURNING id INTO company;
  INSERT INTO fixture VALUES ('company', company);
  INSERT INTO "group" (id, name, "companyId")
  VALUES ('00000000-0000-' || substring(company, 1, 4) || '-' || substring(company, 5, 4) || '-' || substring(company, 9, 12),
          'Operator memberships employees', company)
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO "employeeType" (name, "companyId", "systemType", protected)
    VALUES ('Console Operator', company, 'Console Operator', true) RETURNING id INTO role;
  FOREACH key IN ARRAY ARRAY['missing', 'member', 'deactivated', 'inactive'] LOOP
    operator := gen_random_uuid()::text;
    INSERT INTO fixture VALUES (key, operator);
    INSERT INTO "user" (id, email, "isConsoleOperator", active)
      VALUES (operator, operator || '@operators.invalid', true, key <> 'inactive');
    INSERT INTO employee (id, "companyId", "employeeTypeId", active)
      VALUES (operator, company, role, key <> 'deactivated');
    IF key = 'member' THEN
      INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES (operator, company, 'employee');
    END IF;
  END LOOP;
END
$fixtures$;

\i packages/database/supabase/migrations/20261203093354_console-operator-memberships.sql
\i packages/database/supabase/migrations/20261203093354_console-operator-memberships.sql

DO $proof$
DECLARE
  members text;
BEGIN
  SELECT string_agg(f.key || ':' || uc.role, ',' ORDER BY f.key)
    INTO members
  FROM "userToCompany" uc
  JOIN fixture f ON f.value = uc."userId"
  WHERE uc."companyId" = (SELECT value FROM fixture WHERE key = 'company');

  -- The operator with no membership gains one, once; a deactivated operator and an
  -- inactive user stay without.
  IF members IS DISTINCT FROM 'member:employee,missing:employee' THEN
    RAISE EXCEPTION 'unexpected memberships after two runs: %', members;
  END IF;
END
$proof$;

ROLLBACK;
