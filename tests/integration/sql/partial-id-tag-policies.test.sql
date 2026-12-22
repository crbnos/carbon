-- The partialIdTag policies (packages/database/src/authz/manifest.ts): any
-- employee tags what they log, as its author, Active and naming rows of their
-- own company only; no API caller voids or deletes a tag, and another company
-- reads none.
-- Who printed a tag (partialIdTagPrint) is read by any employee of the company
-- and written by the server only.
-- Run from the repository root against an existing local database:
-- pnpm exec oxnode scripts/run-local-accounting-check.ts psql -X -v ON_ERROR_STOP=1 -f tests/integration/sql/partial-id-tag-policies.test.sql
-- All fixtures and role changes are confined to the rolled-back transaction.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL "app.sync_in_progress" = 'true';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION pg_temp.act_as(user_id text) RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', user_id, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.path', '/test', true);
END;
$fn$;

DO $proof$
DECLARE
  group_a text; group_b text; company_a text; company_b text;
  w text := gen_random_uuid()::text;  -- plain employee of A, no permissions at all
  v text := gen_random_uuid()::text;  -- employee of B only
  d text := gen_random_uuid()::text;  -- employee of A with Production > Jobs Full
  loc_a text; loc_b text; item_a text; item_b text; job_a text; job_b text;
  tag_id text; tag_number text; chosen_number text; print_id text; n int;
