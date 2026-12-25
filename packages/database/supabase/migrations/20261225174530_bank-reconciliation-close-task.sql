-- New companies get this task from periodCloseTaskDefinitions. Existing
-- companies pick it up the next time the close checklist opens. The paired
-- evaluator in computePeriodReadiness passes when no bank needs reconciliation
-- or an external GL handles posting.
INSERT INTO "periodCloseTaskDefinition"
  ("companyId", "name", "taskType", "autoCheckKey", "sortOrder", "required", "severity", "active", "isSystem", "createdBy")
SELECT c."id", 'Reconcile bank accounts', 'Auto', 'bank-reconciliation-complete', 3, true, 'Blocker', true, true, 'system'
FROM "company" c
WHERE EXISTS (SELECT 1 FROM "user" u WHERE u."id" = 'system')
  AND NOT EXISTS (
    SELECT 1 FROM "periodCloseTaskDefinition" d
    WHERE d."companyId" = c."id" AND d."autoCheckKey" = 'bank-reconciliation-complete'
  );
