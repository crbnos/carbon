-- Validates employee_employeeTypeId_fkey (20261203093347) where no employee is
-- on another company's role; elsewhere the manual-fix list's triage pass does.
-- In its own transaction: VALIDATE takes SHARE UPDATE EXCLUSIVE on employee and
-- ROW SHARE on employeeType, so reads and writes go on during the scan.
-- Until the key is valid, deleting the other company's role of a row on the
-- manual list leaves that row naming no role (it already resolves to none).
SET lock_timeout = '5s';
DO $$
DECLARE
  unfixed INT;
BEGIN
  SELECT count(*) INTO unfixed
  FROM "employee" e
  WHERE NOT EXISTS (
    SELECT 1 FROM "employeeType" et
    WHERE et."id" = e."employeeTypeId" AND et."companyId" = e."companyId"
  );
  RAISE NOTICE 'employee-type-company-fk: % employee(s) on another company''s role (the manual-fix list)', unfixed;
  IF unfixed = 0 THEN
    ALTER TABLE "employee" VALIDATE CONSTRAINT "employee_employeeTypeId_fkey";
  END IF;
END $$;
RESET lock_timeout;
