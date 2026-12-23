-- The method editor: lineage, commits and history, drafts, change requests,
-- release requests, operation tool order, correction targets, change size,
-- operations that are off, and operation versions. One migration for the
-- branch that built them; the enum values it uses are added by
-- method-editor-enums, the row-level security by method-editor-authz.

-- ── method-lineage-columns ──────────────────────────────────────────────

-- lineageId: an opaque id a method row keeps through every copy (new version,
-- quote, job), so "op 20 in v5" pairs with "op 20 in v6" and "op 20 on J-104".
-- It is added nullable here; the lineage backfill below fills it, sets the
-- default and validates NOT NULL.
--
-- revision: the commit counter of a method root (makeMethod, and the root
-- quoteMakeMethod / jobMakeMethod of a quote line or job). Every write to the
-- root's tree moves it by one, in the same transaction.
--
-- sourceSnapshotId: the released snapshot a quote or job root was copied from.
-- Its foreign key comes with the snapshot table.

SET lock_timeout = '5s';

ALTER TABLE "methodOperation" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "methodOperationStep" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "methodOperationStepSlide" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "methodOperationParameter" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "methodOperationTool" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "methodMaterial" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;

ALTER TABLE "quoteOperation" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "quoteOperationStep" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "quoteOperationStepSlide" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "quoteOperationParameter" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "quoteOperationTool" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "quoteMaterial" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;

ALTER TABLE "jobOperation" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "jobOperationStep" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "jobOperationStepSlide" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "jobOperationParameter" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "jobOperationTool" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;
ALTER TABLE "jobMaterial" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;

ALTER TABLE "makeMethod" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "quoteMakeMethod" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "jobMakeMethod" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "quoteMakeMethod" ADD COLUMN IF NOT EXISTS "sourceSnapshotId" TEXT;
ALTER TABLE "jobMakeMethod" ADD COLUMN IF NOT EXISTS "sourceSnapshotId" TEXT;

-- ── method-commits ──────────────────────────────────────────────

-- methodRevision: one row per commit to a method root (make, quote or job).
-- methodVersionSnapshot: the immutable content of a released item method version.
-- methodDraft: one private, unsaved draft per user and method root.
-- *MaterialUse: the point of use of a kit part. Only the kit line's supply
-- point counts quantity; a use never adds demand or issue.
--
-- RLS ships through the authz manifest (packages/database/src/authz/manifest.ts).
-- This section adds no trigger.

SET lock_timeout = '5s';

