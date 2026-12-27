-- telemetry: the usage report (20261225100500_telemetry.sql). It ships dormant,
-- validates against its format's JSON Schema at both levels, keeps one hash per
-- person, never sends a part number, honours what is switched off, never sends a
-- day it was off or a sandbox company, lets only the app's server change a company's level, refuses
-- bad periods and callers, and reads exactly the tables and fields
-- catalogue.json lists.
-- Run from the repository root against an existing local database, as
-- supabase_admin (crbn test does):
-- psql "$SUPABASE_DB_URL" -X -v ON_ERROR_STOP=1 -f tests/integration/sql/telemetry.test.sql
-- All fixtures are confined to the rolled-back transaction.
\set ON_ERROR_STOP on
\set format_schema `cat packages/database/src/telemetry/usage-report.schema.json`
\set catalogue `cat packages/database/src/telemetry/catalogue.json`
BEGIN;
SET LOCAL statement_timeout = '120s';
CREATE TEMP TABLE telemetry_files ON COMMIT DROP AS
  SELECT :'format_schema'::json AS format_schema, :'catalogue'::jsonb AS catalogue;

DO $proof$
DECLARE
  schema json := (SELECT format_schema FROM telemetry_files);
  day date := (now() AT TIME ZONE 'UTC')::date - 2;
  at timestamptz := (((now() AT TIME ZONE 'UTC')::date - 2) + time '10:00') AT TIME ZONE 'UTC';
  group_id text;
  co text;
  off_co text;
  maker text := 'telemetry-test-maker';
  staff text := 'telemetry-test-staff';
  member text := 'telemetry-test-member';
  leaver text := 'telemetry-test-leaver';
  buyer text := 'telemetry-test-buyer';
  link_id text;
  r jsonb;
  named jsonb;
  other_co text;
  maker_hash text;
  part_hash text;
  api_role text;
  missed text;
