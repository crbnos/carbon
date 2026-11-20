-- The integrations gateway serves one Onshape App Store listing for several
-- Carbon instances and asks each one whether an Onshape company is connected
-- there. The panel's OAuth callback stores the admin's Onshape company ids on
-- the connection as `onshapeCompanyIds`; both panel schemas take the property.
-- Idempotent: jsonb_set writes the same value again, and a missing row is a
-- no-op.
UPDATE "integration"
SET "jsonschema" = jsonb_set(
  "jsonschema"::jsonb,
  '{properties,onshapeCompanyIds}',
  '{"type": "array", "items": {"type": "string"}}'::jsonb,
  true
)::json
WHERE "id" IN ('onshape-v2', 'onshape-v2-government');
