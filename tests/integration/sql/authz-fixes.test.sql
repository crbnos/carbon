-- Regression tests for the RLS and helper fixes made through packages/database/src/authz.
-- Run from the repository root against an existing local database:
-- pnpm exec oxnode scripts/run-local-accounting-check.ts psql -X -v ON_ERROR_STOP=1 -f tests/integration/sql/authz-fixes.test.sql
-- All fixtures and role changes are confined to the rolled-back transaction.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL "app.sync_in_progress" = 'true';
SET LOCAL statement_timeout = '30s';

-- Evaluates the live policy expression (USING, or WITH CHECK — which an UPDATE without one
-- takes from USING) of one command against a synthetic row, as the current role. Tests a
-- policy without building its whole fixture chain.
CREATE FUNCTION pg_temp.allows(tbl text, command text, clause text, rec jsonb)
RETURNS boolean LANGUAGE plpgsql AS $fn$
DECLARE expr text; ok boolean;
BEGIN
  SELECT CASE clause WHEN 'check' THEN coalesce(with_check, qual) ELSE qual END INTO expr
  FROM pg_policies WHERE schemaname = 'public' AND tablename = tbl AND cmd = command;
  IF expr IS NULL THEN RETURN false; END IF;
  EXECUTE format('SELECT (%s) FROM jsonb_populate_record(NULL::public.%I, $1) AS %I', expr, tbl, tbl)
    INTO ok USING rec;
  RETURN coalesce(ok, false);
END;
$fn$;

CREATE FUNCTION pg_temp.act_as(user_id text) RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', user_id, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.path', '/test', true);
END;
$fn$;

DO $proof$
DECLARE
  group_a text; group_b text; company_a text; company_b text;
  u text := gen_random_uuid()::text;  -- employee of A, several permissions, some naming B
  w text := gen_random_uuid()::text;  -- plain employee of A, no permissions at all
  c text := gen_random_uuid()::text;  -- customer-portal account of A
  v text := gen_random_uuid()::text;  -- employee of B only
  g text := gen_random_uuid()::text;  -- employee of A with Users at Full
  role_type text; other_type text;
  bank text; customer_a text; draft_payment text; posted_payment text;
  note_id text; view_id text; category_a text; category_b text;
  attribute_a text; attribute_b text; attribute_locked text;
  companies text[]; n int; key_id text; plain_type text;
  x text := gen_random_uuid()::text;  -- employee of A with Workflows at Full
  workflow_id text; live_version text; draft_version text; own_workflow text; own_version text;
  adm text := gen_random_uuid()::text;  -- employee of A on its Admin type
  admin_type text;
  hr text := gen_random_uuid()::text;   -- employee of A with Users at Full, not an Admin
  newbie text := gen_random_uuid()::text;
  admin_pick text := gen_random_uuid()::text;
  loc_a text; request_id text; admin_type_b text; plain_type_b text;
