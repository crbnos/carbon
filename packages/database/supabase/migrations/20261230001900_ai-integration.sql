-- The AI integration: a company's model providers, Smart and Fast models,
-- per-feature pins and switches. Its settings live in companyIntegration's
-- metadata and its keys in Vault, so the row needs no schema.
INSERT INTO "integration" ("id", "jsonschema")
VALUES ('ai', '{"type": "object", "properties": {}}'::json)
ON CONFLICT ("id") DO NOTHING;
