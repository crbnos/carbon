-- An imported item acquires its ledger link when activation posts the opening
-- journal. Existing ledgers can designate an outstanding posting directly.
ALTER TABLE "accountingCutoverBankItem"
  ADD COLUMN IF NOT EXISTS "externalId" TEXT,
  ADD COLUMN IF NOT EXISTS "journalLineId" TEXT,
  DROP CONSTRAINT IF EXISTS "accountingCutoverBankItem_journalLine_fkey",
  ADD CONSTRAINT "accountingCutoverBankItem_journalLine_fkey"
    FOREIGN KEY ("journalLineId", "companyId")
    REFERENCES "journalLine" ("id", "companyId") ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS "accountingCutoverBankItem_external_key"
  ON "accountingCutoverBankItem" ("companyId", "bankAccountId", "externalId")
  WHERE "externalId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "accountingCutoverBankItem_journalLine_key"
  ON "accountingCutoverBankItem" ("journalLineId", "companyId")
  WHERE "journalLineId" IS NOT NULL;
