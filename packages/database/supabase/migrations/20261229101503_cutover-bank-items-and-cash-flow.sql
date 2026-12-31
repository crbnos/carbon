DO $$ BEGIN
  CREATE TYPE "cashFlowCategory" AS ENUM ('Operating', 'Investing', 'Financing', 'Cash');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- NULL keeps the classification derived from the GL account type.
ALTER TABLE "account" ADD COLUMN IF NOT EXISTS "cashFlowCategory" "cashFlowCategory";

-- PostgreSQL expands * when the view is defined.
CREATE OR REPLACE VIEW "accounts" WITH (security_invoker = true) AS
  SELECT "account".* FROM "account";

CREATE TABLE IF NOT EXISTS "accountingCutoverBankItem" (
  "id" TEXT NOT NULL DEFAULT id('cbi'),
  "companyId" TEXT NOT NULL REFERENCES "company"("id") ON DELETE CASCADE,
  "bankAccountId" TEXT NOT NULL,
  "transactionDate" DATE NOT NULL,
  "amount" NUMERIC NOT NULL,
  "paymentMethod" "paymentMethod",
  "checkNumber" TEXT,
  "reference" TEXT,
  "description" TEXT NOT NULL,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  PRIMARY KEY ("id", "companyId"),
  FOREIGN KEY ("bankAccountId", "companyId")
    REFERENCES "bankAccount"("id", "companyId") ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS "accountingCutoverBankItem_company_bank_idx"
  ON "accountingCutoverBankItem" ("companyId", "bankAccountId");
CREATE INDEX IF NOT EXISTS "accountingCutoverBankItem_createdBy_idx"
  ON "accountingCutoverBankItem" ("createdBy");
CREATE INDEX IF NOT EXISTS "accountingCutoverBankItem_updatedBy_idx"
  ON "accountingCutoverBankItem" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

ALTER TABLE "accountingCutoverBankItem" ENABLE ROW LEVEL SECURITY;
