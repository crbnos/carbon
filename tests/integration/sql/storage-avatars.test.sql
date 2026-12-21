-- Who may write another user's avatar photo (20261221155712_person-avatar-uploads.sql).
-- Run from the repository root against an existing local database:
-- pnpm exec oxnode scripts/run-local-accounting-check.ts psql -X -v ON_ERROR_STOP=1 -f tests/integration/sql/storage-avatars.test.sql
-- All fixtures and role changes are confined to the rolled-back transaction.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL "app.sync_in_progress" = 'true';
SET LOCAL statement_timeout = '30s';
-- The Storage API sets this for its deletes; without it storage.protect_delete refuses every one.
SET LOCAL "storage.allow_delete_query" = 'true';

DO $proof$
DECLARE
  group_a text; company_a text; company_b text;
  editor text := gen_random_uuid()::text;    -- Employees Edit and Accounts Edit in A
  person text := gen_random_uuid()::text;    -- employee of A
  plain text := gen_random_uuid()::text;     -- employee of A, no grants
  outsider text := gen_random_uuid()::text;  -- Employees Edit and Accounts Edit in B only
  accounts text := gen_random_uuid()::text;  -- Accounts Edit in A, Employees View
  people text := gen_random_uuid()::text;    -- People Edit in A, Accounts View
  closed text := gen_random_uuid()::text;    -- People and Users Edit in A, but None on Employees
  stranger text := gen_random_uuid()::text;  -- employee of B only
  portal text := gen_random_uuid()::text;    -- customer account in A
  caller text; n int;
