-- The statement date key alone permits two drafts with different cutoffs.
CREATE UNIQUE INDEX IF NOT EXISTS "bankReconciliation_one_open_per_register"
  ON public."bankReconciliation" ("companyId", "bankAccountId")
  WHERE "status" = 'In Progress';
