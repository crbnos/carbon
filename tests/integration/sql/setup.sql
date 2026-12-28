-- What the SQL tests expect of a database in use, for the empty one crbn test
-- builds: every trigger on (it turns the listeners' off), and one company with
-- the rows they look up. crbn test runs it once, before them.
\set ON_ERROR_STOP on
BEGIN;

DO $triggers$
DECLARE
  off record;
BEGIN
  FOR off IN
    SELECT tgrelid::regclass AS tbl, tgname FROM pg_trigger
     WHERE NOT tgisinternal AND tgenabled = 'D'
       AND tgrelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace)
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE TRIGGER %I', off.tbl, off.tgname);
  END LOOP;
END;
$triggers$;

-- Only the rows the tests look up, not what a new company sets off.
SET LOCAL session_replication_role = replica;
INSERT INTO "companyGroup" (id, name, "createdBy") VALUES ('sql-tests', 'SQL tests', 'system');
INSERT INTO "company" (id, name, "companyGroupId", "baseCurrencyCode")
  VALUES ('sql-tests', 'SQL tests', 'sql-tests', 'USD');
-- A company's settings row, as every company has: the document numbering reads it.
INSERT INTO "companySettings" (id) VALUES ('sql-tests');
INSERT INTO "user" (id, email) VALUES ('sql-tests-user', 'employee@sql-tests.invalid');
INSERT INTO "userToCompany" ("userId", "companyId", role) VALUES ('sql-tests-user', 'sql-tests', 'employee');
INSERT INTO "employeeType" (id, name, "companyId") VALUES ('sql-tests-role', 'SQL tests', 'sql-tests');
INSERT INTO "employee" (id, "companyId", "employeeTypeId", active)
  VALUES ('sql-tests-user', 'sql-tests', 'sql-tests-role', true);
INSERT INTO "location" (id, name, "addressLine1", city, "postalCode", timezone, "companyId", "createdBy")
  VALUES ('sql-tests', 'Main', '1 Test St', 'Austin', '78701', 'UTC', 'sql-tests', 'system');
INSERT INTO "storageUnit" (id, name, "locationId", "companyId", "createdBy") VALUES
  ('sql-tests-a', 'A', 'sql-tests', 'sql-tests', 'system'),
  ('sql-tests-b', 'B', 'sql-tests', 'sql-tests', 'system');
INSERT INTO "item" (id, "readableId", name, type, "itemTrackingType", "companyId", "createdBy")
  VALUES ('sql-tests', 'SQL-TESTS', 'SQL test part', 'Part', 'Inventory', 'sql-tests', 'system');
INSERT INTO "customer" (id, name, "companyId", "createdBy") VALUES ('sql-tests', 'SQL test customer', 'sql-tests', 'system');
INSERT INTO "sequence" ("table", name, "companyId") VALUES
  ('creditMemo', 'creditMemo', 'sql-tests'),
  ('debitMemo', 'debitMemo', 'sql-tests'),
  ('journalEntry', 'journalEntry', 'sql-tests'),
  ('salesOrder', 'salesOrder', 'sql-tests');
INSERT INTO "salesOrder" (id, "salesOrderId", "currencyCode", "customerId", "companyId", "createdBy")
  VALUES ('sql-tests', 'SQL000001', 'USD', 'sql-tests', 'sql-tests', 'system');
INSERT INTO "workflow" (id, name, "ownerId", "companyId", "createdBy")
  VALUES ('sql-tests', 'SQL tests', 'sql-tests-user', 'sql-tests', 'sql-tests-user');
INSERT INTO "workflowVersion" (id, "workflowId", "versionNumber", "companyId", "createdBy")
  VALUES ('sql-tests', 'sql-tests', 1, 'sql-tests', 'sql-tests-user');

-- Where a trigger sends an event; pg_net only queues it, and the test rolls back.
SELECT vault.create_secret('http://127.0.0.1:9/e/test', 'inngest_event_url')
 WHERE NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'inngest_event_url');
-- Realtime makes a partition a day; no Realtime runs here. The snapshot's base
-- holds the ones Realtime made when it was built, the day before to three days
-- after, so a later day has none: a broadcast goes to the default partition.
DO $partition$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_partitioned_table
    WHERE partrelid = 'realtime.messages'::regclass AND partdefid <> 0
  ) THEN
    CREATE TABLE realtime.messages_sql_tests PARTITION OF realtime.messages DEFAULT;
  END IF;
END;
$partition$;

COMMIT;
