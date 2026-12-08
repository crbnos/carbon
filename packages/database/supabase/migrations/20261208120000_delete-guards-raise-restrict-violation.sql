-- A trigger that refuses to delete a record still in use raises
-- restrict_violation (23001), what an ON DELETE RESTRICT key raises, so the
-- app reads it as a record still in use. foreign_key_violation (23503) is a
-- write that points at nothing.

CREATE OR REPLACE FUNCTION prevent_unit_of_measure_deletion_when_in_use()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, util, pg_temp
AS $$
DECLARE
  usage TEXT;
BEGIN
  -- The company itself is being deleted; let the cascade through.
  IF NOT EXISTS (SELECT 1 FROM "company" WHERE id = OLD."companyId") THEN
    RETURN OLD;
  END IF;

  SELECT string_agg(format('%s (%s)', u."tableName", u."count"), ', ' ORDER BY u."count" DESC)
  INTO usage
  FROM util.unit_of_measure_usage(OLD."code", OLD."companyId") u;

  IF usage IS NOT NULL THEN
    RAISE EXCEPTION
      'Cannot delete unit of measure "%" because it is in use: %', OLD."code", usage
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN OLD;
END;
$$;

CREATE OR REPLACE FUNCTION prevent_deleting_gauge_recorded_on_closed_inspection()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_setting('app.sync_in_progress', true) = 'true' THEN
    RETURN OLD;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "inspectionSamplingPlan" p
    JOIN "inspection" i
      ON i."id" = p."inspectionId"
     AND i."companyId" = p."companyId"
    WHERE p."gaugeId" = OLD."id"
      AND p."companyId" = OLD."companyId"
      AND i."status" IN ('Passed', 'Failed', 'Partial')
  ) THEN
    RAISE EXCEPTION 'Gauge % was used on a closed inspection. Set it to Inactive instead of deleting it.',
      COALESCE(OLD."gaugeId", OLD."id")
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN OLD;
END;
$$;
