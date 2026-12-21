-- One storage type per item, for every location. No row = no storage type.
CREATE TABLE IF NOT EXISTS "itemStorage" (
  "itemId" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "storageTypeId" TEXT NOT NULL,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "itemStorage_pkey" PRIMARY KEY ("itemId", "companyId"),
  CONSTRAINT "itemStorage_itemId_fkey" FOREIGN KEY ("itemId")
    REFERENCES "item"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "itemStorage_storageTypeId_fkey" FOREIGN KEY ("storageTypeId")
    REFERENCES "storageType"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "itemStorage_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "itemStorage_companyId_idx" ON "itemStorage" ("companyId");
CREATE INDEX IF NOT EXISTS "itemStorage_storageTypeId_idx" ON "itemStorage" ("storageTypeId");
CREATE INDEX IF NOT EXISTS "itemStorage_createdBy_idx" ON "itemStorage" ("createdBy");
CREATE INDEX IF NOT EXISTS "itemStorage_updatedBy_idx" ON "itemStorage" ("updatedBy");

ALTER TABLE "itemStorage" ENABLE ROW LEVEL SECURITY;
