-- The integrations gateway asks each instance whether an Onshape company is
-- connected there. `companyIntegration.metadata` is json, so PostgREST's
-- containment filter cannot search the `onshapeCompanyIds` array; this
-- function casts once and answers the boolean alone. SECURITY INVOKER: the
-- lookup route calls it with the service role; through the API it runs under
-- the caller's own RLS on `companyIntegration`, so it reveals nothing REST
-- would not. (No REVOKE: calling a revoked public function segfaults this
-- Postgres image.)
CREATE OR REPLACE FUNCTION public.onshape_panel_connection_exists(onshape_company_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM "companyIntegration"
    WHERE "id" IN ('onshape-v2', 'onshape-v2-government')
      AND "active" = TRUE
      AND jsonb_typeof("metadata"::jsonb -> 'onshapeCompanyIds') = 'array'
      AND ("metadata"::jsonb -> 'onshapeCompanyIds') ? onshape_company_id
  );
$$;
