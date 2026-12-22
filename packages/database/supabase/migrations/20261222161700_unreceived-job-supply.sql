-- Forked from 20261222161300_remaining-job-supply.sql. Make-to-order
-- shipments deplete stock, including stock that predates the job. Only
-- a receipt discharges the obligation to put good output into inventory.
-- Keep the signature used by both inventory RPCs, demand and buildable.
CREATE OR REPLACE FUNCTION util.job_remaining_supply(
  p_planned numeric, p_received numeric, p_shipped numeric
) RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $function$
  SELECT GREATEST(p_planned - COALESCE(p_received, 0), 0);
$function$;
