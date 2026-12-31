CREATE OR REPLACE FUNCTION public.snapshot_shipment_line_dangerous_goods()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- A seed, a restore or a sync loads lines with the copies they had.
  IF TG_OP <> 'INSERT'
     OR current_setting('app.sync_in_progress', true) = 'true'
     OR current_setting('app.backup_load', true) = 'on' THEN
    RETURN NULL;
  END IF;

  -- A sales invoice inserts its shipment already Posted and its lines after
  -- it, so snapshot_shipment_dangerous_goods never sees them. A line added to
  -- a Posted shipment gets its copy here. Lines of a Draft shipment get theirs
  -- when it posts.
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
    n."companyId",
    n.id,
    dg."unNumber",
    dg."properShippingName",
    dg."technicalName",
    dg."hazardClass",
    dg."compatibilityGroup",
    dg."subsidiaryHazards",
    dg."packingGroup",
    dg."limitedQuantity",
    dg."marinePollutant",
    COALESCE(s."postedBy", n."createdBy")
  FROM batched_new n
  JOIN "shipment" s
    ON s.id = n."shipmentId"
   AND s."companyId" = n."companyId"
   AND s.status = 'Posted'
  JOIN "itemDangerousGoods" dg
    ON dg."itemId" = n."itemId"
   AND dg."companyId" = n."companyId"
   AND dg."regulated"
  ON CONFLICT ("shipmentLineId", "companyId") DO NOTHING;

  RETURN NULL;
END;
$function$;
