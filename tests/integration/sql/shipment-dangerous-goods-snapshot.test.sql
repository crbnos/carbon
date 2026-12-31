-- A posted shipment keeps what each line's item was classified as when it posted
-- (snapshot_shipment_dangerous_goods on shipment, snapshot_shipment_line_dangerous_goods
-- on shipmentLine): later changes to the item do not reach it, a line of an item that
-- is not dangerous goods gets no copy, and nobody writes the copy or the item's
-- classification through the API.
-- Isolated fixture company; no existing business data is read or edited. Always rolls back.
-- Run: pnpm exec oxnode scripts/run-local-accounting-check.ts psql -X -f tests/integration/sql/shipment-dangerous-goods-snapshot.test.sql
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '60s';

CREATE FUNCTION pg_temp.act_as(user_id text) RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', user_id, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.path', '/test', true);
END;
$fn$;

CREATE FUNCTION pg_temp.item(p_company_id text, p_readable_id text) RETURNS text LANGUAGE sql AS $fn$
  INSERT INTO item ("readableId", name, type, "replenishmentSystem", "itemTrackingType", "unitOfMeasureCode", "companyId", "createdBy")
  VALUES (p_readable_id, p_readable_id, 'Part', 'Buy', 'Inventory', 'EA', p_company_id, 'system')
  RETURNING id;
$fn$;

CREATE FUNCTION pg_temp.shipment(p_company_id text, p_readable_id text, p_status text) RETURNS text LANGUAGE sql AS $fn$
  INSERT INTO shipment ("shipmentId", status, "companyId", "createdBy")
  VALUES (p_readable_id, p_status::"shipmentStatus", p_company_id, 'system')
  RETURNING id;
$fn$;

CREATE FUNCTION pg_temp.line(p_company_id text, p_shipment_id text, p_item_id text) RETURNS text LANGUAGE sql AS $fn$
  INSERT INTO "shipmentLine" ("shipmentId", "itemId", "shippedQuantity", "unitOfMeasure", "unitPrice", "companyId", "createdBy")
  VALUES (p_shipment_id, p_item_id, 1, 'EA', 0, p_company_id, 'system')
  RETURNING id;
$fn$;

-- The check constraint a statement broke, or NULL when it ran.
CREATE FUNCTION pg_temp.broken_check(p_statement text) RETURNS text LANGUAGE plpgsql AS $fn$
DECLARE
  v_constraint text;
BEGIN
  EXECUTE p_statement;
  RETURN NULL;
EXCEPTION WHEN check_violation THEN
  GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
  RETURN v_constraint;
END;
$fn$;

GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pg_temp TO authenticated;

DO $cases$
DECLARE
  v_group_id text; v_company_id text;
  v_user text := gen_random_uuid()::text;
  v_paint text; v_bolt text; v_cleared text; v_unassessed text;
  v_shipment text; v_paint_line text; v_bolt_line text; v_cleared_line text; v_unassessed_line text;
  v_invoice_shipment text; v_invoice_line text;
  v_restored text; v_restored_line text;
  v_copy "shipmentLineDangerousGoods"%ROWTYPE;
  n int; v_classified int;
