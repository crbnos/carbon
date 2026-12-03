-- The Console Operator page grants migration (migrations/20261203093351_console-operator-page-grants.sql),
-- run twice over four Console Operator roles: one with the default module grants, one
-- holding Resources at Full and Service at Edit, one whose admin set Dispatches to None,
-- and one whose admin set the Resources and Service modules to None.
-- Run from the repository root as supabase_admin, as CI does:
-- psql "${SUPABASE_DB_URL/postgres:/supabase_admin:}" -X -v ON_ERROR_STOP=1 -f tests/integration/sql/console-operator-page-grants.test.sql
-- All fixtures are confined to the rolled-back transaction.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL "app.sync_in_progress" = 'true';
SET LOCAL statement_timeout = '60s';

CREATE TEMP TABLE fixture (key text PRIMARY KEY, value text NOT NULL) ON COMMIT DROP;

DO $fixtures$
DECLARE
  grp text; company text; role text; key text;
BEGIN
  INSERT INTO "companyGroup" (name, "createdBy") VALUES ('Operator grants ' || id(), 'system') RETURNING id INTO grp;
  -- One Console Operator role per company, so each case is its own company.
  FOREACH key IN ARRAY ARRAY['plain', 'full', 'none', 'off'] LOOP
    INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
      VALUES ('Operator grants ' || key, grp, 'USD', 'America/New_York') RETURNING id INTO company;
    INSERT INTO "group" (id, name, "companyId")
    VALUES ('00000000-0000-' || substring(company, 1, 4) || '-' || substring(company, 5, 4) || '-' || substring(company, 9, 12),
            'Operator grants employees', company)
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO "employeeType" (name, "companyId", "systemType", protected)
      VALUES ('Console Operator', company, 'Console Operator', true) RETURNING id INTO role;
    INSERT INTO fixture VALUES (key, role);
    IF key = 'full' THEN
      INSERT INTO "permission" ("companyId", "employeeTypeId", module, page, level, "createdBy") VALUES
        (company, role, 'Resources', NULL, 'Full', 'system'),
        (company, role, 'Service', NULL, 'Edit', 'system');
    ELSIF key = 'off' THEN
      INSERT INTO "permission" ("companyId", "employeeTypeId", module, page, level, "createdBy") VALUES
        (company, role, 'Resources', NULL, 'None', 'system'),
        (company, role, 'Service', NULL, 'None', 'system');
    ELSE
      INSERT INTO "permission" ("companyId", "employeeTypeId", module, page, level, "createdBy")
        VALUES (company, role, 'Resources', NULL, 'View', 'system');
    END IF;
    IF key = 'none' THEN
      INSERT INTO "permission" ("companyId", "employeeTypeId", module, page, level, "createdBy")
        VALUES (company, role, 'Resources', 'resources.dispatches', 'None', 'system');
    END IF;
  END LOOP;
END
$fixtures$;

\i packages/database/supabase/migrations/20261203093351_console-operator-page-grants.sql
\i packages/database/supabase/migrations/20261203093351_console-operator-page-grants.sql

DO $proof$
DECLARE
  grants text;
BEGIN
  SELECT string_agg(f.key || ':' || p.page || ':' || p.level, ',' ORDER BY f.key, p.page)
    INTO grants
  FROM "permission" p
  JOIN fixture f ON f.value = p."employeeTypeId"
  WHERE p.page IS NOT NULL;

  -- The default role gains both pages once; the Full role gains none (a page row would
  -- lower it); the None choice stays, and Service Jobs is added beside it; modules set
  -- to None stay closed.
  IF grants IS DISTINCT FROM
    'none:resources.dispatches:None,none:service.jobs:Edit,plain:resources.dispatches:Edit,plain:service.jobs:Edit'
  THEN
    RAISE EXCEPTION 'unexpected page grants after two runs: %', grants;
  END IF;
END
$proof$;

ROLLBACK;