BEGIN
  INSERT INTO "companyGroup" (name, "createdBy") VALUES ('Tags A ' || id(), 'system') RETURNING id INTO group_a;
  INSERT INTO "companyGroup" (name, "createdBy") VALUES ('Tags B ' || id(), 'system') RETURNING id INTO group_b;
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
    VALUES ('Tags A', group_a, 'USD', 'America/New_York') RETURNING id INTO company_a;
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
    VALUES ('Tags B', group_b, 'USD', 'America/New_York') RETURNING id INTO company_b;

  INSERT INTO "user" (id, email) VALUES
    (w, w || '@authz.invalid'), (v, v || '@authz.invalid');
  INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES
    (w, company_a, 'employee'), (v, company_b, 'employee');

  INSERT INTO location (name, "addressLine1", city, "postalCode", "companyId", "createdBy", timezone)
    VALUES ('Tags plant A', '1 Main', 'Town', '00000', company_a, 'system', 'UTC') RETURNING id INTO loc_a;
  INSERT INTO location (name, "addressLine1", city, "postalCode", "companyId", "createdBy", timezone)
    VALUES ('Tags plant B', '1 Main', 'Town', '00000', company_b, 'system', 'UTC') RETURNING id INTO loc_b;
  INSERT INTO "unitOfMeasure" (code, name, "companyId", "createdBy") VALUES
    ('EA', 'Each', company_a, 'system'), ('EA', 'Each', company_b, 'system')
    ON CONFLICT DO NOTHING;
  INSERT INTO item ("readableId", name, type, "itemTrackingType", "companyId", "createdBy")
    VALUES ('TAGS-PART-A', 'Tagged part A', 'Part', 'Inventory', company_a, 'system') RETURNING id INTO item_a;
  INSERT INTO item ("readableId", name, type, "itemTrackingType", "companyId", "createdBy")
    VALUES ('TAGS-PART-B', 'Tagged part B', 'Part', 'Inventory', company_b, 'system') RETURNING id INTO item_b;
  INSERT INTO job ("jobId", "itemId", quantity, "locationId", "companyId", "createdBy", "unitOfMeasureCode")
    VALUES ('J-TAGS-A', item_a, 1500, loc_a, company_a, 'system', 'EA') RETURNING id INTO job_a;
  INSERT INTO job ("jobId", "itemId", quantity, "locationId", "companyId", "createdBy", "unitOfMeasureCode")
    VALUES ('J-TAGS-B', item_b, 1500, loc_b, company_b, 'system', 'EA') RETURNING id INTO job_b;

  -- 1. w has no Jobs page: tagging what they log needs none.
  PERFORM pg_temp.act_as(w);
  SET LOCAL ROLE authenticated;
  INSERT INTO "partialIdTag" ("companyId", "jobId", "itemId", quantity, "containerNumber", "containerCount", "createdBy")
    VALUES (company_a, job_a, item_a, 400, 1, 4, w)
    RETURNING id, "partialIdTagId" INTO tag_id, tag_number;
  ASSERT tag_id IS NOT NULL, 'an employee with no Jobs page saved a tag and read it back';
  ASSERT tag_number LIKE 'PT%', format('the tag was numbered %s, not from the PT sequence', tag_number);
  RESET ROLE;
  RAISE NOTICE 'PASS an employee with no Jobs page saves a tag, numbered PT';

  -- 1b. A number the caller sends is replaced by the sequence's next one: a
  -- chosen PT2147483647 would push the counter past what it holds.
  PERFORM pg_temp.act_as(w);
  SET LOCAL ROLE authenticated;
  INSERT INTO "partialIdTag" ("companyId", "jobId", quantity, "containerNumber", "containerCount", "createdBy", "partialIdTagId")
    VALUES (company_a, job_a, 400, 2, 4, w, 'PT2147483647')
    RETURNING "partialIdTagId" INTO chosen_number;
  RESET ROLE;
  ASSERT chosen_number <> 'PT2147483647', 'an employee chose a tag''s number';
  SELECT "next" INTO n FROM "sequence" WHERE "table" = 'partialIdTag' AND "companyId" = company_a;
  ASSERT n < 1000, format('the sequence jumped to %s after a chosen number', n);
  RAISE NOTICE 'PASS a tag takes the next number, never the one sent';

  -- 2. A tag cannot be made in another user's name.
  PERFORM pg_temp.act_as(w);
  SET LOCAL ROLE authenticated;
  BEGIN
    INSERT INTO "partialIdTag" ("companyId", "jobId", quantity, "containerNumber", "containerCount", "createdBy")
      VALUES (company_a, job_a, 400, 2, 4, v);
    RAISE EXCEPTION 'an employee saved a tag in another user''s name';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  RAISE NOTICE 'PASS a tag is saved only in its author''s name';

  -- 3. A tag starts Active: only the server voids one.
  PERFORM pg_temp.act_as(w);
  SET LOCAL ROLE authenticated;
  BEGIN
    INSERT INTO "partialIdTag" ("companyId", "jobId", quantity, "containerNumber", "containerCount", "createdBy", status, "voidedAt")
      VALUES (company_a, job_a, 400, 2, 4, w, 'Void', now());
    RAISE EXCEPTION 'an employee saved a tag already void';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  RAISE NOTICE 'PASS a tag is saved Active, never void';

  -- 4. The job a tag names is in the tag's company.
  PERFORM pg_temp.act_as(w);
  SET LOCAL ROLE authenticated;
  BEGIN
    INSERT INTO "partialIdTag" ("companyId", "jobId", quantity, "containerNumber", "containerCount", "createdBy")
      VALUES (company_a, job_b, 400, 1, 1, w);
    RAISE EXCEPTION 'an employee saved a tag on another company''s job';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RESET ROLE;
  RAISE NOTICE 'PASS a tag names no job of another company';

  -- 5. Its author included, no API caller voids a tag.
  PERFORM pg_temp.act_as(w);
  SET LOCAL ROLE authenticated;
  UPDATE "partialIdTag" SET status = 'Void', "voidedBy" = w, "voidedAt" = now()
    WHERE id = tag_id AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'the author voided their own tag through the API';
  RESET ROLE;
  RAISE NOTICE 'PASS no API caller voids a tag';

  -- 6. Another company reads none of A's tags.
  PERFORM pg_temp.act_as(v);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO n FROM "partialIdTag" WHERE id = tag_id;
  ASSERT n = 0, 'an employee of another company read the tag';
  RESET ROLE;
  RAISE NOTICE 'PASS another company reads no tag of A';

  -- 7. The server records who printed a tag; any employee of A reads it.
  INSERT INTO "partialIdTagPrint" ("companyId", "partialIdTagId", output, "printerName", "createdBy")
    VALUES (company_a, tag_id, 'Printer', 'Laser 4x6', w)
    RETURNING id INTO print_id;
  PERFORM pg_temp.act_as(w);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO n FROM "partialIdTagPrint" WHERE id = print_id;
  ASSERT n = 1, 'an employee with no Jobs page could not read who printed the tag';
  RESET ROLE;
  RAISE NOTICE 'PASS an employee reads who printed a tag';

  -- 8. No API caller writes the print record: it is the server's.
  PERFORM pg_temp.act_as(w);
  SET LOCAL ROLE authenticated;
  BEGIN
    INSERT INTO "partialIdTagPrint" ("companyId", "partialIdTagId", output, "createdBy")
      VALUES (company_a, tag_id, 'PDF', w);
    RAISE EXCEPTION 'an employee recorded a print through the API';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE "partialIdTagPrint" SET "createdBy" = v WHERE id = print_id AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'an employee changed who printed a tag through the API';
  DELETE FROM "partialIdTagPrint" WHERE id = print_id AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'an employee deleted a print record through the API';
  RESET ROLE;
  RAISE NOTICE 'PASS no API caller records, changes or deletes a print';

  -- 9. Another company reads none of A's print records.
  PERFORM pg_temp.act_as(v);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO n FROM "partialIdTagPrint" WHERE id = print_id;
  ASSERT n = 0, 'an employee of another company read who printed the tag';
  RESET ROLE;
  RAISE NOTICE 'PASS another company reads no print record of A';

  -- 10. Not even a Jobs Delete holder deletes a tag through the API: a wrong
  -- tag is voided, so its number and who printed it stay.
  INSERT INTO "user" (id, email) VALUES (d, d || '@authz.invalid');
  INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES (d, company_a, 'employee');
  INSERT INTO permission ("companyId", "userId", module, page, level, "createdBy") VALUES
    (company_a, d, 'Production', 'production.jobs', 'Full', 'system');
  PERFORM pg_temp.act_as(d);
  SET LOCAL ROLE authenticated;
  DELETE FROM "partialIdTag" WHERE id = tag_id AND "companyId" = company_a;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, 'a Jobs Delete holder deleted a tag through the API';
  RESET ROLE;
  SELECT count(*) INTO n FROM "partialIdTag" WHERE id = tag_id;
  ASSERT n = 1, 'the tag is gone after a refused delete';
  RAISE NOTICE 'PASS no API caller deletes a tag';
END
$proof$;

ROLLBACK;
