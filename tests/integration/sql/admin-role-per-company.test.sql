-- The Admin role migration (migrations/20261203093346_admin-role-per-company.sql), run twice
-- over a renamed admin role, a company with no "All Employees" group, and stray owners and roles.
-- Run from the repository root as supabase_admin, as CI does (replica mode needs it):
-- psql "${SUPABASE_DB_URL/postgres:/supabase_admin:}" -X -v ON_ERROR_STOP=1 -f tests/integration/sql/admin-role-per-company.test.sql
-- All fixtures are confined to the rolled-back transaction.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL "app.sync_in_progress" = 'true';
SET LOCAL statement_timeout = '60s';

CREATE TEMP TABLE fixture (key text PRIMARY KEY, value text NOT NULL) ON COMMIT DROP;

DO $fixtures$
DECLARE
  grp text; company text; renamed text;
  owner text := gen_random_uuid()::text;   -- the company group owner, on the renamed role
  member text := gen_random_uuid()::text;  -- another person on the renamed role
  elimination text;                        -- a company with no All Employees group
  other text;                              -- a second company of the group
  other_sales text;                        -- its own role, named like a role of the first company
  sales text;
  to_sales text := gen_random_uuid()::text;  -- on the first company's Sales role, employed in the other
  to_owners text := gen_random_uuid()::text; -- on the first company's renamed admin role, employed in the other
  other_owners text;
  planner text;                              -- a first-company role whose name matches two roles of the other
  to_planner text := gen_random_uuid()::text;  -- on it, employed in the other
  other_admin text;
  to_admin text := gen_random_uuid()::text;  -- on the other company's Admin role, employed in the first
  variant text;                              -- an owner who is not an active employee, three ways
  v_owner text; v_group text; v_company text; v_renamed text;
BEGIN
  INSERT INTO "user" (id, email) VALUES
    (owner, owner || '@authz.invalid'),
    (member, member || '@authz.invalid'),
    (to_sales, to_sales || '@authz.invalid'),
    (to_owners, to_owners || '@authz.invalid'),
    (to_planner, to_planner || '@authz.invalid'),
    (to_admin, to_admin || '@authz.invalid');
  INSERT INTO "companyGroup" (name, "ownerId") VALUES ('Admin role ' || id(), owner) RETURNING id INTO grp;
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
    VALUES ('Admin role renamed', grp, 'USD', 'America/New_York') RETURNING id INTO company;
  INSERT INTO "group" (id, name, "companyId")
    VALUES ('00000000-0000-' || substring(company, 1, 4) || '-' || substring(company, 5, 4) || '-' || substring(company, 9, 12),
            'All Employees', company);
  -- The renamed admin role: no systemType.
  INSERT INTO "employeeType" (name, "companyId", protected) VALUES ('Owners', company, true) RETURNING id INTO renamed;
  -- The insert interceptor puts each employee in the role's group.
  INSERT INTO employee (id, "companyId", "employeeTypeId", active) VALUES
    (owner, company, renamed, true),
    (member, company, renamed, true);
  INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES
    (owner, company, 'employee'),
    (member, company, 'employee');

  -- An elimination entity: no All Employees group, no people, no roles.
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone, "isEliminationEntity")
    VALUES ('Admin role elimination', grp, 'USD', 'America/New_York', true) RETURNING id INTO elimination;

  -- A second company with its own Sales role and its own renamed admin role, both protected
  -- the way a pre-backfill admin role was.
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
    VALUES ('Admin role other', grp, 'USD', 'America/New_York') RETURNING id INTO other;
  INSERT INTO "group" (id, name, "companyId")
    VALUES ('00000000-0000-' || substring(other, 1, 4) || '-' || substring(other, 5, 4) || '-' || substring(other, 9, 12),
            'All Employees', other);
  INSERT INTO "employeeType" (name, "companyId", "systemType", protected) VALUES ('Admin', other, 'Admin', true)
    RETURNING id INTO other_admin;
  INSERT INTO "employeeType" (name, "companyId") VALUES ('Sales', other) RETURNING id INTO other_sales;
  INSERT INTO "employeeType" (name, "companyId", protected) VALUES ('Owners', other, true) RETURNING id INTO other_owners;
  INSERT INTO "employeeType" (name, "companyId") VALUES ('Planner', other), ('PLANNER', other);
  INSERT INTO "employeeType" (name, "companyId") VALUES ('Sales', company) RETURNING id INTO sales;
  INSERT INTO "employeeType" (name, "companyId") VALUES ('Planner', company) RETURNING id INTO planner;
  -- People left on another company's role. The composite FK (20261203093347) refuses
  -- that now; replica mode writes the rows production had before it.
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO employee (id, "companyId", "employeeTypeId", active) VALUES
    (to_sales, other, sales, true),
    (to_owners, other, renamed, true),
    (to_planner, other, planner, true),
    (to_admin, company, other_admin, true);
  PERFORM set_config('session_replication_role', 'origin', true);

  -- A group owner on a renamed admin role who is not an active employee of the company:
  -- an inactive user, no membership row, or an inactive employee row.
  FOREACH variant IN ARRAY ARRAY['user', 'membership', 'employee'] LOOP
    v_owner := gen_random_uuid()::text;
    INSERT INTO "user" (id, email, active) VALUES (v_owner, v_owner || '@authz.invalid', variant <> 'user');
    INSERT INTO "companyGroup" (name, "ownerId") VALUES ('Admin role ' || variant || ' ' || id(), v_owner) RETURNING id INTO v_group;
    INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
      VALUES ('Admin role inactive ' || variant, v_group, 'USD', 'America/New_York') RETURNING id INTO v_company;
    INSERT INTO "group" (id, name, "companyId")
      VALUES ('00000000-0000-' || substring(v_company, 1, 4) || '-' || substring(v_company, 5, 4) || '-' || substring(v_company, 9, 12),
              'All Employees', v_company);
    INSERT INTO "employeeType" (name, "companyId", protected) VALUES ('Owners', v_company, true) RETURNING id INTO v_renamed;
    INSERT INTO employee (id, "companyId", "employeeTypeId", active) VALUES (v_owner, v_company, v_renamed, variant <> 'employee');
    IF variant <> 'membership' THEN
      INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES (v_owner, v_company, 'employee');
    END IF;
    INSERT INTO fixture VALUES
      ('inactive_' || variant || '_company', v_company), ('inactive_' || variant || '_owner', v_owner),
      ('inactive_' || variant || '_renamed', v_renamed);
  END LOOP;

  INSERT INTO fixture VALUES
    ('company', company), ('renamed', renamed), ('owner', owner), ('member', member),
    ('elimination', elimination), ('other', other), ('other_sales', other_sales),
    ('to_sales', to_sales), ('to_owners', to_owners), ('planner', planner),
    ('to_planner', to_planner), ('other_admin', other_admin), ('to_admin', to_admin);
