-- A group rolls up its children. Income statement lines already enter via net income.
ALTER TABLE "account"
  DROP CONSTRAINT IF EXISTS "account_cashFlowCategory_leaf_check",
  ADD CONSTRAINT "account_cashFlowCategory_leaf_check"
    CHECK ("cashFlowCategory" IS NULL OR
      ("isGroup" IS FALSE AND "incomeBalance" IS NOT DISTINCT FROM 'Balance Sheet'));