BEGIN
  INSERT INTO "companyGroup" (name, "createdBy") VALUES ('Authz A ' || id(), 'system') RETURNING id INTO group_a;
  INSERT INTO "companyGroup" (name, "createdBy") VALUES ('Authz B ' || id(), 'system') RETURNING id INTO group_b;
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
    VALUES ('Authz A', group_a, 'USD', 'America/New_York') RETURNING id INTO company_a;
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
    VALUES ('Authz B', group_b, 'USD', 'America/New_York') RETURNING id INTO company_b;

  INSERT INTO "user" (id, email) VALUES
    (u, u || '@authz.invalid'), (w, w || '@authz.invalid'), (v, v || '@authz.invalid'),
    (c, c || '@authz.invalid');
  INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES
    (u, company_a, 'employee'), (w, company_a, 'employee'), (v, company_b, 'employee'),
    (c, company_a, 'customer');
  INSERT INTO permission ("companyId", "userId", module, level, "createdBy") VALUES
    (company_a, u, 'Users', 'Create', 'system'),
    (company_a, u, 'Resources', 'Edit', 'system'),
    (company_a, u, 'Invoicing', 'Edit', 'system'),
    (company_a, u, 'Documents', 'View', 'system'),
    (company_b, u, 'Documents', 'View', 'system');  -- names a company u is not in

  INSERT INTO account (name, class, "incomeBalance", "isGroup", "companyGroupId", "createdBy")
    VALUES ('Authz bank', 'Asset', 'Balance Sheet', false, group_a, 'system') RETURNING id INTO bank;
  INSERT INTO customer (name, "companyId", "createdBy") VALUES ('Authz customer', company_a, 'system')
    RETURNING id INTO customer_a;
  INSERT INTO payment ("paymentId", "paymentType", "customerId", "paymentDate", "currencyCode", "totalAmount", "bankAccount", "companyId", "createdBy", status)
    VALUES ('AUTHZ-D-' || id(), 'Receipt', customer_a, '2026-09-01', 'USD', 10, bank, company_a, 'system', 'Draft')
    RETURNING id INTO draft_payment;
  INSERT INTO payment ("paymentId", "paymentType", "customerId", "paymentDate", "currencyCode", "totalAmount", "bankAccount", "companyId", "createdBy", status)
    VALUES ('AUTHZ-P-' || id(), 'Receipt', customer_a, '2026-09-01', 'USD', 10, bank, company_a, 'system', 'Posted')
    RETURNING id INTO posted_payment;

  INSERT INTO note ("documentId", note, "companyId", "createdBy") VALUES ('doc', 'hello', company_a, u)
    RETURNING id INTO note_id;
  INSERT INTO "tableView" (name, "table", "companyId", "createdBy") VALUES ('mine', 'item', company_a, u)
    RETURNING id INTO view_id;
  INSERT INTO "userAttributeCategory" (name, "companyId", "createdBy") VALUES ('Skills', company_a, 'system')
    RETURNING id INTO category_a;
  INSERT INTO "userAttributeCategory" (name, "companyId", "createdBy") VALUES ('Skills', company_b, 'system')
    RETURNING id INTO category_b;
  INSERT INTO "userAttribute" (name, "userAttributeCategoryId", "attributeDataTypeId", "canSelfManage", "createdBy")
    VALUES ('Welding', category_a, 1, true, 'system') RETURNING id INTO attribute_a;
  INSERT INTO "userAttribute" (name, "userAttributeCategoryId", "attributeDataTypeId", "canSelfManage", "createdBy")
    VALUES ('Clearance', category_a, 1, false, 'system') RETURNING id INTO attribute_locked;
  INSERT INTO "userAttribute" (name, "userAttributeCategoryId", "attributeDataTypeId", "canSelfManage", "createdBy")
    VALUES ('Welding', category_b, 1, true, 'system') RETURNING id INTO attribute_b;

  -- ── The deprecated permission helpers stay dropped (audit H3, then retired) ──
  -- They admitted customer and supplier portal accounts; nothing may bring them back.
  ASSERT NOT EXISTS (
    SELECT 1 FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace
      AND proname IN ('has_role', 'has_company_permission', 'get_companies_with_permission', 'get_permission_companies',
                      'has_any_company_permission', 'get_my_permission')
  ), 'a deprecated RLS helper exists again';
  RAISE NOTICE 'PASS deprecated permission helpers are gone';
  PERFORM pg_temp.act_as(u);
  SET LOCAL ROLE authenticated;

  -- ── userToCompany: an admin cannot attach another user to their company ──
  BEGIN
    INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES (v, company_a, 'employee');
    RAISE EXCEPTION 'an admin attached another user to their company through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'PASS memberships cannot be written through the API';

  -- ── Owner-only rows: the author edits, but cannot move the row into another company ──
  UPDATE note SET note = 'edited' WHERE id = note_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'the author can still edit their note';
  BEGIN
    -- No WHERE: a filtered UPDATE also checks the new row against the SELECT policy, which
    -- already refuses company B. The unfiltered form meets only the UPDATE policy.
    UPDATE note SET "companyId" = company_b;
    RAISE EXCEPTION 'a note was moved into another company';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE "tableView" SET "companyId" = company_b WHERE id = view_id;
    RAISE EXCEPTION 'a table view was moved into another company';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  ASSERT pg_temp.allows('maintenanceDispatchComment', 'UPDATE', 'check',
    jsonb_build_object('createdBy', u, 'companyId', company_a)),
    'the author can still edit their dispatch comment';
  ASSERT NOT pg_temp.allows('maintenanceDispatchComment', 'UPDATE', 'check',
    jsonb_build_object('createdBy', u, 'companyId', company_b)),
    'a dispatch comment cannot be moved into another company';
  ASSERT NOT pg_temp.allows('maintenanceDispatchComment', 'UPDATE', 'using',
    jsonb_build_object('createdBy', w, 'companyId', company_a)),
    'only the author edits a dispatch comment';
  RAISE NOTICE 'PASS owner-only rows stay in their company';

  -- ── invoiceSettlement: writable while its payment is Draft, not once Posted ──
  ASSERT pg_temp.allows('invoiceSettlement', 'UPDATE', 'using',
    jsonb_build_object('paymentId', draft_payment, 'companyId', company_a)),
    'a settlement of a Draft payment is editable';
  ASSERT NOT pg_temp.allows('invoiceSettlement', 'UPDATE', 'using',
    jsonb_build_object('paymentId', posted_payment, 'companyId', company_a)),
    'a settlement of a Posted payment is not editable';
  RAISE NOTICE 'PASS settlements follow their payment''s status';

  -- ── maintenanceDispatchItemTrackedEntity: resources_update can update ──
  ASSERT pg_temp.allows('maintenanceDispatchItemTrackedEntity', 'UPDATE', 'using',
    jsonb_build_object('companyId', company_a)),
    'resources_update can update a dispatch item''s tracked entity';
  RAISE NOTICE 'PASS maintenance dispatch tracked entities use the resources permission';
  RESET ROLE;

  -- ── userAttributeValue: an employee with no resources permission at all saves their own
  --    value for a self-managed attribute of their own company, and nothing else ──
  PERFORM pg_temp.act_as(w);
  SET LOCAL ROLE authenticated;
  ASSERT (SELECT count(*) FROM "userAttribute" WHERE id = attribute_a) = 1,
    'an employee sees the attributes they manage themselves';
  ASSERT (SELECT count(*) FROM "userAttribute" WHERE id IN (attribute_locked, attribute_b)) = 0,
    'but not other attributes, nor another company''s';
  INSERT INTO "userAttributeValue" ("userAttributeId", "userId", "valueBoolean", "createdBy")
    VALUES (attribute_a, w, true, w);
  BEGIN
    INSERT INTO "userAttributeValue" ("userAttributeId", "userId", "valueBoolean", "createdBy")
      VALUES (attribute_b, w, true, w);
    RAISE EXCEPTION 'a value was attached to another company''s attribute';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO "userAttributeValue" ("userAttributeId", "userId", "valueBoolean", "createdBy")
      VALUES (attribute_locked, w, true, w);
    RAISE EXCEPTION 'a user set their own value for an attribute that is not self-managed';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO "userAttributeValue" ("userAttributeId", "userId", "valueBoolean", "createdBy")
      VALUES (attribute_a, v, true, w);
    RAISE EXCEPTION 'a plain employee set another user''s value';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  ASSERT pg_temp.allows('userAttributeValue', 'DELETE', 'using',
    jsonb_build_object('userAttributeId', attribute_a, 'userId', w)),
    'a user can clear their own self-managed value';
  ASSERT NOT pg_temp.allows('userAttributeValue', 'DELETE', 'using',
    jsonb_build_object('userAttributeId', attribute_a, 'userId', v)),
    'a plain employee cleared another user''s value';
  ASSERT NOT pg_temp.allows('userAttributeValue', 'DELETE', 'using',
    jsonb_build_object('userAttributeId', attribute_locked, 'userId', w)),
    'a user cleared their own value of an attribute that is not self-managed';
  RESET ROLE;
  PERFORM pg_temp.act_as(c);
  SET LOCAL ROLE authenticated;
  BEGIN
    INSERT INTO "userAttributeValue" ("userAttributeId", "userId", "valueBoolean", "createdBy")
      VALUES (attribute_a, c, true, c);
    RAISE EXCEPTION 'a customer-portal account set a self-managed employee attribute';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE NOTICE 'PASS users save and clear their own attribute values, only in their own company';
  RESET ROLE;

  -- ── get_company_id_from_foreign_key: refused as an API endpoint, fine inside a query ──
  PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'anon')::text, true);
  PERFORM set_config('request.path', '/rpc/get_company_id_from_foreign_key', true);
  SET LOCAL ROLE anon;
  BEGIN
    PERFORM get_company_id_from_foreign_key(note_id, 'note');
    RAISE EXCEPTION 'get_company_id_from_foreign_key answered a direct API call';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.path', '/rpc/Get_Company_Id_From_Foreign_Key/', true);
  BEGIN
    PERFORM get_company_id_from_foreign_key(note_id, 'note');
    RAISE EXCEPTION 'get_company_id_from_foreign_key answered a direct API call spelled differently';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  PERFORM set_config('request.path', '/test', true);
  ASSERT get_company_id_from_foreign_key(note_id, 'note') = company_a,
    'inside an ordinary request the helper still resolves the company';
  RAISE NOTICE 'PASS get_company_id_from_foreign_key is not an API endpoint';

  -- ── grants and employee types: an Accounts editor reads them, only the server writes them ──
  INSERT INTO "group" (id, name, "companyId")
  VALUES ('00000000-0000-' || substring(company_a, 1, 4) || '-' || substring(company_a, 5, 4) || '-' || substring(company_a, 9, 12),
          'Authz employees', company_a)
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO "employeeType" (name, "companyId") VALUES ('Authz role', company_a) RETURNING id INTO role_type;
  INSERT INTO "employeeType" (name, "companyId") VALUES ('Authz other role', company_a) RETURNING id INTO other_type;
  INSERT INTO "user" (id, email) VALUES (g, g || '@authz.invalid');
  INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES (g, company_a, 'employee');
  INSERT INTO employee (id, "employeeTypeId", "companyId", active) VALUES
    (g, role_type, company_a, true), (w, role_type, company_a, true);
  INSERT INTO permission ("companyId", "userId", module, level, "createdBy") VALUES
    (company_a, g, 'Users', 'Full', 'system'),
    (company_a, w, 'Parts', 'View', 'system');

  PERFORM pg_temp.act_as(g);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO n FROM permission WHERE "userId" = w AND "companyId" = company_a;
  ASSERT n = 1, 'an Accounts editor still reads a person''s grants';
  BEGIN
    INSERT INTO permission ("companyId", "userId", module, level, "createdBy")
      VALUES (company_a, g, 'Settings', 'Full', g);
    RAISE EXCEPTION 'an Accounts editor wrote a grant through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE permission SET level = 'Full' WHERE "userId" = w AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'an Accounts editor raised a grant through the API';
  DELETE FROM permission WHERE "userId" = w AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'an Accounts editor deleted a grant through the API';
  BEGIN
    UPDATE employee SET "employeeTypeId" = other_type WHERE id = w AND "companyId" = company_a;
    RAISE EXCEPTION 'an Accounts editor moved a person to another employee type through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE employee SET active = true WHERE id = w AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'an Accounts editor still updates an employee''s other columns';
  RESET ROLE;
  UPDATE employee SET "employeeTypeId" = other_type WHERE id = w AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'the server moves a person to another employee type';
  RAISE NOTICE 'PASS grants and employee types are written by the server only';

  -- ── an API key and an employee type's systemType: an editor cannot write them through the API ──
  INSERT INTO permission ("companyId", "userId", module, page, level, "createdBy") VALUES
    (company_a, g, 'Settings', 'settings.apiKeys', 'Full', 'system');
  INSERT INTO "apiKey" (name, "keyHash", "companyId", "createdBy")
    VALUES ('Authz key', 'hash-of-the-real-key', company_a, 'system') RETURNING id INTO key_id;

  PERFORM pg_temp.act_as(g);
  SET LOCAL ROLE authenticated;
  BEGIN
    INSERT INTO "apiKey" (name, "keyHash", "companyId", "createdBy")
      VALUES ('Forged key', 'hash-of-mine', company_a, g);
    RAISE EXCEPTION 'an API Keys editor created a key through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE "apiKey" SET "keyHash" = 'hash-of-mine' WHERE id = key_id AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'an API Keys editor rewrote a key''s hash through the API';
  BEGIN
    INSERT INTO "employeeType" (name, "companyId", "systemType") VALUES ('Forged admin', company_a, 'Admin');
    RAISE EXCEPTION 'an Employee Types editor created an Admin type through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  INSERT INTO "employeeType" (name, "companyId") VALUES ('Authz plain role', company_a) RETURNING id INTO plain_type;
  ASSERT plain_type IS NOT NULL, 'an Employee Types editor still creates a type without a systemType';
  BEGIN
    UPDATE "employeeType" SET "systemType" = 'Admin' WHERE id = role_type AND "companyId" = company_a;
    RAISE EXCEPTION 'an Employee Types editor made a type Admin through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- A rename goes through updateEmployeeType (the server): the API roles hold no UPDATE on name.
  BEGIN
    UPDATE "employeeType" SET name = 'Authz role renamed' WHERE id = role_type AND "companyId" = company_a;
    RAISE EXCEPTION 'an Employee Types editor renamed a type through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE "employeeType" SET "updatedAt" = now() WHERE id = role_type AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'an Employee Types editor still updates a type''s other columns';
  RESET ROLE;

  UPDATE "employeeType" SET name = 'Authz role renamed' WHERE id = role_type AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'the server renames a type';

  UPDATE "apiKey" SET "keyHash" = 'hash-rotated-by-server' WHERE id = key_id AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'the server updates a key';
  UPDATE "employeeType" SET "systemType" = 'Admin' WHERE id = role_type AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'the server sets a type''s systemType';

  PERFORM pg_temp.act_as(g);
  SET LOCAL ROLE authenticated;
  BEGIN
    UPDATE "employeeType" SET "systemType" = NULL WHERE id = role_type AND "companyId" = company_a;
    RAISE EXCEPTION 'an Employee Types editor cleared the Admin type through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE "employeeType" SET name = 'Authz admin renamed' WHERE id = role_type AND "companyId" = company_a;
    RAISE EXCEPTION 'an Employee Types editor renamed the Admin type through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- A key acts as its createdBy with its grants, so only the server writes it.
  ASSERT NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'apiKey' AND cmd <> 'SELECT'
  ), 'apiKey has a write policy';
  ASSERT EXISTS (SELECT 1 FROM "apiKey" WHERE id = key_id), 'an API Keys viewer still lists keys';
  DELETE FROM "apiKey" WHERE id = key_id AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'an API Keys editor deleted a key through the API';
  RESET ROLE;
  RAISE NOTICE 'PASS an API key, a systemType and a type''s name are written by the server only';

  -- ── workflow.ownerId: a workflow runs as its owner, so the API never moves it to someone else ──
  INSERT INTO "user" (id, email) VALUES (x, x || '@authz.invalid');
  INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES (x, company_a, 'employee');
  INSERT INTO employee (id, "employeeTypeId", "companyId", active) VALUES (x, plain_type, company_a, true);
  INSERT INTO permission ("companyId", "userId", module, page, level, "createdBy") VALUES
    (company_a, x, 'Workflows', 'workflows.workflows', 'Full', 'system');
  INSERT INTO workflow (name, "companyId", "ownerId", "createdBy")
    VALUES ('Authz workflow', company_a, x, x) RETURNING id INTO workflow_id;

  PERFORM pg_temp.act_as(x);
  SET LOCAL ROLE authenticated;
  BEGIN
    UPDATE workflow SET "ownerId" = g WHERE id = workflow_id AND "companyId" = company_a;
    RAISE EXCEPTION 'a Workflows editor moved a workflow to another owner through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO workflow (name, "companyId", "ownerId", "createdBy")
      VALUES ('Forged owner', company_a, g, x);
    RAISE EXCEPTION 'a Workflows editor created a workflow owned by someone else through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  INSERT INTO workflow (name, "companyId", "ownerId", "createdBy")
    VALUES ('Authz own workflow', company_a, x, x);
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'a Workflows editor still creates a workflow they own';
  UPDATE workflow SET name = 'Authz workflow renamed' WHERE id = workflow_id AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'an unchanged ownerId does not block the owner''s edit';
  RESET ROLE;

  UPDATE workflow SET "ownerId" = g WHERE id = workflow_id AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'the server moves a workflow to another owner';
  RAISE NOTICE 'PASS a workflow''s owner is set by the server or to its creator only';

  -- ── workflow publish: a run acts as the owner, so only the owner picks what runs ──
  -- workflow_id is now g's; x (Workflows Full) is not its owner.
  INSERT INTO "workflowVersion" ("workflowId", "companyId", "versionNumber", nodes, edges, "createdBy")
    VALUES (workflow_id, company_a, 1,
      '[{"id":"n1","type":"trigger","position":{"x":0,"y":0},"data":{"eventId":"a"}}]', '[]', g)
    RETURNING id INTO live_version;
  INSERT INTO "workflowVersion" ("workflowId", "companyId", "versionNumber", nodes, edges, "createdBy")
    VALUES (workflow_id, company_a, 2, '[]', '[]', x) RETURNING id INTO draft_version;
  UPDATE workflow SET "publishedVersionId" = live_version WHERE id = workflow_id AND "companyId" = company_a;

  PERFORM pg_temp.act_as(x);
  SET LOCAL ROLE authenticated;
  BEGIN
    UPDATE "workflowVersion" SET edges = '[{"id":"e1"}]' WHERE id = live_version AND "companyId" = company_a;
    RAISE EXCEPTION 'a Workflows editor rewrote a published version''s edges through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE "workflowVersion"
      SET nodes = '[{"id":"n1","type":"trigger","position":{"x":0,"y":0},"data":{"eventId":"b"}}]'
      WHERE id = live_version AND "companyId" = company_a;
    RAISE EXCEPTION 'a Workflows editor rewrote a published version''s nodes through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE "workflowVersion"
    SET nodes = '[{"id":"n1","type":"trigger","position":{"x":40,"y":80},"data":{"eventId":"a"}}]'
    WHERE id = live_version AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'a Workflows editor still moves a published version''s nodes';
  UPDATE "workflowVersion" SET edges = '[{"id":"e1"}]' WHERE id = draft_version AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'a Workflows editor still edits a draft version';
  BEGIN
    UPDATE workflow SET "publishedVersionId" = draft_version WHERE id = workflow_id AND "companyId" = company_a;
    RAISE EXCEPTION 'a Workflows editor published someone else''s workflow through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  INSERT INTO workflow (name, "companyId", "ownerId", "createdBy")
    VALUES ('Authz published workflow', company_a, x, x) RETURNING id INTO own_workflow;
  INSERT INTO "workflowVersion" ("workflowId", "companyId", "versionNumber", nodes, edges, "createdBy")
    VALUES (own_workflow, company_a, 1, '[]', '[]', x) RETURNING id INTO own_version;
  UPDATE workflow SET "publishedVersionId" = own_version WHERE id = own_workflow AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'the owner still publishes their own workflow';
  BEGIN
    UPDATE workflow SET "publishedVersionId" = NULL WHERE id = workflow_id AND "companyId" = company_a;
    RAISE EXCEPTION 'a Workflows editor unpublished someone else''s workflow through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE workflow SET "publishedVersionId" = NULL WHERE id = own_workflow AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'the owner still unpublishes their own workflow';
  RESET ROLE;
  SELECT id INTO admin_type FROM "employeeType" WHERE "companyId" = company_a AND "systemType" = 'Admin';
  IF admin_type IS NULL THEN
    INSERT INTO "employeeType" (name, "companyId", "systemType") VALUES ('Authz admin', company_a, 'Admin')
      RETURNING id INTO admin_type;
  END IF;
  INSERT INTO "user" (id, email) VALUES (adm, adm || '@authz.invalid');
  INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES (adm, company_a, 'employee');
  INSERT INTO employee (id, "employeeTypeId", "companyId", active) VALUES (adm, admin_type, company_a, true);
  PERFORM pg_temp.act_as(adm);
  SET LOCAL ROLE authenticated;
  UPDATE workflow SET "publishedVersionId" = NULL WHERE id = workflow_id AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'an Admin still unpublishes someone else''s workflow';
  RESET ROLE;

  UPDATE workflow SET "publishedVersionId" = draft_version WHERE id = workflow_id AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'the server publishes any version';
  UPDATE "workflowVersion" SET edges = '[]' WHERE id = draft_version AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'the server edits a published version';
  RAISE NOTICE 'PASS a workflow is published by its owner or the server, and unpublished by its owner, an Admin or the server';

  -- ── employee on the Admin type: only an Admin adds or removes one, even by delete and re-insert ──
  -- An employee type joins its company's all-employees group, which company_b has no row for yet.
  INSERT INTO "group" (id, name, "companyId") VALUES
    ('00000000-0000-' || substring(company_b, 1, 4) || '-' || substring(company_b, 5, 4) || '-' || substring(company_b, 9, 12), 'Authz B all', company_b)
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO "employeeType" (name, "companyId", "systemType") VALUES ('Authz B admin', company_b, 'Admin')
    RETURNING id INTO admin_type_b;
  INSERT INTO "employeeType" (name, "companyId") VALUES ('Authz B plain', company_b) RETURNING id INTO plain_type_b;
  INSERT INTO "user" (id, email) VALUES (hr, hr || '@authz.invalid'), (newbie, newbie || '@authz.invalid');
  -- hr edits Users in both companies, so RLS alone would let a row move between them.
  INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES (hr, company_a, 'employee'), (hr, company_b, 'employee');
  INSERT INTO employee (id, "employeeTypeId", "companyId", active) VALUES
    (hr, plain_type, company_a, true), (hr, plain_type_b, company_b, true);
  INSERT INTO permission ("companyId", "userId", module, level, "createdBy") VALUES
    (company_a, hr, 'Users', 'Full', 'system'), (company_b, hr, 'Users', 'Full', 'system');

  PERFORM pg_temp.act_as(hr);
  SET LOCAL ROLE authenticated;
  BEGIN
    INSERT INTO employee (id, "employeeTypeId", "companyId", active) VALUES (newbie, admin_type, company_a, false);
    RAISE EXCEPTION 'a Users editor added someone on the Admin type through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM employee WHERE id = adm AND "companyId" = company_a;
    RAISE EXCEPTION 'a Users editor removed an Admin through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE employee SET id = newbie WHERE id = hr AND "companyId" = company_a;
    RAISE EXCEPTION 'a Users editor re-pointed an employee row at another person through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE employee SET "companyId" = company_b WHERE id = hr AND "companyId" = company_a;
    RAISE EXCEPTION 'a Users editor moved an employee row to another company through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO employee (id, "employeeTypeId", "companyId", active) VALUES (newbie, admin_type_b, company_a, false);
    RAISE EXCEPTION 'a Users editor added someone on another company''s type through the API';
  -- The composite key (20261219090001) refuses it, for the API and the server alike.
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  INSERT INTO employee (id, "employeeTypeId", "companyId", active) VALUES (newbie, plain_type, company_a, false);
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'a Users editor still adds someone on another type';
  RESET ROLE;

  -- A delete and re-insert would move a person to any type with no audit, so the API deletes no one.
  PERFORM pg_temp.act_as(hr);
  SET LOCAL ROLE authenticated;
  BEGIN
    DELETE FROM employee WHERE id = newbie AND "companyId" = company_a;
    RAISE EXCEPTION 'a Users editor removed an employee row through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- Moving a type to another company would strip its people; moving the Admin type, every Admin.
  BEGIN
    UPDATE "employeeType" SET "companyId" = company_b WHERE id = plain_type AND "companyId" = company_a;
    RAISE EXCEPTION 'an employee type was moved to another company through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM "employeeType" WHERE id = admin_type AND "companyId" = company_a;
    RAISE EXCEPTION 'a system employee type was deleted through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- The Admin type's group reads Admin-only documents: neither it nor its members are API writes.
  BEGIN
    INSERT INTO membership ("groupId", "memberUserId") VALUES (admin_type, hr);
    RAISE EXCEPTION 'a Users editor joined the Admin type''s group through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE "group" SET "isEmployeeTypeGroup" = false WHERE id = admin_type;
    RAISE EXCEPTION 'a Users editor cleared the Admin type group''s flag through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE "group" SET id = gen_random_uuid()::text WHERE id = admin_type;
    RAISE EXCEPTION 'a Users editor changed the Admin type group''s id through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM "group" WHERE id = admin_type;
    RAISE EXCEPTION 'a Users editor deleted the Admin type''s group through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- A party's or type's id names the group interceptors put members in: re-pointed at the
  -- Admin type's id, a portal account on it would join the Admin type's group.
  RESET ROLE;
  INSERT INTO permission ("companyId", "userId", module, level, "createdBy") VALUES
    (company_a, hr, 'Sales', 'Full', 'system');
  PERFORM pg_temp.act_as(hr);
  SET LOCAL ROLE authenticated;
  BEGIN
    UPDATE customer SET id = admin_type WHERE id = customer_a AND "companyId" = company_a;
    RAISE EXCEPTION 'a Sales editor re-pointed a customer at the Admin type''s id through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- Deactivation runs as the server; an inactive Admin could be re-added on another type.
  BEGIN
    UPDATE employee SET active = false WHERE id = adm AND "companyId" = company_a;
    RAISE EXCEPTION 'a Users editor deactivated an employee row through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM "userToCompany" WHERE "userId" = adm AND "companyId" = company_a;
    RAISE EXCEPTION 'a Users editor removed an Admin from the company through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;

  INSERT INTO "user" (id, email) VALUES (admin_pick, admin_pick || '@authz.invalid');
  PERFORM pg_temp.act_as(adm);
  SET LOCAL ROLE authenticated;
  INSERT INTO employee (id, "employeeTypeId", "companyId", active) VALUES (admin_pick, admin_type, company_a, false);
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'an Admin still adds someone on the Admin type';
  RESET ROLE;
  RAISE NOTICE 'PASS only an Admin makes or removes an Admin, by any row, type, group or membership write';

  -- ── materialRequest: any employee raises an open one; only the server closes it ──
  -- w is a plain employee with no Inventory page; hr has Users only.
  INSERT INTO location (name, "addressLine1", city, "postalCode", "companyId", "createdBy", timezone)
    VALUES ('Authz plant', '1 Main', 'Town', '00000', company_a, 'system', 'UTC') RETURNING id INTO loc_a;
  PERFORM pg_temp.act_as(hr);
  SET LOCAL ROLE authenticated;
  INSERT INTO "materialRequest" ("companyId", "locationId", "createdBy")
    VALUES (company_a, loc_a, hr) RETURNING id INTO request_id;
  ASSERT request_id IS NOT NULL, 'an employee with no Inventory page raises a request and reads it back';
  BEGIN
    INSERT INTO "materialRequest" ("companyId", "locationId", "createdBy") VALUES (company_a, loc_a, adm);
    RAISE EXCEPTION 'an employee raised a request in another user''s name';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO "materialRequest" ("companyId", "locationId", "createdBy", status, "resolvedAt", "deliveredQuantity")
      VALUES (company_a, loc_a, hr, 'Resolved', now(), 5);
    RAISE EXCEPTION 'an employee raised a request already resolved with a delivery';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- Its author included: a delivery is recorded only by the posting that moves the stock.
  UPDATE "materialRequest" SET status = 'Resolved', "resolvedAt" = now(), "deliveredQuantity" = 5
    WHERE id = request_id AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'the author resolved their own request through the API';
  RESET ROLE;
  PERFORM pg_temp.act_as(adm);
  SET LOCAL ROLE authenticated;
  UPDATE "materialRequest" SET status = 'Dismissed', "dismissedReason" = 'x'
    WHERE id = request_id AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'an admin dismissed a request through the API';
  RESET ROLE;
  RAISE NOTICE 'PASS any employee raises an open material request; only the server closes it';

  -- ── workflow.nextRunAt: it fires the published version as the owner, so only the owner or the server moves it ──
  -- workflow_id is g's and published; own_workflow is x's.
  PERFORM pg_temp.act_as(x);
  SET LOCAL ROLE authenticated;
  BEGIN
    UPDATE workflow SET "nextRunAt" = now() WHERE id = workflow_id AND "companyId" = company_a;
    RAISE EXCEPTION 'a Workflows editor moved when someone else''s workflow next runs through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE workflow SET name = 'Authz workflow renamed again' WHERE id = workflow_id AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'an unchanged nextRunAt does not block an editor''s edit';
  UPDATE workflow SET "nextRunAt" = now() WHERE id = own_workflow AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'the owner still moves when their own workflow next runs';
  RESET ROLE;

  UPDATE workflow SET "nextRunAt" = now() WHERE id = workflow_id AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 1, 'the server sets when any workflow next runs';
  RAISE NOTICE 'PASS a workflow''s next run is moved by its owner or the server only';

  -- ── workflowTriggerEvent: a row names the version a run executes as the owner, so only the server writes it ──
  -- draft_version is workflow_id's published version now; live_version is not.
  INSERT INTO "workflowTriggerEvent" ("companyId", "workflowId", "workflowVersionId", "eventId")
    VALUES (company_a, workflow_id, draft_version, 'a');

  PERFORM pg_temp.act_as(x);
  SET LOCAL ROLE authenticated;
  BEGIN
    INSERT INTO "workflowTriggerEvent" ("companyId", "workflowId", "workflowVersionId", "eventId")
      VALUES (company_a, workflow_id, live_version, 'b');
    RAISE EXCEPTION 'a Workflows editor pointed a workflow''s trigger at another version through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  DELETE FROM "workflowTriggerEvent" WHERE "workflowId" = workflow_id AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'a Workflows editor deleted a workflow''s trigger rows through the API';
  SELECT count(*) INTO n FROM "workflowTriggerEvent" WHERE "workflowId" = workflow_id AND "companyId" = company_a;
  ASSERT n = 1, 'a Workflows editor still reads a workflow''s trigger rows';
  RESET ROLE;
  RAISE NOTICE 'PASS a workflow''s trigger rows are written by the server only';
END
$proof$;

ROLLBACK;
