-- Who printed each partial ID tag, and how: one row per tag each
-- time a printer takes it or it goes into a downloaded file. A reprint adds a
-- row; the tag itself never changes. Only the server writes a row (print
-- delivery once the printer takes the job, and the MES download routes once
-- the file is made), so the authz rule allows no API write.

SET lock_timeout = '5s';

DO $$ BEGIN
  CREATE TYPE "partialIdTagPrintOutput" AS ENUM ('Printer', 'PDF', 'ZPL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "partialIdTagPrint" (
  "id" TEXT NOT NULL DEFAULT id('ptp'),
  "companyId" TEXT NOT NULL,
  "partialIdTagId" TEXT NOT NULL,
  "output" "partialIdTagPrintOutput" NOT NULL,
  -- The printer's name when it printed, kept as it was then.
  "printerName" TEXT,
  -- The Print Manager's job, for whether the printer took it.
  "printJobId" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "partialIdTagPrint_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "partialIdTagPrint_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "partialIdTagPrint_partialIdTagId_fkey" FOREIGN KEY ("partialIdTagId", "companyId")
    REFERENCES "partialIdTag"("id", "companyId") ON DELETE CASCADE,
  CONSTRAINT "partialIdTagPrint_printJobId_fkey" FOREIGN KEY ("printJobId", "companyId")
    REFERENCES "printJob"("id", "companyId") ON DELETE SET NULL ("printJobId"),
  CONSTRAINT "partialIdTagPrint_createdBy_fkey" FOREIGN KEY ("createdBy")
    REFERENCES "user"("id") ON DELETE RESTRICT,
  CONSTRAINT "partialIdTagPrint_updatedBy_fkey" FOREIGN KEY ("updatedBy")
    REFERENCES "user"("id") ON DELETE SET NULL,
  -- A download names no printer.
  CONSTRAINT "partialIdTagPrint_printerName_check"
    CHECK ("output" = 'Printer' OR "printerName" IS NULL)
);

CREATE INDEX IF NOT EXISTS "partialIdTagPrint_companyId_idx"
  ON "partialIdTagPrint" ("companyId");
CREATE INDEX IF NOT EXISTS "partialIdTagPrint_partialIdTagId_companyId_idx"
  ON "partialIdTagPrint" ("partialIdTagId", "companyId");
CREATE INDEX IF NOT EXISTS "partialIdTagPrint_createdBy_idx"
  ON "partialIdTagPrint" ("createdBy");
-- The nullable foreign keys are partial: many rows hold NULL there.
CREATE INDEX IF NOT EXISTS "partialIdTagPrint_printJobId_idx"
  ON "partialIdTagPrint" ("printJobId", "companyId") WHERE "printJobId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "partialIdTagPrint_updatedBy_idx"
  ON "partialIdTagPrint" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

ALTER TABLE "partialIdTagPrint" ENABLE ROW LEVEL SECURITY;

RESET lock_timeout;
