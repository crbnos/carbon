-- The opening unit cost a user types for a FIFO or LIFO item on the
-- accounting enable wizard's Inventory step. Without a row, the item opens at
-- the value of its cost layers dated before the cutover. Only wizard state:
-- the enable reads it once, and nothing reads it after the cutover.

CREATE TABLE IF NOT EXISTS "accountingCutoverItemCost" (
    "id" TEXT NOT NULL DEFAULT id('acic'),
    "companyId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "unitCost" NUMERIC NOT NULL,

    "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
    "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
    "updatedAt" TIMESTAMP WITH TIME ZONE,

    CONSTRAINT "accountingCutoverItemCost_pkey" PRIMARY KEY ("id", "companyId"),
    CONSTRAINT "accountingCutoverItemCost_companyId_itemId_key"
        UNIQUE ("companyId", "itemId"),
    CONSTRAINT "accountingCutoverItemCost_unitCost_check" CHECK ("unitCost" >= 0),
    CONSTRAINT "accountingCutoverItemCost_companyId_fkey" FOREIGN KEY ("companyId")
        REFERENCES "company"("id") ON DELETE CASCADE,
    CONSTRAINT "accountingCutoverItemCost_itemId_fkey" FOREIGN KEY ("itemId")
        REFERENCES "item"("id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "accountingCutoverItemCost_companyId_idx"
    ON "accountingCutoverItemCost" ("companyId");
CREATE INDEX IF NOT EXISTS "accountingCutoverItemCost_itemId_idx"
    ON "accountingCutoverItemCost" ("itemId");
CREATE INDEX IF NOT EXISTS "accountingCutoverItemCost_createdBy_idx"
    ON "accountingCutoverItemCost" ("createdBy");
CREATE INDEX IF NOT EXISTS "accountingCutoverItemCost_updatedBy_idx"
    ON "accountingCutoverItemCost" ("updatedBy");

ALTER TABLE "accountingCutoverItemCost" ENABLE ROW LEVEL SECURITY;
