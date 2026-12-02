-- An employee's role must belong to the employee's company.
-- NOT VALID: it refuses every new or changed cross-company assignment and
-- tolerates the rows still on the manual-fix list. Where that list is empty,
-- this migration validates it; elsewhere the triage pass does.
-- The composite key replaces the single-column key under the same name,
-- employee_employeeTypeId_fkey: app versions still serving during the deploy
-- embed employeeType!employee_employeeTypeId_fkey, and two keys between the
-- tables would make every unhinted PostgREST embed fail (PGRST201).
-- No ON UPDATE CASCADE: a role id never changes, and a change must fail, not move people.
-- Nearly every request reads employeeType: wait at most 5 s for its lock. On a
-- timeout the Deploy Migrations run fails; run it again.
SET lock_timeout = '5s';
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = '"employeeType"'::regclass
      AND conname = 'employeeType_id_companyId_key'
  ) THEN
    ALTER TABLE "employeeType"
      ADD CONSTRAINT "employeeType_id_companyId_key" UNIQUE ("id", "companyId");
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "employee_employeeTypeId_companyId_idx"
  ON "employee" ("employeeTypeId", "companyId");

-- A database that ran an earlier draft of this migration has the composite key
-- under another name.
ALTER TABLE "employee" DROP CONSTRAINT IF EXISTS "employee_employeeTypeId_companyId_fkey";

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = '"employee"'::regclass
      AND conname = 'employee_employeeTypeId_fkey'
      AND cardinality(conkey) = 1
  ) THEN
    ALTER TABLE "employee" DROP CONSTRAINT "employee_employeeTypeId_fkey";
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = '"employee"'::regclass
      AND conname = 'employee_employeeTypeId_fkey'
  ) THEN
    ALTER TABLE "employee"
      ADD CONSTRAINT "employee_employeeTypeId_fkey"
      FOREIGN KEY ("employeeTypeId", "companyId")
      REFERENCES "employeeType" ("id", "companyId")
      ON DELETE RESTRICT
      NOT VALID;
  END IF;
END $$;

-- Until the key is valid, deleting the other company's role of a row on the
-- manual list leaves that row naming no role (it already resolves to none).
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
