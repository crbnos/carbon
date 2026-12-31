CREATE OR REPLACE FUNCTION public.snapshot_shipment_dangerous_goods()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- A seed, a restore or a sync loads shipments that are Posted already, with
  -- the copies they had, if any; nothing is copied from today's items.
  IF TG_OP <> 'UPDATE'
     OR current_setting('app.sync_in_progress', true) = 'true'
     OR current_setting('app.backup_load', true) = 'on' THEN
    RETURN NULL;
  END IF;

  -- A shipment that became Posted in this statement keeps what each of its
  -- lines' items is classified as now. Every posting path writes this status,
  -- so none has to remember the copy. A line that already has one keeps it: a
  -- Voided shipment cannot be posted again, so the first copy is what shipped.
  INSERT INTO "shipmentLineDangerousGoods" (
    "companyId",
    "shipmentLineId",
    "unNumber",
    "properShippingName",
    "technicalName",
    "hazardClass",
    "compatibilityGroup",
    "subsidiaryHazards",
    "packingGroup",
    "limitedQuantity",
    "marinePollutant",
    "createdBy"
  )
  SELECT
    sl."companyId",
    sl.id,
    dg."unNumber",
    dg."properShippingName",
    dg."technicalName",
    dg."hazardClass",
    dg."compatibilityGroup",
    dg."subsidiaryHazards",
    dg."packingGroup",
    dg."limitedQuantity",
    dg."marinePollutant",
    COALESCE(n."postedBy", n."updatedBy", n."createdBy")
  FROM batched_new n
  JOIN batched_old o ON o.id = n.id
  JOIN "shipmentLine" sl ON sl."shipmentId" = n.id AND sl."companyId" = n."companyId"
  JOIN "itemDangerousGoods" dg
    ON dg."itemId" = sl."itemId"
   AND dg."companyId" = sl."companyId"
   AND dg."regulated"
  WHERE n.status = 'Posted'
    AND o.status IS DISTINCT FROM 'Posted'
  ON CONFLICT ("shipmentLineId", "companyId") DO NOTHING;

  RETURN NULL;
END;
$function$;
