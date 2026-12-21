-- Nothing updates "employeeType" through the API: a role is renamed only by
-- updateEmployeeType, which writes as the server (writeAccessGrants). Fail closed:
-- the API roles lose UPDATE on every column, so a column added later is not
-- writable through PostgREST either. Supersedes the column grants of 20261221140010.
REVOKE UPDATE ON "employeeType" FROM anon, authenticated;