DO $$ BEGIN
  CREATE TYPE "methodRevisionSource" AS ENUM ('Editor', 'API', 'Sync', 'Copy', 'Upgrade', 'Change Notice', 'Approval');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "methodVersionSnapshot" (
  "id" TEXT NOT NULL DEFAULT id('mvs'),
  "companyId" TEXT NOT NULL,
  "makeMethodId" TEXT NOT NULL,
  "itemId" TEXT NOT NULL,
  "version" NUMERIC NOT NULL,
  -- The draft revision that was released.
  "revision" INTEGER NOT NULL,
  -- SHA-256 of the canonical snapshot JSON.
  "contentHash" TEXT NOT NULL,
  "snapshot" JSONB NOT NULL,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,

  CONSTRAINT "methodVersionSnapshot_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "methodVersionSnapshot_id_key" UNIQUE ("id"),
  CONSTRAINT "methodVersionSnapshot_makeMethod_unique" UNIQUE ("makeMethodId", "companyId"),
  CONSTRAINT "methodVersionSnapshot_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "methodVersionSnapshot_makeMethodId_fkey" FOREIGN KEY ("makeMethodId")
    REFERENCES "makeMethod"("id") ON DELETE CASCADE,
  CONSTRAINT "methodVersionSnapshot_itemId_fkey" FOREIGN KEY ("itemId")
    REFERENCES "item"("id") ON DELETE CASCADE,
  CONSTRAINT "methodVersionSnapshot_createdBy_fkey" FOREIGN KEY ("createdBy")
    REFERENCES "user"("id") ON DELETE RESTRICT,
  CONSTRAINT "methodVersionSnapshot_updatedBy_fkey" FOREIGN KEY ("updatedBy")
    REFERENCES "user"("id") ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS "methodVersionSnapshot_item_idx"
  ON "methodVersionSnapshot" ("companyId", "itemId", "version");
CREATE INDEX IF NOT EXISTS "methodVersionSnapshot_createdBy_idx"
  ON "methodVersionSnapshot" ("createdBy");
CREATE INDEX IF NOT EXISTS "methodVersionSnapshot_updatedBy_idx"
  ON "methodVersionSnapshot" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "methodRevision" (
  "id" TEXT NOT NULL DEFAULT id('mrev'),
  "companyId" TEXT NOT NULL,
  "makeMethodId" TEXT,
  "quoteMakeMethodId" TEXT,
  "jobMakeMethodId" TEXT,
  "revision" INTEGER NOT NULL,
  "baseRevision" INTEGER NOT NULL,
  "source" "methodRevisionSource" NOT NULL,
  "message" TEXT NOT NULL,
  -- [{ entity, lineageId, op, fields: { f: { before, after } } }]
  "changes" JSONB NOT NULL,
  -- Upgrade only.
  "fromSnapshotId" TEXT,
  "toSnapshotId" TEXT,
  -- Upgrade only: the lineage ids the job kept.
  "exceptions" JSONB,
  "idempotencyKey" TEXT NOT NULL,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,

  CONSTRAINT "methodRevision_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "methodRevision_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "methodRevision_makeMethodId_fkey" FOREIGN KEY ("makeMethodId")
    REFERENCES "makeMethod"("id") ON DELETE CASCADE,
  CONSTRAINT "methodRevision_quoteMakeMethodId_fkey" FOREIGN KEY ("quoteMakeMethodId")
    REFERENCES "quoteMakeMethod"("id") ON DELETE CASCADE,
  CONSTRAINT "methodRevision_jobMakeMethodId_fkey" FOREIGN KEY ("jobMakeMethodId")
    REFERENCES "jobMakeMethod"("id") ON DELETE CASCADE,
  CONSTRAINT "methodRevision_fromSnapshotId_fkey" FOREIGN KEY ("fromSnapshotId")
    REFERENCES "methodVersionSnapshot"("id") ON DELETE SET NULL,
  CONSTRAINT "methodRevision_toSnapshotId_fkey" FOREIGN KEY ("toSnapshotId")
    REFERENCES "methodVersionSnapshot"("id") ON DELETE SET NULL,
  CONSTRAINT "methodRevision_createdBy_fkey" FOREIGN KEY ("createdBy")
    REFERENCES "user"("id") ON DELETE RESTRICT,
  CONSTRAINT "methodRevision_updatedBy_fkey" FOREIGN KEY ("updatedBy")
    REFERENCES "user"("id") ON DELETE SET NULL,
  CONSTRAINT "methodRevision_one_root"
    CHECK (num_nonnulls("makeMethodId", "quoteMakeMethodId", "jobMakeMethodId") = 1)
);

-- History reads page by revision DESC; the unique index serves both.
CREATE UNIQUE INDEX IF NOT EXISTS "methodRevision_make_rev"
  ON "methodRevision" ("makeMethodId", "revision") WHERE "makeMethodId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "methodRevision_quote_rev"
  ON "methodRevision" ("quoteMakeMethodId", "revision") WHERE "quoteMakeMethodId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "methodRevision_job_rev"
  ON "methodRevision" ("jobMakeMethodId", "revision") WHERE "jobMakeMethodId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "methodRevision_idempotency"
  ON "methodRevision" ("companyId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "methodRevision_fromSnapshotId_idx"
  ON "methodRevision" ("fromSnapshotId") WHERE "fromSnapshotId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "methodRevision_toSnapshotId_idx"
  ON "methodRevision" ("toSnapshotId") WHERE "toSnapshotId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "methodRevision_createdBy_idx"
  ON "methodRevision" ("createdBy");
CREATE INDEX IF NOT EXISTS "methodRevision_updatedBy_idx"
  ON "methodRevision" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "methodDraft" (
  "id" TEXT NOT NULL DEFAULT id('mdft'),
  "companyId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "makeMethodId" TEXT,
  "quoteMakeMethodId" TEXT,
  "jobMakeMethodId" TEXT,
  "baseRevision" INTEGER NOT NULL,
  -- MethodChange[] and the base value of each updated field.
  "changes" JSONB NOT NULL,
  "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),

  CONSTRAINT "methodDraft_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "methodDraft_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "methodDraft_userId_fkey" FOREIGN KEY ("userId")
    REFERENCES "user"("id") ON DELETE CASCADE,
  CONSTRAINT "methodDraft_makeMethodId_fkey" FOREIGN KEY ("makeMethodId")
    REFERENCES "makeMethod"("id") ON DELETE CASCADE,
  CONSTRAINT "methodDraft_quoteMakeMethodId_fkey" FOREIGN KEY ("quoteMakeMethodId")
    REFERENCES "quoteMakeMethod"("id") ON DELETE CASCADE,
  CONSTRAINT "methodDraft_jobMakeMethodId_fkey" FOREIGN KEY ("jobMakeMethodId")
    REFERENCES "jobMakeMethod"("id") ON DELETE CASCADE,
  CONSTRAINT "methodDraft_one_root"
    CHECK (num_nonnulls("makeMethodId", "quoteMakeMethodId", "jobMakeMethodId") = 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS "methodDraft_user_root"
  ON "methodDraft" ("userId", COALESCE("makeMethodId", "quoteMakeMethodId", "jobMakeMethodId"));
CREATE INDEX IF NOT EXISTS "methodDraft_companyId_idx" ON "methodDraft" ("companyId");
CREATE INDEX IF NOT EXISTS "methodDraft_makeMethodId_idx"
  ON "methodDraft" ("makeMethodId") WHERE "makeMethodId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "methodDraft_quoteMakeMethodId_idx"
  ON "methodDraft" ("quoteMakeMethodId") WHERE "quoteMakeMethodId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "methodDraft_jobMakeMethodId_idx"
  ON "methodDraft" ("jobMakeMethodId") WHERE "jobMakeMethodId" IS NOT NULL;

-- Points of use. The same shape on the make, quote and job method tables.
CREATE TABLE IF NOT EXISTS "methodMaterialUse" (
  "id" TEXT NOT NULL DEFAULT id('mmu'),
  "companyId" TEXT NOT NULL,
  -- The kit line (a BOM kit or a loose kit).
  "kitMaterialId" TEXT NOT NULL,
  -- The part inside the kit.
  "itemId" TEXT NOT NULL,
  "methodOperationStepId" TEXT NOT NULL,
  "quantity" NUMERIC NOT NULL,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,

  CONSTRAINT "methodMaterialUse_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "methodMaterialUse_unique" UNIQUE ("kitMaterialId", "itemId", "methodOperationStepId"),
  CONSTRAINT "methodMaterialUse_quantity_check" CHECK ("quantity" > 0),
  CONSTRAINT "methodMaterialUse_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "methodMaterialUse_kitMaterialId_fkey" FOREIGN KEY ("kitMaterialId")
    REFERENCES "methodMaterial"("id") ON DELETE CASCADE,
  CONSTRAINT "methodMaterialUse_itemId_fkey" FOREIGN KEY ("itemId")
    REFERENCES "item"("id") ON DELETE CASCADE,
  CONSTRAINT "methodMaterialUse_stepId_fkey" FOREIGN KEY ("methodOperationStepId")
    REFERENCES "methodOperationStep"("id") ON DELETE CASCADE,
  CONSTRAINT "methodMaterialUse_createdBy_fkey" FOREIGN KEY ("createdBy")
    REFERENCES "user"("id") ON DELETE RESTRICT,
  CONSTRAINT "methodMaterialUse_updatedBy_fkey" FOREIGN KEY ("updatedBy")
    REFERENCES "user"("id") ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS "methodMaterialUse_stepId_idx" ON "methodMaterialUse" ("methodOperationStepId");
CREATE INDEX IF NOT EXISTS "methodMaterialUse_itemId_idx" ON "methodMaterialUse" ("itemId");
CREATE INDEX IF NOT EXISTS "methodMaterialUse_companyId_idx" ON "methodMaterialUse" ("companyId");
CREATE INDEX IF NOT EXISTS "methodMaterialUse_createdBy_idx" ON "methodMaterialUse" ("createdBy");
CREATE INDEX IF NOT EXISTS "methodMaterialUse_updatedBy_idx"
  ON "methodMaterialUse" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "quoteMaterialUse" (
  "id" TEXT NOT NULL DEFAULT id('qmu'),
  "companyId" TEXT NOT NULL,
  "kitMaterialId" TEXT NOT NULL,
  "itemId" TEXT NOT NULL,
  "quoteOperationStepId" TEXT NOT NULL,
  "quantity" NUMERIC NOT NULL,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,

  CONSTRAINT "quoteMaterialUse_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "quoteMaterialUse_unique" UNIQUE ("kitMaterialId", "itemId", "quoteOperationStepId"),
  CONSTRAINT "quoteMaterialUse_quantity_check" CHECK ("quantity" > 0),
  CONSTRAINT "quoteMaterialUse_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "quoteMaterialUse_kitMaterialId_fkey" FOREIGN KEY ("kitMaterialId")
    REFERENCES "quoteMaterial"("id") ON DELETE CASCADE,
  CONSTRAINT "quoteMaterialUse_itemId_fkey" FOREIGN KEY ("itemId")
    REFERENCES "item"("id") ON DELETE CASCADE,
  CONSTRAINT "quoteMaterialUse_stepId_fkey" FOREIGN KEY ("quoteOperationStepId")
    REFERENCES "quoteOperationStep"("id") ON DELETE CASCADE,
  CONSTRAINT "quoteMaterialUse_createdBy_fkey" FOREIGN KEY ("createdBy")
    REFERENCES "user"("id") ON DELETE RESTRICT,
  CONSTRAINT "quoteMaterialUse_updatedBy_fkey" FOREIGN KEY ("updatedBy")
    REFERENCES "user"("id") ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS "quoteMaterialUse_stepId_idx" ON "quoteMaterialUse" ("quoteOperationStepId");
CREATE INDEX IF NOT EXISTS "quoteMaterialUse_itemId_idx" ON "quoteMaterialUse" ("itemId");
CREATE INDEX IF NOT EXISTS "quoteMaterialUse_companyId_idx" ON "quoteMaterialUse" ("companyId");
CREATE INDEX IF NOT EXISTS "quoteMaterialUse_createdBy_idx" ON "quoteMaterialUse" ("createdBy");
CREATE INDEX IF NOT EXISTS "quoteMaterialUse_updatedBy_idx"
  ON "quoteMaterialUse" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "jobMaterialUse" (
  "id" TEXT NOT NULL DEFAULT id('jmu'),
  "companyId" TEXT NOT NULL,
  "kitMaterialId" TEXT NOT NULL,
  "itemId" TEXT NOT NULL,
  "jobOperationStepId" TEXT NOT NULL,
  "quantity" NUMERIC NOT NULL,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,

  CONSTRAINT "jobMaterialUse_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "jobMaterialUse_unique" UNIQUE ("kitMaterialId", "itemId", "jobOperationStepId"),
  CONSTRAINT "jobMaterialUse_quantity_check" CHECK ("quantity" > 0),
  CONSTRAINT "jobMaterialUse_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "jobMaterialUse_kitMaterialId_fkey" FOREIGN KEY ("kitMaterialId")
    REFERENCES "jobMaterial"("id") ON DELETE CASCADE,
  CONSTRAINT "jobMaterialUse_itemId_fkey" FOREIGN KEY ("itemId")
    REFERENCES "item"("id") ON DELETE CASCADE,
  CONSTRAINT "jobMaterialUse_stepId_fkey" FOREIGN KEY ("jobOperationStepId")
    REFERENCES "jobOperationStep"("id") ON DELETE CASCADE,
  CONSTRAINT "jobMaterialUse_createdBy_fkey" FOREIGN KEY ("createdBy")
    REFERENCES "user"("id") ON DELETE RESTRICT,
  CONSTRAINT "jobMaterialUse_updatedBy_fkey" FOREIGN KEY ("updatedBy")
    REFERENCES "user"("id") ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS "jobMaterialUse_stepId_idx" ON "jobMaterialUse" ("jobOperationStepId");
CREATE INDEX IF NOT EXISTS "jobMaterialUse_itemId_idx" ON "jobMaterialUse" ("itemId");
CREATE INDEX IF NOT EXISTS "jobMaterialUse_companyId_idx" ON "jobMaterialUse" ("companyId");
CREATE INDEX IF NOT EXISTS "jobMaterialUse_createdBy_idx" ON "jobMaterialUse" ("createdBy");
CREATE INDEX IF NOT EXISTS "jobMaterialUse_updatedBy_idx"
  ON "jobMaterialUse" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

-- The released version a quote or job root was copied from.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quoteMakeMethod_sourceSnapshotId_fkey') THEN
    ALTER TABLE "quoteMakeMethod" ADD CONSTRAINT "quoteMakeMethod_sourceSnapshotId_fkey"
      FOREIGN KEY ("sourceSnapshotId") REFERENCES "methodVersionSnapshot"("id") ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobMakeMethod_sourceSnapshotId_fkey') THEN
    ALTER TABLE "jobMakeMethod" ADD CONSTRAINT "jobMakeMethod_sourceSnapshotId_fkey"
      FOREIGN KEY ("sourceSnapshotId") REFERENCES "methodVersionSnapshot"("id") ON DELETE SET NULL;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS "quoteMakeMethod_sourceSnapshotId_idx"
  ON "quoteMakeMethod" ("sourceSnapshotId") WHERE "sourceSnapshotId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "jobMakeMethod_sourceSnapshotId_idx"
  ON "jobMakeMethod" ("sourceSnapshotId") WHERE "sourceSnapshotId" IS NOT NULL;

-- A step with production records is never deleted with them: the commit
-- engine refuses it (step_has_records), and this key backs that refusal.
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'jobOperationStepRecord_jobOperationStepId_fkey' AND confdeltype = 'c'
  ) THEN
    ALTER TABLE "jobOperationStepRecord" DROP CONSTRAINT "jobOperationStepRecord_jobOperationStepId_fkey";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobOperationStepRecord_jobOperationStepId_fkey') THEN
    ALTER TABLE "jobOperationStepRecord" ADD CONSTRAINT "jobOperationStepRecord_jobOperationStepId_fkey"
      FOREIGN KEY ("jobOperationStepId") REFERENCES "jobOperationStep"("id") ON DELETE RESTRICT;
  END IF;
END $$;

-- ── method-lineage-backfill ──────────────────────────────────────────────

-- A lineage id is opaque (id('lin')), not a row id: a backup restore rewrites
-- only foreign-key columns, so a lineage that held a row id would break on
-- restore. Copies made before this change cannot be traced, so every
-- existing row starts its own lineage.

SET lock_timeout = '5s';

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'methodOperation', 'methodOperationStep', 'methodOperationStepSlide',
    'methodOperationParameter', 'methodOperationTool', 'methodMaterial',
    'quoteOperation', 'quoteOperationStep', 'quoteOperationStepSlide',
    'quoteOperationParameter', 'quoteOperationTool', 'quoteMaterial',
    'jobOperation', 'jobOperationStep', 'jobOperationStepSlide',
    'jobOperationParameter', 'jobOperationTool', 'jobMaterial'
  ] LOOP
    EXECUTE format('UPDATE %I SET "lineageId" = id(''lin'') WHERE "lineageId" IS NULL', t);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN "lineageId" SET DEFAULT id(''lin'')', t);
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = t || '_lineageId_not_null') THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I CHECK ("lineageId" IS NOT NULL) NOT VALID',
        t, t || '_lineageId_not_null'
      );
    END IF;
    EXECUTE format('ALTER TABLE %I VALIDATE CONSTRAINT %I', t, t || '_lineageId_not_null');
  END LOOP;
END $$;

-- One row per lineage in a method. A method correction holds its own copy of
-- the rows it changes, so its rows are outside the key.
CREATE UNIQUE INDEX IF NOT EXISTS "methodOperation_makeMethodId_lineageId_key"
  ON "methodOperation" ("makeMethodId", "lineageId") WHERE "methodCorrectionId" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "methodMaterial_makeMethodId_lineageId_key"
  ON "methodMaterial" ("makeMethodId", "lineageId") WHERE "methodCorrectionId" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "quoteOperation_quoteMakeMethodId_lineageId_key"
  ON "quoteOperation" ("quoteMakeMethodId", "lineageId");
CREATE UNIQUE INDEX IF NOT EXISTS "quoteMaterial_quoteMakeMethodId_lineageId_key"
  ON "quoteMaterial" ("quoteMakeMethodId", "lineageId");
CREATE UNIQUE INDEX IF NOT EXISTS "jobOperation_jobMakeMethodId_lineageId_key"
  ON "jobOperation" ("jobMakeMethodId", "lineageId");
CREATE UNIQUE INDEX IF NOT EXISTS "jobMaterial_jobMakeMethodId_lineageId_key"
  ON "jobMaterial" ("jobMakeMethodId", "lineageId");

-- ── method-change-requests ──────────────────────────────────────────────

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

-- ── method-change-request-idempotency ──────────────────────────────────────────────

-- A retried submit finds the request its first call opened.
ALTER TABLE "methodChangeRequest" ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "methodChangeRequest_idempotencyKey_key"
  ON "methodChangeRequest" ("companyId", "createdBy", "idempotencyKey")
  WHERE "idempotencyKey" IS NOT NULL;

-- ── operation-tool-order ──────────────────────────────────────────────

-- A tool's place in its operation's list of parts and tools.
--
-- An operation's materials and tools share one line of numbers: the editor
-- lists them together by "order", ties by id. A material's "order" already
-- exists; this adds the tool's.
--
-- The column stays nullable, like "purchaseOrderLine"."partNumberDisplay": an
-- insert that names no order is stamped by the trigger below (after the
-- operation's parts and tools), and a backup from before this column restores.
-- A NOT NULL column with no default would refuse those backups, and a default
-- would hide the missing value from the trigger.

SET lock_timeout = '5s';

ALTER TABLE "methodOperationTool" ADD COLUMN IF NOT EXISTS "order" DOUBLE PRECISION;
ALTER TABLE "quoteOperationTool" ADD COLUMN IF NOT EXISTS "order" DOUBLE PRECISION;
ALTER TABLE "jobOperationTool" ADD COLUMN IF NOT EXISTS "order" DOUBLE PRECISION;

-- Existing tools go after their operation's parts, in the order the editor
-- listed them (by tool item, then id).
UPDATE "methodOperationTool" t
SET "order" = n."order"
FROM (
  SELECT t2.id,
    COALESCE((
      SELECT max(m."order") FROM "methodMaterial" m
      WHERE m."methodOperationId" = t2."operationId"
    ), 0) + row_number() OVER (
      PARTITION BY t2."operationId" ORDER BY t2."toolId", t2.id
    ) AS "order"
  FROM "methodOperationTool" t2
) n
WHERE n.id = t.id AND t."order" IS NULL;

UPDATE "quoteOperationTool" t
SET "order" = n."order"
FROM (
  SELECT t2.id,
    COALESCE((
      SELECT max(m."order") FROM "quoteMaterial" m
      WHERE m."quoteOperationId" = t2."operationId"
    ), 0) + row_number() OVER (
      PARTITION BY t2."operationId" ORDER BY t2."toolId", t2.id
    ) AS "order"
  FROM "quoteOperationTool" t2
) n
WHERE n.id = t.id AND t."order" IS NULL;

UPDATE "jobOperationTool" t
SET "order" = n."order"
FROM (
  SELECT t2.id,
    COALESCE((
      SELECT max(m."order") FROM "jobMaterial" m
      WHERE m."jobOperationId" = t2."operationId"
    ), 0) + row_number() OVER (
      PARTITION BY t2."operationId" ORDER BY t2."toolId", t2.id
    ) AS "order"
  FROM "jobOperationTool" t2
) n
WHERE n.id = t.id AND t."order" IS NULL;

-- A tool inserted with no order goes last in its operation's parts and tools,
-- whichever screen or copy added it. Rows of the same insert see the earlier
-- ones, so a many-row insert keeps its sequence. A backup load brings its own
-- values. A trigger function is not callable as an RPC.
CREATE OR REPLACE FUNCTION stamp_operation_tool_order()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
BEGIN
  IF NEW."order" IS NOT NULL
    OR current_setting('app.backup_load', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'methodOperationTool' THEN
    NEW."order" := 1 + COALESCE(GREATEST(
      (SELECT max(m."order") FROM "methodMaterial" m
        WHERE m."methodOperationId" = NEW."operationId"),
      (SELECT max(t."order") FROM "methodOperationTool" t
        WHERE t."operationId" = NEW."operationId")
    ), 0);
  ELSIF TG_TABLE_NAME = 'quoteOperationTool' THEN
    NEW."order" := 1 + COALESCE(GREATEST(
      (SELECT max(m."order") FROM "quoteMaterial" m
        WHERE m."quoteOperationId" = NEW."operationId"),
      (SELECT max(t."order") FROM "quoteOperationTool" t
        WHERE t."operationId" = NEW."operationId")
    ), 0);
  ELSIF TG_TABLE_NAME = 'jobOperationTool' THEN
    NEW."order" := 1 + COALESCE(GREATEST(
      (SELECT max(m."order") FROM "jobMaterial" m
        WHERE m."jobOperationId" = NEW."operationId"),
      (SELECT max(t."order") FROM "jobOperationTool" t
        WHERE t."operationId" = NEW."operationId")
    ), 0);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "methodOperationTool_stamp_order" ON "methodOperationTool";
CREATE TRIGGER "methodOperationTool_stamp_order"
  BEFORE INSERT ON "methodOperationTool"
  FOR EACH ROW EXECUTE FUNCTION stamp_operation_tool_order();

DROP TRIGGER IF EXISTS "quoteOperationTool_stamp_order" ON "quoteOperationTool";
CREATE TRIGGER "quoteOperationTool_stamp_order"
  BEFORE INSERT ON "quoteOperationTool"
  FOR EACH ROW EXECUTE FUNCTION stamp_operation_tool_order();

DROP TRIGGER IF EXISTS "jobOperationTool_stamp_order" ON "jobOperationTool";
CREATE TRIGGER "jobOperationTool_stamp_order"
  BEFORE INSERT ON "jobOperationTool"
  FOR EACH ROW EXECUTE FUNCTION stamp_operation_tool_order();

-- ── correction-target-operation ──────────────────────────────────────────────

-- The operation an 'Earlier Operation' correction goes back to.
--
-- Set only for that return; a deleted target leaves NULL, which the flow
-- warns about and the posting refuses, rather than deleting the correction.

ALTER TABLE "methodCorrection"
  ADD COLUMN IF NOT EXISTS "targetMethodOperationId" TEXT
    REFERENCES "methodOperation"("id") ON DELETE SET NULL;

ALTER TABLE "methodCorrection"
  DROP CONSTRAINT IF EXISTS "methodCorrection_target_only_for_earlier_operation",
  ADD CONSTRAINT "methodCorrection_target_only_for_earlier_operation"
    CHECK ("targetMethodOperationId" IS NULL OR "returnTo" = 'Earlier Operation');

CREATE INDEX IF NOT EXISTS "methodCorrection_targetMethodOperationId_idx"
  ON "methodCorrection" ("targetMethodOperationId");

ALTER TABLE "jobCorrection"
  ADD COLUMN IF NOT EXISTS "targetJobOperationId" TEXT
    REFERENCES "jobOperation"("id") ON DELETE SET NULL;

ALTER TABLE "jobCorrection"
  DROP CONSTRAINT IF EXISTS "jobCorrection_target_only_for_earlier_operation",
  ADD CONSTRAINT "jobCorrection_target_only_for_earlier_operation"
    CHECK ("targetJobOperationId" IS NULL OR "returnTo" = 'Earlier Operation');

CREATE INDEX IF NOT EXISTS "jobCorrection_targetJobOperationId_idx"
  ON "jobCorrection" ("targetJobOperationId");

-- ── method-change-size-and-off-rows ──────────────────────────────────────────────

-- How big a method change is, the label a released version takes from it, and
-- operations and steps that are kept on a method but left off jobs and quotes.

DO $$ BEGIN
  CREATE TYPE "methodChangeSize" AS ENUM ('Patch', 'Minor', 'Major');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Null for a bulk write (a copy, a sync, an import), which no editor change made.
ALTER TABLE "methodRevision"
  ADD COLUMN IF NOT EXISTS "changeSize" "methodChangeSize";

-- Set when a version is made Active: the replaced version's label, bumped by
-- the largest change between the two.
ALTER TABLE "makeMethod"
  ADD COLUMN IF NOT EXISTS "versionLabel" TEXT;

-- Off: the row stays on the method, and a job or quote made from it leaves it out.
ALTER TABLE "methodOperation"
  ADD COLUMN IF NOT EXISTS "active" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "methodOperationStep"
  ADD COLUMN IF NOT EXISTS "active" BOOLEAN NOT NULL DEFAULT true;

-- Released versions so far count as major releases, in version order per item.
UPDATE "makeMethod" m
SET "versionLabel" = ranked.n || '.0.0'
FROM (
  SELECT id, "companyId",
    row_number() OVER (PARTITION BY "itemId", "companyId" ORDER BY version) AS n
  FROM "makeMethod"
  WHERE status IN ('Active', 'Archived')
) ranked
WHERE ranked.id = m.id AND ranked."companyId" = m."companyId"
  AND m."versionLabel" IS NULL;

-- ── method-release-requests ──────────────────────────────────────────────

-- Approval moves from each save to a Draft method version to its release:
-- under an approval rule, making a version Active is one request.

-- What changed in the version and why, written when its release is asked for
-- or made. It stays on the version as its release note.
ALTER TABLE "makeMethod"
  ADD COLUMN IF NOT EXISTS "releaseNote" TEXT;

-- ── method-operation-version ──────────────────────────────────────────────

-- Operation versions.
--
-- operationVersion: how many releases of the item's method have changed this
-- operation (itself, or its steps, tools, parameters, parts or points of use).
-- A release raises it for each operation the version changed against the one
-- it replaces; a copy onto a quote or a job carries it, so the shop floor can
-- say which version of an operation it is running. Nothing else writes it.

SET lock_timeout = '5s';

ALTER TABLE "methodOperation" ADD COLUMN IF NOT EXISTS "operationVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "quoteOperation" ADD COLUMN IF NOT EXISTS "operationVersion" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "jobOperation" ADD COLUMN IF NOT EXISTS "operationVersion" INTEGER NOT NULL DEFAULT 1;

NOTIFY pgrst, 'reload schema';

RESET lock_timeout;

-- ── approvals view ───────────────────────────────────────────────

-- Every approval request with the document it names: a method change request
-- by its number and message, a method release by its item, version and
-- release note, beside the types main defines (scrap-approval).
DROP VIEW IF EXISTS "approvalRequests";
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
    WHEN ar."documentType" = 'methodRelease' THEN
      concat_ws(' ', mri."readableIdWithRevision",
        CASE WHEN mm."versionLabel" IS NOT NULL THEN 'v' || mm."versionLabel"
          ELSE 'version ' || trim_scale(mm."version")::text END)
    WHEN ar."documentType" = 'scrap' THEN COALESCE(sj."jobId", sb."readableId")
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
    WHEN ar."documentType" = 'methodRelease' THEN mm."releaseNote"
    WHEN ar."documentType" = 'scrap' THEN si."readableIdWithRevision"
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
LEFT JOIN "methodChangeRequest" mcr ON ar."documentType" = 'methodChangeRequest' AND ar."documentId" = mcr."id" AND ar."companyId" = mcr."companyId"
LEFT JOIN "makeMethod" mm ON ar."documentType" = 'methodRelease' AND ar."documentId" = mm."id" AND ar."companyId" = mm."companyId"
LEFT JOIN "item" mri ON mri."id" = mm."itemId" AND mri."companyId" = mm."companyId"
LEFT JOIN "scrapRequest" sr ON ar."documentType" = 'scrap' AND ar."documentId" = sr."id" AND ar."companyId" = sr."companyId"
LEFT JOIN "job" sj ON sr."jobId" = sj."id"
LEFT JOIN "jobOperationBatch" sb ON sr."jobOperationBatchId" = sb."id" AND sr."companyId" = sb."companyId"
LEFT JOIN "item" si ON sr."itemId" = si."id";
