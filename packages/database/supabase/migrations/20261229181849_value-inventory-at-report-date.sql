-- M3 (Task 9): Reproducible historical inventory valuation as of the reporting
-- date and company-timezone-aligned GL tie-out.
--
-- Previously, public.get_inventory_valuation dated physical quantities via
-- itemLedger (postingDate <= as_of_date) using UTC CURRENT_DATE, while valuing
-- them using CURRENT itemCost and CURRENT costLedger.remainingQuantity. Stock
-- replacement, later invoice variances, moving-average updates, or standard
-- cost changes retroactively distorted prior reporting dates and created
-- phantom GL tie-out variances.
--
-- Now:
-- 1. Both functions derive "today" in the company's timezone via
--    company_today(company_id) instead of UTC CURRENT_DATE.
-- 2. When as_of_date IS NULL (or equals company_today with no future-dated
--    ledger rows), get_inventory_valuation keeps the fast current valuation
--    path (snapshot + delta and open layers/children per stock stripe).
-- 3. For historical dates, get_inventory_valuation reconstructs carrying costs
--    strictly from effective dated costLedger rows through as_of_date:
--    - Excludes Purchase Order planning rows and receipts already voided as of
--      as_of_date (while preserving receipts voided strictly after as_of_date).
--    - Handles accounting activation cutover boundaries cleanly in both reset
--      mode (reset opening layers on accountingCutoverDate) and preserve mode
--      (preserved pre-cutover layers and reattached children).
--    - FIFO / LIFO (incl. Specific/Serial): per (itemId, projectId) stripe net
--      dated cost divided by company-wide stripe quantity (unfiltered by
--      location_id so site filters never distort unit costs).
--    - Average: company-wide item net dated cost divided by company-wide item
--      quantity (matching applyAverageCostChanges).
--    - Standard: latest effective standard rate recorded on or before
--      as_of_date (preferring standard-costed rows over actual PO receipts).
-- 4. get_inventory_tie_out passes the identical company-timezone cutoff date
--    to get_inventory_valuation(company_id, v_as_of, NULL) and GL journal
--    balances (status IN ('Posted', 'Reversed')), keeps zero-quantity accounts
--    with residual GL balances visible, and avoids double-counting GL when
--    rawMaterialsAccount and finishedGoodsAccount point to the same account.

