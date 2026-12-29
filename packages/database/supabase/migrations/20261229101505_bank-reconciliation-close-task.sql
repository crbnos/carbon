-- New companies get this task from periodCloseTaskDefinitions. Existing
-- companies pick it up the next time the close checklist opens. The paired
-- evaluator in computePeriodReadiness passes when no bank needs reconciliation
-- or an external GL handles posting.
INSERT INTO "periodCloseTaskDefinition"
  ("companyId", "name", "taskType", "autoCheckKey", "sortOrder", "required", "severity", "active", "isSystem", "createdBy")
SELECT c."id", available.name, 'Auto', 'bank-reconciliation-complete', 3, true, 'Blocker', true, true, 'system'
FROM "company" c
-- Names are unique per company. Leave manual checks untouched. Among N+1
-- candidates at least one name is free when the company has N definitions.
CROSS JOIN LATERAL (
  SELECT candidate.name
  FROM (
    SELECT n, CASE WHEN n = 1 THEN 'Reconcile bank accounts'
      ELSE format('Reconcile bank accounts (%s)', n) END AS name
    FROM generate_series(1, 1 + (
      SELECT count(*) FROM "periodCloseTaskDefinition" WHERE "companyId" = c."id"
    )) AS n
  ) candidate
  WHERE NOT EXISTS (
    SELECT 1 FROM "periodCloseTaskDefinition" d
    WHERE d."companyId" = c."id" AND d.name = candidate.name
  )
  ORDER BY candidate.n
  LIMIT 1
) available
WHERE EXISTS (SELECT 1 FROM "user" u WHERE u."id" = 'system')
  AND NOT EXISTS (
    SELECT 1 FROM "periodCloseTaskDefinition" d
    WHERE d."companyId" = c."id" AND d."taskType" = 'Auto'
      AND d."autoCheckKey" = 'bank-reconciliation-complete'
  );