END
$fixtures$;

\i packages/database/supabase/migrations/20261203093346_admin-role-per-company.sql

DO $first_run$
DECLARE
  company text := (SELECT value FROM fixture WHERE key = 'company');
  renamed text := (SELECT value FROM fixture WHERE key = 'renamed');
  owner text := (SELECT value FROM fixture WHERE key = 'owner');
  member text := (SELECT value FROM fixture WHERE key = 'member');
  admin text;
  n int;
BEGIN
  SELECT count(*) INTO n FROM "employeeType" WHERE "companyId" = company AND "systemType" = 'Admin';
  IF n <> 1 THEN RAISE EXCEPTION 'the company must have one Admin role, has %', n; END IF;
  SELECT id INTO admin FROM "employeeType"
  WHERE "companyId" = company AND "systemType" = 'Admin' AND name = 'Admin' AND protected;
  IF admin IS NULL THEN RAISE EXCEPTION 'the Admin role must be named Admin and protected'; END IF;

  IF NOT EXISTS (SELECT 1 FROM "group" WHERE id = admin AND "companyId" = company AND "isEmployeeTypeGroup") THEN
    RAISE EXCEPTION 'the Admin role must have its group';
  END IF;

  IF (SELECT "employeeTypeId" FROM employee WHERE id = owner AND "companyId" = company) IS DISTINCT FROM admin THEN
    RAISE EXCEPTION 'the group owner must move onto the Admin role';
  END IF;
  SELECT count(*) INTO n FROM membership WHERE "memberUserId" = owner AND "groupId" IN (admin, renamed);
  IF n <> 1 OR NOT EXISTS (SELECT 1 FROM membership WHERE "memberUserId" = owner AND "groupId" = admin) THEN
    RAISE EXCEPTION 'the owner must be in the Admin group only, not the renamed role''s group';
  END IF;

  -- The renamed role stays a normal role, with its other members.
  IF (SELECT "employeeTypeId" FROM employee WHERE id = member AND "companyId" = company) IS DISTINCT FROM renamed THEN
    RAISE EXCEPTION 'a person who is not the owner must stay on the renamed role';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM membership WHERE "memberUserId" = member AND "groupId" = renamed) THEN
    RAISE EXCEPTION 'the other person must stay in the renamed role''s group';
  END IF;

  -- A company with no All Employees group gets no Admin role, and the migration does not fail.
  IF EXISTS (SELECT 1 FROM "employeeType" WHERE "companyId" = (SELECT value FROM fixture WHERE key = 'elimination')) THEN
    RAISE EXCEPTION 'an elimination entity must get no role';
  END IF;

  -- A person on another company's role moves to the same-named role of their own company.
  IF (SELECT "employeeTypeId" FROM employee
      WHERE id = (SELECT value FROM fixture WHERE key = 'to_sales')
        AND "companyId" = (SELECT value FROM fixture WHERE key = 'other'))
     IS DISTINCT FROM (SELECT value FROM fixture WHERE key = 'other_sales') THEN
    RAISE EXCEPTION 'a person on a foreign Sales role must move to their own company''s Sales role';
  END IF;
  -- Never onto a protected role: a renamed admin role keeps its full grants.
  IF (SELECT "employeeTypeId" FROM employee
      WHERE id = (SELECT value FROM fixture WHERE key = 'to_owners')
        AND "companyId" = (SELECT value FROM fixture WHERE key = 'other'))
     IS DISTINCT FROM renamed THEN
    RAISE EXCEPTION 'a person must not move onto a protected role of their own company';
  END IF;

  -- A name that matches two roles of the person's company moves nobody: no guessing.
  IF (SELECT "employeeTypeId" FROM employee
      WHERE id = (SELECT value FROM fixture WHERE key = 'to_planner')
        AND "companyId" = (SELECT value FROM fixture WHERE key = 'other'))
     IS DISTINCT FROM (SELECT value FROM fixture WHERE key = 'planner') THEN
    RAISE EXCEPTION 'a role name that matches two roles must move nobody';
  END IF;
  -- A person on another company's Admin role is never moved: the match would be the Admin role.
  IF (SELECT "employeeTypeId" FROM employee
      WHERE id = (SELECT value FROM fixture WHERE key = 'to_admin') AND "companyId" = company)
     IS DISTINCT FROM (SELECT value FROM fixture WHERE key = 'other_admin') THEN
    RAISE EXCEPTION 'a person on another company''s Admin role must not be moved';
  END IF;

  -- An owner who is not an active employee gets the company an Admin role and is not moved onto it.
  FOR n IN 1..3 LOOP
    DECLARE
      variant text := (ARRAY['user', 'membership', 'employee'])[n];
      v_company text := (SELECT value FROM fixture WHERE key = 'inactive_' || variant || '_company');
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM "employeeType" WHERE "companyId" = v_company AND "systemType" = 'Admin') THEN
        RAISE EXCEPTION 'a company whose owner is not active (%) must still get an Admin role', variant;
      END IF;
      IF (SELECT "employeeTypeId" FROM employee
          WHERE id = (SELECT value FROM fixture WHERE key = 'inactive_' || variant || '_owner') AND "companyId" = v_company)
         IS DISTINCT FROM (SELECT value FROM fixture WHERE key = 'inactive_' || variant || '_renamed') THEN
        RAISE EXCEPTION 'an owner who is not active (%) must not move onto the Admin role', variant;
      END IF;
    END;
  END LOOP;

  -- An admin moves the owner back before a replay.
  UPDATE employee SET "employeeTypeId" = renamed WHERE id = owner AND "companyId" = company;
END
$first_run$;

-- A replay creates nothing, so it moves nobody.
\i packages/database/supabase/migrations/20261203093346_admin-role-per-company.sql

DO $replay$
DECLARE
  company text := (SELECT value FROM fixture WHERE key = 'company');
  renamed text := (SELECT value FROM fixture WHERE key = 'renamed');
  owner text := (SELECT value FROM fixture WHERE key = 'owner');
  n int;
BEGIN
  SELECT count(*) INTO n FROM "employeeType" WHERE "companyId" = company AND "systemType" = 'Admin';
  IF n <> 1 THEN RAISE EXCEPTION 'a replay must not create a second Admin role, found %', n; END IF;
  IF (SELECT "employeeTypeId" FROM employee WHERE id = owner AND "companyId" = company) IS DISTINCT FROM renamed THEN
    RAISE EXCEPTION 'a replay must not move the owner again';
  END IF;
END
$replay$;

ROLLBACK;
