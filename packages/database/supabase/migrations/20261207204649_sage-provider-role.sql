-- Mark the Sage Accounting integration with the 'accounting' providerRole so
-- the single-active-provider-role trigger and role queries include it.
INSERT INTO "integration" ("id", "jsonschema")
VALUES ('sage', '{"type": "object", "properties": {}}'::json)
ON CONFLICT ("id") DO NOTHING;

UPDATE "integration" SET "providerRole" = 'accounting'
  WHERE "id" = 'sage' AND "providerRole" IS DISTINCT FROM 'accounting';