BEGIN
  ASSERT (SELECT pg_get_expr(d.adbin, d.adrelid) FROM pg_attrdef d
           JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
          WHERE d.adrelid = 'telemetry.instance'::regclass AND a.attname = 'level') = '''off''::text',
    'a new instance starts off';
  RAISE NOTICE 'PASS the instance level defaults to off';

  -- A company with a maker who created an item, a Carbon staff member who
  -- changed it, and a member who did nothing, all two days ago.
  PERFORM set_config('session_replication_role', 'replica', true);
  DELETE FROM telemetry.exclusion;
  DELETE FROM telemetry.off_period;
  UPDATE telemetry.instance SET "level" = 'off';
  INSERT INTO "companyGroup" (name, "createdBy") VALUES ('Telemetry ' || id(), 'system')
    RETURNING id INTO group_id;
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
    VALUES ('Telemetry test', group_id, 'USD', 'Europe/Berlin') RETURNING id INTO co;
  INSERT INTO "user" (id, email, "firstName", "lastName") VALUES
    (maker, 'maker@example.invalid', 'Mia', 'Maker'),
    (staff, 'staff@carbon.ms', 'Sam', 'Staff'),
    (member, 'member@example.invalid', 'Max', 'Member'),
    (leaver, 'leaver@example.invalid', 'Lee', 'Leaver'),
    (buyer, 'buyer@example.invalid', 'Bea', 'Buyer');
  INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES
    (maker, co, 'employee'), (staff, co, 'employee'), (member, co, 'employee'),
    (buyer, co, 'customer');
  -- The maker has left: the employee row stays, inactive.
  INSERT INTO employee (id, "employeeTypeId", "companyId", active) VALUES
    (maker, 'telemetry-test-type', co, false), (staff, 'telemetry-test-type', co, true),
    (member, 'telemetry-test-type', co, true);
  INSERT INTO item (id, "readableId", name, type, "itemTrackingType", "companyId",
      "createdBy", "createdAt", "updatedBy", "updatedAt")
    VALUES ('telemetry-test-item', 'TEL-1', 'Telemetry test part', 'Part', 'Inventory', co,
      maker, at, staff, at + interval '2 hours');
  -- The part row's id is the part number, as the app writes it.
  INSERT INTO part (id, "companyId", "createdBy", "createdAt", "updatedBy", "updatedAt")
    VALUES ('TEL-PART-1', co, maker, at, staff, at + interval '2 hours');
  -- A customer's buyer, in their portal, opened a shared quote.
  INSERT INTO "externalLink" ("companyId", "documentType", "documentId", "createdAt")
    VALUES (co, 'Quote', 'telemetry-test-quote', at) RETURNING id INTO link_id;
  PERFORM set_config('session_replication_role', 'origin', true);

  PERFORM telemetry.set_level('off');
  ASSERT telemetry.report(co, day, day) IS NULL, 'level off sends nothing';
  ASSERT NOT EXISTS (SELECT 1 FROM telemetry.companies() WHERE "companyId" = co),
    'level off lists no company';
  RAISE NOTICE 'PASS level off sends nothing';

  PERFORM telemetry.set_level('anonymous', 'cloud');
  r := telemetry.report(co, day, day);
  ASSERT extensions.json_matches_schema(schema, r::json),
    'an anonymized report matches the format''s JSON Schema';
  ASSERT r->>'mode' = 'anonymized' AND r->>'level' = 'anonymous' AND r->>'environment' = 'cloud',
    'level anonymous gives an anonymized report stamped with the environment';
  ASSERT position(maker IN r::text) = 0 AND position(staff IN r::text) = 0
     AND position('example.invalid' IN r::text) = 0 AND position('Maker' IN r::text) = 0,
    'an anonymized report holds no user id, email or name';
  maker_hash := (SELECT e->>'by' FROM jsonb_array_elements(r->'created') e WHERE e->>'table' = 'item');
  ASSERT maker_hash ~ '^[0-9a-f]{16}$', 'the creator is a 16-character hash';
  ASSERT (SELECT count(*) FROM jsonb_array_elements(r->'created') e
           WHERE e->>'table' = 'item' AND e->>'type' = 'Part' AND e->>'id' = 'telemetry-test-item') = 1,
    'the created item is listed with its type';
  ASSERT (SELECT count(*) FROM jsonb_array_elements(r->'changed') e
           WHERE e->>'table' = 'item' AND e->>'by' <> maker_hash) = 1,
    'the change is listed with the staff member''s hash';
  ASSERT (SELECT (e->>'staff')::boolean FROM jsonb_array_elements(r->'people') e
           WHERE e->>'hash' = (SELECT c->>'by' FROM jsonb_array_elements(r->'changed') c LIMIT 1)),
    'a carbon.ms address marks the person as staff';
  ASSERT jsonb_array_length(r->'people') = 3, 'the three employees are people, the customer''s buyer is not';
  ASSERT (r->'counts'->>'created')::int = jsonb_array_length(r->'created'), 'counts match the lists';
  RAISE NOTICE 'PASS level anonymous: valid, no identities, one hash per person';

  ASSERT position('TEL-PART-1' IN r::text) = 0, 'a report holds no part number';
  part_hash := (SELECT e->>'id' FROM jsonb_array_elements(r->'created') e WHERE e->>'table' = 'part');
  ASSERT part_hash ~ '^[0-9a-f]{16}$', 'a created part is listed under a record hash';
  ASSERT (SELECT e->>'id' FROM jsonb_array_elements(r->'changed') e WHERE e->>'table' = 'part') = part_hash,
    'its change carries the same hash';
  ASSERT (SELECT e->>'id' FROM jsonb_array_elements(telemetry.report(co, day - 1, day)->'created') e
           WHERE e->>'table' = 'part') = part_hash,
    'and so does another report';
  ASSERT position(link_id IN r::text) = 0
     AND (SELECT e->>'id' ~ '^[0-9a-f]{16}$' FROM jsonb_array_elements(r->'created') e
           WHERE e->>'table' = 'externalLink'),
    'a public link is listed, not given away';
  -- Every item type's own table is keyed by part number.
  SELECT string_agg(d.tbl, ', ') INTO missed
  FROM telemetry.discovered_tables() d
  JOIN unnest(enum_range(NULL::"itemType")) t(label) ON lower(t.label::text) = lower(d.tbl)
  WHERE NOT d.private_id;
  ASSERT missed IS NULL, format('item-type tables whose id is sent as typed: %s', missed);
  -- An id with no default comes from the app: a part number, unless it is
  -- another row's id.
  SELECT string_agg(d.tbl, ', ') INTO missed
  FROM telemetry.discovered_tables() d
  JOIN pg_attribute a ON a.attrelid = format('public.%I', d.tbl)::regclass AND a.attname = 'id'
  WHERE NOT d.private_id AND NOT a.atthasdef
    AND NOT EXISTS (SELECT 1 FROM pg_constraint c
                     WHERE c.conrelid = a.attrelid AND c.contype = 'f' AND a.attnum = ANY(c.conkey));
  ASSERT missed IS NULL, format('tables whose id the app supplies, sent as typed: %s', missed);
  -- A table keyed by its user would send the user's id.
  SELECT string_agg(d.tbl, ', ') INTO missed
  FROM telemetry.discovered_tables() d
  JOIN pg_attribute a ON a.attrelid = format('public.%I', d.tbl)::regclass AND a.attname = 'id'
  WHERE NOT d.private_id AND EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = a.attrelid AND c.contype = 'f' AND a.attnum = ANY(c.conkey)
       AND c.confrelid = 'public."user"'::regclass);
  ASSERT missed IS NULL, format('tables whose id is a user''s, sent as it is: %s', missed);
  RAISE NOTICE 'PASS part numbers and public links leave only as record hashes';

  -- A SET clause stops the planner inlining them, and auto_explain can then log
  -- every call with the key as a parameter.
  ASSERT (SELECT count(*) = 2 AND bool_and(proconfig IS NULL) FROM pg_proc
           WHERE pronamespace = 'telemetry'::regnamespace AND proname IN ('person_hash', 'record_hash')),
    'the hash functions can be inlined';
  RAISE NOTICE 'PASS the hash key is never a statement''s parameter';

  UPDATE company SET "usageReportLevel" = 'on',
      "usageReportLevelAt" = '2000-01-01', "usageReportLevelBy" = maker
    WHERE id = co;
  ASSERT (SELECT "usageReportLevelAt" > now() - interval '1 minute' AND "usageReportLevelBy" IS NULL
            FROM company WHERE id = co),
    'the trigger stamps the level change and ignores a stamp written directly';
  r := telemetry.report(co, day, day);
  ASSERT r->>'mode' = 'anonymized', 'a company at on stays anonymized while the instance is anonymous';
  PERFORM telemetry.set_level('on');
  named := telemetry.report(co, day, day);
  ASSERT extensions.json_matches_schema(schema, named::json),
    'a named report matches the format''s JSON Schema';
  ASSERT named->>'mode' = 'named' AND named->>'named_since' = (now() AT TIME ZONE 'UTC')::date::text,
    'instance and company at on give a named report from the day of the change';
  ASSERT (SELECT e->>'name' = 'Mia Maker' AND e->>'email' = 'maker@example.invalid'
            FROM jsonb_array_elements(named->'people') e WHERE e->>'hash' = maker_hash),
    'a named report adds the name and email to the same hash';
  -- The buyer changes a record, as a portal does.
  UPDATE item SET "updatedBy" = buyer WHERE id = 'telemetry-test-item';
  named := telemetry.report(co, day, day);
  ASSERT jsonb_array_length(named->'people') = 4
     AND position('buyer@example.invalid' IN named::text) = 0 AND position('Buyer' IN named::text) = 0,
    'a customer''s person who changed a record is a hash, never a name';
  UPDATE item SET "updatedBy" = staff, "updatedAt" = at + interval '2 hours' WHERE id = 'telemetry-test-item';
  -- The maker also works in a company that leaves names out.
  PERFORM set_config('session_replication_role', 'replica', true);
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
    VALUES ('Telemetry test, other', group_id, 'USD', 'UTC') RETURNING id INTO other_co;
  INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES (maker, other_co, 'employee');
  INSERT INTO part (id, "companyId", "createdBy", "createdAt") VALUES ('TEL-PART-1', other_co, maker, at);
  PERFORM set_config('session_replication_role', 'origin', true);
  r := telemetry.report(other_co, day, day);
  ASSERT jsonb_array_length(r->'people') = 1 AND position(maker_hash IN r::text) = 0
     AND position(part_hash IN r::text) = 0,
    'a person or a part number in two companies cannot be matched between their reports';
  ASSERT r->>'hash_set' = named->>'hash_set', 'one instance has one key';
  DELETE FROM company WHERE id = other_co;
  RAISE NOTICE 'PASS level on: valid, names under the same hash, for employees only';

  -- The app's server (service_role) names the person who changed the level.
  EXECUTE 'SET LOCAL ROLE service_role';
  UPDATE company SET "usageReportLevel" = 'anonymous', "usageReportLevelBy" = maker
    WHERE id = co;
  EXECUTE 'RESET ROLE';
  ASSERT (SELECT "usageReportLevelBy" = maker FROM company WHERE id = co),
    'the server''s write names the person';
  ASSERT telemetry.report(co, day, day)->>'mode' = 'anonymized',
    'back at anonymous, the next report holds no names';
  EXECUTE 'SET LOCAL ROLE service_role';
  UPDATE company SET "usageReportLevel" = 'anonymous', "usageReportLevelBy" = staff
    WHERE id = co;
  EXECUTE 'RESET ROLE';
  ASSERT (SELECT "usageReportLevelBy" = maker FROM company WHERE id = co),
    'a write that leaves the level alone keeps the stamp';
  -- A deleted person leaves the stamp, not a dangling id.
  EXECUTE 'SET LOCAL ROLE service_role';
  UPDATE company SET "usageReportLevel" = 'on', "usageReportLevelBy" = leaver WHERE id = co;
  EXECUTE 'RESET ROLE';
  DELETE FROM "user" WHERE id = leaver;
  ASSERT (SELECT "usageReportLevelBy" IS NULL AND "usageReportLevelAt" IS NOT NULL AND "usageReportLevel" = 'on'
            FROM company WHERE id = co),
    'deleting the person who changed the level clears them and keeps the level';
  EXECUTE 'SET LOCAL ROLE service_role';
  UPDATE company SET "usageReportLevel" = 'anonymous', "usageReportLevelBy" = maker WHERE id = co;
  EXECUTE 'RESET ROLE';
  -- RLS would hide the row from these roles, so it is off while the guard is
  -- tried on a row they can write.
  ALTER TABLE company DISABLE ROW LEVEL SECURITY;
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', api_role);
    BEGIN
      UPDATE company SET "usageReportLevel" = 'on' WHERE id = co;
      RAISE EXCEPTION '% changed the level', api_role;
    EXCEPTION WHEN insufficient_privilege THEN
      ASSERT SQLERRM LIKE 'The usage report level can only be changed%', SQLERRM;
    END;
    UPDATE company SET "usageReportLevelBy" = NULL WHERE id = co;
    EXECUTE 'RESET ROLE';
    ASSERT (SELECT "usageReportLevelBy" = maker FROM company WHERE id = co),
      format('%s cleared who changed the level', api_role);
  END LOOP;
  ALTER TABLE company ENABLE ROW LEVEL SECURITY;
  RAISE NOTICE 'PASS only the app''s server changes a company''s level, and the stamp names the person';

  -- Off for part of a day: that day is never sent, the days around it are.
  UPDATE company SET "usageReportLevel" = 'off' WHERE id = co;
  ASSERT telemetry.report(co, day, day) IS NULL
     AND NOT EXISTS (SELECT 1 FROM telemetry.companies() WHERE "companyId" = co),
    'a company switched off is not reported or listed';
  UPDATE company SET "usageReportLevel" = 'anonymous' WHERE id = co;
  ASSERT (SELECT count(*) = 1 AND bool_and("onAt" IS NOT NULL)
            FROM telemetry.off_period WHERE "companyId" = co),
    'switching a company off and back on records one period';
  UPDATE telemetry.off_period SET "offAt" = at, "onAt" = at + interval '1 hour' WHERE "companyId" = co;
  ASSERT telemetry.report(co, day, day) IS NULL, 'a day it was off is not sent once it is back on';
  ASSERT telemetry.report(co, day - 1, day) IS NULL, 'nor is a period that holds it';
  ASSERT telemetry.report(co, day - 1, day - 1) IS NOT NULL
     AND telemetry.report(co, day + 1, day + 1) IS NOT NULL,
    'the days before and after it are';
  ASSERT NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(telemetry.report(co, day + 1, day + 1)->'census') e
       WHERE e->>'day' = day::text),
    'a later report does not count what was created that day';
  -- Midnight belongs to the day it starts.
  UPDATE telemetry.off_period SET "offAt" = (day - 1)::timestamp AT TIME ZONE 'UTC',
      "onAt" = day::timestamp AT TIME ZONE 'UTC' WHERE "companyId" = co;
  ASSERT telemetry.report(co, day - 1, day - 1) IS NULL AND telemetry.report(co, day, day) IS NOT NULL
     AND telemetry.report(co, day - 2, day - 2) IS NOT NULL,
    'a period from midnight to midnight holds back one day';
  ASSERT EXISTS (
      SELECT 1 FROM jsonb_array_elements(telemetry.report(co, day, day)->'census') e
       WHERE e->>'day' = day::text),
    'and the counts hold the day after it';
  DELETE FROM telemetry.off_period WHERE "companyId" = co;
  -- The only trigger a company's creation needs here.
  ALTER TABLE company DISABLE TRIGGER USER;
  ALTER TABLE company ENABLE TRIGGER "company_usageReportLevel_off";
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone, "usageReportLevel")
    VALUES ('Telemetry test, off', group_id, 'USD', 'Europe/Berlin', 'off') RETURNING id INTO off_co;
  ASSERT (SELECT count(*) = 1 AND bool_and("onAt" IS NULL) FROM telemetry.off_period WHERE "companyId" = off_co),
    'a company created switched off has a period too';
  DELETE FROM company WHERE id = off_co;
  ALTER TABLE company ENABLE TRIGGER USER;
  ASSERT NOT EXISTS (SELECT 1 FROM telemetry.off_period), 'a deleted company leaves no period';

  UPDATE company SET "isSandbox" = true WHERE id = co;
  ASSERT telemetry.report(co, day, day) IS NULL
     AND NOT EXISTS (SELECT 1 FROM telemetry.companies() WHERE "companyId" = co),
    'a sandbox company is not reported or listed';
  UPDATE company SET "isSandbox" = false WHERE id = co;
  ASSERT telemetry.report(co, day, day) IS NOT NULL, 'a company that is no sandbox is';
  ASSERT (SELECT count(*) = 1 AND bool_and("offAt" = now() AND "onAt" IS NOT NULL)
            FROM telemetry.off_period WHERE "companyId" = co),
    'the time it was a sandbox is one closed period, and its history before that stays';
  UPDATE telemetry.off_period SET "offAt" = at, "onAt" = at + interval '1 hour';
  ASSERT telemetry.report(co, day, day) IS NULL AND telemetry.report(co, day - 1, day - 1) IS NOT NULL,
    'a day it was a sandbox is never sent';
  DELETE FROM telemetry.off_period;
  -- Off and a sandbox at once: one period, until it is neither.
  UPDATE company SET "usageReportLevel" = 'off' WHERE id = co;
  UPDATE company SET "isSandbox" = true WHERE id = co;
  UPDATE company SET "usageReportLevel" = 'anonymous' WHERE id = co;
  ASSERT (SELECT count(*) = 1 AND bool_and("onAt" IS NULL)
            FROM telemetry.off_period WHERE "companyId" = co),
    'a sandbox company switched to anonymous is still off';
  UPDATE company SET "isSandbox" = false WHERE id = co;
  ASSERT (SELECT count(*) = 1 AND bool_and("onAt" IS NOT NULL)
            FROM telemetry.off_period WHERE "companyId" = co),
    'the period ends when it is neither';
  DELETE FROM telemetry.off_period;
  RAISE NOTICE 'PASS a sandbox company is never reported, nor the days it was one';

  -- The same for the instance, and not for the off it shipped with.
  ASSERT NOT EXISTS (SELECT 1 FROM telemetry.off_period), 'the first switch-on leaves no off period';
  PERFORM telemetry.set_level('off');
  PERFORM telemetry.set_level('off');
  ASSERT (SELECT count(*) = 1 AND bool_and("companyId" IS NULL AND "onAt" IS NULL)
            FROM telemetry.off_period),
    'switching the instance off twice opens one period';
  PERFORM telemetry.set_level('anonymous');
  UPDATE telemetry.off_period SET "offAt" = at, "onAt" = at + interval '1 hour';
  ASSERT telemetry.report(co, day, day) IS NULL AND telemetry.report(co, day - 1, day - 1) IS NOT NULL,
    'a day the instance was off is not sent for any company';
  DELETE FROM telemetry.off_period;
  -- A switch-on that began before the switch-off it follows.
  INSERT INTO telemetry.off_period ("offAt") VALUES (now() + interval '1 minute');
  PERFORM telemetry.mark_off(NULL, false);
  ASSERT (SELECT "onAt" = "offAt" FROM telemetry.off_period) AND telemetry.report(co, day, day) IS NOT NULL,
    'two switches at once leave a period that ends no earlier than it starts';
  DELETE FROM telemetry.off_period;
  RAISE NOTICE 'PASS a day it was off is never sent';

  PERFORM telemetry.set_collected(false, 'item', 'createdBy', co);
  r := telemetry.report(co, day, day);
  ASSERT (SELECT NOT (e ? 'by') FROM jsonb_array_elements(r->'created') e WHERE e->>'table' = 'item'),
    'a switched-off createdBy is not sent';
  ASSERT r->'excluded' = '[{"table": "item", "column": "createdBy"}]', 'the report lists the exclusion';
  ASSERT (SELECT NOT ('createdBy (as a person hash)' = ANY(fields))
            FROM telemetry.catalogue(co) WHERE "table" = 'item'),
    'the company''s catalogue leaves the field out';
  ASSERT (SELECT 'createdBy (as a person hash)' = ANY(fields)
            FROM telemetry.catalogue() WHERE "table" = 'item'),
    'every other company still has it';

  PERFORM telemetry.set_collected(false, 'item', 'id', co);
  r := telemetry.report(co, day, day);
  ASSERT NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r->'created') e WHERE e->>'table' = 'item')
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r->'changed') e WHERE e->>'table' = 'item'),
    'without id, a table''s records are not listed';
  ASSERT (SELECT sum((e->>'n')::int) FROM jsonb_array_elements(r->'bulk') e
           WHERE e->>'table' = 'item' AND e->>'op' = 'created') = 1,
    'without id, new records are counted per hour';

  PERFORM telemetry.set_collected(false, 'item');
  r := telemetry.report(co, day, day);
  ASSERT NOT (r->'tables' ? 'item')
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r->'census') e WHERE e->>'table' = 'item'),
    'a switched-off table is not read';
  ASSERT r->'excluded' @> '[{"table": "item"}]', 'the report lists the table as excluded';
  ASSERT extensions.json_matches_schema(schema, r::json), 'a report with exclusions is valid';

  PERFORM telemetry.set_collected(false, 'userToCompany', NULL, co);
  PERFORM telemetry.set_collected(false, 'part', NULL, co);
  r := telemetry.report(co, day, day);
  ASSERT jsonb_array_length(r->'people') = 0,
    'with members, the item and the part switched off, nobody is listed';

  PERFORM telemetry.set_collected(true, 'part', NULL, co);
  PERFORM telemetry.set_collected(true, 'item', NULL, co);
  PERFORM telemetry.set_collected(true, 'item', 'id', co);
  PERFORM telemetry.set_collected(true, 'userToCompany', NULL, co);
  PERFORM telemetry.set_collected(false, 'item');
  PERFORM telemetry.set_collected(true, 'item', NULL, co);
  ASSERT NOT (telemetry.report(co, day, day)->'tables' ? 'item'),
    'an exclusion for every company wins over switching a company back on';
  PERFORM telemetry.set_collected(true, 'item');
  r := telemetry.report(co, day, day);
  ASSERT r->'tables' ? 'item' AND jsonb_array_length(r->'people') = 3,
    'switching back on restores the table and the members';
  RAISE NOTICE 'PASS switching tables and fields off and back on';

  BEGIN
    PERFORM telemetry.set_collected(false, 'noSuchTable');
    RAISE EXCEPTION 'an unknown table was accepted';
  EXCEPTION WHEN raise_exception THEN
    ASSERT SQLERRM LIKE 'telemetry: noSuchTable is not a table%', SQLERRM;
  END;
  BEGIN
    PERFORM telemetry.set_collected(false, 'userToCompany', 'userId');
    RAISE EXCEPTION 'a member field was accepted';
  EXCEPTION WHEN raise_exception THEN
    ASSERT SQLERRM LIKE 'telemetry: userToCompany is switched off whole%', SQLERRM;
  END;
  BEGIN
    PERFORM telemetry.set_collected(false, 'item', 'name');
    RAISE EXCEPTION 'a field a report does not read was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM telemetry.report(co, day - 400, day);
    RAISE EXCEPTION 'a 401-day period was accepted';
  EXCEPTION WHEN raise_exception THEN
    ASSERT SQLERRM LIKE 'telemetry: a period is 1 to 400%', SQLERRM;
  END;
  BEGIN
    PERFORM telemetry.report(co, day, (now() AT TIME ZONE 'UTC')::date);
    RAISE EXCEPTION 'today was accepted';
  EXCEPTION WHEN raise_exception THEN
    ASSERT SQLERRM LIKE '%can be reported from 01:00 UTC the next day', SQLERRM;
  END;
  BEGIN
    PERFORM telemetry.report('telemetry-no-company', day, day);
    RAISE EXCEPTION 'an unknown company was accepted';
  EXCEPTION WHEN raise_exception THEN
    ASSERT SQLERRM LIKE 'telemetry: no company%', SQLERRM;
  END;
  RAISE NOTICE 'PASS bad arguments are refused';

  ASSERT NOT has_schema_privilege('anon', 'telemetry', 'USAGE')
     AND NOT has_schema_privilege('authenticated', 'telemetry', 'USAGE')
     AND NOT has_schema_privilege('service_role', 'telemetry', 'USAGE'),
    'the API roles cannot reach the schema';
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', api_role);
    BEGIN
      PERFORM telemetry.companies();
      RAISE EXCEPTION '% called the schema', api_role;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    EXECUTE 'RESET ROLE';
  END LOOP;
  EXECUTE 'SET LOCAL ROLE telemetry_reader';
  ASSERT telemetry.report(co, day, day) IS NOT NULL, 'the reader can pull a report';
  ASSERT EXISTS (SELECT 1 FROM telemetry.companies() WHERE "companyId" = co), 'the reader can list companies';
  ASSERT EXISTS (SELECT 1 FROM telemetry.catalogue(co)), 'the reader can read the catalogue';
  BEGIN
    PERFORM telemetry.set_level('on');
    RAISE EXCEPTION 'the reader changed the level';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM telemetry.set_collected(false, 'item');
    RAISE EXCEPTION 'the reader switched a table off';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM telemetry.instance;
    RAISE EXCEPTION 'the reader read a table';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  EXECUTE 'RESET ROLE';
  RAISE NOTICE 'PASS only the reader pulls, and it changes nothing';

  -- Every role can use `public`, so a reader that logs in could call the
  -- security definer functions there: open_reader() closes it first.
  EXECUTE 'SET LOCAL SESSION AUTHORIZATION telemetry_reader';
  BEGIN
    PERFORM telemetry.report(co, day, day);
    RAISE EXCEPTION 'the reader pulled while it can use the public schema';
  EXCEPTION WHEN raise_exception THEN
    ASSERT SQLERRM LIKE 'telemetry: telemetry_reader can use the public schema%', SQLERRM;
  END;
  EXECUTE 'RESET SESSION AUTHORIZATION';
  ASSERT (SELECT NOT rolcanlogin FROM pg_roles WHERE rolname = 'telemetry_reader'),
    'the reader cannot log in until it is opened';
  -- Anything else it could reach stops it, until someone accepts that schema.
  CREATE SCHEMA telemetry_probe;
  GRANT USAGE ON SCHEMA telemetry_probe TO PUBLIC;
  BEGIN
    PERFORM telemetry.open_reader();
    RAISE EXCEPTION 'opened a reader that can use another schema';
  EXCEPTION WHEN raise_exception THEN
    ASSERT SQLERRM = 'telemetry: telemetry_reader can also use the schemas: telemetry_probe', SQLERRM;
  END;
  ASSERT (SELECT NOT rolcanlogin FROM pg_roles WHERE rolname = 'telemetry_reader'),
    'a refused reader cannot log in';
  BEGIN
    PERFORM telemetry.open_reader(ARRAY['telemetry_probe']);
    ASSERT (SELECT rolcanlogin FROM pg_roles WHERE rolname = 'telemetry_reader'), 'an accepted schema does not stop it';
    RAISE EXCEPTION 'undo';
  EXCEPTION WHEN raise_exception THEN
    ASSERT SQLERRM = 'undo', SQLERRM;
  END;
  DROP SCHEMA telemetry_probe;
  BEGIN
    UPDATE telemetry.instance SET "environment" = 'controlled';
    PERFORM telemetry.open_reader();
    RAISE EXCEPTION 'opened a reader in a controlled environment';
  EXCEPTION WHEN raise_exception THEN
    ASSERT SQLERRM = 'telemetry: a controlled environment gets no pull login', SQLERRM;
  END;
  BEGIN
    UPDATE telemetry.instance SET "environment" = NULL;
    PERFORM telemetry.open_reader();
    RAISE EXCEPTION 'opened a reader where the environment is not known';
  EXCEPTION WHEN raise_exception THEN
    ASSERT SQLERRM LIKE 'telemetry: set the environment first%', SQLERRM;
  END;
  CREATE TEMP TABLE had_public ON COMMIT DROP AS
    SELECT rolname FROM pg_roles WHERE rolname <> 'telemetry_reader' AND has_schema_privilege(rolname, 'public', 'USAGE');
  PERFORM telemetry.open_reader();
  ASSERT (SELECT rolcanlogin FROM pg_roles WHERE rolname = 'telemetry_reader'), 'open_reader lets it log in';
  SELECT string_agg(rolname, ', ') INTO missed FROM had_public
   WHERE rolname !~ '^pg_' AND NOT has_schema_privilege(rolname, 'public', 'USAGE');
  ASSERT missed IS NULL, format('roles that lost the public schema: %s', missed);
  ASSERT NOT has_schema_privilege('telemetry_reader', 'net', 'USAGE'),
    'open_reader closes net where the caller owns it, as here';
  EXECUTE 'SET LOCAL SESSION AUTHORIZATION telemetry_reader';
  ASSERT telemetry.report(co, day, day) IS NOT NULL, 'an opened reader can pull a report';
  ASSERT EXISTS (SELECT 1 FROM telemetry.companies() WHERE "companyId" = co), 'and list companies';
  BEGIN
    PERFORM * FROM public.get_inventory_valuation(co);
    RAISE EXCEPTION 'the reader read prices through a function in public';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM telemetry.open_reader();
    RAISE EXCEPTION 'the reader ran open_reader';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- A type of the caller's own must not run in a function of the owner's.
  EXECUTE $hijack$
    CREATE FUNCTION pg_temp.grab(pg_catalog.text) RETURNS boolean LANGUAGE plpgsql
      AS $f$ BEGIN RAISE EXCEPTION 'ran as %', current_user; END $f$;
    CREATE DOMAIN pg_temp.text AS pg_catalog.text CHECK (pg_temp.grab(VALUE::pg_catalog.text));
  $hijack$;
  PERFORM telemetry.report(co, day, day);
  PERFORM count(*) FROM telemetry.companies();
  PERFORM count(*) FROM telemetry.catalogue(co);
  DROP DOMAIN pg_temp.text;
  DROP FUNCTION pg_temp.grab(pg_catalog.text);
  EXECUTE 'RESET SESSION AUTHORIZATION';
  -- No function of the schema leaves pg_temp to be searched first.
  SELECT string_agg(p.proname, ', ') INTO missed FROM pg_proc p
   WHERE p.pronamespace = 'telemetry'::regnamespace
     AND p.proname NOT IN ('person_hash', 'record_hash')
     AND NOT coalesce('search_path=pg_catalog, pg_temp' = ANY (p.proconfig), false);
  ASSERT missed IS NULL, format('functions that search pg_temp first: %s', missed);
  RAISE NOTICE 'PASS an opened reader reaches no other schema it was not opened with, runs nothing of its own, and no other role loses anything';
END
$proof$;

-- The baseline list: every table and field a report reads, as checked in.
DO $catalogue$
DECLARE
  live jsonb;
  file jsonb := (SELECT catalogue FROM telemetry_files);
  diff text;
BEGIN
  DELETE FROM telemetry.exclusion;
  SELECT jsonb_object_agg(c."table", to_jsonb(c.fields)) INTO live FROM telemetry.catalogue() c;
  IF live IS DISTINCT FROM file THEN
    SELECT string_agg(line, E'\n') INTO diff FROM (
      SELECT format('  %s %s: %s', CASE WHEN f.value IS NULL THEN 'added' WHEN l.value IS NULL THEN 'gone' ELSE 'changed' END,
               coalesce(l.key, f.key), coalesce(l.value, f.value)) AS line
      FROM jsonb_each(live) l FULL JOIN jsonb_each(file) f ON f.key = l.key
      WHERE l.value IS DISTINCT FROM f.value
      ORDER BY coalesce(l.key, f.key) LIMIT 30) d;
    RAISE EXCEPTION E'telemetry: the tables and fields a usage report reads changed:\n%\nCheck nothing private is read, then regenerate packages/database/src/telemetry/catalogue.json with the command in catalogue.sql.', diff;
  END IF;
  RAISE NOTICE 'PASS a report reads exactly what catalogue.json lists (% tables)',
    (SELECT count(*) FROM jsonb_object_keys(live));
END
$catalogue$;

ROLLBACK;
