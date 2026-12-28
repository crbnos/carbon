-- A company may already use the new close task's name for a manual check.
\set ON_ERROR_STOP on
BEGIN;
INSERT INTO "periodCloseTaskDefinition" ("companyId", name, "createdBy") VALUES
  ('sql-tests', 'Reconcile bank accounts', 'system'),
  ('sql-tests', 'Reconcile bank accounts (2)', 'system');

\ir ../../../packages/database/supabase/migrations/20261228185235_bank-reconciliation-close-task.sql

DO $$
BEGIN
  ASSERT (SELECT count(*) FROM "periodCloseTaskDefinition"
    WHERE "companyId" = 'sql-tests' AND "taskType" = 'Manual'
      AND name IN ('Reconcile bank accounts', 'Reconcile bank accounts (2)')) = 2,
    'Existing manual checks keep their names';
  ASSERT (SELECT count(*) FROM "periodCloseTaskDefinition"
    WHERE "companyId" = 'sql-tests' AND "autoCheckKey" = 'bank-reconciliation-complete'
      AND "taskType" = 'Auto' AND required AND active AND "isSystem" AND severity = 'Blocker') = 1,
    'The new bank check still blocks close';
END $$;

UPDATE "periodCloseTaskDefinition" SET active = false, name = 'Check the bank'
WHERE "companyId" = 'sql-tests' AND "autoCheckKey" = 'bank-reconciliation-complete';
\ir ../../../packages/database/supabase/migrations/20261228185235_bank-reconciliation-close-task.sql

DO $$
BEGIN
  ASSERT (SELECT array_agg(name) FROM "periodCloseTaskDefinition"
    WHERE "companyId" = 'sql-tests' AND "autoCheckKey" = 'bank-reconciliation-complete')
      = ARRAY['Check the bank'], 'Replay respects an existing check';
END $$;
ROLLBACK;
