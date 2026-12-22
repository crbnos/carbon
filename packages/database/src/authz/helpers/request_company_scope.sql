CREATE OR REPLACE FUNCTION public.request_company_scope()
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
  -- The one company the request's user token is bound to (its "company_id"
  -- claim), or null for a token bound to none, which acts in every company of
  -- its user as before. The token a console terminal gives its pinned operator
  -- is bound: their PIN was checked at that company's kiosk, so it reaches no
  -- other. Every helper that turns the caller into their companies narrows by it.
  -- In public, not util: a policy calls it as the caller, who has no use of
  -- util. Not SECURITY DEFINER and no SET search_path, so Postgres inlines it.
  SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'company_id'
$function$;
