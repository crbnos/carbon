-- A role is renamed only through updateEmployeeType, which writes as the server
-- (writeAccessGrants) and refuses the Admin role (refuseAdminRole). The API roles
-- keep UPDATE on every other column. A column privilege cannot be revoked under a
-- table one, so the table grant is swapped for column grants. A column added to
-- employeeType later is not updatable through the API until it is granted here.
REVOKE UPDATE ON "employeeType" FROM anon, authenticated;
GRANT UPDATE ("id", "companyId", "protected", "createdAt", "updatedAt", "systemType")
  ON "employeeType" TO anon, authenticated;