BEGIN
  INSERT INTO "companyGroup" (name, "createdBy") VALUES ('Avatars ' || id(), 'system') RETURNING id INTO group_a;
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
    VALUES ('Avatars A', group_a, 'USD', 'America/New_York') RETURNING id INTO company_a;
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
    VALUES ('Avatars B', group_a, 'USD', 'America/New_York') RETURNING id INTO company_b;
  INSERT INTO "user" (id, email)
    SELECT u, u || '@avatars.invalid' FROM unnest(ARRAY[editor, person, plain, outsider, accounts, people, closed, stranger, portal]) u;
  INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES
    (editor, company_a, 'employee'), (person, company_a, 'employee'), (plain, company_a, 'employee'),
    (accounts, company_a, 'employee'), (people, company_a, 'employee'), (closed, company_a, 'employee'),
    (outsider, company_b, 'employee'), (stranger, company_b, 'employee'),
    (portal, company_a, 'customer');
  INSERT INTO permission ("companyId", "userId", module, page, level, "createdBy") VALUES
    (company_a, editor, 'People', 'people.employees', 'Edit', 'system'),
    (company_a, editor, 'Users', 'users.accounts', 'Edit', 'system'),
    (company_b, outsider, 'People', 'people.employees', 'Edit', 'system'),
    (company_b, outsider, 'Users', 'users.accounts', 'Edit', 'system'),
    (company_a, accounts, 'People', 'people.employees', 'View', 'system'),
    (company_a, accounts, 'Users', 'users.accounts', 'Edit', 'system'),
    (company_a, people, 'People', NULL, 'Edit', 'system'),
    (company_a, people, 'Users', 'users.accounts', 'View', 'system'),
    (company_a, closed, 'People', NULL, 'Edit', 'system'),
    (company_a, closed, 'People', 'people.employees', 'None', 'system'),
    (company_a, closed, 'Users', NULL, 'Edit', 'system');
  INSERT INTO storage.objects (bucket_id, name) VALUES
    ('avatars', person || '.png'),
    ('avatars', stranger || '.webp');

  PERFORM set_config('request.path', '/test', true);
  SET LOCAL ROLE authenticated;

  -- Both levels in the person's company: upload, replace, remove.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', editor, 'role', 'authenticated')::text, true);
  INSERT INTO storage.objects (bucket_id, name) VALUES ('avatars', person || '.webp');
  UPDATE storage.objects SET metadata = '{"size": 1}'::jsonb WHERE bucket_id = 'avatars' AND name = person || '.webp';
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'an editor replaces the photo of a user in their company';
  DELETE FROM storage.objects WHERE bucket_id = 'avatars' AND name = person || '.png';
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'an editor removes the replaced photo of a user in their company';

  BEGIN
    UPDATE storage.objects SET name = stranger || '.webp.bak' WHERE bucket_id = 'avatars' AND name = person || '.webp';
    RAISE EXCEPTION 'an editor renamed a photo onto a user outside their company';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- Only the name shape of an avatar upload: "<userId>.<ext>" at the bucket root.
  BEGIN
    INSERT INTO storage.objects (bucket_id, name) VALUES ('avatars', 'folder/' || person || '.webp');
    RAISE EXCEPTION 'an editor wrote a photo inside a folder';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO storage.objects (bucket_id, name) VALUES ('avatars', person || '.webp/x.png');
    RAISE EXCEPTION 'an editor wrote under a folder named after the user';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO storage.objects (bucket_id, name) VALUES ('avatars', person);
    RAISE EXCEPTION 'an editor wrote a photo with no extension';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- A user who shares no company with the caller.
  BEGIN
    INSERT INTO storage.objects (bucket_id, name) VALUES ('avatars', stranger || '.jpg');
    RAISE EXCEPTION 'an editor uploaded a photo for a user in another company';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  DELETE FROM storage.objects WHERE bucket_id = 'avatars' AND name = stranger || '.webp';
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'an editor cannot remove the photo of a user in another company';

  -- A customer account of the caller's company is not an employee.
  BEGIN
    INSERT INTO storage.objects (bucket_id, name) VALUES ('avatars', portal || '.webp');
    RAISE EXCEPTION 'an editor uploaded a photo for a customer account';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- Another bucket is not opened by these policies.
  BEGIN
    INSERT INTO storage.objects (bucket_id, name) VALUES ('feedback', person || '.webp');
    RAISE EXCEPTION 'an editor wrote a user-named file into another bucket';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- An API key's request runs as anon: the policies apply to authenticated only.
  RESET ROLE;
  SET LOCAL ROLE anon;
  BEGIN
    INSERT INTO storage.objects (bucket_id, name) VALUES ('avatars', person || '.jpg');
    RAISE EXCEPTION 'an anon request with an editor''s claims uploaded a photo';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  SET LOCAL ROLE authenticated;

  -- Both levels in another company only.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', outsider, 'role', 'authenticated')::text, true);
  BEGIN
    INSERT INTO storage.objects (bucket_id, name) VALUES ('avatars', person || '.jpg');
    RAISE EXCEPTION 'an editor of another company uploaded a photo for this company''s user';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- One level without the other, a page closed under a module grant, or none:
  -- the save would be refused, so the file must not change either.
  FOREACH caller IN ARRAY ARRAY[accounts, people, closed, plain] LOOP
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', caller, 'role', 'authenticated')::text, true);
    BEGIN
      INSERT INTO storage.objects (bucket_id, name) VALUES ('avatars', person || '.jpg');
      RAISE EXCEPTION 'an employee without both levels uploaded a photo for a coworker';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    UPDATE storage.objects SET metadata = '{"size": 2}'::jsonb WHERE bucket_id = 'avatars' AND name = person || '.webp';
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = 0, 'an employee without both levels cannot replace a coworker''s photo';
    DELETE FROM storage.objects WHERE bucket_id = 'avatars' AND name = person || '.webp';
    GET DIAGNOSTICS n = ROW_COUNT;
    ASSERT n = 0, 'an employee without both levels cannot remove a coworker''s photo';
  END LOOP;

  -- Everyone still manages their own photo.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', plain, 'role', 'authenticated')::text, true);
  INSERT INTO storage.objects (bucket_id, name) VALUES ('avatars', plain || '.webp');
  DELETE FROM storage.objects WHERE bucket_id = 'avatars' AND name = plain || '.webp';
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'an employee still removes their own photo';

  RESET ROLE;
  RAISE NOTICE 'PASS Employees and Accounts editors manage the avatar photos of employees in their companies only';
END
$proof$;

ROLLBACK;