-- Forked from 20261021004300_inventory-rpcs-project-stripe.sql
CREATE OR REPLACE FUNCTION public.get_inventory_valuation(company_id text, as_of_date date DEFAULT NULL::date, location_id text DEFAULT NULL::text)
 RETURNS TABLE("locationId" text, "locationName" text, "itemId" text, "readableIdWithRevision" text, name text, "thumbnailPath" text, type "itemType", "replenishmentSystem" "itemReplenishmentSystem", "unitOfMeasureCode" text, "costingMethod" "itemCostingMethod", "quantityOnHand" numeric, "quantityOnHold" numeric, "quantityRejected" numeric, "unitCost" numeric, "totalValue" numeric, "projectId" text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, extensions
AS $function$
DECLARE
  v_cutoff TIMESTAMPTZ;
  v_company_today DATE := company_today(company_id);
  v_company_tz TEXT;
  v_cutover_date DATE;
  v_activated_at TIMESTAMPTZ;
  v_dated BOOLEAN;
BEGIN
  PERFORM assert_company_access(company_id);

  SELECT COALESCE(c."timezone", 'UTC'), cs."accountingCutoverDate", cs."accountingActivatedAt"
  INTO v_company_tz, v_cutover_date, v_activated_at
  FROM "company" c
  LEFT JOIN "companySettings" cs ON cs."id" = c."id"
  WHERE c."id" = company_id;

  v_company_tz := COALESCE(v_company_tz, 'UTC');

  v_dated := as_of_date IS NOT NULL AND (
    as_of_date < v_company_today
    OR EXISTS (
      SELECT 1
      FROM "itemLedger" il
      WHERE il."companyId" = company_id
        AND il."postingDate" > as_of_date
    )
    OR EXISTS (
      SELECT 1
      FROM "costLedger" cl
      WHERE cl."companyId" = company_id
        AND cl."postingDate" > as_of_date
        AND (cl."documentType" IS NULL OR cl."documentType" <> 'Purchase Order')
    )
  );

  IF NOT v_dated THEN
    SELECT MAX("snapshotCutoff") INTO v_cutoff
    FROM "itemLedgerSnapshot"
    WHERE "companyId" = company_id;

    RETURN QUERY
    WITH quantities AS (
      SELECT
        combined."itemId",
        combined."locationId",
        combined."projectId",
        SUM(combined."quantity") AS "quantityOnHand",
        SUM(combined."onHold") AS "quantityOnHold",
        SUM(combined."rejected") AS "quantityRejected"
      FROM (
        -- Arm 1: snapshot (untracked, immutable). Skipped on dated queries —
        -- the snapshot has no postingDate grain.
        SELECT
          s."itemId",
          NULLIF(s."locationId", '') AS "locationId",
          NULLIF(s."projectId", '') AS "projectId",
          s."quantity",
          0::NUMERIC AS "onHold",
          0::NUMERIC AS "rejected"
        FROM "itemLedgerSnapshot" s
        WHERE NOT v_dated
          AND s."companyId" = company_id
          AND (location_id IS NULL OR s."locationId" = location_id)

        UNION ALL

        -- Arm 2: tracked rows, always live (status flips in place).
        SELECT
          il."itemId",
          il."locationId",
          il."projectId",
          il."quantity",
          CASE WHEN il."trackedEntityStatus" = 'On Hold' THEN il."quantity" ELSE 0 END,
          CASE WHEN il."trackedEntityStatus" = 'Rejected' THEN il."quantity" ELSE 0 END
        FROM "itemLedger" il
        WHERE il."companyId" = company_id
          AND il."trackedEntityId" IS NOT NULL
          AND (location_id IS NULL OR il."locationId" = location_id)
          AND (NOT v_dated OR il."postingDate" <= as_of_date)

        UNION ALL

        -- Arm 3: untracked delta past the cutoff (current path) OR the full
        -- untracked history filtered by postingDate (dated path / no snapshot).
        SELECT
          il."itemId",
          il."locationId",
          il."projectId",
          il."quantity",
          0::NUMERIC,
          0::NUMERIC
        FROM "itemLedger" il
        WHERE il."companyId" = company_id
          AND il."trackedEntityId" IS NULL
          AND (location_id IS NULL OR il."locationId" = location_id)
          AND (v_dated OR v_cutoff IS NULL OR il."createdAt" >= v_cutoff)
          AND (NOT v_dated OR il."postingDate" <= as_of_date)
      ) combined
      GROUP BY combined."itemId", combined."locationId", combined."projectId"
      HAVING SUM(combined."quantity") <> 0
    ),
    carrying AS (
      -- Company-level effective unit cost per item and stock stripe, by costing
      -- method. FIFO / LIFO average the open layers of the stripe; Standard and
      -- Average are one cost for every stripe.
      SELECT
        ic."itemId",
        st."projectId",
        ic."costingMethod",
        CASE ic."costingMethod"
          WHEN 'Standard' THEN ic."standardCost"
          WHEN 'Average' THEN ic."unitCost"
          ELSE COALESCE(layers."layerUnitCost", ic."unitCost")
        END AS "unitCost"
      FROM "itemCost" ic
      CROSS JOIN LATERAL (
        SELECT DISTINCT q."projectId"
        FROM quantities q
        WHERE q."itemId" = ic."itemId"
      ) st
      LEFT JOIN LATERAL (
        SELECT
          SUM(
            cl."remainingQuantity" * cl."cost" / NULLIF(cl."quantity", 0)
            + COALESCE(adj."remainingCost", 0)
          ) / NULLIF(SUM(cl."remainingQuantity"), 0) AS "layerUnitCost"
        FROM "costLedger" cl
        -- The open children of this layer: the cost calculateCOGS has yet to
        -- relieve with it.
        LEFT JOIN LATERAL (
          SELECT SUM(a."cost" * a."remainingQuantity" / NULLIF(a."quantity", 0)) AS "remainingCost"
          FROM "costLedger" a
          WHERE a."appliesToCostLedgerId" = cl."id"
            AND a."companyId" = cl."companyId"
            AND a."remainingQuantity" > 0
        ) adj ON TRUE
        WHERE cl."itemId" = ic."itemId"
          AND cl."companyId" = ic."companyId"
          AND cl."remainingQuantity" > 0
          AND cl."projectId" IS NOT DISTINCT FROM st."projectId"
          -- Only base layers are layers; a child is costed with its parent.
          AND cl."adjustment" = false
          AND cl."appliesToCostLedgerId" IS NULL
      ) layers ON ic."costingMethod" IN ('FIFO', 'LIFO')
      WHERE ic."companyId" = company_id
    )
    SELECT
      l."id" AS "locationId",
      l."name" AS "locationName",
      i."id" AS "itemId",
      i."readableIdWithRevision",
      i."name",
      CASE
        WHEN i."thumbnailPath" IS NULL AND mu."thumbnailPath" IS NOT NULL THEN mu."thumbnailPath"
        ELSE i."thumbnailPath"
      END AS "thumbnailPath",
      i."type",
      i."replenishmentSystem",
      i."unitOfMeasureCode",
      c."costingMethod",
      q."quantityOnHand",
      q."quantityOnHold",
      q."quantityRejected",
      COALESCE(c."unitCost", 0) AS "unitCost",
      q."quantityOnHand" * COALESCE(c."unitCost", 0) AS "totalValue",
      q."projectId"
    FROM quantities q
    INNER JOIN "item" i ON q."itemId" = i."id" AND i."companyId" = company_id
    INNER JOIN "location" l ON q."locationId" = l."id" AND l."companyId" = company_id
    LEFT JOIN "modelUpload" mu ON mu."id" = i."modelUploadId" AND mu."companyId" = company_id
    LEFT JOIN carrying c
      ON c."itemId" = q."itemId"
     AND c."projectId" IS NOT DISTINCT FROM q."projectId"
    ORDER BY l."name", i."readableIdWithRevision", q."projectId" NULLS FIRST, l."id", i."id";
  ELSE
    RETURN QUERY
    WITH all_quantities AS (
      SELECT
        il."itemId",
        il."locationId",
        il."projectId",
        SUM(il."quantity") AS "quantityOnHand",
        SUM(
          CASE
            WHEN il."trackedEntityId" IS NOT NULL AND il."trackedEntityStatus" = 'On Hold'
            THEN il."quantity"
            ELSE 0
          END
        ) AS "quantityOnHold",
        SUM(
          CASE
            WHEN il."trackedEntityId" IS NOT NULL AND il."trackedEntityStatus" = 'Rejected'
            THEN il."quantity"
            ELSE 0
          END
        ) AS "quantityRejected"
      FROM "itemLedger" il
      WHERE il."companyId" = company_id
        AND il."postingDate" <= as_of_date
      GROUP BY il."itemId", il."locationId", il."projectId"
      HAVING SUM(il."quantity") <> 0
    ),
    quantities AS (
      SELECT
        q."itemId",
        q."locationId",
        q."projectId",
        q."quantityOnHand",
        q."quantityOnHold",
        q."quantityRejected"
      FROM all_quantities q
      WHERE location_id IS NULL OR q."locationId" = location_id
    ),
    -- Company-wide quantities across all locations so location_id display
    -- filters never distort unit costs.
    stripe_totals AS (
      SELECT
        q."itemId",
        q."projectId",
        SUM(q."quantityOnHand") AS "totalQty"
      FROM all_quantities q
      GROUP BY q."itemId", q."projectId"
    ),
    item_totals AS (
      SELECT
        q."itemId",
        SUM(q."quantityOnHand") AS "totalQty"
      FROM all_quantities q
      GROUP BY q."itemId"
    ),
    -- Receipts whose itemLedger rows already net to zero by as_of_date and
    -- whose header is Voided (or gone). voidReceipt zeros remainingQuantity
    -- without inserting a negative costLedger row, so exclude the voided
    -- original positive layer for dates on or after the void.
    reversed_receipts AS (
      SELECT
        il."documentId",
        il."itemId"
      FROM "itemLedger" il
      WHERE il."companyId" = company_id
        AND il."documentId" IS NOT NULL
        AND il."documentType" IN ('Purchase Receipt', 'Sales Return Receipt')
        AND il."postingDate" <= as_of_date
      GROUP BY il."documentId", il."itemId"
      HAVING ABS(SUM(il."quantity")) < 0.00001
    ),
    voided_receipt_posts AS (
      SELECT
        posted."documentId",
        posted."itemId",
        MIN(posted."createdAt") AS "postedAt"
      FROM "costLedger" posted
      INNER JOIN reversed_receipts rr
        ON rr."documentId" = posted."documentId"
       AND rr."itemId" = posted."itemId"
      LEFT JOIN "receipt" r
        ON r."companyId" = posted."companyId"
       AND r."id" = posted."documentId"
       AND r."status" <> 'Voided'
      WHERE posted."companyId" = company_id
        AND posted."documentType" IN ('Purchase Receipt', 'Sales Return Receipt')
        AND posted."adjustment" = false
        AND posted."appliesToCostLedgerId" IS NULL
        AND posted."postingDate" <= as_of_date
        AND r."id" IS NULL
      GROUP BY posted."documentId", posted."itemId"
    ),
    -- Items that opened at cutover via blended/reset opening rows (Legacy Reset
    -- mode for all items; Preserve mode for Standard and Average items).
    reset_opening_items AS (
      SELECT DISTINCT cl."itemId"
      FROM "costLedger" cl
      WHERE v_activated_at IS NOT NULL
        AND v_cutover_date IS NOT NULL
        AND cl."companyId" = company_id
        AND cl."itemId" IS NOT NULL
        AND cl."postingDate" = v_cutover_date
        AND cl."documentType" = 'Purchase Receipt'
        AND cl."documentId" IS NULL
        AND cl."externalDocumentId" IS NULL
        AND cl."adjustment" = false
        AND cl."appliesToCostLedgerId" IS NULL
        AND cl."itemLedgerType" = 'Purchase'
        AND cl."costLedgerType" = 'Direct Cost'
        AND cl."quantity" > 0
    ),
    -- Preserved pre-cutover opening layers inserted by resetAndRecostInventory
    -- in Preserve mode (postingDate < v_cutover_date, copying surviving
    -- pre-cutover tiers after zeroing the original rows).
    preserved_opening_base AS (
      SELECT pres."id"
      FROM "costLedger" pres
      WHERE v_activated_at IS NOT NULL
        AND v_cutover_date IS NOT NULL
        AND pres."companyId" = company_id
        AND pres."itemId" IS NOT NULL
        AND pres."postingDate" < v_cutover_date
        AND pres."adjustment" = false
        AND pres."appliesToCostLedgerId" IS NULL
        AND pres."quantity" > 0
        AND pres."itemLedgerType" = 'Purchase'
        AND pres."externalDocumentId" IS NOT NULL
        AND pres."itemId" NOT IN (SELECT r."itemId" FROM reset_opening_items r)
        AND EXISTS (
          SELECT 1
          FROM "costLedger" orig
          WHERE orig."companyId" = company_id
            AND orig."itemId" = pres."itemId"
            AND orig."projectId" IS NOT DISTINCT FROM pres."projectId"
            AND orig."trackedEntityId" IS NOT DISTINCT FROM pres."trackedEntityId"
            AND orig."postingDate" = pres."postingDate"
            AND orig."adjustment" = false
            AND orig."appliesToCostLedgerId" IS NULL
            AND (orig."documentType" IS NULL OR orig."documentType" <> 'Purchase Order')
            AND orig."quantity" > 0
            AND orig."remainingQuantity" = 0
            AND orig."entryNumber" < pres."entryNumber"
            AND (
              pres."externalDocumentId" = orig."id"
              OR EXISTS (
                SELECT 1
                FROM "externalIntegrationMapping" eim
                WHERE eim."companyId" = company_id
                  AND eim."entityType" = 'openingInventoryLayer'
                  AND eim."entityId" = orig."id"
                  AND eim."externalId" = pres."externalDocumentId"
              )
              OR (
                orig."externalDocumentId" IS NOT NULL
                AND pres."externalDocumentId" = orig."externalDocumentId"
                AND pres."createdAt" >= (pres."postingDate"::timestamp AT TIME ZONE v_company_tz)
                AND pres."createdAt" < (pres."postingDate"::timestamp AT TIME ZONE v_company_tz) + INTERVAL '1 minute'
              )
            )
        )
    ),
    preserved_opening_ids AS (
      SELECT b."id"
      FROM preserved_opening_base b
      UNION
      SELECT child."id"
      FROM "costLedger" child
      INNER JOIN preserved_opening_base b
        ON b."id" = child."appliesToCostLedgerId"
      WHERE child."companyId" = company_id
        AND child."adjustment" = true
        AND child."postingDate" < v_cutover_date
    ),
    effective_cost_ledger AS (
      SELECT
        cl."id",
        cl."itemId",
        cl."projectId",
        cl."postingDate",
        cl."entryNumber",
        cl."adjustment",
        cl."appliesToCostLedgerId",
        cl."itemLedgerType",
        cl."costLedgerType",
        cl."documentType",
        cl."documentId",
        cl."externalDocumentId",
        cl."quantity",
        cl."cost"
      FROM "costLedger" cl
      LEFT JOIN voided_receipt_posts vr
        ON vr."documentId" = cl."documentId"
       AND vr."itemId" = cl."itemId"
       AND cl."documentType" IN ('Purchase Receipt', 'Sales Return Receipt')
       AND cl."adjustment" = false
       AND cl."appliesToCostLedgerId" IS NULL
      WHERE cl."companyId" = company_id
        AND cl."itemId" IS NOT NULL
        AND (cl."documentType" IS NULL OR cl."documentType" <> 'Purchase Order')
        AND (
          vr."postedAt" IS NULL
          OR (cl."quantity" < 0 AND cl."createdAt" = vr."postedAt")
          OR (cl."quantity" > 0 AND cl."createdAt" > vr."postedAt")
        )
        AND (
          CASE
            WHEN v_activated_at IS NOT NULL AND v_cutover_date IS NOT NULL AND as_of_date >= v_cutover_date THEN
              (cl."postingDate" >= v_cutover_date AND cl."postingDate" <= as_of_date)
              OR cl."id" IN (SELECT p."id" FROM preserved_opening_ids p)
            WHEN v_activated_at IS NOT NULL AND v_cutover_date IS NOT NULL AND as_of_date < v_cutover_date THEN
              cl."postingDate" <= as_of_date
              AND cl."id" NOT IN (SELECT p."id" FROM preserved_opening_ids p)
            ELSE
              cl."postingDate" <= as_of_date
          END
        )
    ),
    stripe_cost AS (
      SELECT
        ecl."itemId",
        ecl."projectId",
        SUM(ecl."cost") AS "netCost",
        COUNT(*) AS "rowCount"
      FROM effective_cost_ledger ecl
      GROUP BY ecl."itemId", ecl."projectId"
    ),
    item_cost_net AS (
      SELECT
        ecl."itemId",
        SUM(ecl."cost") AS "netCost",
        COUNT(*) AS "rowCount"
      FROM effective_cost_ledger ecl
      GROUP BY ecl."itemId"
    ),
    standard_rate AS (
      SELECT DISTINCT ON (ecl."itemId")
        ecl."itemId",
        ABS(ecl."cost" / NULLIF(ecl."quantity", 0)) AS "unitCost"
      FROM effective_cost_ledger ecl
      WHERE ecl."adjustment" = false
        AND ecl."appliesToCostLedgerId" IS NULL
        AND ecl."quantity" <> 0
      ORDER BY
        ecl."itemId",
        CASE
          WHEN (
            ecl."documentType" = 'Purchase Receipt'
            AND ecl."documentId" IS NULL
            AND ecl."externalDocumentId" IS NULL
          )
            OR (ecl."documentType" = 'Job Receipt' AND ecl."itemLedgerType" = 'Output')
            OR ecl."documentType" = 'Sales Return Receipt'
            OR ecl."quantity" < 0
            OR ecl."itemLedgerType" IN ('Positive Adjmt.', 'Negative Adjmt.')
          THEN 0
          ELSE 1
        END ASC,
        ecl."postingDate" DESC,
        ecl."entryNumber" DESC,
        ecl."id" DESC
    ),
    carrying AS (
      SELECT
        ic."itemId",
        st."projectId",
        ic."costingMethod",
        CASE ic."costingMethod"
          WHEN 'Standard' THEN
            COALESCE(sr."unitCost", ic."standardCost")
          WHEN 'Average' THEN
            CASE
              WHEN COALESCE(icn."rowCount", 0) > 0 AND it."totalQty" <> 0
                THEN icn."netCost" / it."totalQty"
              ELSE ic."unitCost"
            END
          ELSE
            CASE
              WHEN COALESCE(sc."rowCount", 0) > 0 AND st."totalQty" <> 0
                THEN sc."netCost" / st."totalQty"
              ELSE ic."unitCost"
            END
        END AS "unitCost"
      FROM "itemCost" ic
      INNER JOIN stripe_totals st ON st."itemId" = ic."itemId"
      INNER JOIN item_totals it ON it."itemId" = ic."itemId"
      LEFT JOIN stripe_cost sc
        ON sc."itemId" = ic."itemId"
       AND sc."projectId" IS NOT DISTINCT FROM st."projectId"
      LEFT JOIN item_cost_net icn
        ON icn."itemId" = ic."itemId"
      LEFT JOIN standard_rate sr
        ON sr."itemId" = ic."itemId"
       AND ic."costingMethod" = 'Standard'
      WHERE ic."companyId" = company_id
    )
    SELECT
      l."id" AS "locationId",
      l."name" AS "locationName",
      i."id" AS "itemId",
      i."readableIdWithRevision",
      i."name",
      CASE
        WHEN i."thumbnailPath" IS NULL AND mu."thumbnailPath" IS NOT NULL THEN mu."thumbnailPath"
        ELSE i."thumbnailPath"
      END AS "thumbnailPath",
      i."type",
      i."replenishmentSystem",
      i."unitOfMeasureCode",
      c."costingMethod",
      q."quantityOnHand",
      q."quantityOnHold",
      q."quantityRejected",
      COALESCE(c."unitCost", 0) AS "unitCost",
      q."quantityOnHand" * COALESCE(c."unitCost", 0) AS "totalValue",
      q."projectId"
    FROM quantities q
    INNER JOIN "item" i ON q."itemId" = i."id" AND i."companyId" = company_id
    INNER JOIN "location" l ON q."locationId" = l."id" AND l."companyId" = company_id
    LEFT JOIN "modelUpload" mu ON mu."id" = i."modelUploadId" AND mu."companyId" = company_id
    LEFT JOIN carrying c
      ON c."itemId" = q."itemId"
     AND c."projectId" IS NOT DISTINCT FROM q."projectId"
    ORDER BY l."name", i."readableIdWithRevision", q."projectId" NULLS FIRST, l."id", i."id";
  END IF;
END;
$function$;

-- Forked from 20261009005144_journal-gl-status-readers.sql
CREATE OR REPLACE FUNCTION public.get_inventory_tie_out(company_id text, as_of_date date DEFAULT NULL::date)
 RETURNS TABLE("accountKind" text, "accountId" text, "accountName" text, "subledgerValue" numeric, "glBalance" numeric, variance numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, extensions
AS $function$
DECLARE
  v_as_of DATE := COALESCE(as_of_date, company_today(company_id));
  v_rm_account TEXT;
  v_fg_account TEXT;
BEGIN
  PERFORM assert_company_access(company_id);

  SELECT ad."rawMaterialsAccount", ad."finishedGoodsAccount"
  INTO v_rm_account, v_fg_account
  FROM "accountDefault" ad
  WHERE ad."companyId" = company_id;

  IF v_rm_account IS NULL OR v_fg_account IS NULL THEN
    RETURN; -- company has no account defaults (accounting never configured)
  END IF;

  RETURN QUERY
  WITH subledger AS (
    SELECT
      CASE
        WHEN v_rm_account = v_fg_account THEN 'rawMaterials'
        WHEN v."replenishmentSystem" IN ('Make', 'Buy and Make')
             THEN 'finishedGoods'
        ELSE 'rawMaterials'
      END AS "kind",
      SUM(v."totalValue") AS "value"
    FROM get_inventory_valuation(company_id, v_as_of, NULL) v
    GROUP BY 1
  ),
  gl AS (
    SELECT jl."accountId" AS "account", SUM(jl."amount") AS "balance"
    FROM "journal" j
    INNER JOIN "journalLine" jl
      ON jl."journalId" = j."id" AND jl."companyId" = j."companyId"
    WHERE j."companyId" = company_id
      AND j."status" IN ('Posted', 'Reversed')
      AND j."postingDate" <= v_as_of
      AND jl."accountId" IN (v_rm_account, v_fg_account)
    GROUP BY jl."accountId"
  ),
  accounts AS (
    SELECT 'rawMaterials' AS "kind", v_rm_account AS "account"
    UNION ALL
    SELECT 'finishedGoods' AS "kind", v_fg_account AS "account"
    WHERE v_fg_account <> v_rm_account
  )
  SELECT
    a."kind" AS "accountKind",
    a."account" AS "accountId",
    acc."name" AS "accountName",
    COALESCE(s."value", 0) AS "subledgerValue",
    COALESCE(g."balance", 0) AS "glBalance",
    COALESCE(s."value", 0) - COALESCE(g."balance", 0) AS "variance"
  -- account is companyGroup-scoped (no companyId); the ids come from the
  -- company-scoped accountDefault row, so joining by id alone is correct.
  FROM accounts a
  LEFT JOIN "account" acc ON acc."id" = a."account"
  LEFT JOIN subledger s ON s."kind" = a."kind"
  LEFT JOIN gl g ON g."account" = a."account"
  ORDER BY a."kind" DESC; -- rawMaterials first
END;
$function$;
