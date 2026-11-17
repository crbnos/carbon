-- The Carrier Tracking integration (spec .ai/specs/2026-11-17-carrier-transit-ship-by-dates.md,
-- section 9). "companyIntegration"."id" references "integration", so a company
-- cannot install it until this row exists. Its signing secret lives in Vault,
-- never in the JSON schema.

INSERT INTO "integration" ("id", "jsonschema")
VALUES ('carrier-tracking', '{"type": "object", "properties": {}}'::json)
ON CONFLICT ("id") DO NOTHING;
