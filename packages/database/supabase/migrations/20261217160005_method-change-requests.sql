ALTER TYPE "approvalDocumentType" ADD VALUE IF NOT EXISTS 'methodChangeRequest';
ALTER TYPE "methodRevisionSource" ADD VALUE IF NOT EXISTS 'Approval';
COMMIT;

DO $$ BEGIN
  CREATE TYPE "methodChangeRequestStatus" AS ENUM ('Open', 'Returned', 'Approved', 'Rejected', 'Withdrawn');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- A method change rule names one item, or none for every item.
ALTER TABLE "approvalRule" ADD COLUMN IF NOT EXISTS "itemId" TEXT;
ALTER TABLE "approvalRule" DROP CONSTRAINT IF EXISTS "approvalRule_itemId_fkey";
ALTER TABLE "approvalRule" ADD CONSTRAINT "approvalRule_itemId_fkey"
  FOREIGN KEY ("itemId") REFERENCES "item"("id") ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS "approvalRule_itemId_idx"
  ON "approvalRule" ("itemId") WHERE "itemId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "approvalRule_methodChange_item_key"
  ON "approvalRule" ("companyId", COALESCE("itemId", ''))
  WHERE "documentType" = 'methodChangeRequest';

CREATE TABLE IF NOT EXISTS "methodChangeRequest" (
  "id" TEXT NOT NULL DEFAULT id('mcr'),
  "companyId" TEXT NOT NULL,
  "readableId" TEXT NOT NULL DEFAULT '',
  "itemId" TEXT NOT NULL,
  "makeMethodId" TEXT,
  "jobMakeMethodId" TEXT,
  "baseRevision" INTEGER NOT NULL DEFAULT 0,
  "changes" JSONB NOT NULL DEFAULT '{"changes": [], "baseValues": {}}',
  "message" TEXT NOT NULL DEFAULT '',
  "status" "methodChangeRequestStatus" NOT NULL DEFAULT 'Open',
  "conflicts" JSONB,
  "submittedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "decidedBy" TEXT,
  "decidedAt" TIMESTAMP WITH TIME ZONE,
  "decisionNotes" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "methodChangeRequest_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "methodChangeRequest_one_root" CHECK (num_nonnulls("makeMethodId", "jobMakeMethodId") <= 1),
  CONSTRAINT "methodChangeRequest_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "company"("id") ON DELETE CASCADE,
  CONSTRAINT "methodChangeRequest_item_fkey" FOREIGN KEY ("itemId") REFERENCES "item"("id") ON DELETE CASCADE,
  CONSTRAINT "methodChangeRequest_makeMethod_fkey" FOREIGN KEY ("makeMethodId") REFERENCES "makeMethod"("id") ON DELETE SET NULL,
  CONSTRAINT "methodChangeRequest_jobMakeMethod_fkey" FOREIGN KEY ("jobMakeMethodId") REFERENCES "jobMakeMethod"("id") ON DELETE CASCADE,
  CONSTRAINT "methodChangeRequest_decidedBy_fkey" FOREIGN KEY ("decidedBy") REFERENCES "user"("id") ON DELETE SET NULL,
  CONSTRAINT "methodChangeRequest_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "user"("id") ON DELETE RESTRICT,
  CONSTRAINT "methodChangeRequest_updatedBy_fkey" FOREIGN KEY ("updatedBy") REFERENCES "user"("id") ON DELETE SET NULL
);

-- The queue of an item, oldest first.
CREATE INDEX IF NOT EXISTS "methodChangeRequest_item_queue_idx"
  ON "methodChangeRequest" ("companyId", "itemId", "status", "submittedAt");
CREATE UNIQUE INDEX IF NOT EXISTS "methodChangeRequest_readableId_key"
  ON "methodChangeRequest" ("companyId", "readableId");
CREATE INDEX IF NOT EXISTS "methodChangeRequest_makeMethodId_idx"
  ON "methodChangeRequest" ("makeMethodId") WHERE "makeMethodId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "methodChangeRequest_jobMakeMethodId_idx"
  ON "methodChangeRequest" ("jobMakeMethodId") WHERE "jobMakeMethodId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "methodChangeRequest_createdBy_idx" ON "methodChangeRequest" ("createdBy");
CREATE INDEX IF NOT EXISTS "methodChangeRequest_decidedBy_idx"
  ON "methodChangeRequest" ("decidedBy") WHERE "decidedBy" IS NOT NULL;

