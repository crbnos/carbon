-- The materials list is one row per material, and every other column is the
-- one item the view picks. Search read only that item, so a search for any
-- other size of the material, or for that size's MPN or supplier part number,
-- found nothing. "searchText" holds the readable ID with revision, name,
-- description and MPN of every item of the material, and every supplier part
-- number of them, one value per line. The list search splits a search into
-- words at whitespace, so a word never holds a line break and no one word
-- matches across two values. (A "|" would not do: a search word can contain
-- one.) Each word must match somewhere in the text, not in the same item, so
-- the words of "36 x 120" may each match a different size.
--
-- Forked from 20261104063844_item-list-views-lateral.sql, unchanged but for the
-- "searchText" column appended last. The "revisions" lateral builds it, so the
-- material's items are read once for both.
-- Same leading columns in the same order, so CREATE OR REPLACE keeps every
-- dependent object.
CREATE OR REPLACE VIEW "materials" WITH (SECURITY_INVOKER=true) AS
SELECT
  li."active",
  li."assignee",
  li."defaultMethodType",
  li."description",
  li."itemTrackingType",
  li."name",
  li."replenishmentSystem",
  li."unitOfMeasureCode",
  li."notes",
  li."revision",
  li."readableId",
  li."readableIdWithRevision",
  li."id",
  m."companyId",
  CASE
    WHEN li."thumbnailPath" IS NULL AND mu."thumbnailPath" IS NOT NULL THEN mu."thumbnailPath"
    ELSE li."thumbnailPath"
  END AS "thumbnailPath",
  li."modelUploadId",
  mu."modelPath",
  mu."name" AS "modelName",
  mu."size" AS "modelSize",
  ps."supplierIds",
  uom.name AS "unitOfMeasure",
  ir."revisions",
  mf.name AS "materialForm",
  ms.name AS "materialSubstance",
  md.name AS "dimensions",
  mfin.name AS "finish",
  mg.name AS "grade",
  mt.name AS "materialType",
  m."materialSubstanceId",
  m."materialFormId",
  m."customFields",
  m."tags",
  ic."itemPostingGroupId",
  (
    SELECT COALESCE(
      jsonb_object_agg(
        eim."integration",
        CASE
          WHEN eim."metadata" IS NOT NULL THEN eim."metadata"
          ELSE to_jsonb(eim."externalId")
        END
      ) FILTER (WHERE eim."externalId" IS NOT NULL OR eim."metadata" IS NOT NULL),
      '{}'::jsonb
    )
    FROM "externalIntegrationMapping" eim
    WHERE eim."entityType" = 'item' AND eim."entityId" = li.id
  ) AS "externalId",
  li."createdBy",
  li."createdAt",
  li."updatedBy",
  li."updatedAt",
  ss."supersessionMode",
  li."mpn",
  ps."suppliers",
  ir."searchText"
FROM "material" m
CROSS JOIN LATERAL (
  SELECT i.*
  FROM "item" i
  WHERE i."readableId" = m."id" AND i."companyId" = m."companyId" AND i."type" = 'Material'
  ORDER BY
    i."active" DESC,
    CASE WHEN i."revision" = '0' OR i."revision" = '' OR i."revision" IS NULL THEN 0 ELSE 1 END DESC,
    i."createdAt" DESC NULLS LAST,
    i."id"
  LIMIT 1
) li
LEFT JOIN "modelUpload" mu ON mu.id = li."modelUploadId"
LEFT JOIN LATERAL (
  SELECT
    json_agg(
      json_build_object('id', i.id, 'revision', i."revision", 'methodType', i."defaultMethodType", 'type', i."type")
      ORDER BY
        CASE WHEN i."revision" = '0' OR i."revision" = '' OR i."revision" IS NULL THEN 0 ELSE 1 END,
        i."createdAt"
    ) AS "revisions",
    string_agg(
      concat_ws(
        E'\n',
        i."readableIdWithRevision",
        i."name",
        i."description",
        i."mpn",
        (
          SELECT string_agg(sp."supplierPartId", E'\n')
          FROM "supplierPart" sp
          WHERE sp."itemId" = i.id AND sp."companyId" = i."companyId"
        )
      ),
      E'\n'
    ) AS "searchText"
  FROM "item" i
  WHERE i."readableId" = m."id" AND i."companyId" = m."companyId" AND i."type" = 'Material'
) ir ON true
LEFT JOIN LATERAL (
  SELECT
    string_agg(sp."supplierPartId", ',' ORDER BY sp."supplierPartId") AS "supplierIds",
    array_agg(DISTINCT sp."supplierId") FILTER (WHERE sp."supplierId" IS NOT NULL) AS "suppliers"
  FROM "supplierPart" sp
  WHERE sp."itemId" = li.id AND sp."companyId" = li."companyId"
) ps ON true
LEFT JOIN "unitOfMeasure" uom ON uom.code = li."unitOfMeasureCode" AND uom."companyId" = li."companyId"
LEFT JOIN "materialForm" mf ON mf.id = m."materialFormId"
LEFT JOIN "materialSubstance" ms ON ms.id = m."materialSubstanceId"
LEFT JOIN "materialDimension" md ON m."dimensionId" = md.id
LEFT JOIN "materialFinish" mfin ON m."finishId" = mfin.id
LEFT JOIN "materialGrade" mg ON m."gradeId" = mg.id
LEFT JOIN "materialType" mt ON m."materialTypeId" = mt.id
LEFT JOIN "itemCost" ic ON ic."itemId" = li.id
LEFT JOIN "itemSupersession" ss ON ss."itemId" = li.id AND ss."companyId" = li."companyId";