BEGIN
  INSERT INTO "companyGroup" (name, "createdBy") VALUES ('Dangerous goods test', 'system') RETURNING id INTO v_group_id;
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
    VALUES ('Dangerous goods test', v_group_id, 'USD', 'UTC') RETURNING id INTO v_company_id;
  INSERT INTO "unitOfMeasure" (code, name, "companyId", "createdBy")
    VALUES ('EA', 'Each', v_company_id, 'system') ON CONFLICT DO NOTHING;
  INSERT INTO "user" (id, email) VALUES (v_user, v_user || '@dg.invalid');
  INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES (v_user, v_company_id, 'employee');
  -- Module grants: each covers every page of its module. None is on Items.
  INSERT INTO permission ("companyId", "userId", module, level, "createdBy") VALUES
    (v_company_id, v_user, 'Inventory', 'Full', 'system'),
    (v_company_id, v_user, 'Sales', 'Full', 'system');

  v_paint := pg_temp.item(v_company_id, 'DG-PAINT');
  v_bolt := pg_temp.item(v_company_id, 'DG-BOLT');
  v_cleared := pg_temp.item(v_company_id, 'DG-CLEARED');
  v_unassessed := pg_temp.item(v_company_id, 'DG-UNASSESSED');

  INSERT INTO "itemDangerousGoods" ("companyId", "itemId", regulated, "unNumber", "properShippingName",
      "technicalName", "hazardClass", "subsidiaryHazards", "packingGroup", "limitedQuantity", "createdBy")
    VALUES (v_company_id, v_paint, true, 'UN1263', 'Paint', NULL, '3', ARRAY['8'], 'II', true, 'system');
  -- Assessed, not dangerous goods.
  INSERT INTO "itemDangerousGoods" ("companyId", "itemId", regulated, "createdBy")
    VALUES (v_company_id, v_cleared, false, 'system');

  -- (a) The table's own rules. One classification per item.
  BEGIN
    INSERT INTO "itemDangerousGoods" ("companyId", "itemId", regulated, "createdBy")
      VALUES (v_company_id, v_paint, false, 'system');
    RAISE EXCEPTION 'A second classification of one item must be refused';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  ASSERT pg_temp.broken_check(format(
    $$INSERT INTO "itemDangerousGoods" ("companyId", "itemId", regulated, "unNumber", "properShippingName", "hazardClass", "createdBy")
      VALUES (%L, %L, true, 'UN126', 'Bolt', '3', 'system')$$, v_company_id, v_bolt)) = 'itemDangerousGoods_unNumber_check',
    'A UN number of three digits must be refused';
  ASSERT pg_temp.broken_check(format(
    $$INSERT INTO "itemDangerousGoods" ("companyId", "itemId", regulated, "unNumber", "properShippingName", "hazardClass", "createdBy")
      VALUES (%L, %L, true, 'UN1263', 'Bolt', '10', 'system')$$, v_company_id, v_bolt)) = 'itemDangerousGoods_hazardClass_check',
    'A class outside the list must be refused';
  ASSERT pg_temp.broken_check(format(
    $$INSERT INTO "itemDangerousGoods" ("companyId", "itemId", regulated, "unNumber", "properShippingName", "createdBy")
      VALUES (%L, %L, true, 'UN1263', 'Bolt', 'system')$$, v_company_id, v_bolt)) = 'itemDangerousGoods_regulated_check',
    'Dangerous goods with no class must be refused';
  ASSERT pg_temp.broken_check(format(
    $$INSERT INTO "itemDangerousGoods" ("companyId", "itemId", regulated, "unNumber", "createdBy")
      VALUES (%L, %L, false, 'UN1263', 'system')$$, v_company_id, v_bolt)) = 'itemDangerousGoods_regulated_check',
    'Not dangerous goods must hold no UN number';
  ASSERT pg_temp.broken_check(format(
    $$INSERT INTO "itemDangerousGoods" ("companyId", "itemId", regulated, "unNumber", "properShippingName", "hazardClass", "subsidiaryHazards", "createdBy")
      VALUES (%L, %L, true, 'UN1263', 'Bolt', '3', ARRAY['8','6.1','4.1','9'], 'system')$$, v_company_id, v_bolt)) = 'itemDangerousGoods_subsidiaryHazards_check',
    'Four subsidiary hazards must be refused';

  -- (b) A Draft shipment has no copy: it prints from the item.
  v_shipment := pg_temp.shipment(v_company_id, 'DG-SHIP-1', 'Draft');
  v_paint_line := pg_temp.line(v_company_id, v_shipment, v_paint);
  v_bolt_line := pg_temp.line(v_company_id, v_shipment, v_bolt);
  v_cleared_line := pg_temp.line(v_company_id, v_shipment, v_cleared);
  v_unassessed_line := pg_temp.line(v_company_id, v_shipment, v_unassessed);
  ASSERT NOT EXISTS (SELECT 1 FROM "shipmentLineDangerousGoods" WHERE "companyId" = v_company_id),
    'A Draft shipment must have no copy';
  UPDATE shipment SET status = 'Pending' WHERE id = v_shipment;
  ASSERT NOT EXISTS (SELECT 1 FROM "shipmentLineDangerousGoods" WHERE "companyId" = v_company_id),
    'A Pending shipment must have no copy';

  -- (c) Posting copies the dangerous goods line, and only that line.
  UPDATE shipment SET status = 'Posted', "postedBy" = v_user WHERE id = v_shipment;
  SELECT count(*) INTO n FROM "shipmentLineDangerousGoods" WHERE "companyId" = v_company_id;
  ASSERT n = 1, format('Posting must copy the one dangerous goods line, copied %s', n);
  SELECT * INTO STRICT v_copy FROM "shipmentLineDangerousGoods" WHERE "shipmentLineId" = v_paint_line;
  ASSERT v_copy."unNumber" = 'UN1263' AND v_copy."properShippingName" = 'Paint' AND v_copy."hazardClass" = '3'
    AND v_copy."subsidiaryHazards" = ARRAY['8'] AND v_copy."packingGroup" = 'II'
    AND v_copy."limitedQuantity" AND NOT v_copy."marinePollutant" AND v_copy."technicalName" IS NULL,
    'The copy must hold every element of the classification';
  ASSERT v_copy."createdBy" = v_user, 'The copy is made by whoever posted';

  -- (d) A later change to the item, or its removal, does not reach the copy.
  UPDATE "itemDangerousGoods" SET "packingGroup" = 'III', "properShippingName" = 'Paint related material'
    WHERE "itemId" = v_paint;
  ASSERT (SELECT "packingGroup" FROM "shipmentLineDangerousGoods" WHERE "shipmentLineId" = v_paint_line) = 'II',
    'The copy must keep what shipped';
  DELETE FROM "itemDangerousGoods" WHERE "itemId" = v_paint;
  ASSERT EXISTS (SELECT 1 FROM "shipmentLineDangerousGoods" WHERE "shipmentLineId" = v_paint_line),
    'The copy must outlive the item''s classification';

  -- (e) Another write to the Posted shipment, and its void, copy nothing again:
  -- the bolt was classified after it shipped.
  INSERT INTO "itemDangerousGoods" ("companyId", "itemId", regulated, "unNumber", "properShippingName", "hazardClass", "createdBy")
    VALUES (v_company_id, v_bolt, true, 'UN3077', 'Environmentally hazardous substance, solid, n.o.s.', '9', 'system');
  UPDATE shipment SET "trackingNumber" = '1Z' WHERE id = v_shipment;
  UPDATE shipment SET status = 'Voided' WHERE id = v_shipment;
  ASSERT NOT EXISTS (SELECT 1 FROM "shipmentLineDangerousGoods" WHERE "shipmentLineId" = v_bolt_line),
    'A shipment that shipped before the item was classified must get no copy later';
  ASSERT EXISTS (SELECT 1 FROM "shipmentLineDangerousGoods" WHERE "shipmentLineId" = v_paint_line),
    'A void must keep the copy';

  -- (f) A sales invoice inserts its shipment already Posted, then its lines.
  v_invoice_shipment := pg_temp.shipment(v_company_id, 'DG-SHIP-2', 'Posted');
  v_invoice_line := pg_temp.line(v_company_id, v_invoice_shipment, v_bolt);
  PERFORM pg_temp.line(v_company_id, v_invoice_shipment, v_cleared);
  SELECT count(*) INTO n FROM "shipmentLineDangerousGoods" sdg
    JOIN "shipmentLine" sl ON sl.id = sdg."shipmentLineId" WHERE sl."shipmentId" = v_invoice_shipment;
  ASSERT n = 1, format('A line added to a Posted shipment must be copied, and only a dangerous goods one: copied %s', n);
  ASSERT (SELECT "unNumber" FROM "shipmentLineDangerousGoods" WHERE "shipmentLineId" = v_invoice_line) = 'UN3077',
    'The line of the invoice shipment must hold the item''s classification';

  -- (g) A restore, a seed or a sync loads shipments as they were: no copy is
  -- made from today's items.
  PERFORM set_config('app.sync_in_progress', 'true', true);
  v_restored := pg_temp.shipment(v_company_id, 'DG-SHIP-3', 'Draft');
  v_restored_line := pg_temp.line(v_company_id, v_restored, v_bolt);
  UPDATE shipment SET status = 'Posted' WHERE id = v_restored;
  PERFORM set_config('app.sync_in_progress', 'false', true);
  ASSERT NOT EXISTS (SELECT 1 FROM "shipmentLineDangerousGoods" WHERE "shipmentLineId" = v_restored_line),
    'A restore must not copy';

  -- (h) Deleting the line removes its copy.
  DELETE FROM "shipmentLine" WHERE id = v_invoice_line;
  ASSERT NOT EXISTS (SELECT 1 FROM "shipmentLineDangerousGoods" WHERE "shipmentLineId" = v_invoice_line),
    'The copy must go with its line';

  -- (i) As a real caller: whoever reads the line reads the copy, and nobody
  -- writes it through the API. Posting as that caller still copies.
  v_shipment := pg_temp.shipment(v_company_id, 'DG-SHIP-4', 'Draft');
  v_bolt_line := pg_temp.line(v_company_id, v_shipment, v_bolt);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM pg_temp.act_as(v_user);
  UPDATE shipment SET status = 'Posted', "postedBy" = v_user WHERE id = v_shipment;
  SELECT count(*) INTO n FROM "shipmentLineDangerousGoods" WHERE "shipmentLineId" = v_bolt_line;
  ASSERT n = 1, format('A post by a user with no item rights must still copy, read %s', n);
  -- The user holds no page of Items, so the item's own row is out of reach.
  SELECT count(*) INTO n FROM "itemDangerousGoods" WHERE "companyId" = v_company_id;
  ASSERT n = 0, format('Without View on an Items page the item''s classification must not be readable, read %s', n);
  BEGIN
    INSERT INTO "shipmentLineDangerousGoods" ("companyId", "shipmentLineId", "unNumber", "properShippingName", "hazardClass", "createdBy")
      VALUES (v_company_id, v_paint_line, 'UN1263', 'Typed', '3', v_user);
    RAISE EXCEPTION 'An API insert of a copy must be refused';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE "shipmentLineDangerousGoods" SET "properShippingName" = 'Typed' WHERE "companyId" = v_company_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, format('An API update of a copy must touch nothing, touched %s', n);
  DELETE FROM "shipmentLineDangerousGoods" WHERE "companyId" = v_company_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, format('An API delete of a copy must touch nothing, touched %s', n);
  EXECUTE 'RESET ROLE';

  -- (j) The item's own classification, as a caller with Full on the whole
  -- Items module: readable, and written only through the operation. A direct
  -- write would skip the rules between fields that no CHECK holds.
  INSERT INTO permission ("companyId", "userId", module, level, "createdBy")
    VALUES (v_company_id, v_user, 'Parts', 'Full', 'system');
  SELECT count(*) INTO v_classified FROM "itemDangerousGoods" WHERE "companyId" = v_company_id;
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM pg_temp.act_as(v_user);
  SELECT count(*) INTO n FROM "itemDangerousGoods" WHERE "companyId" = v_company_id;
  ASSERT n = v_classified AND n > 0,
    format('With Full on Items the classifications must be readable, read %s of %s', n, v_classified);
  BEGIN
    INSERT INTO "itemDangerousGoods" ("companyId", "itemId", regulated, "createdBy")
      VALUES (v_company_id, v_unassessed, false, v_user);
    RAISE EXCEPTION 'An API insert of a classification must be refused';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE "itemDangerousGoods" SET "packingGroup" = 'I' WHERE "companyId" = v_company_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, format('An API update of a classification must touch nothing, touched %s', n);
  DELETE FROM "itemDangerousGoods" WHERE "companyId" = v_company_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  ASSERT n = 0, format('An API delete of a classification must touch nothing, touched %s', n);
  EXECUTE 'RESET ROLE';

  RAISE NOTICE 'shipment-dangerous-goods-snapshot: all cases passed';
END;
$cases$;

ROLLBACK;
