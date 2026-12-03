-- The index behind employee_employeeTypeId_fkey (20261203093347), built without
-- blocking writes to employee.
-- CONCURRENTLY cannot run in a transaction. The Supabase CLI sends a file's
-- statements as one pipeline, which Postgres allows only for the first
-- statement: keep this file to this one statement.
-- A build that fails leaves an INVALID index that IF NOT EXISTS then skips:
-- DROP INDEX CONCURRENTLY "employee_employeeTypeId_companyId_idx" and run it again.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "employee_employeeTypeId_companyId_idx"
  ON "employee" ("employeeTypeId", "companyId");
