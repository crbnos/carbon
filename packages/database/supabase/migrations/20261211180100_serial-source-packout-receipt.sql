-- Paired pack-out receipt helpers, numbering guards, preview state, and
-- replayable receipt confirmation.
-- util.post_job_receipt is forked from 20261202123102_job-ledger-rows-on-the-company-day.sql.
-- util.receive_job_output keeps its signature but now only forwards to
-- util.post_job_receipt, which holds its whole body, company-day posting dates
-- included. The function-redefinition-keeps-changes check reads the forwarder
-- alone, so it reports those lines as dropped.

CREATE OR REPLACE FUNCTION public.job_fitted_output_materials(p_job_id text, p_company_id text)
RETURNS TABLE(output_id text, component_id text, material_id text, quantity numeric)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public
AS $function$
  WITH movements AS (
    SELECT m.id AS material_id,
           CASE WHEN a.type = 'Unconsume' THEN ai."trackedEntityId" ELSE ao."trackedEntityId" END AS output_id,
           CASE WHEN a.type = 'Unconsume' THEN ao."trackedEntityId" ELSE ai."trackedEntityId" END AS component_id,
           CASE a.type WHEN 'Unconsume' THEN -ao.quantity WHEN 'Scrap' THEN -ai.quantity ELSE ai.quantity END AS quantity
    FROM "jobMaterial" m
    JOIN "trackedActivity" a ON a."sourceDocument" = 'Job Material' AND a."sourceDocumentId" = m.id
      AND a."companyId" = m."companyId" AND a.type IN ('Consume', 'Unconsume', 'Scrap')
    JOIN "trackedActivityInput" ai ON ai."trackedActivityId" = a.id AND ai."companyId" = a."companyId"
    JOIN "trackedActivityOutput" ao ON ao."trackedActivityId" = a.id AND ao."companyId" = a."companyId"
    WHERE m."jobId" = p_job_id AND m."companyId" = p_company_id
  )
  SELECT mv.output_id, mv.component_id, mv.material_id, LEAST(sum(mv.quantity), component.quantity)
  FROM movements mv
  JOIN "trackedEntity" component ON component.id = mv.component_id AND component."companyId" = p_company_id
  JOIN "trackedEntity" output ON output.id = mv.output_id AND output."companyId" = p_company_id
  JOIN job j ON j.id = p_job_id AND j."companyId" = output."companyId" AND j."itemId" = output."itemId"
  JOIN "jobMakeMethod" mm ON mm.id = output.attributes->>'Job Make Method' AND mm."companyId" = j."companyId"
    AND mm."jobId" = j.id AND mm."parentMaterialId" IS NULL
  WHERE component.status = 'Consumed' AND output.status <> 'Scrapped' AND output.quantity = 1
    AND output.attributes->>'Job' = j.id
  GROUP BY mv.output_id, mv.component_id, mv.material_id, component.quantity
  HAVING sum(mv.quantity) > 0
$function$;

CREATE OR REPLACE FUNCTION public.job_started_paired_outputs(p_job_id text, p_company_id text)
RETURNS SETOF text
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public
AS $function$
  SELECT output_id FROM job_fitted_output_materials(p_job_id, p_company_id)
  UNION
  SELECT il."trackedEntityId" FROM "itemLedger" il WHERE il."companyId" = p_company_id
    AND il."documentId" = p_job_id AND il."documentType" = 'Job Receipt'
$function$;

CREATE OR REPLACE FUNCTION public.job_scrapped_paired_output_count(p_job_id text, p_company_id text)
RETURNS integer
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public
AS $function$
  WITH job_outputs AS (
    SELECT unit.id, unit.quantity, unit.status, mm.id AS method_id
    FROM "trackedEntity" unit
    JOIN "job" j ON j.id = p_job_id AND j."companyId" = p_company_id AND j."itemId" = unit."itemId"
    JOIN "jobMakeMethod" mm ON mm.id = unit.attributes->>'Job Make Method' AND mm."companyId" = j."companyId"
      AND mm."jobId" = j.id AND mm."parentMaterialId" IS NULL
    WHERE unit."companyId" = p_company_id AND unit.attributes->>'Job' = p_job_id
  ), physical_scrap AS (
    SELECT count(*) AS quantity
    FROM job_outputs unit
    WHERE unit.quantity = 1 AND unit.status = 'Scrapped'
      AND EXISTS (
        SELECT 1 FROM "trackedActivityInput" ai
        JOIN "trackedActivity" activity ON activity.id = ai."trackedActivityId" AND activity."companyId" = ai."companyId"
        JOIN "jobOperation" op ON op.id = activity."sourceDocumentId" AND op."companyId" = activity."companyId"
        WHERE ai."trackedEntityId" = unit.id AND ai."companyId" = p_company_id
          AND activity.type = 'Scrap' AND activity."sourceDocument" = 'Job Operation' AND op."jobId" = p_job_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM "itemLedger" il
        WHERE il."companyId" = p_company_id AND il."documentId" = p_job_id
          AND il."documentType" = 'Job Receipt' AND il."trackedEntityId" = unit.id
      )
  ), started AS (
    SELECT count(*) AS quantity FROM job_started_paired_outputs(p_job_id, p_company_id)
  )
  SELECT CASE
    WHEN j.quantity = 1 AND physical_scrap.quantity = 0 AND started.quantity = 0
      AND (SELECT count(*) FROM job_outputs) = 1
      AND EXISTS (
        SELECT 1 FROM job_outputs unit
        WHERE unit.status = 'Rejected'
          AND NOT EXISTS (
            SELECT 1 FROM "itemLedger" il
            WHERE il."companyId" = p_company_id AND il."documentId" = p_job_id
              AND il."documentType" = 'Job Receipt' AND il."trackedEntityId" = unit.id
          )
      )
      AND EXISTS (
        SELECT 1 FROM "inspection" insp
        JOIN "jobOperation" op ON op.id = insp."sourceDocumentId" AND op."companyId" = insp."companyId"
        JOIN "productionQuantity" pq ON pq."jobOperationId" = op.id AND pq."companyId" = op."companyId"
        WHERE insp."companyId" = p_company_id AND insp."sourceDocument" = 'Job Operation'
          AND insp.status IN ('Failed', 'Partial') AND op."jobId" = p_job_id
          AND pq.type = 'Scrap' AND pq.quantity = 1 AND pq."scrapReasonId" IS NOT NULL
      )
    THEN 1
    ELSE LEAST(physical_scrap.quantity, GREATEST(0, j.quantity - started.quantity))::integer
  END
  FROM job j CROSS JOIN physical_scrap CROSS JOIN started
  WHERE j.id = p_job_id AND j."companyId" = p_company_id
$function$;

-- Packed outputs ready for receipt, each with its active pairing. On an MES
-- finish, each terminal operation's Complete activity must carry the CURRENT
-- active pairing ID so a completion recorded before an undo/rebind cannot
-- qualify a replacement component.
CREATE OR REPLACE FUNCTION util.completed_paired_units(p_job_id text, p_company_id text, p_finishing_operation jsonb)
RETURNS TABLE(id text, serial text, pairing_id text, held boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public
AS $function$
  WITH RECURSIVE operations AS (
    SELECT jo.id, jo."reworkId", jo."operationType",
      CASE WHEN jo.id = p_finishing_operation->>'id' THEN true ELSE jo.status = 'Done' END AS done,
      CASE WHEN jo.id = p_finishing_operation->>'id' THEN (p_finishing_operation->>'quantityComplete')::numeric
           ELSE jo."quantityComplete" END AS completed
    FROM "jobOperation" jo
    JOIN "jobMakeMethod" mm ON mm.id = jo."jobMakeMethodId" AND mm."companyId" = jo."companyId"
    WHERE jo."jobId" = p_job_id AND jo."companyId" = p_company_id
      AND mm."parentMaterialId" IS NULL AND jo.status <> 'Canceled'
  ), terminal AS (
    SELECT op.*
    FROM operations op
    WHERE NOT EXISTS (
      SELECT 1 FROM "jobOperationDependency" d JOIN operations child ON child.id = d."operationId"
      WHERE d."dependsOnId" = op.id AND child."reworkId" IS NOT DISTINCT FROM op."reworkId"
    )
  )
  SELECT output.id, pair.serial, pair.id AS pairing_id, quality.held
  FROM "jobUnitPairing" pair
  JOIN "job" j ON j.id = pair."jobId" AND j."companyId" = pair."companyId"
  JOIN "jobMaterial" material ON material.id = pair."jobMaterialId"
    AND material."companyId" = pair."companyId" AND material."jobId" = pair."jobId"
    AND material."isSerialSource"
  JOIN "trackedEntity" output ON output.id = pair."outputId" AND output."companyId" = pair."companyId"
  JOIN "trackedEntity" source ON source.id = pair."sourceId" AND source."companyId" = pair."companyId"
  CROSS JOIN LATERAL (
    SELECT output.status IN ('On Hold', 'Rejected') OR EXISTS (SELECT 1 FROM "unitQualityHold" hold
      WHERE hold."companyId" = pair."companyId" AND hold."trackedEntityId" = output.id) AS held
  ) quality
  WHERE pair."jobId" = p_job_id AND pair."companyId" = p_company_id AND pair."releasedAt" IS NULL
    AND COALESCE(source."itemId", CASE WHEN source."sourceDocument" = 'Item' THEN source."sourceDocumentId" END) = material."itemId"
    AND source.quantity = 1 AND source.status = 'Consumed'
    AND EXISTS (SELECT 1 FROM job_fitted_output_materials(p_job_id, p_company_id) fitted
      WHERE fitted.output_id = output.id AND fitted.component_id = source.id AND fitted.material_id = material.id)
    AND source."readableId" = pair.serial AND output."readableId" = pair.serial
    AND output."itemId" = j."itemId" AND output.attributes->>'Job' = j.id
    AND output.attributes->>'Job Make Method' = material."jobMakeMethodId"
    AND output.quantity = 1 AND output.status IN ('Reserved', 'Available', 'On Hold', 'Rejected')
    AND EXISTS (SELECT 1 FROM terminal WHERE "reworkId" IS NULL)
    -- A packed piece is receivable once fitted. Only the MES finish of a
    -- terminal operation (p_finishing_operation) requires each piece to be
    -- logged complete there, because that finish receives every piece it
    -- counts. A piece sent into rework must finish its rework operation
    -- before either path may receive it.
    AND NOT EXISTS (
      SELECT 1 FROM terminal t
      WHERE ((t."reworkId" IS NULL AND p_finishing_operation IS NOT NULL) OR EXISTS (
        SELECT 1 FROM "jobOperationTrackedEntity" scope
        WHERE scope."jobOperationId" = t.id AND scope."trackedEntityId" = output.id AND scope."companyId" = p_company_id
      ))
      AND NOT EXISTS (
        SELECT 1 FROM "trackedActivityOutput" ao
        JOIN "trackedActivity" activity ON activity.id = ao."trackedActivityId" AND activity."companyId" = ao."companyId"
        WHERE ao."trackedEntityId" = output.id AND ao."companyId" = p_company_id
          AND activity.type = 'Complete' AND activity."sourceDocument" = 'Job Operation'
          AND activity."sourceDocumentId" = t.id AND activity.attributes->>'Job' = p_job_id
          AND activity.attributes->>'Job Unit Pairing' = pair.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM "rework" rw
        JOIN terminal replacement ON replacement."reworkId" = rw.id
        JOIN "jobOperationTrackedEntity" scope ON scope."jobOperationId" = replacement.id
        WHERE rw."jobId" = p_job_id AND rw."companyId" = p_company_id
          AND rw."triggeredAtJobOperationId" = t.id
          AND scope."companyId" = p_company_id AND scope."trackedEntityId" = output.id
      )
    )
    AND NOT EXISTS (
      SELECT 1 FROM "itemLedger" il
      WHERE il."companyId" = p_company_id AND il."documentId" = p_job_id
        AND il."documentType" = 'Job Receipt' AND il."trackedEntityId" = output.id
    )
  ORDER BY pair.serial, output.id
$function$;

CREATE OR REPLACE FUNCTION public.job_receivable_paired_units(p_job_id text, p_company_id text)
RETURNS SETOF text LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public
AS $function$
  SELECT u.id FROM util.completed_paired_units(p_job_id, p_company_id, NULL) u
  WHERE NOT u.held ORDER BY u.serial, u.id;
$function$;

-- Protect destination itemSerialSequence: never spend a number on a unit whose
-- job inherits serials from a marked component.
CREATE OR REPLACE FUNCTION public.number_serial_units_for_receipt(
  p_unit_ids text[],
  p_item_id text,
  p_company_id text,
  p_location_id text
)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_ids text[];
  v_serials text[];
  v_location record;
BEGIN
  v_ids := ARRAY(
    SELECT te."id"
    FROM "trackedEntity" te
    JOIN unnest(p_unit_ids) WITH ORDINALITY AS u(id, ord) ON u.id = te."id"
    WHERE te."companyId" = p_company_id
      AND te."readableId" IS NULL
      AND (
        te.attributes->>'Job' IS NULL
        OR NOT job_requires_serial_pairing(te.attributes->>'Job', p_company_id)
      )
    ORDER BY u.ord
  );
  IF cardinality(v_ids) = 0 THEN
    RETURN 0;
  END IF;

  SELECT "code", "name"
  INTO v_location
  FROM "location"
  WHERE "id" = p_location_id
    AND "companyId" = p_company_id;

  v_serials := get_next_serial_numbers(
    p_item_id, p_company_id, cardinality(v_ids), v_location."code", v_location."name"
  );
  IF cardinality(v_serials) < cardinality(v_ids) THEN
    RETURN 0;
  END IF;

  UPDATE "trackedEntity" te
  SET "readableId" = s.serial
  FROM unnest(v_ids, v_serials) AS s(id, serial)
  WHERE te."id" = s.id
    AND te."companyId" = p_company_id;

  RETURN cardinality(v_ids);
END;
$function$;

-- Refuses a serial split of a job whose finished units take their serial from
-- a marked component. Returns true otherwise, so a SQL body can call it.
CREATE OR REPLACE FUNCTION util.assert_serial_split_allowed(p_job_id text, p_company_id text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path TO 'public' AS $function$
BEGIN
  IF job_requires_serial_pairing(p_job_id, p_company_id) THEN
    RAISE EXCEPTION 'Cannot split serial units for a job that inherits component serial numbers.';
  END IF;
  RETURN true;
END;
$function$;

-- Forked from 20261124175844_restore-serial-split-rpc.sql. Never split or number
-- a marked pack-out job through the legacy serial split RPC. The body stays
-- SQL-standard (BEGIN ATOMIC): its util references are bound when it is
-- created, so a caller without access to the util schema can still call it.
CREATE OR REPLACE FUNCTION public.split_serial_units_for_completion(
  p_job_id text, p_make_method_id text, p_company_id text, p_count integer
) RETURNS integer LANGUAGE sql SECURITY INVOKER SET search_path TO 'public'
BEGIN ATOMIC
  SELECT COALESCE((
    SELECT util.split_receivable_serial_units(p_job_id, m.id, p_company_id, p_count,
      util.lock_serial_split_exclusions(p_job_id, m.id, p_company_id))
    FROM "jobMakeMethod" m
    WHERE util.assert_serial_split_allowed(p_job_id, p_company_id)
      AND m.id = p_make_method_id AND m."jobId" = p_job_id AND m."companyId" = p_company_id
      AND p_count > 0
  ), 0);
END;

-- Extend receipt preview state with paired job metadata, active pairing IDs
-- and per-piece eligibility so preview and confirmation bind exact pairings
-- and destination. Forked from 20261124153817_unit-hold-review-fixes.sql.
CREATE OR REPLACE FUNCTION util.job_receipt_preview_state(p_job_id text, p_company_id text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO 'public'
AS $function$
  SELECT jsonb_build_object(
    'jobId', j.id, 'itemId', j."itemId", 'itemTrackingType', item."itemTrackingType", 'quantity', j.quantity,
    'salesOrderId', j."salesOrderId", 'salesOrderLineId', j."salesOrderLineId",
    'locationId', j."locationId", 'storageUnitId', j."storageUnitId",
    'projectId', j."projectId", 'projectElementId', j."projectElementId",
    'receiveToProjectStock', j."receiveToProjectStock", 'planningGroupId', j."planningGroupId",
    'quantityReceived', COALESCE(j."quantityReceivedToInventory", 0),
    'methodId', m.id, 'requiresSerialTracking', m."requiresSerialTracking",
    'requiresBatchTracking', m."requiresBatchTracking", 'sequenceId', seq.id,
    'fixedAssetId', j."fixedAssetId", 'fixedAssetClassId', j."fixedAssetClassId",
    'consumeToProject', j."consumeToProject",
    'isPairedJob', job_requires_serial_pairing(j.id, j."companyId"),
    'serialReceiptCapacity', CASE WHEN m."requiresSerialTracking" THEN (
      SELECT jsonb_build_object('held', c.held, 'receivable', c.receivable)
      FROM util.job_serial_receipt_capacity(
        j.id, j."companyId", m.id, j."itemId",
        CASE WHEN j."fixedAssetId" IS NOT NULL THEN 'asset' WHEN j."fixedAssetClassId" IS NOT NULL THEN 'class' END,
        ARRAY(SELECT DISTINCT h."trackedEntityId" FROM "trackedEntity" u
              JOIN "unitQualityHold" h ON h."trackedEntityId" = u.id AND h."companyId" = u."companyId"
              WHERE u."companyId" = m."companyId" AND u.attributes->>'Job Make Method' = m.id)
      ) c
    ) END,
    'trackedEntities', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', u.id, 'status', u.status, 'quantity', u.quantity, 'readableId', u."readableId",
        'createdAt', u."createdAt" AT TIME ZONE 'UTC',
        'fixedAsset', u.attributes ? 'Fixed Asset',
        'held', m."requiresSerialTracking" AND EXISTS (SELECT 1 FROM "unitQualityHold" h
                        WHERE h."trackedEntityId" = u.id AND h."companyId" = u."companyId"),
        'issued', u.status = 'Consumed' AND EXISTS (
          SELECT 1 FROM "itemLedger" l
          WHERE l."trackedEntityId" = u.id AND l."companyId" = u."companyId" AND l.quantity < 0),
        'received', (SELECT SUM(l.quantity) FROM "itemLedger" l
                     WHERE l."trackedEntityId" = u.id AND l."companyId" = u."companyId"
                       AND l."documentType" = 'Job Receipt' AND l."documentId" = j.id),
        'pairingId', active_pair.id,
        'pairedSerial', active_pair.serial,
        'pairedEligible', EXISTS (
          SELECT 1 FROM util.completed_paired_units(j.id, j."companyId", NULL) cpu
          WHERE cpu.id = u.id AND NOT cpu.held
        )
      ) ORDER BY u."readableId" NULLS LAST, u."createdAt", u.id)
      FROM "trackedEntity" u
      LEFT JOIN "jobUnitPairing" active_pair
        ON active_pair."companyId" = u."companyId"
       AND active_pair."jobId" = j.id
       AND active_pair."outputId" = u.id
       AND active_pair."releasedAt" IS NULL
      WHERE u."companyId" = m."companyId" AND u.attributes->>'Job Make Method' = m.id
        AND (m."requiresSerialTracking" OR m."requiresBatchTracking")
    ), '[]'::jsonb)
  )
  FROM "job" j
  JOIN "item" item ON item.id = j."itemId" AND item."companyId" = j."companyId"
  JOIN "jobMakeMethod" m ON m."jobId" = j.id AND m."companyId" = j."companyId"
                         AND m."parentMaterialId" IS NULL
  LEFT JOIN "itemSerialSequence" seq ON seq."itemId" = j."itemId" AND seq."companyId" = j."companyId"
  WHERE j.id = p_job_id AND j."companyId" = p_company_id
