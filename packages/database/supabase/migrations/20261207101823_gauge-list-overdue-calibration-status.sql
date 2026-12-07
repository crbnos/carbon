-- The Gauges list now reads gaugeCalibrationStatusWithDueDate, which is
-- Out-of-Calibration once the next calibration date passes. Saved views keep
-- their filters, sorts, order, visibility and pinning on the renamed column.
UPDATE "tableView"
SET
  "filters" = CASE WHEN "filters" IS NULL THEN NULL ELSE ARRAY(
    SELECT regexp_replace(f, '^gaugeCalibrationStatus:', 'gaugeCalibrationStatusWithDueDate:')
    FROM unnest("filters") WITH ORDINALITY AS t(f, n)
    ORDER BY n
  ) END,
  "sorts" = CASE WHEN "sorts" IS NULL THEN NULL ELSE ARRAY(
    SELECT regexp_replace(s, '^gaugeCalibrationStatus:', 'gaugeCalibrationStatusWithDueDate:')
    FROM unnest("sorts") WITH ORDINALITY AS t(s, n)
    ORDER BY n
  ) END,
  "columnOrder" = array_replace("columnOrder", 'gaugeCalibrationStatus', 'gaugeCalibrationStatusWithDueDate'),
  "columnVisibility" = replace("columnVisibility"::text, '"gaugeCalibrationStatus"', '"gaugeCalibrationStatusWithDueDate"')::jsonb,
  "columnPinning" = replace("columnPinning"::text, '"gaugeCalibrationStatus"', '"gaugeCalibrationStatusWithDueDate"')::jsonb
WHERE "table" = 'gauge';
