-- Traceability Corrections is a new Production page that nobody holds until an
-- administrator gives it. A grant on the whole Production module covers pages
-- added later, so each holder of one gets None on this page. The Admin type
-- holds Full on every page without rows.
--
-- Re-running is safe: a subject that already has a grant on the page is skipped.
INSERT INTO "permission" ("companyId", "employeeTypeId", "userId", "apiKeyId", "module", "page", "level", "createdBy")
SELECT p."companyId", p."employeeTypeId", p."userId", p."apiKeyId", p."module", 'production.traceabilityCorrections', 'None', 'system'
FROM "permission" p
WHERE p."module" = 'Production' AND p."page" IS NULL AND p."level" <> 'None'
ON CONFLICT ON CONSTRAINT "permission_unique" DO NOTHING;