$function$;

CREATE OR REPLACE FUNCTION util.post_job_receipt(
  p_job_id text,
  p_quantity_complete numeric,
  p_storage_unit_id text,
  p_location_id text,
  p_company_id text,
  p_user_id text,
  p_expected_unit_ids text[],
  p_expected_pairings jsonb,
  p_automatic_finish boolean,
  p_worked_unit_ids text[],
  p_finishing_operation jsonb
)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_item_id TEXT;
  v_item_tracking_type "itemTrackingType";
  v_cogs_account TEXT;
  v_sales_order_line_id TEXT;
  v_line_quantity_complete NUMERIC;
  v_job_company_id TEXT;
  v_prior_quantity_received NUMERIC;
  v_quantity_received_to_inventory NUMERIC;
  v_hold_units BOOLEAN := false;
  v_unidentified_prior NUMERIC;
  v_prior_other_units INTEGER;
  v_anonymous_quantity NUMERIC;
  v_named_only BOOLEAN := false;
  v_blocked_unit_ids TEXT[] := '{}';
  v_held_quantity NUMERIC;
  v_receivable_quantity NUMERIC;
  v_job_id_readable TEXT;
  v_job_make_method RECORD;
  v_tracked_entity RECORD;
  v_posting_status "journalEntryStatus";
  v_company_group_id TEXT;
  v_raw_materials_account TEXT;
  v_finished_goods_account TEXT;
  v_item_inventory_account TEXT;
  v_item_inventory_description TEXT;
  v_wip_account TEXT;
  v_labor_absorption_account TEXT;
  v_overhead_absorption_account TEXT;
  v_dimension_item_posting_group TEXT;
  v_dimension_item TEXT;
  v_dimension_location TEXT;
  v_dimension_cost_center TEXT;
  v_dimension_employee TEXT;
  v_event RECORD;
  v_duration_hours NUMERIC;
  v_rate NUMERIC;
  v_labor_cost NUMERIC;
  v_overhead_cost NUMERIC;
  v_event_reference TEXT;
  v_labor_journal_line_reference TEXT;
  v_labor_accounting_period_id TEXT;
  v_labor_journal_entry_id TEXT;
  v_labor_journal_id TEXT;
  v_labor_jl_id TEXT;
  v_accumulated_wip_cost NUMERIC;
  v_today DATE;
  v_journal_line_reference TEXT;
  v_accounting_period_id TEXT;
  v_journal_entry_id TEXT;
  v_journal_id TEXT;
  v_jl_ids TEXT[];
  v_new_per_unit_cost NUMERIC;
  v_costing_method TEXT;
  v_existing_unit_cost NUMERIC;
  v_item_posting_group_id TEXT;
  v_job_location_id TEXT;
  v_total_qty_on_hand NUMERIC;
  v_prior_qty NUMERIC;
  v_prior_value NUMERIC;
  v_new_unit_cost NUMERIC;
  v_serial_unit_ids TEXT[];
  v_paired BOOLEAN := false;
  v_partial_paired_receipt BOOLEAN := false;
  v_planned_quantity NUMERIC;
  v_production_quantity NUMERIC;
  v_backflush_quantity NUMERIC;
  v_scrapped_outputs INTEGER := 0;
  v_selected_direct_cost NUMERIC := 0;
  v_unit_direct_costs NUMERIC[];
  v_pending_direct_cost NUMERIC := 0;
  v_receipt_backflush_cost NUMERIC := 0;
  v_wip_before_backflush NUMERIC := 0;
  v_confirmed_units INTEGER := 0;
  v_issued_units_received NUMERIC := 0;
  v_units_taken INTEGER;
  v_seed_units_left NUMERIC := 0;
  v_units_without_row NUMERIC := 0;
  -- Merge: the units issued before the receipt, per stripe, so each stripe's
  -- Output layer leaves them out of its remaining quantity.
  v_stripe_issued_units NUMERIC[] := '{}';
  v_company_today DATE := company_today(p_company_id);
  v_job_asset_class_id TEXT;
  v_job_asset_id TEXT;
  v_asset_target TEXT;
  v_target_class RECORD;
  v_asset_ids TEXT[] := '{}';
  v_transfer_ids TEXT[] := '{}';
  v_asset_unit_ids TEXT[];
  v_split_done BOOLEAN := false;
  v_new_asset_id TEXT;
  v_transfer_id TEXT;
  v_per_unit_cost NUMERIC;
  v_activity_id TEXT;
  v_asset_class_id TEXT;
  v_journal_source_type "journalEntrySourceType" := 'Job Receipt';
  v_journal_document_type "journalLineDocumentType" := 'Job Receipt';
  v_journal_description TEXT;
  v_dimension_fixed_asset_class TEXT;
  i INTEGER;
  v_consume_to_project BOOLEAN;
  v_project_id TEXT;
  v_project_element_id TEXT;
  v_debit_account TEXT;
  v_dimension_project TEXT;
  v_dimension_project_element TEXT;
  v_capital_job BOOLEAN := FALSE;
  v_receive_to_project_stock BOOLEAN;
  v_output_project_id TEXT;
  v_planning_group_id TEXT;
  -- The stripes this completion receives into, in order: one stripe (the
  -- output project, or common stock) for every job but a grouped one.
  v_stripe_project_ids TEXT[];
  v_stripe_quantities NUMERIC[];
  v_stripe_peg_ids TEXT[];
  v_stripe_index INTEGER;
  v_unit_offset INTEGER;
  v_stripe_units INTEGER;
  v_ledger_id TEXT;
  v_layer_cost NUMERIC;
  v_layer_cost_left NUMERIC;
  v_job_status "jobStatus";
