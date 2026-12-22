-- Forked from 20261222161000_partial-job-receipt.sql. The setting governs
-- open issues. A final Scrap or Return to Supplier remains binding even
-- when a later inspection accepted the unit or the setting changed.
CREATE OR REPLACE VIEW public."unitQualityHold" WITH (security_invoker = true) AS
SELECT DISTINCT affected."companyId", affected."trackedEntityId", nc.id AS "issueId",
       nc."nonConformanceId" AS "issueNumber", nc.name, nc.description,
       nc.status, nc."createdAt", typ.name AS "issueType",
       CASE WHEN nc.status = 'Closed' THEN affected.disposition END AS disposition
FROM (
  SELECT link."companyId", link."trackedEntityId", link."nonConformanceId",
         NULL::public.disposition AS disposition
  FROM public."nonConformanceTrackedEntity" link
  UNION ALL
  SELECT link."companyId", link."trackedEntityId", link."nonConformanceId", item.disposition
  FROM public."nonConformanceItemTrackedEntity" link
  JOIN public."nonConformanceItem" item ON item.id = link."nonConformanceItemId"
    AND item."companyId" = link."companyId" AND item."nonConformanceId" = link."nonConformanceId"
) affected
JOIN public."companySettings" cs ON cs.id = affected."companyId"
JOIN public."nonConformance" nc ON nc.id = affected."nonConformanceId" AND nc."companyId" = affected."companyId"
LEFT JOIN public."nonConformanceType" typ ON typ.id = nc."nonConformanceTypeId" AND typ."companyId" = nc."companyId"
WHERE (nc.status <> 'Closed' AND cs."holdUnitsWithOpenIssues")
   OR (nc.status = 'Closed' AND util.is_permanent_rejection_disposition(affected.disposition));