-- A revision names the request it came from, and who approved it.
ALTER TABLE "methodRevision" ADD COLUMN IF NOT EXISTS "changeRequestId" TEXT;
ALTER TABLE "methodRevision" ADD COLUMN IF NOT EXISTS "approvedBy" TEXT;
ALTER TABLE "methodRevision" DROP CONSTRAINT IF EXISTS "methodRevision_changeRequest_fkey";
ALTER TABLE "methodRevision" ADD CONSTRAINT "methodRevision_changeRequest_fkey"
  FOREIGN KEY ("changeRequestId", "companyId") REFERENCES "methodChangeRequest"("id", "companyId") ON DELETE SET NULL ("changeRequestId");
ALTER TABLE "methodRevision" DROP CONSTRAINT IF EXISTS "methodRevision_approvedBy_fkey";
ALTER TABLE "methodRevision" ADD CONSTRAINT "methodRevision_approvedBy_fkey"
  FOREIGN KEY ("approvedBy") REFERENCES "user"("id") ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "methodRevision_changeRequestId_idx"
  ON "methodRevision" ("changeRequestId", "companyId") WHERE "changeRequestId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "methodRevision_approvedBy_idx"
  ON "methodRevision" ("approvedBy") WHERE "approvedBy" IS NOT NULL;

-- Forked from 20261110230000_document-force-delete.sql: adds the method change request.
CREATE OR REPLACE VIEW "approvalRequests" WITH (SECURITY_INVOKER=true) AS
SELECT
  ar."id",
  ar."documentType",
  ar."documentId",
  ar."status",
  ar."requestedBy",
  ar."requestedAt",
  ar."decisionBy",
  ar."decisionAt",
  ar."decisionNotes",
  ar."companyId",
  ar."createdAt",
  CASE
    WHEN ar."documentType" = 'purchaseOrder' THEN po."purchaseOrderId"
    WHEN ar."documentType" = 'qualityDocument' THEN qd."name"
    WHEN ar."documentType" = 'supplier' THEN sup."name"
    WHEN ar."documentType" = 'changeOrder' THEN co."changeOrderId"
    WHEN ar."documentType" = 'projectChangeRequest' THEN pcr."readableId"
    WHEN ar."documentType" = 'purchaseOrderForceDelete' THEN pofd."purchaseOrderReadableId"
    WHEN ar."documentType" = 'documentForceDelete' THEN fdr."documentReadableId"
    WHEN ar."documentType" = 'methodChangeRequest' THEN mcr."readableId"
    ELSE NULL
  END AS "documentReadableId",
  CASE
    WHEN ar."documentType" = 'purchaseOrder' THEN s."name"
    WHEN ar."documentType" = 'qualityDocument' THEN qd."description"
    WHEN ar."documentType" = 'supplier' THEN NULL
    WHEN ar."documentType" = 'changeOrder' THEN co."name"
    WHEN ar."documentType" = 'projectChangeRequest' THEN pcr."title"
    WHEN ar."documentType" = 'purchaseOrderForceDelete' THEN pofd."reason"
    WHEN ar."documentType" = 'documentForceDelete' THEN fdr."reason"
    WHEN ar."documentType" = 'methodChangeRequest' THEN mcr."message"
    ELSE NULL
  END AS "documentDescription"
FROM "approvalRequest" ar
LEFT JOIN "purchaseOrder" po ON ar."documentType" = 'purchaseOrder' AND ar."documentId" = po."id"
LEFT JOIN "supplier" s ON po."supplierId" = s."id"
LEFT JOIN "qualityDocument" qd ON ar."documentType" = 'qualityDocument' AND ar."documentId" = qd."id"
LEFT JOIN "supplier" sup ON ar."documentType" = 'supplier' AND ar."documentId" = sup."id"
LEFT JOIN "changeOrder" co ON ar."documentType" = 'changeOrder' AND ar."documentId" = co."id" AND ar."companyId" = co."companyId"
LEFT JOIN "projectChangeRequest" pcr ON ar."documentType" = 'projectChangeRequest' AND ar."documentId" = pcr."id" AND ar."companyId" = pcr."companyId"
LEFT JOIN "purchaseOrderForceDeleteRequest" pofd ON ar."documentType" = 'purchaseOrderForceDelete' AND ar."documentId" = pofd."id" AND ar."companyId" = pofd."companyId"
LEFT JOIN "forceDeleteRequest" fdr ON ar."documentType" = 'documentForceDelete' AND ar."documentId" = fdr."id" AND ar."companyId" = fdr."companyId"
LEFT JOIN "methodChangeRequest" mcr ON ar."documentType" = 'methodChangeRequest' AND ar."documentId" = mcr."id" AND ar."companyId" = mcr."companyId";