BEGIN
  PERFORM assert_company_access(p_company_id);

  -- Never let a NULL user reach NOT NULL audit columns; fall back to the job creator
  p_user_id := COALESCE(p_user_id, (SELECT "createdBy" FROM "job" WHERE id = p_job_id));

  -- Fetch job details. The row lock makes a concurrent completion wait and then
  -- read this completion's cumulative quantity, so both cannot compute the same
  -- receipt delta.
  SELECT "itemId", "quantityReceivedToInventory", "jobId", "locationId", "salesOrderLineId", "companyId",
         "fixedAssetClassId", "fixedAssetId", "consumeToProject", "projectId", "projectElementId",
         "receiveToProjectStock", "planningGroupId", status, quantity, COALESCE("productionQuantity", quantity)
  INTO STRICT v_item_id, v_prior_quantity_received, v_job_id_readable, v_job_location_id, v_sales_order_line_id, v_job_company_id,
              v_job_asset_class_id, v_job_asset_id, v_consume_to_project, v_project_id, v_project_element_id,
              v_receive_to_project_stock, v_planning_group_id, v_job_status, v_planned_quantity, v_production_quantity
  FROM "job"
  WHERE id = p_job_id
  FOR UPDATE;

  -- Receive to project stock: the output enters the stock stripe of the job's
  -- project, when that project has project stock. Every other job receives
  -- into common stock (NULL).
  IF COALESCE(v_receive_to_project_stock, FALSE) AND v_project_id IS NOT NULL THEN
    SELECT CASE WHEN "projectStock" THEN v_project_id END
    INTO v_output_project_id
    FROM "project"
    WHERE id = v_project_id
      AND "companyId" = p_company_id;
  END IF;

  -- SECURITY DEFINER bypasses RLS: bind the call to the job's own company so a
  -- caller can never complete another tenant's job or post into a mismatched
  -- company's ledger/journal.
  IF p_company_id IS NULL OR v_job_company_id IS DISTINCT FROM p_company_id THEN
    RAISE EXCEPTION 'Job % does not belong to company %', p_job_id, COALESCE(p_company_id, '<null>');
  END IF;

  -- A Closed job's WIP is written off and a Cancelled job's picks are
  -- returned: receiving into either would bring units in at no cost.
  IF v_job_status IN ('Closed', 'Cancelled') THEN
    RAISE EXCEPTION 'Job % is %, so it cannot be completed', v_job_id_readable, v_job_status;
  END IF;

  -- A caller that names no location receives into the job's own location. A
  -- bin of another location would split the units between two counts, so:
  --   * a storage unit the caller names must be at that location, else refused;
  --   * with none named, the job's own storage unit is used when it is at that
  --     location, and skipped when it is not (a stale default must not block
  --     the completion).
  -- A caller that names a location keeps its own storage unit choice: the job's
  -- storage unit belongs to the job's location.
  IF p_location_id IS NULL THEN
    p_location_id := v_job_location_id;
    IF p_storage_unit_id IS NULL THEN
      SELECT j."storageUnitId"
      INTO p_storage_unit_id
      FROM "job" j
      INNER JOIN "storageUnit" su
        ON su.id = j."storageUnitId"
        AND su."companyId" = p_company_id
        AND su."locationId" = v_job_location_id
      WHERE j.id = p_job_id
        AND j."companyId" = p_company_id;
    ELSIF NOT EXISTS (
      SELECT 1
      FROM "storageUnit"
      WHERE id = p_storage_unit_id
        AND "companyId" = p_company_id
        AND "locationId" = v_job_location_id
    ) THEN
      RAISE EXCEPTION 'Storage unit % is not at the location of job %', p_storage_unit_id, v_job_id_readable;
    END IF;
  END IF;

  -- Make to Asset: a job that targets a fixed asset class completes into one
  -- new asset per unit; a job attached to a Construction in Progress asset
  -- sweeps its cost onto that asset. Either way the units never enter stock.
  v_asset_target := CASE
    WHEN v_job_asset_id IS NOT NULL THEN 'asset'
    WHEN v_job_asset_class_id IS NOT NULL THEN 'class'
  END;

  IF v_asset_target IS NOT NULL AND v_sales_order_line_id IS NOT NULL THEN
    RAISE EXCEPTION 'A job linked to a sales order line cannot complete to a fixed asset';
  END IF;

  -- Consume to project: the job's material, labor and overhead were charged to
  -- the project as they were incurred, so its output never enters stock or WIP.
  -- Nothing is left to sweep onto an asset.
  IF v_consume_to_project AND v_asset_target IS NOT NULL THEN
    RAISE EXCEPTION 'A job that consumes to a project cannot complete to a fixed asset';
  END IF;

  -- Non-Inventory items (services) never enter inventory
  SELECT "itemTrackingType"
  INTO v_item_tracking_type
  FROM "item"
  WHERE id = v_item_id
    AND "companyId" = p_company_id;

  -- A job that targets a class makes new assets, and every one of them is a
  -- fleet unit that rental, return to inventory and capitalization follow by
  -- its serial. So the item must be serialized, whatever the quantity.
  IF v_asset_target = 'class'
     AND v_item_tracking_type IS DISTINCT FROM 'Serial' THEN
    RAISE EXCEPTION 'A job that completes to a fixed asset class needs a serialized item';
  END IF;

  -- A sweep onto an asset under construction makes no new unit, so an
  -- unserialized item is fine there, but only as a single unit: an untracked
  -- or batch quantity cannot be told apart.
  IF v_asset_target = 'asset'
     AND v_item_tracking_type IS DISTINCT FROM 'Serial'
     AND COALESCE(p_quantity_complete, 0) <> 1 THEN
    RAISE EXCEPTION 'Make to Asset needs a serialized item or a quantity of one';
  END IF;

  -- A stocked item completed at zero marks the job Completed, receives nothing
  -- and backflushes nothing. Refuse it at the one function every completion path
  -- crosses (ERP complete route, API/MCP, sync_finish_job_operation).
  IF v_item_tracking_type IS DISTINCT FROM 'Non-Inventory'
     AND COALESCE(p_quantity_complete, 0) <= 0 THEN
    RAISE EXCEPTION 'Quantity completed must be greater than 0 for job %', v_job_id_readable;
  END IF;

  -- Delta for this completion: drives the itemLedger/costLedger quantities and
  -- the WIP-discharge journal. The job column itself stores the CUMULATIVE
  -- quantity (get_inventory_quantities computes on-production supply as
  -- production + scrap - received - shipped, which requires cumulative).
  v_quantity_received_to_inventory := p_quantity_complete - COALESCE(v_prior_quantity_received, 0);

  -- Fetch jobMakeMethod for the top-level (no parentMaterialId)
  SELECT *
  INTO STRICT v_job_make_method
  FROM "jobMakeMethod"
  WHERE "jobId" = p_job_id
    AND "parentMaterialId" IS NULL;

  -- Serial units are received one tracked entity at a time, so a fractional
  -- quantity cannot be honoured; it would be stored on the job and rounded by
  -- the receipt.
  IF v_job_make_method."requiresSerialTracking"
     AND p_quantity_complete <> trunc(p_quantity_complete) THEN
    RAISE EXCEPTION 'Quantity completed must be a whole number for serial-tracked job %', v_job_id_readable;
  END IF;

  -- A completion receives eligible serials only. Closing an issue releases
  -- an accepted serial. Scrap and Return to Supplier exclude that serial
  -- from subsequent receipts while the company uses quality holds. Finishing an
  -- operation by hand, the ERP's Complete and a batch completion name no unit,
  -- so this is where a unit on hold is kept out of stock.
  v_paired := job_requires_serial_pairing(p_job_id, p_company_id);

  IF NOT v_paired AND v_job_make_method."requiresSerialTracking" THEN
    SELECT COALESCE(cs."holdUnitsWithOpenIssues", false)
    INTO v_hold_units
    FROM "companySettings" cs
    WHERE cs.id = p_company_id;
    v_hold_units := COALESCE(v_hold_units, false);

    IF v_hold_units OR p_worked_unit_ids IS NOT NULL THEN
      -- Quality's disposition posting locks the affected units. Wait for any
      -- such posting, then read issue state in a new statement. Keep the ids
      -- from that snapshot for the cap, seed splitting and both receipt paths.
      PERFORM te.id FROM "trackedEntity" te
      WHERE te."companyId" = p_company_id AND te.attributes->>'Job Make Method' = v_job_make_method.id
      ORDER BY te.id FOR UPDATE;

      v_blocked_unit_ids := ARRAY(
        SELECT DISTINCT te.id FROM "trackedEntity" te JOIN "unitQualityHold" h
          ON h."trackedEntityId" = te.id AND h."companyId" = te."companyId"
        WHERE te."companyId" = p_company_id AND te.attributes->>'Job Make Method' = v_job_make_method.id
      );

      IF p_worked_unit_ids IS NOT NULL THEN
        -- A multi-unit receipt on a seed identifies one row. Its remaining
        -- quantity has already been received, but cannot be tied to a serial.
        SELECT GREATEST(COALESCE(v_prior_quantity_received, 0) - count(*), 0),
               count(*) FILTER (WHERE NOT (prior.unit_id = ANY(p_worked_unit_ids)))
        INTO v_unidentified_prior, v_prior_other_units
        FROM util.received_job_serials(p_job_id, p_company_id) prior(unit_id);

        -- Receipts of other serials cover anonymous work. Apply any grouped
        -- prior quantity to the remaining anonymous slots before named units.
        v_anonymous_quantity := GREATEST(p_quantity_complete - cardinality(p_worked_unit_ids) - v_prior_other_units, 0);
        v_named_only := v_anonymous_quantity <= v_unidentified_prior;

        -- A named completion receives the worked serials not received yet.
        -- An ineligible named serial does not create an anonymous slot.
        SELECT count(*) FILTER (WHERE NOT (te.id = ANY(v_blocked_unit_ids))),
               count(*) FILTER (WHERE te.id = ANY(v_blocked_unit_ids))
        INTO v_receivable_quantity, v_held_quantity
        FROM "trackedEntity" te
        WHERE te."companyId" = p_company_id
          AND te.attributes->>'Job Make Method' = v_job_make_method.id
          AND te.id = ANY(p_worked_unit_ids)
          AND te.quantity = 1
          AND NOT EXISTS (
            SELECT 1 FROM util.received_job_serials(p_job_id, p_company_id) prior(unit_id)
            WHERE prior.unit_id = te.id
          )
          -- A held unit still explains the shortfall after Quality marks it
          -- Rejected. Only the receivable count requires an eligible status.
          AND (te.id = ANY(v_blocked_unit_ids) OR CASE WHEN v_asset_target IS NULL THEN
                te.status NOT IN ('Consumed', 'Rejected', 'Scrapped') OR (
                  te.status = 'Consumed' AND EXISTS (
                    SELECT 1 FROM "itemLedger" il
                    WHERE il."trackedEntityId" = te.id AND il."companyId" = p_company_id AND il.quantity < 0
                  )
                )
              ELSE te.status NOT IN ('Consumed', 'Rejected', 'Scrapped') AND NOT (te.attributes ? 'Fixed Asset')
              END);

        v_quantity_received_to_inventory := GREATEST(v_receivable_quantity + v_anonymous_quantity - v_unidentified_prior, 0);
        p_quantity_complete := COALESCE(v_prior_quantity_received, 0) + v_quantity_received_to_inventory;
        IF v_quantity_received_to_inventory = 0 AND v_held_quantity > 0 AND
           v_receivable_quantity + v_anonymous_quantity + v_held_quantity > v_unidentified_prior THEN
          RAISE EXCEPTION 'Job % has no unit to receive: % unit(s) are blocked by a quality issue',
            v_job_id_readable, v_held_quantity;
        END IF;
      END IF;

      IF NOT v_named_only AND cardinality(v_blocked_unit_ids) > 0 THEN
        -- Count actual remaining units. A multi-unit seed may have been
        -- partly received, a replacement may exceed the original unit count,
        -- and inspection may have rejected a peer with no linked NCR. The
        -- Complete dialog reads the same capacity from the preview state.
        SELECT c.held, c.receivable
        INTO v_held_quantity, v_receivable_quantity
        FROM util.job_serial_receipt_capacity(
          p_job_id, p_company_id, v_job_make_method.id, v_item_id, v_asset_target, v_blocked_unit_ids
        ) c;

        IF v_held_quantity > 0 THEN
          p_quantity_complete := LEAST(p_quantity_complete, COALESCE(v_prior_quantity_received, 0) + v_receivable_quantity);
          v_quantity_received_to_inventory := p_quantity_complete - COALESCE(v_prior_quantity_received, 0);
          IF v_quantity_received_to_inventory = 0 AND v_receivable_quantity = 0 THEN
            RAISE EXCEPTION 'Job % has no unit to receive: % unit(s) are blocked by a quality issue',
              v_job_id_readable, v_held_quantity;
          END IF;
        END IF;
      END IF;
    END IF;
  END IF;

  -- The quantity is cumulative, so a stocked job cannot be completed at less than
  -- it has already received: the negative delta would post a negative receipt,
  -- cost layer and WIP journal. Received stock is corrected through inventory
  -- adjustments, not by re-completing the job. Non-Inventory jobs never receive.
  IF v_item_tracking_type IS DISTINCT FROM 'Non-Inventory'
     AND p_quantity_complete < COALESCE(v_prior_quantity_received, 0) THEN
    RAISE EXCEPTION 'Quantity completed cannot be lower than the % already received for job %',
      COALESCE(v_prior_quantity_received, 0), v_job_id_readable;
  END IF;

  IF NOT v_paired AND (p_expected_pairings IS NOT NULL) THEN
    RAISE EXCEPTION 'The job no longer receives paired units. Reopen the job receipt.';
  END IF;

  IF v_paired THEN
    IF v_asset_target IS NOT NULL OR v_consume_to_project OR v_item_tracking_type IS DISTINCT FROM 'Serial'
       OR NOT v_job_make_method."requiresSerialTracking" THEN
      RAISE EXCEPTION 'Job % has packed units and must receive them as serialized stock', v_job_id_readable;
    END IF;
    IF p_quantity_complete IS NULL OR p_quantity_complete > v_planned_quantity THEN
      RAISE EXCEPTION 'Enter a cumulative packed quantity between 1 and % for job %', v_planned_quantity, v_job_id_readable;
    END IF;

    -- Reject terminal Outside Processing on paired jobs at the receipt boundary too.
    IF EXISTS (
      SELECT 1
      FROM "jobOperation" jo
      JOIN "jobMakeMethod" mm ON mm.id = jo."jobMakeMethodId" AND mm."companyId" = jo."companyId"
      WHERE jo."jobId" = p_job_id AND jo."companyId" = p_company_id
        AND mm."parentMaterialId" IS NULL AND jo.status <> 'Canceled'
        AND jo."operationType" = 'Outside Processing'
        AND NOT EXISTS (
          SELECT 1 FROM "jobOperationDependency" d
          JOIN "jobOperation" child ON child.id = d."operationId"
          JOIN "jobMakeMethod" cmm ON cmm.id = child."jobMakeMethodId" AND cmm."companyId" = child."companyId"
          WHERE d."dependsOnId" = jo.id AND cmm."parentMaterialId" IS NULL AND child.status <> 'Canceled'
            AND child."reworkId" IS NOT DISTINCT FROM jo."reworkId"
        )
    ) THEN
      RAISE EXCEPTION 'Serial-source pack-out is not supported when the final operation is Outside Processing';
    END IF;

    -- Legacy and ambiguous receipts cannot be used as a starting balance for a paired receipt.
    IF EXISTS (
      SELECT 1 FROM "itemLedger" il LEFT JOIN "jobUnitPairing" p
        ON p."outputId" = il."trackedEntityId" AND p."companyId" = il."companyId"
        AND p."jobId" = il."documentId" AND p."releasedAt" IS NULL
      WHERE il."companyId" = p_company_id AND il."documentId" = p_job_id
        AND il."documentType" = 'Job Receipt' AND il."entryType" = 'Assembly Output'
      HAVING count(*) <> COALESCE(v_prior_quantity_received, 0)
        OR count(DISTINCT p."outputId") <> count(*) OR bool_or(il.quantity <> 1 OR il."itemId" <> v_item_id)
    ) THEN
      RAISE EXCEPTION 'Existing receipts on job % do not match its packed units', v_job_id_readable;
    END IF;

    v_scrapped_outputs := job_scrapped_paired_output_count(p_job_id, p_company_id);

    IF NOT p_automatic_finish THEN
      IF p_expected_unit_ids IS NULL OR p_expected_pairings IS NULL
         OR cardinality(p_expected_unit_ids) <> v_quantity_received_to_inventory THEN
        RAISE EXCEPTION 'Paired pack-out receipt requires confirming the exact output units and active pairings.';
      END IF;
      IF (SELECT count(DISTINCT uid) FROM unnest(p_expected_unit_ids) uid) <> cardinality(p_expected_unit_ids) THEN
        RAISE EXCEPTION 'Duplicate output units in receipt confirmation.';
      END IF;

      v_serial_unit_ids := ARRAY(
        SELECT u.id
        FROM util.completed_paired_units(p_job_id, p_company_id, NULL) u
        JOIN unnest(p_expected_unit_ids) WITH ORDINALITY req(id, ord) ON req.id = u.id
        WHERE NOT u.held
          AND p_expected_pairings->>u.id IS NOT NULL
          AND p_expected_pairings->>u.id = u.pairing_id
        ORDER BY req.ord
      );
      IF cardinality(v_serial_unit_ids) <> v_quantity_received_to_inventory THEN
        RAISE EXCEPTION 'The serials or pairings available for this receipt changed. Reopen the Complete dialog and review the units.';
      END IF;
    ELSE
      v_serial_unit_ids := ARRAY(
        SELECT u.id
        FROM util.completed_paired_units(p_job_id, p_company_id, p_finishing_operation) u
        WHERE NOT u.held
        ORDER BY u.serial, u.id
        LIMIT v_quantity_received_to_inventory::integer
      );
      IF cardinality(v_serial_unit_ids) <> v_quantity_received_to_inventory THEN
        RAISE EXCEPTION 'Only % completed paired unit(s) are ready on job %; % requested. Scan and log each production unit first.',
          cardinality(v_serial_unit_ids), v_job_id_readable, v_quantity_received_to_inventory;
      END IF;
    END IF;

    -- Lock the exact pairings, sources and outputs in deterministic outputId order and re-verify eligibility.
    PERFORM 1 FROM "jobUnitPairing" p
      JOIN "trackedEntity" source ON source.id = p."sourceId" AND source."companyId" = p."companyId"
      JOIN "trackedEntity" output ON output.id = p."outputId" AND output."companyId" = p."companyId"
      WHERE p."companyId" = p_company_id AND p."jobId" = p_job_id AND p."releasedAt" IS NULL
        AND p."outputId" = ANY(v_serial_unit_ids)
      ORDER BY p."outputId" FOR UPDATE OF p, source, output;

    SELECT count(*),
           COALESCE(array_agg(u.id ORDER BY req.ord) FILTER (WHERE NOT u.held), '{}')
      INTO v_confirmed_units, v_serial_unit_ids
    FROM util.completed_paired_units(p_job_id, p_company_id, p_finishing_operation) u
    JOIN unnest(v_serial_unit_ids) WITH ORDINALITY req(id, ord) ON req.id = u.id
    WHERE NOT u.held
      AND (p_automatic_finish OR (p_expected_pairings->>u.id = u.pairing_id));

    IF v_confirmed_units <> v_quantity_received_to_inventory THEN
      RAISE EXCEPTION 'The serials or pairings available for this receipt changed. Reopen the Complete dialog and review the units.';
    END IF;

    v_quantity_received_to_inventory := cardinality(v_serial_unit_ids);
    p_quantity_complete := COALESCE(v_prior_quantity_received, 0) + v_quantity_received_to_inventory;
    v_partial_paired_receipt := (p_quantity_complete + v_scrapped_outputs) < v_planned_quantity;

    IF v_quantity_received_to_inventory = 0 AND (v_partial_paired_receipt OR v_job_status IN ('Completed', 'Closed')) THEN
      RETURN;
    END IF;
  END IF;

  -- Update job status. A partial receipt of a paired job updates cumulative
  -- received quantity only, keeping the job open on the shop floor and leaving
  -- terminal operations available for remaining pieces.
  IF v_paired AND v_partial_paired_receipt THEN
    UPDATE "job"
    SET "quantityReceivedToInventory" = p_quantity_complete,
        "updatedAt" = NOW(),
        "updatedBy" = p_user_id
    WHERE id = p_job_id;
  ELSE
    UPDATE "job"
    SET status = 'Completed',
        "completedDate" = NOW(),
        "quantityComplete" = p_quantity_complete,
        "quantityReceivedToInventory" = CASE
          WHEN v_item_tracking_type = 'Non-Inventory' OR v_consume_to_project THEN v_prior_quantity_received
          ELSE p_quantity_complete
        END,
        "updatedAt" = NOW(),
        "updatedBy" = p_user_id
    WHERE id = p_job_id;
  END IF;

  -- Make to Asset: the newly completed units leave the job as fixed assets
  -- instead of stock. Assets and their transfers are created at cost 0 here and
  -- priced once the WIP journal exists below; with accounting disabled they stay
  -- at 0, the same posture as registering an asset with accounting off.
  IF v_asset_target IS NOT NULL AND v_quantity_received_to_inventory > 0 THEN
    IF v_asset_target = 'class' THEN
      SELECT fac.*
      INTO STRICT v_target_class
      FROM "fixedAssetClass" fac
      WHERE fac.id = v_job_asset_class_id
        AND fac."companyId" = p_company_id;
    ELSE
      SELECT fac.*
      INTO STRICT v_target_class
      FROM "fixedAsset" fa
      JOIN "fixedAssetClass" fac ON fac.id = fa."fixedAssetClassId"
      WHERE fa.id = v_job_asset_id
        AND fa."companyId" = p_company_id;

      -- Only a Construction in Progress asset accumulates cost; sweeping WIP
      -- onto a live, depreciating asset would restate its basis.
      IF NOT v_target_class."isConstructionInProgress" THEN
        RAISE EXCEPTION 'Job % targets fixed asset % which is not in a Construction in Progress class',
          v_job_id_readable, v_job_asset_id;
      END IF;
    END IF;
    v_asset_class_id := v_target_class.id;

    IF v_job_make_method."requiresSerialTracking" THEN
      -- The same unit order as a receipt: shop-floor-finished units first, then
      -- by serial number. A unit already turned into an asset is never taken
      -- twice (it is Consumed and carries the asset id).
      --
      -- Units still on the job's unsplit seed (a deferred serial number timing)
      -- are split off and the units picked again, then the units taken are
      -- numbered: the completion is their first touch.
      LOOP
        v_asset_unit_ids := ARRAY(
          SELECT te.id
          FROM "trackedEntity" te
          WHERE te.attributes->>'Job Make Method' = v_job_make_method.id
            AND te."companyId" = p_company_id
            AND te.status NOT IN ('Consumed', 'Rejected', 'Scrapped')
            AND te.quantity = 1
            AND NOT (te.attributes ? 'Fixed Asset')
            AND NOT (te.id = ANY(v_blocked_unit_ids))
            AND (NOT v_named_only OR te.id = ANY(p_worked_unit_ids))
          ORDER BY
            (te.id = ANY(p_worked_unit_ids)) DESC,
            CASE te.status WHEN 'Available' THEN 0 WHEN 'Reserved' THEN 1 ELSE 2 END,
            te."readableId" NULLS LAST,
            te."createdAt",
            te.id
          FOR UPDATE OF te
        );
        EXIT WHEN v_named_only OR v_split_done
          OR COALESCE(array_length(v_asset_unit_ids, 1), 0) >= v_quantity_received_to_inventory;
        v_split_done := true;
        EXIT WHEN util.split_receivable_serial_units(
          p_job_id, v_job_make_method.id, p_company_id,
          v_quantity_received_to_inventory::INTEGER - COALESCE(array_length(v_asset_unit_ids, 1), 0), v_blocked_unit_ids
        ) = 0;
      END LOOP;

      IF COALESCE(array_length(v_asset_unit_ids, 1), 0) < v_quantity_received_to_inventory THEN
        RAISE EXCEPTION 'Job % has % serial unit(s) left to capitalize, fewer than the % being completed',
          v_job_id_readable, COALESCE(array_length(v_asset_unit_ids, 1), 0), v_quantity_received_to_inventory;
      END IF;

      v_asset_unit_ids := v_asset_unit_ids[1:v_quantity_received_to_inventory::INTEGER];
      PERFORM number_serial_units_for_receipt(
        v_asset_unit_ids, v_item_id, p_company_id, v_job_location_id
      );
    ELSE
      -- A class target makes one asset per serial unit. A job created before
      -- its item was serialized has no units to follow, and would otherwise
      -- make ONE asset for the whole quantity.
      IF v_asset_target = 'class' THEN
        RAISE EXCEPTION 'Job % does not track serial numbers, so it cannot complete to a fixed asset class',
          v_job_id_readable;
      END IF;
      -- One untracked or batch unit swept onto an asset under construction; the
      -- guard above holds the quantity at 1.
      v_asset_unit_ids := ARRAY[NULL::TEXT];
    END IF;

    FOR i IN 1..array_length(v_asset_unit_ids, 1) LOOP
      IF v_asset_target = 'class' THEN
        INSERT INTO "fixedAsset" (
          "fixedAssetId", "fixedAssetClassId", name, "serialNumber",
          "itemId", "trackedEntityId", quantity, status,
          "depreciationMethod", "usefulLifeMonths", "residualValuePercent",
          "acquisitionCost", "acquisitionDate", "depreciationStartDate",
          "locationId", "companyId", "createdBy"
        )
        SELECT
          get_next_sequence('fixedAsset', p_company_id), v_job_asset_class_id,
          it.name || ' ' || COALESCE(te."readableId", v_job_id_readable), te."readableId",
          v_item_id, v_asset_unit_ids[i], 1,
          CASE WHEN v_target_class."isConstructionInProgress" THEN 'Under Construction' ELSE 'Active' END::"fixedAssetStatus",
          v_target_class."depreciationMethod", v_target_class."usefulLifeMonths", v_target_class."residualValuePercent",
          0, v_company_today, v_company_today,
          v_job_location_id, p_company_id, p_user_id
        FROM "item" it
        LEFT JOIN "trackedEntity" te ON te.id = v_asset_unit_ids[i]
        WHERE it.id = v_item_id
        RETURNING id INTO v_new_asset_id;

        INSERT INTO "fixedAssetTransfer" (
          "transferId", type, "sourceType", "fixedAssetId", "itemId", "trackedEntityId",
          "jobId", "locationId", quantity, "transferDate", amount, status,
          "postedAt", "postedBy", "companyId", "createdBy"
        ) VALUES (
          get_next_sequence('fixedAssetTransfer', p_company_id), 'Capitalization', 'Job',
          v_new_asset_id, v_item_id, v_asset_unit_ids[i],
          p_job_id, v_job_location_id, 1, v_company_today, 0, 'Posted',
          NOW(), p_user_id, p_company_id, p_user_id
        )
        RETURNING id INTO v_transfer_id;

        v_asset_ids := v_asset_ids || v_new_asset_id;
        v_transfer_ids := v_transfer_ids || v_transfer_id;
      ELSE
        v_new_asset_id := v_job_asset_id;
      END IF;

      -- The unit is consumed into the asset: it is no longer stock, and the
      -- asset id on its attributes is how the fleet finds it again.
      IF v_asset_unit_ids[i] IS NOT NULL THEN
        UPDATE "trackedEntity"
        SET status = 'Consumed',
            attributes = COALESCE(attributes, '{}'::jsonb) || jsonb_build_object('Fixed Asset', v_new_asset_id)
        WHERE id = v_asset_unit_ids[i];

        INSERT INTO "trackedActivity" (
          type, "sourceDocument", "sourceDocumentId", "sourceDocumentReadableId",
          attributes, "companyId", "createdBy"
        )
        SELECT
          'Capitalize', 'Fixed Asset', fa.id, fa."fixedAssetId",
          jsonb_build_object('Fixed Asset', fa.id, 'Job', p_job_id), p_company_id, p_user_id
        FROM "fixedAsset" fa
        WHERE fa.id = v_new_asset_id
        RETURNING id INTO v_activity_id;

        INSERT INTO "trackedActivityInput" (
          "trackedActivityId", "trackedEntityId", quantity, "companyId", "createdBy"
        ) VALUES (
          v_activity_id, v_asset_unit_ids[i], 1, p_company_id, p_user_id
        );
      END IF;
    END LOOP;
  END IF;

  -- Complete the quantities behind the status: raise the terminal operations so
  -- the routing agrees with a Completed job, and refuse a serial job whose units
  -- still need serial numbers.
  --
  -- AFTER the status flip, never before. Closing an operation fires
  -- sync_finish_job_operation, which re-enters this function for a job in
  -- Ready/In Progress/Paused. Being a BEFORE row trigger it runs mid-statement,
  -- so it reads the operation's OLD quantityComplete (still 0 on a desk
  -- completion), falls back to the job's planned quantity and receives a second
  -- time — while this call's own receipt delta was computed further up, before
  -- any of it happened. With the job already Completed the interceptor's status
  -- gate returns early, so the operations close without a second receipt.
  IF NOT (v_paired AND v_partial_paired_receipt) THEN
    PERFORM complete_job_remaining_quantities(p_job_id, p_quantity_complete, p_user_id);
  END IF;

  -- Services never ship, so job completion is the fulfillment event: advance
  -- the linked sales-order line the way post-shipment does for physical lines.
  -- Lives HERE (not in app code) because completion has multiple entry points —
  -- the ERP complete route AND the sync_finish_job_operation interceptor that
  -- auto-completes when the last operation finishes. Recomputed from ALL jobs
  -- on the line, so it is idempotent and lot-split safe. Runs before the
  -- accounting-enabled / zero-WIP early returns.
  -- NARROWED: only genuine Service lines (salesOrderLineType = 'Service') fulfill
  -- by completion. They never receive a shipment line (the `create` edge fn skips
  -- salesOrderLineType='Service'), so completion is their only fulfillment event.
  -- A Non-Inventory *Part* (or Material/Tool/etc.) still ships via post-shipment and
  -- must NOT be auto-fulfilled here — that was marking SO lines "Shipped" with no shipment.
  IF v_item_tracking_type = 'Non-Inventory' AND v_sales_order_line_id IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM "salesOrderLine" sol
       WHERE sol.id = v_sales_order_line_id
         AND sol."companyId" = p_company_id
         AND sol."salesOrderLineType" = 'Service'
     ) THEN
    SELECT COALESCE(SUM("quantityComplete"), 0)
    INTO v_line_quantity_complete
    FROM "job"
    WHERE "salesOrderLineId" = v_sales_order_line_id
      AND "companyId" = p_company_id
      AND status != 'Cancelled';

    UPDATE "salesOrderLine" sol
    SET "quantitySent" = v_line_quantity_complete,
        "sentComplete" = (COALESCE(sol."saleQuantity", 0) > 0 AND v_line_quantity_complete >= sol."saleQuantity"),
        "sentDate" = CASE
          WHEN COALESCE(sol."saleQuantity", 0) > 0
            AND v_line_quantity_complete >= sol."saleQuantity"
            AND sol."sentDate" IS NULL
          THEN v_company_today
          ELSE sol."sentDate"
        END,
        "updatedBy" = p_user_id,
        "updatedAt" = NOW()
    WHERE sol.id = v_sales_order_line_id
      AND sol."companyId" = p_company_id;
  END IF;

  -- Insert itemLedger entries based on tracking type.
  -- Non-Inventory items (services) never enter inventory, and a re-completion at
  -- the quantity already received has nothing new to receive. The output of a
  -- consume-to-project job is consumed by the project, so it is never received.
  -- Lock itemCost ahead of itemLedger writes so Average-costed receipts serialize
  -- their prior-quantity reads and stock additions with shipments and returns.
  SELECT "costingMethod", "unitCost", "itemPostingGroupId"
  INTO v_costing_method, v_existing_unit_cost, v_item_posting_group_id
  FROM "itemCost"
  WHERE "itemId" = v_item_id
    AND "companyId" = p_company_id
  FOR NO KEY UPDATE;

  IF v_costing_method = 'Average' AND v_item_tracking_type IS DISTINCT FROM 'Non-Inventory'
     AND v_asset_target IS NULL AND NOT v_consume_to_project THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('sales-return-average:' || p_company_id || ':' || v_item_id, 0));
  END IF;

  IF v_item_tracking_type IS DISTINCT FROM 'Non-Inventory'
     AND v_asset_target IS NULL
     AND NOT v_consume_to_project
     AND v_quantity_received_to_inventory > 0 THEN
  -- One stripe for every job but a grouped one: the output project (Receive
  -- to project stock) or common stock, with the whole delta.
  v_stripe_project_ids := ARRAY[v_output_project_id]::TEXT[];
  v_stripe_quantities := ARRAY[v_quantity_received_to_inventory]::NUMERIC[];
  v_stripe_peg_ids := ARRAY[NULL]::TEXT[];

  -- A job made for a planning group (Projects Phase 3) receives into its
  -- members' stripes by its pegs: harden_pegs_for_supply, the one peg split
  -- rule, turns the pegs it covers Hard and returns one row per stripe; the
  -- last row is the excess under the group's excess rule.
  IF v_planning_group_id IS NOT NULL THEN
    SELECT array_agg(h."projectId" ORDER BY h.ord),
           array_agg(h."quantity" ORDER BY h.ord),
           array_agg(h."pegId" ORDER BY h.ord)
    INTO v_stripe_project_ids, v_stripe_quantities, v_stripe_peg_ids
    FROM harden_pegs_for_supply(
      p_company_id, p_user_id, 'Job', p_job_id, v_quantity_received_to_inventory
    ) WITH ORDINALITY AS h("projectId", "quantity", "pegId", ord);
  END IF;

  IF v_job_make_method."requiresBatchTracking" THEN
    SELECT *
    INTO v_tracked_entity
    FROM "trackedEntity"
    WHERE attributes->>'Job Make Method' = v_job_make_method.id
      AND "companyId" = p_company_id
      AND status != 'Consumed'
    ORDER BY "createdAt" DESC
    LIMIT 1;

    -- The job's own lot can already be Consumed by a lot MERGE: the batch
    -- completion prompt offers the merge before member jobs are received,
    -- and the merge is identity-only (it moves no unreceived stock). This
    -- job's receipt must then land on the merge's output lot — walk Merge
    -- activities from the job's lot to the terminal, still-live output.
    IF v_tracked_entity.id IS NULL THEN
      WITH RECURSIVE merge_walk(id) AS (
        SELECT te.id
        FROM "trackedEntity" te
        WHERE te.attributes->>'Job Make Method' = v_job_make_method.id
          AND te."companyId" = p_company_id
        UNION
        SELECT tao."trackedEntityId"
        FROM merge_walk
        JOIN "trackedActivityInput" tai
          ON tai."trackedEntityId" = merge_walk.id
         AND tai."companyId" = p_company_id
        JOIN "trackedActivity" ta
          ON ta.id = tai."trackedActivityId"
         AND ta."companyId" = p_company_id
         AND ta.type = 'Merge'
        JOIN "trackedActivityOutput" tao
          ON tao."trackedActivityId" = ta.id
         AND tao."companyId" = p_company_id
      )
      SELECT te.*
      INTO v_tracked_entity
      FROM merge_walk
      JOIN "trackedEntity" te ON te.id = merge_walk.id
      WHERE te.status != 'Consumed'
      ORDER BY te."createdAt" DESC
      LIMIT 1;
    END IF;

    IF v_tracked_entity.id IS NULL THEN
      RAISE EXCEPTION 'Tracked entity not found';
    END IF;

    -- A lot that spans 2 stripes gets 2 rows with the same tracked entity.
    FOR v_stripe_index IN 1..array_length(v_stripe_project_ids, 1) LOOP
      INSERT INTO "itemLedger" (
        "postingDate", "entryType", "documentType", "documentId", "companyId",
        "itemId", quantity, "locationId", "storageUnitId",
        "trackedEntityId", "projectId", "createdBy"
      ) VALUES (
        v_company_today, 'Assembly Output', 'Job Receipt', p_job_id, p_company_id,
        v_item_id, v_stripe_quantities[v_stripe_index], p_location_id, p_storage_unit_id,
        v_tracked_entity.id, v_stripe_project_ids[v_stripe_index], p_user_id
      )
      RETURNING id INTO v_ledger_id;

      IF v_stripe_peg_ids[v_stripe_index] IS NOT NULL THEN
        UPDATE "projectPeg" SET "itemLedgerId" = v_ledger_id
        WHERE id = v_stripe_peg_ids[v_stripe_index] AND "companyId" = p_company_id;
      END IF;
    END LOOP;

  ELSIF v_job_make_method."requiresSerialTracking" THEN
    -- Receive exactly the newly completed units: finished units first (Available
    -- on the shop floor, or already issued elsewhere), then by serial number. A
    -- unit this job already received is never received again, so re-completion
    -- cannot double-count. Rejected (failed inspection) and Scrapped units never
    -- enter stock. The candidates are locked so a concurrent completion cannot
    -- take the same units.
    --
    -- A finished unit can leave before its job is received: the MES issues it
    -- into another job (or a shipment takes it), which marks it Consumed and
    -- books it out of stock. It was still made here, so it is received too.
    -- Skipping it left the job short of units, and its last unit could never
    -- be completed. Only a unit that was booked out counts: receiving one that
    -- never left stock would add a unit that is not there.
    --
    -- Units still on the job's unsplit seed (a deferred serial number timing)
    -- are split off and the units picked again, then the units taken are
    -- numbered: the completion is their first touch.
    IF NOT v_paired THEN
    LOOP
      v_serial_unit_ids := ARRAY(
        SELECT te.id
        FROM "trackedEntity" te
        WHERE te.attributes->>'Job Make Method' = v_job_make_method.id
          AND te."companyId" = p_company_id
          AND (
            te.status NOT IN ('Consumed', 'Rejected', 'Scrapped')
            OR (
              te.status = 'Consumed'
              AND EXISTS (
                SELECT 1
                FROM "itemLedger" il
                WHERE il."trackedEntityId" = te.id
                  AND il."companyId" = p_company_id
                  AND il.quantity < 0
              )
            )
          )
          AND te.quantity = 1
          AND NOT EXISTS (
            SELECT 1
            FROM "itemLedger" il
            WHERE il."trackedEntityId" = te.id
              AND il."documentType" = 'Job Receipt'
              AND il."documentId" = p_job_id
          )
          AND NOT (te.id = ANY(v_blocked_unit_ids))
          AND (NOT v_named_only OR te.id = ANY(p_worked_unit_ids))
        ORDER BY
          (te.id = ANY(p_worked_unit_ids)) DESC,
          CASE te.status WHEN 'Available' THEN 0 WHEN 'Consumed' THEN 0 WHEN 'Reserved' THEN 1 ELSE 2 END,
          te."readableId" NULLS LAST,
          te."createdAt",
          te.id
        FOR UPDATE OF te
      );
      EXIT WHEN v_named_only OR v_split_done
        OR COALESCE(array_length(v_serial_unit_ids, 1), 0) >= v_quantity_received_to_inventory;
      v_split_done := true;
      EXIT WHEN util.split_receivable_serial_units(
        p_job_id, v_job_make_method.id, p_company_id,
        v_quantity_received_to_inventory::INTEGER - COALESCE(array_length(v_serial_unit_ids, 1), 0), v_blocked_unit_ids
      ) = 0;
    END LOOP;
    END IF;

    -- Short of single units: an item with no serial sequence is never split,
    -- so the units the shop floor has not touched are still on its seed (one
    -- entity holding several). The single units are received first, then the
    -- rest against that seed, the way the batch branch receives. Raising
    -- instead would abort the jobOperation UPDATE itself: completion also runs
    -- inside sync_finish_job_operation, a BEFORE trigger interceptor.
    v_units_taken := LEAST(
      COALESCE(array_length(v_serial_unit_ids, 1), 0),
      v_quantity_received_to_inventory::INTEGER
    );
    IF v_units_taken < v_quantity_received_to_inventory THEN
      SELECT *
      INTO v_tracked_entity
      FROM "trackedEntity" te
      WHERE te.attributes->>'Job Make Method' = v_job_make_method.id
        AND te."companyId" = p_company_id
        AND te.status NOT IN ('Consumed', 'Rejected', 'Scrapped')
        AND te.quantity > 1
        AND NOT v_named_only
        AND NOT (te.id = ANY(v_blocked_unit_ids))
      ORDER BY te."createdAt"
      LIMIT 1
      FOR UPDATE;

      -- The seed gives the units this job has not received from it, and the
      -- units no row holds yet (the job quantity was raised after the seed was
      -- made), as the sequence path creates them; a scrapped unit does not
      -- count: the job still owes it.
      IF v_tracked_entity.id IS NOT NULL THEN
        SELECT v_tracked_entity.quantity - COALESCE(SUM(il.quantity), 0)
        INTO v_seed_units_left
        FROM "itemLedger" il
        WHERE il."trackedEntityId" = v_tracked_entity.id
          AND il."companyId" = p_company_id
          AND il."documentType" = 'Job Receipt'
          AND il."documentId" = p_job_id;

        SELECT GREATEST(
          (SELECT j.quantity FROM "job" j WHERE j.id = p_job_id AND j."companyId" = p_company_id)
            - COALESCE(SUM(te.quantity), 0),
          0
        )
        INTO v_units_without_row
        FROM "trackedEntity" te
        WHERE te.attributes->>'Job Make Method' = v_job_make_method.id
          AND te."companyId" = p_company_id
          AND te.status <> 'Scrapped';
      END IF;

      -- Genuinely short of units (some scrapped, some already received) rather
      -- than un-numbered: receiving fewer than completed would leave the job's
      -- received quantity ahead of the ledger.
      IF v_tracked_entity.id IS NULL
        OR GREATEST(v_seed_units_left, 0) + v_units_without_row
          < v_quantity_received_to_inventory - v_units_taken THEN
        RAISE EXCEPTION 'Job % has % serial unit(s) left to receive, fewer than the % being completed',
          v_job_id_readable,
          COALESCE(array_length(v_serial_unit_ids, 1), 0)
            + GREATEST(v_seed_units_left, 0) + v_units_without_row,
          v_quantity_received_to_inventory;
      END IF;
    END IF;

    IF v_units_taken > 0 THEN
      IF NOT v_paired THEN
        PERFORM number_serial_units_for_receipt(
          v_serial_unit_ids[1:v_units_taken],
          v_item_id, p_company_id, v_job_location_id
        );
      END IF;

      -- The units take the stripes in order. Merge: only the v_units_taken
      -- single units; what they leave of a stripe is received against the seed
      -- below, in that stripe.
      v_unit_offset := 0;
      FOR v_stripe_index IN 1..array_length(v_stripe_project_ids, 1) LOOP
        v_stripe_units := LEAST(
          v_stripe_quantities[v_stripe_index]::INTEGER,
          v_units_taken - v_unit_offset
        );
        CONTINUE WHEN v_stripe_units <= 0;

        -- An issued unit is received where it was booked out, so its own
        -- movements net to nothing in that bin. Merge: and in that stripe —
        -- it takes the projectId of the row that booked it out, not the
        -- receipt's stripe, or one project would show the unit on hand while
        -- the stripe it left went negative.
        WITH inserted AS (
          INSERT INTO "itemLedger" (
            "postingDate", "entryType", "documentType", "documentId", "companyId",
            "itemId", quantity, "locationId", "storageUnitId",
            "trackedEntityId", "projectId", "createdBy"
          )
          SELECT
            v_company_today, 'Assembly Output', 'Job Receipt', p_job_id, p_company_id,
            v_item_id, 1,
            CASE WHEN issued.id IS NULL THEN p_location_id ELSE issued."locationId" END,
            CASE WHEN issued.id IS NULL THEN p_storage_unit_id ELSE issued."storageUnitId" END,
            te.id,
            CASE WHEN issued.id IS NULL THEN v_stripe_project_ids[v_stripe_index] ELSE issued."projectId" END,
            p_user_id
          FROM unnest(v_serial_unit_ids[v_unit_offset + 1:v_unit_offset + v_stripe_units]) AS unit_id
          JOIN "trackedEntity" te ON te.id = unit_id
          LEFT JOIN LATERAL (
            SELECT il.id, il."locationId", il."storageUnitId", il."projectId"
            FROM "itemLedger" il
            WHERE il."trackedEntityId" = te.id
              AND il."companyId" = p_company_id
              AND il.quantity < 0
              AND te.status = 'Consumed'
            ORDER BY il."createdAt" DESC
            LIMIT 1
          ) issued ON true
          RETURNING id
        )
        SELECT id INTO v_ledger_id FROM inserted LIMIT 1;

        SELECT COUNT(*)
        INTO v_issued_units_received
        FROM "trackedEntity"
        WHERE id = ANY(v_serial_unit_ids[v_unit_offset + 1:v_unit_offset + v_stripe_units])
          AND status = 'Consumed';
        v_stripe_issued_units[v_stripe_index] := v_issued_units_received;

        IF v_stripe_peg_ids[v_stripe_index] IS NOT NULL THEN
          UPDATE "projectPeg" SET "itemLedgerId" = v_ledger_id
          WHERE id = v_stripe_peg_ids[v_stripe_index] AND "companyId" = p_company_id;
        END IF;

        v_unit_offset := v_unit_offset + v_stripe_units;
      END LOOP;

      -- An issued unit stays Consumed: it is in the job it went to.
      UPDATE "trackedEntity"
      SET status = 'Available'
      WHERE id = ANY(v_serial_unit_ids[1:v_units_taken])
        AND status <> 'Consumed';
    END IF;

    IF v_units_taken < v_quantity_received_to_inventory THEN
      -- Merge: each stripe's rest (what its single units above did not cover)
      -- is received against the seed, in that stripe.
      v_unit_offset := 0;
      FOR v_stripe_index IN 1..array_length(v_stripe_project_ids, 1) LOOP
        v_stripe_units := LEAST(
          v_stripe_quantities[v_stripe_index]::INTEGER,
          GREATEST(v_units_taken - v_unit_offset, 0)
        );
        v_unit_offset := v_unit_offset + v_stripe_quantities[v_stripe_index]::INTEGER;
        CONTINUE WHEN v_stripe_quantities[v_stripe_index] - v_stripe_units <= 0;

        INSERT INTO "itemLedger" (
          "postingDate", "entryType", "documentType", "documentId", "companyId",
          "itemId", quantity, "locationId", "storageUnitId",
          "trackedEntityId", "projectId", "createdBy"
        ) VALUES (
          v_company_today, 'Assembly Output', 'Job Receipt', p_job_id, p_company_id,
          v_item_id, v_stripe_quantities[v_stripe_index] - v_stripe_units,
          p_location_id, p_storage_unit_id,
          v_tracked_entity.id, v_stripe_project_ids[v_stripe_index], p_user_id
        )
        RETURNING id INTO v_ledger_id;

        -- A stripe its single units already received keeps that receipt row.
        IF v_stripe_peg_ids[v_stripe_index] IS NOT NULL AND v_stripe_units = 0 THEN
          UPDATE "projectPeg" SET "itemLedgerId" = v_ledger_id
          WHERE id = v_stripe_peg_ids[v_stripe_index] AND "companyId" = p_company_id;
        END IF;
      END LOOP;

      -- The seed grows by the units no row held, so it holds what it received.
      UPDATE "trackedEntity"
      SET status = 'Available',
          quantity = quantity + GREATEST(
            v_quantity_received_to_inventory - v_units_taken
              - GREATEST(v_seed_units_left, 0),
            0
          )
      WHERE id = v_tracked_entity.id;
    END IF;

  ELSE
    FOR v_stripe_index IN 1..array_length(v_stripe_project_ids, 1) LOOP
      INSERT INTO "itemLedger" (
        "postingDate", "entryType", "documentType", "documentId", "companyId",
        "itemId", quantity, "locationId", "storageUnitId", "projectId", "createdBy"
      ) VALUES (
        v_company_today, 'Assembly Output', 'Job Receipt', p_job_id, p_company_id,
        v_item_id, v_stripe_quantities[v_stripe_index], p_location_id, p_storage_unit_id,
        v_stripe_project_ids[v_stripe_index], p_user_id
      )
      RETURNING id INTO v_ledger_id;

      IF v_stripe_peg_ids[v_stripe_index] IS NOT NULL THEN
        UPDATE "projectPeg" SET "itemLedgerId" = v_ledger_id
        WHERE id = v_stripe_peg_ids[v_stripe_index] AND "companyId" = p_company_id;
      END IF;
    END LOOP;
  END IF;
  END IF;

  -- Update pickMethod defaultStorageUnitId if needed. Never to a non-nettable
  -- (quarantine) unit: nobody chose it as the item's default bin.
  IF v_item_tracking_type IS DISTINCT FROM 'Non-Inventory' AND v_asset_target IS NULL AND NOT v_consume_to_project AND p_storage_unit_id IS NOT NULL AND p_location_id IS NOT NULL AND storage_unit_is_nettable(p_storage_unit_id) THEN
    IF NOT EXISTS (
      SELECT 1 FROM "itemLedger"
      WHERE "itemId" = v_item_id
        AND "locationId" = p_location_id
        AND "storageUnitId" IS NOT NULL
        AND "storageUnitId" != p_storage_unit_id
      LIMIT 1
    ) THEN
      IF EXISTS (
        SELECT 1 FROM "pickMethod"
        WHERE "itemId" = v_item_id AND "locationId" = p_location_id
      ) THEN
        UPDATE "pickMethod"
        SET "defaultStorageUnitId" = p_storage_unit_id,
            "updatedBy" = p_user_id,
            "updatedAt" = NOW()
        WHERE "itemId" = v_item_id
          AND "locationId" = p_location_id;
      ELSE
        INSERT INTO "pickMethod" (
          "itemId", "locationId", "defaultStorageUnitId",
          "companyId", "createdBy", "createdAt"
        ) VALUES (
          v_item_id, p_location_id, p_storage_unit_id,
          p_company_id, p_user_id, NOW()
        );
      END IF;
    END IF;
  END IF;

  -- Backflush unissued materials (delegated to shared function).
  -- On a partial paired receipt, measure the incremental backflush cost so it
  -- follows the units received now rather than diluting remaining pieces.
  v_backflush_quantity := CASE
    WHEN v_paired AND v_production_quantity > v_planned_quantity AND v_planned_quantity > 0
      THEN p_quantity_complete * v_planned_quantity / v_production_quantity
    ELSE p_quantity_complete
  END;
  IF v_paired AND v_partial_paired_receipt THEN
    v_wip_before_backflush := job_wip_balance(p_job_id, p_company_id);
  END IF;
  PERFORM backflush_job_materials(p_job_id, v_backflush_quantity, p_company_id, p_user_id);
  IF v_paired AND v_partial_paired_receipt THEN
    v_receipt_backflush_cost := GREATEST(job_wip_balance(p_job_id, p_company_id) - v_wip_before_backflush, 0);
  END IF;

  -- Every company posts; the accounting cutover decides the status
  -- (.ai/specs/2026-10-08-accounting-cutover.md section 1).
  v_posting_status := journal_posting_status(p_company_id);

  -- Fetch company group
  SELECT "companyGroupId"
  INTO STRICT v_company_group_id
  FROM company
  WHERE id = p_company_id;

  -- Fetch account defaults
  SELECT "rawMaterialsAccount", "finishedGoodsAccount", "workInProgressAccount", "laborAbsorptionAccount", "overheadAbsorptionAccount", "costOfGoodsSoldAccount"
  INTO STRICT v_raw_materials_account, v_finished_goods_account, v_wip_account, v_labor_absorption_account, v_overhead_absorption_account, v_cogs_account
  FROM "accountDefault"
  WHERE "companyId" = p_company_id;

  -- Resolve Raw Materials vs Finished Goods from the produced item:
  -- Buy → Raw Materials; Make / Buy and Make → Finished Goods.
  SELECT
    CASE WHEN i."replenishmentSystem" = 'Buy' THEN v_raw_materials_account ELSE v_finished_goods_account END,
    CASE WHEN i."replenishmentSystem" = 'Buy' THEN 'Raw Materials Account' ELSE 'Finished Goods Account' END
  INTO v_item_inventory_account, v_item_inventory_description
  FROM "item" i
  WHERE i."id" = v_item_id
    AND i."companyId" = p_company_id;

  -- Non-Inventory (Service): the produced output is never stocked, so completion
  -- relieves WIP straight to Cost of Goods Sold (Epicor "Make Direct" pattern).
  -- >>> REV-REC SEAM (spec .ai/specs/2026-07-04-revenue-recognition.md, issue #1048):
  -- when revenue recognition lands, Percent-of-Completion elements will gate THIS
  -- branch off and post COGS as-incurred in the recognition run instead. <<<
  IF v_item_tracking_type = 'Non-Inventory' THEN
    v_item_inventory_account := v_cogs_account;
    v_item_inventory_description := 'Cost of Goods Sold';
  END IF;

  -- Fetch dimension IDs
  SELECT
    MAX(CASE WHEN "entityType" = 'ItemPostingGroup' THEN id END),
    MAX(CASE WHEN "entityType" = 'Item' THEN "id" END),
    MAX(CASE WHEN "entityType" = 'Location' THEN id END),
    MAX(CASE WHEN "entityType" = 'CostCenter' THEN id END),
    MAX(CASE WHEN "entityType" = 'Employee' THEN id END),
    MAX(CASE WHEN "entityType" = 'FixedAssetClass' THEN id END),
    MAX(CASE WHEN "entityType" = 'Project' THEN id END),
    MAX(CASE WHEN "entityType" = 'ProjectElement' THEN id END)
  INTO v_dimension_item_posting_group, v_dimension_item, v_dimension_location,
       v_dimension_cost_center, v_dimension_employee, v_dimension_fixed_asset_class,
       v_dimension_project, v_dimension_project_element
  FROM dimension
  WHERE "companyGroupId" = v_company_group_id
    AND active = true
    AND "entityType" IN ('ItemPostingGroup', 'Item', 'Location', 'CostCenter', 'Employee', 'FixedAssetClass', 'Project', 'ProjectElement');

  -- A consume-to-project job charges its catch-up labor and overhead to the
  -- project account (the cost treatment) instead of WIP. A Statistical project
  -- has no account, and a consume-to-project job cannot charge one.
  -- A capital job (a Capitalize charge number, not consume-to-project, an
  -- asset under construction as its target) keeps WIP, which completion sweeps
  -- onto the asset. Its costs still write projectLedger rows, as issue and
  -- post-production-event do (loadJobProjectCharge, keepsWip).
  v_capital_job := v_project_id IS NOT NULL
    AND NOT COALESCE(v_consume_to_project, FALSE)
    AND v_job_asset_id IS NOT NULL
    AND project_cost_treatment(p_company_id, v_project_id, v_project_element_id, v_company_today) = 'Capitalize';

  v_debit_account := v_wip_account;
  IF v_consume_to_project THEN
    v_debit_account := project_posting_account(p_company_id, v_project_id, v_project_element_id, v_company_today);
    IF v_debit_account IS NULL THEN
      RAISE EXCEPTION 'Job % consumes to a Statistical project, which has no account to charge', v_job_id_readable;
    END IF;
    -- Only a capital job's completion sweep builds an asset: a job that consumed
    -- here would debit the asset account with no asset cost row.
    IF project_cost_treatment(p_company_id, v_project_id, v_project_element_id, v_company_today) = 'Capitalize' THEN
      RAISE EXCEPTION 'Job % consumes to a project that capitalizes this cost. A capital job builds its asset under construction, so it cannot consume to the project.', v_job_id_readable;
    END IF;
  END IF;

  -- Post unposted production events as labor/machine + overhead absorption JEs
  -- (mirrors post-production-event; this is the catch-up path for events that
  -- were never posted individually)
  FOR v_event IN
    SELECT
      pe.id,
      pe.duration,
      pe.type,
      pe."employeeId",
      wc."laborRate",
      wc."machineRate",
      wc."overheadRate"
    FROM "productionEvent" pe
    INNER JOIN "jobOperation" jo ON jo.id = pe."jobOperationId"
    INNER JOIN "workCenter" wc ON wc.id = pe."workCenterId"
    WHERE jo."jobId" = p_job_id
      AND pe."endTime" IS NOT NULL
      AND pe."postedToGL" = false
      AND pe.duration > 0
    ORDER BY pe.id
    -- Waits for a concurrent post-production-event, then skips the event if
    -- it posted it (the WHERE is re-checked on the committed row).
    FOR UPDATE OF pe
  LOOP
    v_duration_hours := v_event.duration::NUMERIC / 3600;
    v_rate := CASE
      WHEN v_event.type = 'Machine' THEN COALESCE(v_event."machineRate", 0)
      ELSE COALESCE(v_event."laborRate", 0)
    END;
    v_labor_cost := v_duration_hours * v_rate;
    v_overhead_cost := v_duration_hours * COALESCE(v_event."overheadRate", 0);
    v_event_reference := 'production-event:' || v_event.id;

    IF (v_labor_cost > 0 AND v_labor_absorption_account IS NOT NULL)
       OR (v_overhead_cost > 0 AND v_overhead_absorption_account IS NOT NULL) THEN
      v_labor_journal_line_reference := nanoid();

      -- Get current accounting period
      SELECT id INTO v_labor_accounting_period_id
      FROM "accountingPeriod"
      WHERE "companyId" = p_company_id
        AND "startDate" <= v_company_today
        AND "endDate" >= v_company_today
        AND status = 'Active'
      LIMIT 1;

      IF v_labor_accounting_period_id IS NULL AND v_posting_status = 'Posted' THEN
        UPDATE "accountingPeriod"
        SET status = 'Inactive'
        WHERE status = 'Active' AND "companyId" = p_company_id;

        UPDATE "accountingPeriod"
        SET status = 'Active'
        WHERE "companyId" = p_company_id
          AND "startDate" <= v_company_today
          AND "endDate" >= v_company_today
        RETURNING id INTO v_labor_accounting_period_id;

        IF v_labor_accounting_period_id IS NULL THEN
          INSERT INTO "accountingPeriod" (
            "startDate", "endDate", "companyId", status, "createdBy"
          ) VALUES (
            date_trunc('month', v_company_today)::DATE,
            (date_trunc('month', v_company_today) + INTERVAL '1 month' - INTERVAL '1 day')::DATE,
            p_company_id, 'Active', 'system'
          )
          RETURNING id INTO v_labor_accounting_period_id;
        END IF;
      END IF;

      -- A Provisional journal has no accounting period (spec section 1).
      IF v_posting_status <> 'Posted' THEN
        v_labor_accounting_period_id := NULL;
      END IF;

      v_labor_journal_entry_id := get_next_sequence('journalEntry', p_company_id);

      INSERT INTO journal (
        "journalEntryId", "accountingPeriodId", description,
        "postingDate", "companyId", "sourceType", status,
        "postedAt", "postedBy", "createdBy"
      ) VALUES (
        v_labor_journal_entry_id, v_labor_accounting_period_id,
        v_event.type || ' Time — Job ' || v_job_id_readable,
        v_company_today, p_company_id, 'Production Event', v_posting_status,
        NOW(), p_user_id, p_user_id
      )
      RETURNING id INTO v_labor_journal_id;

      IF v_labor_cost > 0 AND v_labor_absorption_account IS NOT NULL THEN
        -- DR WIP (labor/machine)
        INSERT INTO "journalLine" (
          "journalId", "accountId", description, amount, quantity,
          "documentType", "documentId", "documentLineReference",
          "journalLineReference", "companyId"
        ) VALUES (
          v_labor_journal_id, v_debit_account,
          CASE WHEN v_consume_to_project THEN 'Project Labor' ELSE 'WIP Account' END,
          v_labor_cost, 1,
          'Production Event', p_job_id, v_event_reference,
          v_labor_journal_line_reference, p_company_id
        )
        RETURNING id INTO v_labor_jl_id;

        -- Employee dimension on WIP line
        IF v_dimension_employee IS NOT NULL AND v_event."employeeId" IS NOT NULL THEN
          INSERT INTO "journalLineDimension" (
            "journalLineId", "dimensionId", "valueId", "companyId"
          ) VALUES (
            v_labor_jl_id, v_dimension_employee, v_event."employeeId", p_company_id
          );
        END IF;

        -- Item dimension on WIP line (the finished good this labor rolls into)
        IF v_dimension_item IS NOT NULL AND v_item_id IS NOT NULL THEN
          INSERT INTO "journalLineDimension" (
            "journalLineId", "dimensionId", "valueId", "companyId"
          ) VALUES (
            v_labor_jl_id, v_dimension_item, v_item_id, p_company_id
          );
        END IF;

        -- Project tags and the projectLedger row on the project debit
        -- (mirrors post-production-event)
        IF v_consume_to_project OR v_capital_job THEN
          IF v_dimension_project IS NOT NULL THEN
            INSERT INTO "journalLineDimension" (
              "journalLineId", "dimensionId", "valueId", "companyId"
            ) VALUES (
              v_labor_jl_id, v_dimension_project, v_project_id, p_company_id
            );
          END IF;
          IF v_dimension_project_element IS NOT NULL AND v_project_element_id IS NOT NULL THEN
            INSERT INTO "journalLineDimension" (
              "journalLineId", "dimensionId", "valueId", "companyId"
            ) VALUES (
              v_labor_jl_id, v_dimension_project_element, v_project_element_id, p_company_id
            );
          END IF;

          INSERT INTO "projectLedger" (
            "companyId", "projectId", "projectElementId", "postingDate", "costType",
            "documentType", "documentId", "jobId", "employeeId", "laborCategoryId", quantity, amount,
            "journalLineId", "createdBy"
          ) VALUES (
            p_company_id, v_project_id, v_project_element_id, v_company_today, CASE WHEN v_event.type = 'Machine' THEN 'Machine' ELSE 'Labor' END::"projectCostType",
            'Production Event', v_event.id, p_job_id, v_event."employeeId",
            -- A labor row bills by its category, as post-production-event stamps it.
            CASE WHEN v_event.type = 'Machine' THEN NULL ELSE (
              SELECT ej."laborCategoryId" FROM "employeeJob" ej
              WHERE ej."id" = v_event."employeeId" AND ej."companyId" = p_company_id
            ) END,
            ROUND(v_duration_hours, 5), ROUND(v_labor_cost, 5),
            v_labor_jl_id, p_user_id
          );
        END IF;

        -- CR Labor/Machine Absorption
        INSERT INTO "journalLine" (
          "journalId", "accountId", description, amount, quantity,
          "documentType", "documentId", "documentLineReference",
          "journalLineReference", "companyId"
        ) VALUES (
          v_labor_journal_id, v_labor_absorption_account, 'Labor/Machine Absorption',
          -v_labor_cost, 1,
          'Production Event', p_job_id, v_event_reference,
          v_labor_journal_line_reference, p_company_id
        )
        RETURNING id INTO v_labor_jl_id;

        -- Employee dimension on absorption line
        IF v_dimension_employee IS NOT NULL AND v_event."employeeId" IS NOT NULL THEN
          INSERT INTO "journalLineDimension" (
            "journalLineId", "dimensionId", "valueId", "companyId"
          ) VALUES (
            v_labor_jl_id, v_dimension_employee, v_event."employeeId", p_company_id
          );
        END IF;

        -- Item dimension on absorption line
        IF v_dimension_item IS NOT NULL AND v_item_id IS NOT NULL THEN
          INSERT INTO "journalLineDimension" (
            "journalLineId", "dimensionId", "valueId", "companyId"
          ) VALUES (
            v_labor_jl_id, v_dimension_item, v_item_id, p_company_id
          );
        END IF;
      END IF;

      IF v_overhead_cost > 0 AND v_overhead_absorption_account IS NOT NULL THEN
        -- DR WIP (overhead)
        INSERT INTO "journalLine" (
          "journalId", "accountId", description, amount, quantity,
          "documentType", "documentId", "documentLineReference",
          "journalLineReference", "companyId"
        ) VALUES (
          v_labor_journal_id, v_debit_account,
          CASE WHEN v_consume_to_project THEN 'Project Overhead' ELSE 'WIP Account (Overhead)' END,
          v_overhead_cost, 1,
          'Production Event', p_job_id, v_event_reference,
          v_labor_journal_line_reference, p_company_id
        )
        RETURNING id INTO v_labor_jl_id;

        -- Employee dimension on WIP overhead line
        IF v_dimension_employee IS NOT NULL AND v_event."employeeId" IS NOT NULL THEN
          INSERT INTO "journalLineDimension" (
            "journalLineId", "dimensionId", "valueId", "companyId"
          ) VALUES (
            v_labor_jl_id, v_dimension_employee, v_event."employeeId", p_company_id
          );
        END IF;

        -- Item dimension on WIP overhead line
        IF v_dimension_item IS NOT NULL AND v_item_id IS NOT NULL THEN
          INSERT INTO "journalLineDimension" (
            "journalLineId", "dimensionId", "valueId", "companyId"
          ) VALUES (
            v_labor_jl_id, v_dimension_item, v_item_id, p_company_id
          );
        END IF;

        -- Project tags and the projectLedger row on the project overhead debit
        IF v_consume_to_project OR v_capital_job THEN
          IF v_dimension_project IS NOT NULL THEN
            INSERT INTO "journalLineDimension" (
              "journalLineId", "dimensionId", "valueId", "companyId"
            ) VALUES (
              v_labor_jl_id, v_dimension_project, v_project_id, p_company_id
            );
          END IF;
          IF v_dimension_project_element IS NOT NULL AND v_project_element_id IS NOT NULL THEN
            INSERT INTO "journalLineDimension" (
              "journalLineId", "dimensionId", "valueId", "companyId"
            ) VALUES (
              v_labor_jl_id, v_dimension_project_element, v_project_element_id, p_company_id
            );
          END IF;

          INSERT INTO "projectLedger" (
            "companyId", "projectId", "projectElementId", "postingDate", "costType",
            "documentType", "documentId", "jobId", "employeeId", quantity, amount,
            "journalLineId", "createdBy"
          ) VALUES (
            p_company_id, v_project_id, v_project_element_id, v_company_today, 'Overhead'::"projectCostType",
            'Production Event', v_event.id, p_job_id, v_event."employeeId",
            ROUND(v_duration_hours, 5), ROUND(v_overhead_cost, 5),
            v_labor_jl_id, p_user_id
          );
        END IF;

        -- CR Overhead Absorption
        INSERT INTO "journalLine" (
          "journalId", "accountId", description, amount, quantity,
          "documentType", "documentId", "documentLineReference",
          "journalLineReference", "companyId"
        ) VALUES (
          v_labor_journal_id, v_overhead_absorption_account, 'Overhead Absorption',
          -v_overhead_cost, 1,
          'Production Event', p_job_id, v_event_reference,
          v_labor_journal_line_reference, p_company_id
        )
        RETURNING id INTO v_labor_jl_id;

        -- Employee dimension on overhead absorption line
        IF v_dimension_employee IS NOT NULL AND v_event."employeeId" IS NOT NULL THEN
          INSERT INTO "journalLineDimension" (
            "journalLineId", "dimensionId", "valueId", "companyId"
          ) VALUES (
            v_labor_jl_id, v_dimension_employee, v_event."employeeId", p_company_id
          );
        END IF;

        -- Item dimension on overhead absorption line
        IF v_dimension_item IS NOT NULL AND v_item_id IS NOT NULL THEN
          INSERT INTO "journalLineDimension" (
            "journalLineId", "dimensionId", "valueId", "companyId"
          ) VALUES (
            v_labor_jl_id, v_dimension_item, v_item_id, p_company_id
          );
        END IF;
      END IF;
    END IF;

    UPDATE "productionEvent"
    SET "postedToGL" = true
    WHERE id = v_event.id;
  END LOOP;

  -- Consume to project: every cost already sits on the project account, so
  -- there is no WIP to discharge, no output cost layer and no unit cost to
  -- update. The completed quantities were set above, as for Non-Inventory.
  IF v_consume_to_project THEN
    RETURN;
  END IF;

  -- A negative balance (a returned outside processing receipt) is not moved
  -- to finished goods; it stays in WIP for the close.
  v_accumulated_wip_cost := job_wip_balance(p_job_id, p_company_id);

  IF v_paired AND v_quantity_received_to_inventory > 0 THEN
    -- Direct cost per output unit: use the immutable bookedIssueCost stored on
    -- the active jobUnitPairing for the serial source (including $0), plus the
    -- booked Job Consumption costLedger value of any other tracked materials
    -- fitted to that output.
    WITH pending AS (
      SELECT fitted.output_id, selected.ord,
             SUM(
               CASE
                 WHEN pair.id IS NOT NULL AND pair."bookedIssueCost" IS NOT NULL
                   THEN pair."bookedIssueCost"
                 ELSE COALESCE(issue.cost, 0)
               END
             ) AS direct_cost
      FROM job_fitted_output_materials(p_job_id, p_company_id) fitted
      LEFT JOIN unnest(v_serial_unit_ids) WITH ORDINALITY selected(id, ord) ON selected.id = fitted.output_id
      LEFT JOIN "jobUnitPairing" pair
        ON pair."companyId" = p_company_id
       AND pair."jobId" = p_job_id
       AND pair."releasedAt" IS NULL
       AND pair."outputId" = fitted.output_id
       AND pair."sourceId" = fitted.component_id
       AND pair."jobMaterialId" = fitted.material_id
      LEFT JOIN LATERAL (
        SELECT CASE WHEN fitted.quantity = -cl.quantity THEN -cl.cost
          ELSE ROUND(cl.cost * fitted.quantity / cl.quantity, 5) END AS cost
        FROM "costLedger" cl
        WHERE cl."trackedEntityId" = fitted.component_id AND cl."companyId" = p_company_id
          AND cl."documentId" = p_job_id AND cl."documentType" = 'Job Consumption'
          AND cl.quantity < 0 AND NOT cl.adjustment
        ORDER BY cl."entryNumber" DESC LIMIT 1
      ) issue ON true
      WHERE selected.ord IS NOT NULL OR NOT EXISTS (
        SELECT 1 FROM "itemLedger" il
        WHERE il."trackedEntityId" = fitted.output_id AND il."companyId" = p_company_id
          AND il."documentId" = p_job_id AND il."documentType" = 'Job Receipt'
      )
      GROUP BY fitted.output_id, selected.ord
    )
    SELECT COALESCE(SUM(direct_cost) FILTER (WHERE ord IS NOT NULL), 0),
           COALESCE(SUM(direct_cost), 0),
           COALESCE(array_agg(direct_cost ORDER BY ord) FILTER (WHERE ord IS NOT NULL), '{}')
    INTO v_selected_direct_cost, v_pending_direct_cost, v_unit_direct_costs
    FROM pending;

    IF v_partial_paired_receipt THEN
      -- Transfer only the WIP attributable to the selected outputs, leaving
      -- unreceived siblings' booked component value in WIP. WIP that belongs to
      -- no single output (shared packaging or labor) has no agreed allocation
      -- rule yet, so a partial receipt that would have to split it is refused
      -- and the whole receipt rolls back.
      IF v_accumulated_wip_cost - v_pending_direct_cost - v_receipt_backflush_cost <> 0 THEN
        RAISE EXCEPTION 'This job has shared cost in WIP that is not tied to one unit. Receive all remaining units together.'
          USING ERRCODE = 'check_violation';
      END IF;
      v_accumulated_wip_cost := v_selected_direct_cost + v_receipt_backflush_cost;
    END IF;

    -- Create one quantity-one costLedger Output layer tied to each physical
    -- output ID (even when cost is 0, so shipping a $0 unit relieves its own
    -- $0 layer instead of another serial's FIFO layer).
    WITH costs AS (
      SELECT unit.id, unit.ord, receipt."projectId",
             SUM(unit.direct_cost) OVER (ORDER BY unit.ord) AS direct_total
      FROM unnest(v_serial_unit_ids, v_unit_direct_costs) WITH ORDINALITY unit(id, direct_cost, ord)
      JOIN "itemLedger" receipt ON receipt."trackedEntityId" = unit.id
        AND receipt."documentId" = p_job_id AND receipt."documentType" = 'Job Receipt'
        AND receipt."companyId" = p_company_id
    ), allocations AS (
      SELECT *, CASE
        WHEN v_accumulated_wip_cost <= 0 THEN 0
        WHEN ord = v_quantity_received_to_inventory THEN v_accumulated_wip_cost
        WHEN v_accumulated_wip_cost < v_selected_direct_cost AND v_selected_direct_cost > 0 THEN
          ROUND(v_accumulated_wip_cost * direct_total / v_selected_direct_cost, 5)
        ELSE direct_total + ROUND((v_accumulated_wip_cost - v_selected_direct_cost)
          * ord / v_quantity_received_to_inventory, 5)
      END AS cumulative_cost
      FROM costs
    )
    INSERT INTO "costLedger" (
      "postingDate", "itemLedgerType", "costLedgerType", adjustment, "documentType", "documentId", "itemId",
      "trackedEntityId", quantity, cost, "remainingQuantity", "projectId", "companyId"
    )
    SELECT v_company_today, 'Output', 'Direct Cost', false, 'Job Receipt', p_job_id, v_item_id,
           id, 1, cumulative_cost - lag(cumulative_cost, 1, 0::numeric) OVER (ORDER BY ord),
           1, "projectId", p_company_id
    FROM allocations ORDER BY ord;
  END IF;

  -- A paired output's layer carries its own booked component cost, which can be
  -- zero, so its receipt reprices a Moving Average item even at zero WIP. An
  -- unpaired job keeps the base policy below: no repricing without WIP.
  IF v_paired AND v_costing_method = 'Average' AND v_item_tracking_type IS DISTINCT FROM 'Non-Inventory'
     AND v_asset_target IS NULL AND v_quantity_received_to_inventory > 0 THEN
    SELECT COALESCE(SUM(quantity), 0)
    INTO v_total_qty_on_hand
    FROM "itemLedger"
    WHERE "itemId" = v_item_id AND "companyId" = p_company_id;

    v_prior_qty := v_total_qty_on_hand - v_quantity_received_to_inventory;
    v_prior_value := v_prior_qty * COALESCE(v_existing_unit_cost, 0);

    IF v_total_qty_on_hand > 0 THEN
      UPDATE "itemCost"
      SET "unitCost" = (v_prior_value + GREATEST(v_accumulated_wip_cost, 0)) / v_total_qty_on_hand
      WHERE "itemId" = v_item_id AND "companyId" = p_company_id;
    END IF;
  END IF;

  IF v_accumulated_wip_cost <= 0 THEN
    RETURN;
  END IF;

  -- A stocked re-completion at the quantity already received has no units to
  -- carry this cost. The catch-up WIP above stays in WIP and is discharged with
  -- the next receipt; the per-unit cost below would otherwise divide by zero.
  IF v_item_tracking_type IS DISTINCT FROM 'Non-Inventory'
     AND v_quantity_received_to_inventory <= 0 THEN
    RETURN;
  END IF;

  -- Make to Asset: the swept WIP lands on the target class's asset account as
  -- an Asset Transfer journal. Both lines stay documented against the job so
  -- the WIP credit still nets this job's WIP to zero for a re-completion.
  IF v_asset_target IS NOT NULL THEN
    v_item_inventory_account := v_target_class."assetAccountId";
    v_item_inventory_description := 'Fixed Asset';
    v_journal_source_type := 'Asset Transfer';
    v_journal_document_type := 'Asset Transfer';
    v_journal_description := 'Job Completion to Fixed Asset ' || v_job_id_readable;
  ELSE
    v_journal_description := 'Job Completion ' || v_job_id_readable;
  END IF;

  v_today := v_company_today;
  v_journal_line_reference := nanoid();

  -- Get accounting period for WIP discharge
  SELECT id INTO v_accounting_period_id
  FROM "accountingPeriod"
  WHERE "companyId" = p_company_id
    AND "startDate" <= v_today
    AND "endDate" >= v_today
    AND status = 'Active'
  LIMIT 1;

  IF v_accounting_period_id IS NULL AND v_posting_status = 'Posted' THEN
    UPDATE "accountingPeriod"
    SET status = 'Inactive'
    WHERE status = 'Active' AND "companyId" = p_company_id;

    UPDATE "accountingPeriod"
    SET status = 'Active'
    WHERE "companyId" = p_company_id
      AND "startDate" <= v_today
      AND "endDate" >= v_today
    RETURNING id INTO v_accounting_period_id;

    IF v_accounting_period_id IS NULL THEN
      INSERT INTO "accountingPeriod" (
        "startDate", "endDate", "companyId", status, "createdBy"
      ) VALUES (
        date_trunc('month', v_today)::DATE,
        (date_trunc('month', v_today) + INTERVAL '1 month' - INTERVAL '1 day')::DATE,
        p_company_id, 'Active', 'system'
      )
      RETURNING id INTO v_accounting_period_id;
    END IF;
  END IF;

  -- A Provisional journal has no accounting period (spec section 1).
  IF v_posting_status <> 'Posted' THEN
    v_accounting_period_id := NULL;
  END IF;

  v_journal_entry_id := get_next_sequence('journalEntry', p_company_id);

  INSERT INTO journal (
    "journalEntryId", "accountingPeriodId", description,
    "postingDate", "companyId", "sourceType", status,
    "postedAt", "postedBy", "createdBy"
  ) VALUES (
    v_journal_entry_id, v_accounting_period_id,
    v_journal_description,
    v_today, p_company_id, v_journal_source_type, v_posting_status,
    NOW(), p_user_id, p_user_id
  )
  RETURNING id INTO v_journal_id;

  -- DR Inventory (Raw Materials or Finished Goods by item)
  INSERT INTO "journalLine" (
    "journalId", "accountId", description, amount, quantity,
    "documentType", "documentId", "documentLineReference",
    "journalLineReference", "companyId"
  ) VALUES (
    v_journal_id, v_item_inventory_account, v_item_inventory_description,
    v_accumulated_wip_cost, v_quantity_received_to_inventory,
    v_journal_document_type, p_job_id, 'job:' || p_job_id,
    v_journal_line_reference, p_company_id
  )
  RETURNING id INTO v_labor_jl_id;

  v_jl_ids := ARRAY[v_labor_jl_id];

  -- CR WIP
  INSERT INTO "journalLine" (
    "journalId", "accountId", description, amount, quantity,
    "documentType", "documentId", "documentLineReference",
    "journalLineReference", "companyId"
  ) VALUES (
    v_journal_id, v_wip_account, 'WIP Account',
    -v_accumulated_wip_cost, v_quantity_received_to_inventory,
    v_journal_document_type, p_job_id, 'job:' || p_job_id,
    v_journal_line_reference, p_company_id
  )
  RETURNING id INTO v_labor_jl_id;

  v_jl_ids := v_jl_ids || v_labor_jl_id;

  -- Write costLedger entry for finished good (skipped for Non-Inventory: no
  -- output layer exists for a service — its cost went straight to COGS above)
  -- One Output layer per stripe of the receipt rows above, each at the job's
  -- unit cost; the last stripe takes the rounding rest. The unit cost already
  -- carries the scrap cost, so scrap spreads over the stripes by quantity.
  IF NOT v_paired AND v_item_tracking_type IS DISTINCT FROM 'Non-Inventory' AND v_asset_target IS NULL THEN
    v_layer_cost_left := v_accumulated_wip_cost;
    FOR v_stripe_index IN 1..array_length(v_stripe_project_ids, 1) LOOP
      v_layer_cost := CASE
        WHEN v_stripe_index = array_length(v_stripe_project_ids, 1) THEN v_layer_cost_left
        ELSE ROUND(v_accumulated_wip_cost * v_stripe_quantities[v_stripe_index] / v_quantity_received_to_inventory, 5)
      END;
      v_layer_cost_left := v_layer_cost_left - v_layer_cost;

      INSERT INTO "costLedger" (
        "postingDate", "itemLedgerType", "costLedgerType", adjustment,
        "documentType", "documentId", "itemId",
        quantity, cost, "remainingQuantity", "projectId", "companyId"
      ) VALUES (
        v_company_today, 'Output', 'Direct Cost', false,
        'Job Receipt', p_job_id, v_item_id,
        v_stripe_quantities[v_stripe_index], v_layer_cost,
        -- Units issued before the receipt are already gone: only the rest can
        -- still be consumed from this layer.
        v_stripe_quantities[v_stripe_index] - COALESCE(v_stripe_issued_units[v_stripe_index], 0),
        v_stripe_project_ids[v_stripe_index], p_company_id
      );
    END LOOP;
  END IF;

  -- Update itemCost.unitCost (skipped for Non-Inventory: a service has no
  -- stocked unit cost). A paired receipt repriced Average above; Standard stays fixed.
  IF v_item_tracking_type IS DISTINCT FROM 'Non-Inventory' AND v_asset_target IS NULL THEN
    v_new_per_unit_cost := v_accumulated_wip_cost / v_quantity_received_to_inventory;

    IF v_costing_method = 'Average' AND NOT v_paired THEN
      SELECT COALESCE(SUM(quantity), 0)
      INTO v_total_qty_on_hand
      FROM "itemLedger"
      WHERE "itemId" = v_item_id
        AND "companyId" = p_company_id;

      v_prior_qty := v_total_qty_on_hand - v_quantity_received_to_inventory;
      v_prior_value := v_prior_qty * COALESCE(v_existing_unit_cost, 0);

      IF v_total_qty_on_hand > 0 THEN
        v_new_unit_cost := (v_prior_value + v_accumulated_wip_cost) / v_total_qty_on_hand;
        UPDATE "itemCost"
        SET "unitCost" = v_new_unit_cost
        WHERE "itemId" = v_item_id
          AND "companyId" = p_company_id;
      END IF;

    ELSIF v_costing_method IN ('FIFO', 'LIFO') THEN
      UPDATE "itemCost"
      SET "unitCost" = v_new_per_unit_cost
      WHERE "itemId" = v_item_id
        AND "companyId" = p_company_id;
    END IF;
  END IF;

  -- Make to Asset: price the assets created above from the swept WIP and link
  -- their transfers to the journal. A Construction in Progress target takes the
  -- whole cost as one CIP cost row and one transfer.
  IF v_asset_target = 'class' THEN
    -- Rounded at persist; the last asset takes the residual so the assets add
    -- up to exactly the WIP the journal debits to the asset account.
    v_per_unit_cost := ROUND(v_accumulated_wip_cost / array_length(v_asset_ids, 1), 5);

    UPDATE "fixedAsset"
    SET "acquisitionCost" = CASE
          WHEN id = v_asset_ids[array_length(v_asset_ids, 1)]
            THEN v_accumulated_wip_cost - v_per_unit_cost * (array_length(v_asset_ids, 1) - 1)
          ELSE v_per_unit_cost
        END,
        "updatedAt" = NOW(),
        "updatedBy" = p_user_id
    WHERE id = ANY(v_asset_ids);

    UPDATE "fixedAssetTransfer"
    SET amount = CASE
          WHEN id = v_transfer_ids[array_length(v_transfer_ids, 1)]
            THEN v_accumulated_wip_cost - v_per_unit_cost * (array_length(v_transfer_ids, 1) - 1)
          ELSE v_per_unit_cost
        END,
        "journalId" = v_journal_id,
        "updatedAt" = NOW(),
        "updatedBy" = p_user_id
    WHERE id = ANY(v_transfer_ids);
  ELSIF v_asset_target = 'asset' THEN
    -- A capital job's sweep row names its project and element. The
    -- projectLedger already holds each cost, so the sweep writes no ledger row.
    INSERT INTO "fixedAssetCipCost" (
      "fixedAssetId", "sourceType", "jobId", amount, "costDate", "journalId", "companyId", "createdBy",
      "projectId", "projectElementId"
    ) VALUES (
      v_job_asset_id, 'Job', p_job_id, v_accumulated_wip_cost, v_company_today, v_journal_id, p_company_id, p_user_id,
      v_project_id, v_project_element_id
    );

    UPDATE "fixedAsset"
    SET "acquisitionCost" = "acquisitionCost" + v_accumulated_wip_cost,
        status = 'Under Construction',
        "updatedAt" = NOW(),
        "updatedBy" = p_user_id
    WHERE id = v_job_asset_id;

    INSERT INTO "fixedAssetTransfer" (
      "transferId", type, "sourceType", "fixedAssetId", "itemId", "jobId",
      "locationId", quantity, "transferDate", amount, "journalId", status,
      "postedAt", "postedBy", "companyId", "createdBy"
    ) VALUES (
      get_next_sequence('fixedAssetTransfer', p_company_id), 'Capitalization', 'Job',
      v_job_asset_id, v_item_id, p_job_id,
      v_job_location_id, v_quantity_received_to_inventory, v_company_today, v_accumulated_wip_cost, v_journal_id, 'Posted',
      NOW(), p_user_id, p_company_id, p_user_id
    );
  END IF;

  -- Insert dimensions on WIP discharge journal lines
  IF v_jl_ids IS NOT NULL AND array_length(v_jl_ids, 1) > 0 THEN
    FOR i IN 1..array_length(v_jl_ids, 1)
    LOOP
      IF v_item_posting_group_id IS NOT NULL AND v_dimension_item_posting_group IS NOT NULL THEN
        INSERT INTO "journalLineDimension" (
          "journalLineId", "dimensionId", "valueId", "companyId"
        ) VALUES (
          v_jl_ids[i], v_dimension_item_posting_group, v_item_posting_group_id, p_company_id
        );
      END IF;

      IF v_dimension_item IS NOT NULL AND v_item_id IS NOT NULL THEN
        INSERT INTO "journalLineDimension" (
          "journalLineId", "dimensionId", "valueId", "companyId"
        ) VALUES (
          v_jl_ids[i], v_dimension_item, v_item_id, p_company_id
        );
      END IF;

      IF v_job_location_id IS NOT NULL AND v_dimension_location IS NOT NULL THEN
        INSERT INTO "journalLineDimension" (
          "journalLineId", "dimensionId", "valueId", "companyId"
        ) VALUES (
          v_jl_ids[i], v_dimension_location, v_job_location_id, p_company_id
        );
      END IF;

      IF v_asset_class_id IS NOT NULL AND v_dimension_fixed_asset_class IS NOT NULL THEN
        INSERT INTO "journalLineDimension" (
          "journalLineId", "dimensionId", "valueId", "companyId"
        ) VALUES (
          v_jl_ids[i], v_dimension_fixed_asset_class, v_asset_class_id, p_company_id
        );
      END IF;
    END LOOP;
  END IF;
END;
$function$;


-- Keep util.receive_job_output(7 args) forwarding for non-paired callers.
CREATE OR REPLACE FUNCTION util.receive_job_output(
  p_job_id text, p_quantity_complete numeric, p_storage_unit_id text,
  p_location_id text, p_company_id text, p_user_id text, p_worked_unit_ids text[]
) RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path TO 'public' AS $function$
  SELECT util.post_job_receipt(
    p_job_id, p_quantity_complete, p_storage_unit_id, p_location_id,
    p_company_id, p_user_id, NULL, NULL, false, p_worked_unit_ids, NULL
  );
$function$;

-- Refuse quantity-only and unit-ID-only confirmations on paired pack-out jobs
-- across all legacy/ordinary public completion RPCs while preserving ordinary
-- job contracts unchanged.
CREATE OR REPLACE FUNCTION public.complete_job_to_inventory(
  p_job_id text, p_quantity_complete numeric, p_storage_unit_id text DEFAULT NULL,
  p_location_id text DEFAULT NULL, p_company_id text DEFAULT NULL, p_user_id text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  PERFORM assert_company_access(p_company_id);
  IF job_requires_serial_pairing(p_job_id, p_company_id) THEN
    RAISE EXCEPTION 'Paired pack-out jobs require a receipt preview with confirmed unit pairings and destination.';
  END IF;
  PERFORM util.receive_job_output(p_job_id, p_quantity_complete, p_storage_unit_id,
    p_location_id, p_company_id, p_user_id, NULL);
END;
$function$;

-- Forked from 20261124091955_correct_serial_receipt_eligibility.sql. Adds only
-- the paired pack-out refusal; the drift guards before and after posting stay.
CREATE OR REPLACE FUNCTION public.complete_job_to_inventory_previewed(
  p_job_id text, p_quantity_complete numeric, p_company_id text, p_user_id text,
  p_expected_unit_ids text[], p_storage_unit_id text DEFAULT NULL, p_location_id text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  v_prior_quantity numeric;
  v_before text[];
  v_expected text[];
  v_actual text[];
BEGIN
  PERFORM assert_company_access(p_company_id);
  IF job_requires_serial_pairing(p_job_id, p_company_id) THEN
    RAISE EXCEPTION 'Paired pack-out jobs require a receipt preview with confirmed unit pairings and destination.';
  END IF;
  SELECT COALESCE(j."quantityReceivedToInventory", 0) INTO STRICT v_prior_quantity
  FROM "job" j WHERE j.id = p_job_id AND j."companyId" = p_company_id FOR UPDATE;
  v_expected := ARRAY(SELECT DISTINCT id FROM unnest(p_expected_unit_ids) id ORDER BY id);
  IF p_expected_unit_ids IS NULL OR cardinality(v_expected) <> p_quantity_complete - v_prior_quantity
     OR cardinality(v_expected) <> cardinality(p_expected_unit_ids) THEN
    RAISE EXCEPTION 'The serials available for this receipt changed. Reopen the Complete dialog and review the units.';
  END IF;
  v_before := ARRAY(SELECT * FROM util.received_job_serials(p_job_id, p_company_id));
  PERFORM complete_job_to_inventory(p_job_id, p_quantity_complete, p_storage_unit_id,
                                    p_location_id, p_company_id, p_user_id);
  v_actual := ARRAY(SELECT id FROM util.received_job_serials(p_job_id, p_company_id) id
                    WHERE NOT (id = ANY(v_before)) ORDER BY id);
  IF v_actual IS DISTINCT FROM v_expected THEN
    RAISE EXCEPTION 'The serials available for this receipt changed. Reopen the Complete dialog and review the units.';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.complete_job_from_receipt_preview(
  p_job_id text, p_quantity_complete numeric, p_company_id text, p_user_id text,
  p_expected_preview text, p_expected_unit_ids text[] DEFAULT NULL,
  p_storage_unit_id text DEFAULT NULL, p_location_id text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  v_state jsonb;
BEGIN
  PERFORM assert_company_access(p_company_id);
  IF job_requires_serial_pairing(p_job_id, p_company_id) THEN
    RAISE EXCEPTION 'Paired pack-out jobs require confirming active unit pairings and destination.';
  END IF;
  PERFORM 1 FROM "job" j WHERE j.id = p_job_id AND j."companyId" = p_company_id FOR UPDATE;
  PERFORM u.id FROM "jobMakeMethod" m
    JOIN "trackedEntity" u ON u."companyId" = m."companyId" AND u.attributes->>'Job Make Method' = m.id
    WHERE m."jobId" = p_job_id AND m."companyId" = p_company_id AND m."parentMaterialId" IS NULL
    ORDER BY u.id FOR UPDATE OF u;
  v_state := util.job_receipt_preview_state(p_job_id, p_company_id);
  IF v_state IS NULL OR p_expected_preview IS DISTINCT FROM md5(v_state::text) THEN
    RAISE EXCEPTION 'The serials available for this receipt changed. Reopen the Complete dialog and review the units.';
  END IF;
  IF p_expected_unit_ids IS NOT NULL THEN
    PERFORM complete_job_to_inventory_previewed(p_job_id, p_quantity_complete, p_company_id, p_user_id,
                                                p_expected_unit_ids, p_storage_unit_id, p_location_id);
  ELSE
    PERFORM complete_job_to_inventory(p_job_id, p_quantity_complete, p_storage_unit_id,
                                      p_location_id, p_company_id, p_user_id);
  END IF;
END;
$function$;

-- Authoritative, replayable receipt entry point for paired pack-out jobs.
-- Returns the confirmation's partial/final status and whether post-commit
-- cleanup already ran, so partial replays always return partial (even after
-- final closure) and failed final sweeps recover cleanly on retry.
CREATE OR REPLACE FUNCTION public.receive_job_to_inventory(
  p_job_id text,
  p_quantity_complete numeric,
  p_company_id text,
  p_user_id text,
  p_expected_preview text,
  p_expected_unit_ids text[],
  p_expected_pairings jsonb,
  p_location_id text DEFAULT NULL,
  p_storage_unit_id text DEFAULT NULL,
  p_expected_location_id text DEFAULT NULL,
  p_expected_storage_unit_id text DEFAULT NULL
) RETURNS TABLE(completed boolean, "confirmationId" text, "cleanupCompleted" boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  v_job_location_id text;
  v_job_storage_unit_id text;
  v_state jsonb;
  v_confirmation_hash text;
  v_existing record;
  v_completed boolean;
  v_confirmation_id text;
  v_effective_location_id text;
  v_effective_storage_unit_id text;
BEGIN
  PERFORM public.assert_company_access(p_company_id, 'production.jobs_update');

  SELECT j."locationId", j."storageUnitId"
  INTO STRICT v_job_location_id, v_job_storage_unit_id
  FROM public.job j
  WHERE j.id = p_job_id AND j."companyId" = p_company_id
  FOR UPDATE;

  IF p_expected_preview IS NULL OR p_expected_unit_ids IS NULL OR p_expected_pairings IS NULL THEN
    RAISE EXCEPTION 'Paired pack-out receipt requires a receipt preview, selected unit IDs and active pairings.';
  END IF;

  v_effective_location_id := COALESCE(p_location_id, v_job_location_id);
  v_effective_storage_unit_id := CASE
    WHEN p_storage_unit_id IS NOT NULL THEN p_storage_unit_id
    WHEN p_location_id IS NULL THEN v_job_storage_unit_id
    ELSE NULL
  END;

  v_confirmation_hash := encode(sha256(convert_to(jsonb_build_array(
    p_expected_preview,
    p_expected_unit_ids,
    p_expected_pairings,
    p_quantity_complete,
    p_location_id,
    p_storage_unit_id,
    p_expected_location_id,
    p_expected_storage_unit_id
  )::text, 'UTF8')), 'hex');

  -- Check durable confirmation record FIRST (before preview drift or job status)
  -- so replays of committed partial or final receipts always return their own
  -- authoritative result with zero new writes.
  SELECT c.id, c."isFinal", c."cleanupCompletedAt"
  INTO v_existing
  FROM public."jobReceiptConfirmation" c
  WHERE c."companyId" = p_company_id
    AND c."jobId" = p_job_id
    AND c."confirmationHash" = v_confirmation_hash;
  IF FOUND THEN
    RETURN QUERY SELECT v_existing."isFinal", v_existing.id, (v_existing."cleanupCompletedAt" IS NOT NULL);
    RETURN;
  END IF;

  -- Lock top-level units in deterministic order before evaluating preview state.
  PERFORM u.id FROM "jobMakeMethod" m
    JOIN "trackedEntity" u ON u."companyId" = m."companyId" AND u.attributes->>'Job Make Method' = m.id
    WHERE m."jobId" = p_job_id AND m."companyId" = p_company_id AND m."parentMaterialId" IS NULL
    ORDER BY u.id FOR UPDATE OF u;

  v_state := util.job_receipt_preview_state(p_job_id, p_company_id);
  IF v_state IS NULL OR p_expected_preview IS DISTINCT FROM md5(v_state::text) THEN
    RAISE EXCEPTION 'The serials or destination available for this receipt changed. Reopen the Complete dialog and review the units.';
  END IF;

  -- Verify observed destination against actual submission destination.
  IF (p_expected_location_id IS NOT NULL AND v_effective_location_id IS DISTINCT FROM p_expected_location_id)
     OR (p_expected_location_id IS NULL AND p_location_id IS NOT NULL AND p_location_id IS DISTINCT FROM v_job_location_id)
     OR (p_expected_storage_unit_id IS NOT NULL AND v_effective_storage_unit_id IS DISTINCT FROM p_expected_storage_unit_id)
     OR (p_expected_storage_unit_id IS NULL AND p_storage_unit_id IS NOT NULL AND p_storage_unit_id IS DISTINCT FROM v_job_storage_unit_id) THEN
    RAISE EXCEPTION 'The receipt destination differs from the preview. Reopen the Complete dialog and confirm the destination.';
  END IF;

  PERFORM util.post_job_receipt(
    p_job_id,
    p_quantity_complete,
    p_storage_unit_id,
    p_location_id,
    p_company_id,
    p_user_id,
    p_expected_unit_ids,
    p_expected_pairings,
    false,
    NULL,
    NULL
  );

  SELECT status IN ('Completed', 'Closed') INTO STRICT v_completed
  FROM public.job
  WHERE id = p_job_id AND "companyId" = p_company_id;

  INSERT INTO public."jobReceiptConfirmation" (
    "companyId", "jobId", "confirmationHash", "isFinal", "receivedUnitIds", "createdBy"
  ) VALUES (
    p_company_id, p_job_id, v_confirmation_hash, v_completed, p_expected_unit_ids,
    COALESCE(p_user_id, 'system')
  )
  RETURNING id INTO v_confirmation_id;

  RETURN QUERY SELECT v_completed, v_confirmation_id, false;
END;
$function$;

CREATE OR REPLACE FUNCTION public.mark_job_receipt_cleanup_completed(
  p_confirmation_id text,
  p_company_id text,
  p_user_id text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  PERFORM public.assert_company_access(p_company_id, 'production.jobs_update');
  UPDATE public."jobReceiptConfirmation"
  SET "cleanupCompletedAt" = COALESCE("cleanupCompletedAt", NOW()),
      "updatedAt" = NOW(),
      "updatedBy" = COALESCE(p_user_id, 'system')
  WHERE id = p_confirmation_id AND "companyId" = p_company_id;
END;
$function$;

NOTIFY pgrst, 'reload schema';
