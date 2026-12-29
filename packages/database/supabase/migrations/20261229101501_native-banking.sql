DO $$ BEGIN
  CREATE TYPE "paymentMethod" AS ENUM ('ACH', 'Wire', 'Check', 'SEPA', 'Card', 'Cash', 'Other');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "bankStatementSource" AS ENUM ('Import', 'Feed', 'Manual');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "bankStatementFormat" AS ENUM ('CSV', 'OFX', 'CAMT053', 'BAI2', 'MT940', 'API');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "bankStatementLineStatus" AS ENUM ('Unmatched', 'Matched', 'Excluded');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "bankReconciliationStatus" AS ENUM ('In Progress', 'Completed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "bankMatchSource" AS ENUM ('Manual', 'Exact', 'Rule', 'PreCleared');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "bankRuleDirection" AS ENUM ('Inflow', 'Outflow', 'Both');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "bankRuleActionType" AS ENUM ('SuggestJournal', 'AutoMatch', 'Exclude');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The payment still posts to its GL account. Existing payments need no bank register.
ALTER TABLE "payment"
  ADD COLUMN IF NOT EXISTS "paymentMethod" "paymentMethod",
  ADD COLUMN IF NOT EXISTS "checkNumber" TEXT;

CREATE INDEX IF NOT EXISTS "payment_companyId_checkNumber_idx"
  ON "payment" ("companyId", "checkNumber")
  WHERE "checkNumber" IS NOT NULL;

-- These two parents predate company-scoped primary keys. A period or
-- posted line from another company must never satisfy a bank reference.
CREATE UNIQUE INDEX IF NOT EXISTS "accountingPeriod_id_companyId_key"
  ON "accountingPeriod" ("id", "companyId");
CREATE UNIQUE INDEX IF NOT EXISTS "journalLine_id_companyId_key"
  ON "journalLine" ("id", "companyId");

CREATE TABLE IF NOT EXISTS "bankAccount" (
  "id" TEXT NOT NULL DEFAULT id('bnk'),
  "companyId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "glAccountId" TEXT NOT NULL,
  "currencyCode" TEXT NOT NULL,
  "institutionName" TEXT,
  "accountNumberLast4" TEXT,
  "routingCode" TEXT,
  "iban" TEXT,
  "swiftBic" TEXT,
  "nextCheckNumber" INTEGER,
  "openingStatementBalance" NUMERIC NOT NULL DEFAULT 0,
  "openingStatementDate" DATE,
  "reconciliationRequired" BOOLEAN NOT NULL DEFAULT true,
  "csvMapping" JSONB,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  "customFields" JSONB,

  CONSTRAINT "bankAccount_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "bankAccount_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "bankAccount_glAccountId_fkey" FOREIGN KEY ("glAccountId")
    REFERENCES "account"("id") ON DELETE RESTRICT,
  CONSTRAINT "bankAccount_currencyCode_fkey" FOREIGN KEY ("currencyCode")
    REFERENCES "currencyCode"("code") ON DELETE RESTRICT
);

ALTER TABLE "bankAccount"
  DROP CONSTRAINT IF EXISTS "bankAccount_companyId_glAccountId_key",
  ADD CONSTRAINT "bankAccount_companyId_glAccountId_key"
    UNIQUE ("companyId", "glAccountId");
ALTER TABLE "bankAccount"
  DROP CONSTRAINT IF EXISTS "bankAccount_companyId_name_key",
  ADD CONSTRAINT "bankAccount_companyId_name_key"
    UNIQUE ("companyId", "name");

CREATE INDEX IF NOT EXISTS "bankAccount_glAccountId_idx"
  ON "bankAccount" ("glAccountId");
CREATE INDEX IF NOT EXISTS "bankAccount_currencyCode_idx"
  ON "bankAccount" ("currencyCode");
CREATE INDEX IF NOT EXISTS "bankAccount_createdBy_idx"
  ON "bankAccount" ("createdBy");
CREATE INDEX IF NOT EXISTS "bankAccount_updatedBy_idx"
  ON "bankAccount" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

ALTER TABLE "bankAccount" ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE TRIGGER apply_custom_field_patch
BEFORE UPDATE OF "customFields" ON "bankAccount"
FOR EACH ROW
WHEN (current_setting('request.method', true) = 'PATCH'
  AND NULLIF(current_setting('request.headers', true), '')::json
    ->> 'x-carbon-custom-fields' = 'merge')
EXECUTE FUNCTION util.apply_custom_field_patch();

CREATE TABLE IF NOT EXISTS "bankStatement" (
  "id" TEXT NOT NULL DEFAULT id('bst'),
  "companyId" TEXT NOT NULL,
  "bankAccountId" TEXT NOT NULL,
  "statementSource" "bankStatementSource" NOT NULL DEFAULT 'Import',
  "format" "bankStatementFormat" NOT NULL DEFAULT 'CSV',
  "fileName" TEXT,
  "startDate" DATE NOT NULL,
  "endDate" DATE NOT NULL,
  "openingBalance" NUMERIC,
  "closingBalance" NUMERIC,
  "importedLineCount" INTEGER NOT NULL DEFAULT 0,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,

  CONSTRAINT "bankStatement_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "bankStatement_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "bankStatement_bankAccountId_fkey" FOREIGN KEY ("bankAccountId", "companyId")
    REFERENCES "bankAccount"("id", "companyId") ON DELETE RESTRICT,
  CONSTRAINT "bankStatement_dates_check" CHECK ("startDate" <= "endDate")
);

CREATE INDEX IF NOT EXISTS "bankStatement_bankAccountId_idx"
  ON "bankStatement" ("companyId", "bankAccountId");
CREATE INDEX IF NOT EXISTS "bankStatement_createdBy_idx"
  ON "bankStatement" ("createdBy");
CREATE INDEX IF NOT EXISTS "bankStatement_updatedBy_idx"
  ON "bankStatement" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

-- Children include the register in their foreign key so two accounts in
-- one company cannot share a statement or clear one another's lines.
CREATE UNIQUE INDEX IF NOT EXISTS "bankStatement_id_companyId_bankAccountId_key"
  ON "bankStatement" ("id", "companyId", "bankAccountId");

ALTER TABLE "bankStatement" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "bankStatementLine" (
  "id" TEXT NOT NULL DEFAULT id('bsl'),
  "companyId" TEXT NOT NULL,
  "bankAccountId" TEXT NOT NULL,
  "bankStatementId" TEXT NOT NULL,
  "transactionDate" DATE NOT NULL,
  "valueDate" DATE,
  "amount" NUMERIC NOT NULL,
  "currencyCode" TEXT NOT NULL,
  "counterpartyName" TEXT,
  "memo" TEXT,
  "reference" TEXT,
  "checkNumber" TEXT,
  "externalLineHash" TEXT NOT NULL,
  "matchStatus" "bankStatementLineStatus" NOT NULL DEFAULT 'Unmatched',
  "rawPayload" JSONB,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,

  CONSTRAINT "bankStatementLine_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "bankStatementLine_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "bankStatementLine_bankStatementId_fkey" FOREIGN KEY ("bankStatementId", "companyId", "bankAccountId")
    REFERENCES "bankStatement"("id", "companyId", "bankAccountId") ON DELETE RESTRICT,
  CONSTRAINT "bankStatementLine_bankAccountId_fkey" FOREIGN KEY ("bankAccountId", "companyId")
    REFERENCES "bankAccount"("id", "companyId") ON DELETE RESTRICT,
  CONSTRAINT "bankStatementLine_currencyCode_fkey" FOREIGN KEY ("currencyCode")
    REFERENCES "currencyCode"("code") ON DELETE RESTRICT
);

ALTER TABLE "bankStatementLine"
  DROP CONSTRAINT IF EXISTS "bankStatementLine_dedupe_key",
  ADD CONSTRAINT "bankStatementLine_dedupe_key"
    UNIQUE ("companyId", "bankAccountId", "externalLineHash");

CREATE INDEX IF NOT EXISTS "bankStatementLine_bankAccountId_date_idx"
  ON "bankStatementLine" ("companyId", "bankAccountId", "transactionDate");
CREATE INDEX IF NOT EXISTS "bankStatementLine_bankStatementId_idx"
  ON "bankStatementLine" ("bankStatementId", "companyId", "bankAccountId");
CREATE INDEX IF NOT EXISTS "bankStatementLine_currencyCode_idx"
  ON "bankStatementLine" ("currencyCode");
CREATE INDEX IF NOT EXISTS "bankStatementLine_createdBy_idx"
  ON "bankStatementLine" ("createdBy");
CREATE INDEX IF NOT EXISTS "bankStatementLine_updatedBy_idx"
  ON "bankStatementLine" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "bankStatementLine_id_companyId_bankAccountId_key"
  ON "bankStatementLine" ("id", "companyId", "bankAccountId");

ALTER TABLE "bankStatementLine" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "bankMatchingRule" (
  "id" TEXT NOT NULL DEFAULT id('bmr'),
  "companyId" TEXT NOT NULL,
  "bankAccountId" TEXT,
  "name" TEXT NOT NULL,
  "priority" INTEGER NOT NULL DEFAULT 100,
  "direction" "bankRuleDirection" NOT NULL DEFAULT 'Both',
  "conditions" JSONB NOT NULL,
  "actionType" "bankRuleActionType" NOT NULL,
  "targetAccountId" TEXT,
  "descriptionTemplate" TEXT,
  "dimensionValues" JSONB,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,

  CONSTRAINT "bankMatchingRule_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "bankMatchingRule_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "bankMatchingRule_bankAccountId_fkey" FOREIGN KEY ("bankAccountId", "companyId")
    REFERENCES "bankAccount"("id", "companyId") ON DELETE CASCADE,
  CONSTRAINT "bankMatchingRule_targetAccountId_fkey" FOREIGN KEY ("targetAccountId")
    REFERENCES "account"("id") ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS "bankMatchingRule_companyId_idx"
  ON "bankMatchingRule" ("companyId");
CREATE INDEX IF NOT EXISTS "bankMatchingRule_bankAccountId_idx"
  ON "bankMatchingRule" ("bankAccountId", "companyId") WHERE "bankAccountId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "bankMatchingRule_targetAccountId_idx"
  ON "bankMatchingRule" ("targetAccountId") WHERE "targetAccountId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "bankMatchingRule_createdBy_idx"
  ON "bankMatchingRule" ("createdBy");
CREATE INDEX IF NOT EXISTS "bankMatchingRule_updatedBy_idx"
  ON "bankMatchingRule" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

ALTER TABLE "bankMatchingRule" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "bankReconciliation" (
  "id" TEXT NOT NULL DEFAULT id('brc'),
  "companyId" TEXT NOT NULL,
  "reconciliationId" TEXT NOT NULL,
  "bankAccountId" TEXT NOT NULL,
  "accountingPeriodId" TEXT,
  "statementDate" DATE NOT NULL,
  "beginningBalance" NUMERIC NOT NULL DEFAULT 0,
  "endingStatementBalance" NUMERIC NOT NULL DEFAULT 0,
  "clearedBalance" NUMERIC NOT NULL DEFAULT 0,
  "status" "bankReconciliationStatus" NOT NULL DEFAULT 'In Progress',
  "completedAt" TIMESTAMP WITH TIME ZONE,
  "completedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "reopenedAt" TIMESTAMP WITH TIME ZONE,
  "reopenedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "notes" TEXT,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,

  CONSTRAINT "bankReconciliation_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "bankReconciliation_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "bankReconciliation_bankAccountId_fkey" FOREIGN KEY ("bankAccountId", "companyId")
    REFERENCES "bankAccount"("id", "companyId") ON DELETE RESTRICT,
  CONSTRAINT "bankReconciliation_accountingPeriodId_fkey" FOREIGN KEY ("accountingPeriodId", "companyId")
    REFERENCES "accountingPeriod"("id", "companyId") ON DELETE RESTRICT
);

ALTER TABLE "bankReconciliation"
  DROP CONSTRAINT IF EXISTS "bankReconciliation_companyId_reconciliationId_key",
  ADD CONSTRAINT "bankReconciliation_companyId_reconciliationId_key"
    UNIQUE ("companyId", "reconciliationId");
ALTER TABLE "bankReconciliation"
  DROP CONSTRAINT IF EXISTS "bankReconciliation_companyId_bankAccountId_statementDate_key",
  ADD CONSTRAINT "bankReconciliation_companyId_bankAccountId_statementDate_key"
    UNIQUE ("companyId", "bankAccountId", "statementDate");

CREATE INDEX IF NOT EXISTS "bankReconciliation_accountingPeriodId_idx"
  ON "bankReconciliation" ("accountingPeriodId", "companyId") WHERE "accountingPeriodId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "bankReconciliation_completedBy_idx"
  ON "bankReconciliation" ("completedBy") WHERE "completedBy" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "bankReconciliation_reopenedBy_idx"
  ON "bankReconciliation" ("reopenedBy") WHERE "reopenedBy" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "bankReconciliation_createdBy_idx"
  ON "bankReconciliation" ("createdBy");
CREATE INDEX IF NOT EXISTS "bankReconciliation_updatedBy_idx"
  ON "bankReconciliation" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "bankReconciliation_id_companyId_bankAccountId_key"
  ON "bankReconciliation" ("id", "companyId", "bankAccountId");

ALTER TABLE "bankReconciliation" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "bankReconciliationMatch" (
  "id" TEXT NOT NULL DEFAULT id('brm'),
  "companyId" TEXT NOT NULL,
  "bankReconciliationId" TEXT NOT NULL,
  "bankAccountId" TEXT NOT NULL,
  "matchSource" "bankMatchSource" NOT NULL DEFAULT 'Manual',
  "matchedRuleId" TEXT,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,

  CONSTRAINT "bankReconciliationMatch_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "bankReconciliationMatch_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "bankReconciliationMatch_reconciliationId_fkey" FOREIGN KEY ("bankReconciliationId", "companyId", "bankAccountId")
    REFERENCES "bankReconciliation"("id", "companyId", "bankAccountId") ON DELETE CASCADE,
  CONSTRAINT "bankReconciliationMatch_matchedRuleId_fkey" FOREIGN KEY ("matchedRuleId", "companyId")
    REFERENCES "bankMatchingRule"("id", "companyId") ON DELETE SET NULL ("matchedRuleId"),
  CONSTRAINT "bankReconciliationMatch_bankAccountId_fkey" FOREIGN KEY ("bankAccountId", "companyId")
    REFERENCES "bankAccount"("id", "companyId") ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS "bankReconciliationMatch_bankAccountId_idx"
  ON "bankReconciliationMatch" ("bankAccountId", "companyId");
CREATE INDEX IF NOT EXISTS "bankReconciliationMatch_companyId_idx"
  ON "bankReconciliationMatch" ("companyId");
CREATE INDEX IF NOT EXISTS "bankReconciliationMatch_reconciliationId_idx"
  ON "bankReconciliationMatch" ("bankReconciliationId", "companyId", "bankAccountId");
CREATE INDEX IF NOT EXISTS "bankReconciliationMatch_matchedRuleId_idx"
  ON "bankReconciliationMatch" ("matchedRuleId", "companyId") WHERE "matchedRuleId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "bankReconciliationMatch_createdBy_idx"
  ON "bankReconciliationMatch" ("createdBy");
CREATE INDEX IF NOT EXISTS "bankReconciliationMatch_updatedBy_idx"
  ON "bankReconciliationMatch" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "bankReconciliationMatch_id_companyId_bankAccountId_key"
  ON "bankReconciliationMatch" ("id", "companyId", "bankAccountId");

ALTER TABLE "bankReconciliationMatch" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "bankReconciliationMatchStatementLine" (
  "id" TEXT NOT NULL DEFAULT id('bms'),
  "companyId" TEXT NOT NULL,
  "matchId" TEXT NOT NULL,
  "bankAccountId" TEXT NOT NULL,
  "bankStatementLineId" TEXT NOT NULL,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,

  CONSTRAINT "bankReconciliationMatchStatementLine_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "bankReconciliationMatchStatementLine_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "bankReconciliationMatchStatementLine_matchId_fkey" FOREIGN KEY ("matchId", "companyId", "bankAccountId")
    REFERENCES "bankReconciliationMatch"("id", "companyId", "bankAccountId") ON DELETE CASCADE,
  CONSTRAINT "bankReconciliationMatchStatementLine_lineId_fkey" FOREIGN KEY ("bankStatementLineId", "companyId", "bankAccountId")
    REFERENCES "bankStatementLine"("id", "companyId", "bankAccountId") ON DELETE RESTRICT,
  CONSTRAINT "bankReconciliationMatchStatementLine_bankAccountId_fkey" FOREIGN KEY ("bankAccountId", "companyId")
    REFERENCES "bankAccount"("id", "companyId") ON DELETE RESTRICT
);

ALTER TABLE "bankReconciliationMatchStatementLine"
  DROP CONSTRAINT IF EXISTS "bankReconciliationMatchStatementLine_unique_line",
  ADD CONSTRAINT "bankReconciliationMatchStatementLine_unique_line"
    UNIQUE ("companyId", "bankStatementLineId");

CREATE INDEX IF NOT EXISTS "bankReconciliationMatchStatementLine_bankAccountId_idx"
  ON "bankReconciliationMatchStatementLine" ("bankAccountId", "companyId");
CREATE INDEX IF NOT EXISTS "bankReconciliationMatchStatementLine_matchId_idx"
  ON "bankReconciliationMatchStatementLine" ("matchId", "companyId", "bankAccountId");
CREATE INDEX IF NOT EXISTS "bankReconciliationMatchStatementLine_createdBy_idx"
  ON "bankReconciliationMatchStatementLine" ("createdBy");
CREATE INDEX IF NOT EXISTS "bankReconciliationMatchStatementLine_updatedBy_idx"
  ON "bankReconciliationMatchStatementLine" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

ALTER TABLE "bankReconciliationMatchStatementLine" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "bankReconciliationMatchJournalLine" (
  "id" TEXT NOT NULL DEFAULT id('bmj'),
  "companyId" TEXT NOT NULL,
  "matchId" TEXT NOT NULL,
  "journalLineId" TEXT NOT NULL,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,

  CONSTRAINT "bankReconciliationMatchJournalLine_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "bankReconciliationMatchJournalLine_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "bankReconciliationMatchJournalLine_matchId_fkey" FOREIGN KEY ("matchId", "companyId")
    REFERENCES "bankReconciliationMatch"("id", "companyId") ON DELETE CASCADE,
  CONSTRAINT "bankReconciliationMatchJournalLine_journalLineId_fkey" FOREIGN KEY ("journalLineId", "companyId")
    REFERENCES "journalLine"("id", "companyId") ON DELETE RESTRICT
);

ALTER TABLE "bankReconciliationMatchJournalLine"
  DROP CONSTRAINT IF EXISTS "bankReconciliationMatchJournalLine_unique_line",
  ADD CONSTRAINT "bankReconciliationMatchJournalLine_unique_line"
    UNIQUE ("companyId", "journalLineId");

CREATE INDEX IF NOT EXISTS "bankReconciliationMatchJournalLine_matchId_idx"
  ON "bankReconciliationMatchJournalLine" ("companyId", "matchId");
CREATE INDEX IF NOT EXISTS "bankReconciliationMatchJournalLine_createdBy_idx"
  ON "bankReconciliationMatchJournalLine" ("createdBy");
CREATE INDEX IF NOT EXISTS "bankReconciliationMatchJournalLine_updatedBy_idx"
  ON "bankReconciliationMatchJournalLine" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

ALTER TABLE "bankReconciliationMatchJournalLine" ENABLE ROW LEVEL SECURITY;

-- get_next_sequence increments before formatting, so the first number is BR-000001.
INSERT INTO "sequence" ("table", "name", "prefix", "suffix", "next", "size", "step", "companyId", "updatedBy")
SELECT 'bankReconciliation', 'Bank Reconciliation', 'BR-', NULL, 0, 6, 1, c."id", 'system'
FROM "company" c
ON CONFLICT ("table", "companyId") DO NOTHING;
