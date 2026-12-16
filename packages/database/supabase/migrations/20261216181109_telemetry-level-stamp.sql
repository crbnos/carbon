-- Telemetry: guards a company's usage report level, stamps who changed it and
-- when, and records when the company was off: at 'off', or a sandbox.
--
-- Only the app's server changes the level (Settings > Security,
-- updateUsageReportNames): RLS limits rows, not columns, so the update policy
-- would let anyone who may edit the company include people's names. Modelled on
-- guard_company_settings_console_enabled (20260926141957).
--
-- The stamp: a write that leaves the level alone keeps the old one, except that
-- the person may go, as ON DELETE SET NULL clears a deleted user; not through
-- the API, where it would hide who switched names on. The server
-- names the person; a change in SQL names nobody. The day the level became 'on'
-- is a named report's named_since (telemetry.report,
-- 20261216181107_telemetry.sql).

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION stamp_usage_report_level()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW."usageReportLevel" IS DISTINCT FROM OLD."usageReportLevel" THEN
    IF current_setting('role', true) IN ('anon', 'authenticated') THEN
      RAISE EXCEPTION 'The usage report level can only be changed in Settings > Security'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW."usageReportLevelAt" := now();
    IF current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
      NEW."usageReportLevelBy" := NULL;
    END IF;
  ELSE
    NEW."usageReportLevelAt" := OLD."usageReportLevelAt";
    IF NEW."usageReportLevelBy" IS NOT NULL
       OR current_setting('role', true) IN ('anon', 'authenticated') THEN
      NEW."usageReportLevelBy" := OLD."usageReportLevelBy";
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "company_usageReportLevel_stamp" ON "company";
CREATE TRIGGER "company_usageReportLevel_stamp"
  BEFORE UPDATE ON "company"
  FOR EACH ROW EXECUTE FUNCTION stamp_usage_report_level();

-- Security definer: whoever changes the level has no rights in the telemetry
-- schema.
CREATE OR REPLACE FUNCTION telemetry.track_company_off()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_off BOOLEAN := NEW."usageReportLevel" = 'off' OR NEW."isSandbox";
  v_was BOOLEAN := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_was := OLD."usageReportLevel" = 'off' OR OLD."isSandbox";
  END IF;
  IF v_off <> v_was THEN
    PERFORM telemetry.mark_off(NEW."id", v_off);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS "company_usageReportLevel_off" ON "company";
CREATE TRIGGER "company_usageReportLevel_off"
  AFTER INSERT OR UPDATE OF "usageReportLevel", "isSandbox" ON "company"
  FOR EACH ROW EXECUTE FUNCTION telemetry.track_company_off();

-- Companies that are a sandbox already. How long they have been is not known,
-- so none of their days until they stop being one is ever reported.
INSERT INTO telemetry.off_period ("companyId", "offAt")
SELECT "id", '-infinity' FROM "company" WHERE "isSandbox"
ON CONFLICT DO NOTHING;

RESET lock_timeout;
