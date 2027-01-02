-- Parts per unit (util.set_quantity_from_parts_per_unit): a material line with
-- partsPerUnit takes its quantity from it, 1 / partsPerUnit unrounded, whoever
-- writes the row; a line without it keeps the quantity it was given; and the CHECK
-- refuses a partsPerUnit below 1. Covers methodMaterial, quoteMaterial and
-- jobMaterial. Every fixture row is confined to the rolled-back transaction.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL "app.sync_in_progress" = 'true';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION pg_temp.expect(label text, actual boolean, expected boolean)
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION '%: expected %, got %', label, expected, actual;
  END IF;
END;
$fn$;

DO $proof$
DECLARE
  company text;
  location text;
  customer text;
  item text;
  material text;
  quote_id text;
  quote_line_id text;
  quote_make_method_id text;
  quote_material_id text;
  make_method_id text;
  method_material_id text;
  job_id text;
  job_make_method_id text;
  job_material_id text;
  raised boolean;
BEGIN
  -- Fixture: a company with a location and a customer. The part is the test's
  -- own: a seeded item may have no active make method, and the quoteLine
  -- interceptor then writes a NULL quoteMakeMethod version.
  SELECT l."companyId", l."id", c."id"
  INTO company, location, customer
  FROM "location" l
  JOIN "customer" c ON c."companyId" = l."companyId"
  ORDER BY l."companyId", l."id", c."id"
  LIMIT 1;

  IF company IS NULL THEN
    RAISE EXCEPTION 'test needs a seeded company';
  END IF;

  INSERT INTO "item"
    ("readableId", "name", "type", "itemTrackingType", "replenishmentSystem",
     "defaultMethodType", "companyId", "createdBy")
  VALUES ('PPU-TEST-PART', 'Parts per unit test part', 'Part', 'Inventory', 'Make',
     'Make to Order', company, 'system')
  RETURNING "id" INTO item;

  INSERT INTO "item" ("readableId", "name", "type", "itemTrackingType", "companyId", "createdBy")
  VALUES ('PPU-TEST-SHEET', 'Parts per unit test sheet', 'Material', 'Inventory', company, 'system')
  RETURNING "id" INTO material;

  INSERT INTO "unitOfMeasure" ("code", "name", "companyId", "createdBy")
  VALUES ('PPU-TEST', 'Parts per unit test', company, 'system')
  ON CONFLICT DO NOTHING;

  INSERT INTO "quote" ("quoteId", "customerId", "companyId", "createdBy")
  VALUES ('PPU-TEST-Q', customer, company, 'system')
  RETURNING "id" INTO quote_id;

  INSERT INTO "quoteLine" ("quoteId", "itemId", "description", "companyId", "createdBy")
  VALUES (quote_id, item, 'Parts per unit test', company, 'system')
  RETURNING "id" INTO quote_line_id;

  INSERT INTO "quoteMakeMethod" ("quoteId", "quoteLineId", "itemId", "version", "companyId", "createdBy")
  VALUES (quote_id, quote_line_id, item, 1, company, 'system')
  RETURNING "id" INTO quote_make_method_id;

  -- 1. An insert with partsPerUnit 72 stores 1/72, whatever quantity it sent.
  INSERT INTO "quoteMaterial"
    ("quoteId", "quoteLineId", "quoteMakeMethodId", "itemId", "description",
     "quantity", "partsPerUnit", "methodType", "companyId", "createdBy")
  VALUES (quote_id, quote_line_id, quote_make_method_id, material, 'Sheet',
     0.5, 72, 'Pull from Inventory', company, 'system')
  RETURNING "id" INTO quote_material_id;

  PERFORM pg_temp.expect('quote insert: quantity is 1/72',
    (SELECT "quantity" = 1::numeric / 72 FROM "quoteMaterial" WHERE "id" = quote_material_id), true);

  -- 2. An update of the quantity alone keeps 1/72.
  UPDATE "quoteMaterial" SET "quantity" = 0.2 WHERE "id" = quote_material_id;

  PERFORM pg_temp.expect('quote update of quantity: still 1/72',
    (SELECT "quantity" = 1::numeric / 72 FROM "quoteMaterial" WHERE "id" = quote_material_id), true);

  -- 3. Clearing partsPerUnit lets the line keep the quantity it is given.
  UPDATE "quoteMaterial" SET "partsPerUnit" = NULL, "quantity" = 0.2 WHERE "id" = quote_material_id;

  PERFORM pg_temp.expect('quote cleared: quantity is 0.2',
    (SELECT "quantity" = 0.2 AND "partsPerUnit" IS NULL FROM "quoteMaterial" WHERE "id" = quote_material_id), true);

  -- 4. partsPerUnit 0 fails the CHECK.
  raised := false;
  BEGIN
    UPDATE "quoteMaterial" SET "partsPerUnit" = 0 WHERE "id" = quote_material_id;
  EXCEPTION WHEN check_violation THEN
    raised := true;
  END;
  PERFORM pg_temp.expect('quote update to partsPerUnit 0 is refused', raised, true);

  -- 5. An insert with partsPerUnit 0 fails the CHECK too, not the trigger.
  raised := false;
  BEGIN
    INSERT INTO "quoteMaterial"
      ("quoteId", "quoteLineId", "quoteMakeMethodId", "itemId", "description",
       "quantity", "partsPerUnit", "methodType", "companyId", "createdBy")
    VALUES (quote_id, quote_line_id, quote_make_method_id, material, 'Sheet',
       0.5, 0, 'Pull from Inventory', company, 'system');
  EXCEPTION WHEN check_violation THEN
    raised := true;
  END;
  PERFORM pg_temp.expect('quote insert with partsPerUnit 0 is refused', raised, true);

  -- 6. methodMaterial and jobMaterial derive the quantity the same way.
  INSERT INTO "makeMethod" ("itemId", "version", "companyId", "createdBy")
  VALUES (item, 999, company, 'system')
  RETURNING "id" INTO make_method_id;

  INSERT INTO "methodMaterial"
    ("makeMethodId", "itemId", "quantity", "partsPerUnit", "unitOfMeasureCode", "methodType", "companyId", "createdBy")
  VALUES (make_method_id, material, 0.5, 72, 'PPU-TEST', 'Pull from Inventory', company, 'system')
  RETURNING "id" INTO method_material_id;

  PERFORM pg_temp.expect('method insert: quantity is 1/72',
    (SELECT "quantity" = 1::numeric / 72 FROM "methodMaterial" WHERE "id" = method_material_id), true);

  INSERT INTO "job" ("jobId", "itemId", "locationId", "unitOfMeasureCode", "companyId", "createdBy")
  VALUES ('PPU-TEST-J', item, location, 'PPU-TEST', company, 'system')
  RETURNING "id" INTO job_id;

  INSERT INTO "jobMakeMethod" ("jobId", "itemId", "companyId", "createdBy")
  VALUES (job_id, item, company, 'system')
  RETURNING "id" INTO job_make_method_id;

  INSERT INTO "jobMaterial"
    ("jobId", "jobMakeMethodId", "itemId", "description", "quantity", "partsPerUnit", "methodType", "companyId", "createdBy")
  VALUES (job_id, job_make_method_id, material, 'Sheet', 0.5, 72, 'Pull from Inventory', company, 'system')
  RETURNING "id" INTO job_material_id;

  PERFORM pg_temp.expect('job insert: quantity is 1/72',
    (SELECT "quantity" = 1::numeric / 72 FROM "jobMaterial" WHERE "id" = job_material_id), true);
END;
$proof$;

ROLLBACK;
