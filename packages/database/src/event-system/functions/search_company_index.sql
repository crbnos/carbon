CREATE OR REPLACE FUNCTION public.search_company_index(p_company_id text, p_query text, p_entity_types text[], p_limit integer DEFAULT 20)
 RETURNS TABLE(id bigint, "entityType" text, "entityId" text, title text, description text, link text, tags text[], metadata jsonb)
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  -- Unscoped: kept for app versions from before search_company_index_scoped.
  RETURN QUERY
  SELECT * FROM public.search_company_index_scoped(
    p_company_id, p_query, p_entity_types, p_limit, NULL
  );
END;
$function$;
