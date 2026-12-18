-- Every existing role keeps every MES screen: View on the whole MES module.
-- An Admin role holds Full on every page without rows, so it gets none.
-- Re-running is safe: a role that already has an MES module grant is skipped.
INSERT INTO "permission" ("companyId", "employeeTypeId", "module", "page", "level", "createdBy")
SELECT et."companyId", et.id, 'Mes', NULL, 'View', COALESCE(cg."ownerId", 'system')
FROM "employeeType" et
JOIN company co ON co.id = et."companyId"
JOIN "companyGroup" cg ON cg.id = co."companyGroupId"
WHERE et."systemType" IS DISTINCT FROM 'Admin'
ON CONFLICT ON CONSTRAINT "permission_unique" DO NOTHING;
