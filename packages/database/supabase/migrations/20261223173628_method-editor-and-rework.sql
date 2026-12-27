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

-- ---------------------------------------------------------------------------
-- Rework from stock: a job that takes finished units already in stock, runs
-- rework on them and returns the same units. The units are the job's inputs,
-- not job materials, so the rule that a job cannot consume its own item stays.

ALTER TABLE "job" ADD COLUMN IF NOT EXISTS "reworkFromStock" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "jobReworkUnit" (
  "id" TEXT NOT NULL DEFAULT id('jru'),
  "companyId" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "itemId" TEXT NOT NULL,
  -- A serial or a lot; NULL for an untracked item.
  "trackedEntityId" TEXT,
  "locationId" TEXT NOT NULL,
  "storageUnitId" TEXT,
  "quantity" NUMERIC NOT NULL,
  "quantityIssued" NUMERIC NOT NULL DEFAULT 0,
  "quantityReceived" NUMERIC NOT NULL DEFAULT 0,
  "quantityScrapped" NUMERIC NOT NULL DEFAULT 0,
  -- The unit cost the release took from stock; a scrap in rework uses it.
  "issuedUnitCost" NUMERIC,
  "nonConformanceItemId" TEXT,
  "salesReturnOrderLineId" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "jobReworkUnit_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "jobReworkUnit_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "company"("id") ON DELETE CASCADE,
  CONSTRAINT "jobReworkUnit_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "job"("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "jobReworkUnit_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "item"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT "jobReworkUnit_trackedEntityId_fkey" FOREIGN KEY ("trackedEntityId") REFERENCES "trackedEntity"("id") ON DELETE RESTRICT,
  CONSTRAINT "jobReworkUnit_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "location"("id") ON DELETE RESTRICT,
  CONSTRAINT "jobReworkUnit_storageUnitId_fkey" FOREIGN KEY ("storageUnitId") REFERENCES "storageUnit"("id") ON DELETE RESTRICT,
  CONSTRAINT "jobReworkUnit_nonConformanceItemId_fkey" FOREIGN KEY ("nonConformanceItemId") REFERENCES "nonConformanceItem"("id") ON DELETE SET NULL,
  CONSTRAINT "jobReworkUnit_salesReturnOrderLineId_fkey" FOREIGN KEY ("salesReturnOrderLineId", "companyId") REFERENCES "salesReturnOrderLine"("id", "companyId") ON DELETE SET NULL ("salesReturnOrderLineId"),
  CONSTRAINT "jobReworkUnit_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "user"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT "jobReworkUnit_updatedBy_fkey" FOREIGN KEY ("updatedBy") REFERENCES "user"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT "jobReworkUnit_quantity_positive" CHECK ("quantity" > 0),
  CONSTRAINT "jobReworkUnit_issued" CHECK ("quantityIssued" <= "quantity"),
  CONSTRAINT "jobReworkUnit_settled" CHECK ("quantityReceived" + "quantityScrapped" <= "quantityIssued"),
  CONSTRAINT "jobReworkUnit_one_serial_per_job" UNIQUE ("jobId", "trackedEntityId", "companyId")
);

CREATE INDEX IF NOT EXISTS "jobReworkUnit_jobId_idx" ON "jobReworkUnit" ("jobId", "companyId");
CREATE INDEX IF NOT EXISTS "jobReworkUnit_itemId_idx" ON "jobReworkUnit" ("itemId");
CREATE INDEX IF NOT EXISTS "jobReworkUnit_trackedEntityId_idx" ON "jobReworkUnit" ("trackedEntityId") WHERE "trackedEntityId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "jobReworkUnit_locationId_idx" ON "jobReworkUnit" ("locationId");
CREATE INDEX IF NOT EXISTS "jobReworkUnit_storageUnitId_idx" ON "jobReworkUnit" ("storageUnitId") WHERE "storageUnitId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "jobReworkUnit_nonConformanceItemId_idx" ON "jobReworkUnit" ("nonConformanceItemId") WHERE "nonConformanceItemId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "jobReworkUnit_salesReturnOrderLineId_idx" ON "jobReworkUnit" ("salesReturnOrderLineId", "companyId") WHERE "salesReturnOrderLineId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "jobReworkUnit_createdBy_idx" ON "jobReworkUnit" ("createdBy");
CREATE INDEX IF NOT EXISTS "jobReworkUnit_updatedBy_idx" ON "jobReworkUnit" ("updatedBy") WHERE "updatedBy" IS NOT NULL;

ALTER TABLE "jobReworkUnit" ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- A rework job returns the units it took from stock, so it adds no supply.
-- Its units are not job materials, so they make no demand either.

-- Forked from 20261125153018_open-production-orders-good-units.sql
CREATE OR REPLACE VIEW "openProductionOrders"
WITH (security_invoker = true) AS
SELECT j.id,
    j."itemId",
    j."jobId",
    GREATEST(j.quantity - j."quantityReceivedToInventory", 0::numeric) AS "quantityToReceive",
    j."unitOfMeasureCode",
    j."companyId",
    i."replenishmentSystem",
    i."itemTrackingType",
    ir."leadTime",
    j."locationId",
    j."dueDate",
    j."deadlineType",
    COALESCE(j."planningGroupId",
        CASE
            WHEN j."receiveToProjectStock" THEN project_planning_segment(j."projectId")
            ELSE ''::text
        END) AS "planningSegmentId",
    j."projectId" AS "ownerProjectId",
    j."planningGroupId"
   FROM job j
     JOIN item i ON j."itemId" = i.id
     JOIN "itemReplenishment" ir ON i.id = ir."itemId"
  WHERE (j.status = ANY (ARRAY['Planned'::"jobStatus", 'Ready'::"jobStatus", 'In Progress'::"jobStatus", 'Paused'::"jobStatus"])) AND j."salesOrderId" IS NULL AND NOT j."consumeToProject" AND NOT j."reworkFromStock";

-- Forked from 20261021004300_inventory-rpcs-project-stripe.sql
CREATE OR REPLACE FUNCTION public.get_inventory_quantities(company_id text, location_id text, item_id text DEFAULT NULL::text, project_id text DEFAULT NULL::text)
 RETURNS TABLE(id text, "readableId" text, "readableIdWithRevision" text, name text, active boolean, type "itemType", "itemTrackingType" "itemTrackingType", "replenishmentSystem" "itemReplenishmentSystem", "materialSubstanceId" text, "materialFormId" text, "dimensionId" text, dimension text, "finishId" text, finish text, "gradeId" text, grade text, "materialType" text, "materialTypeId" text, "thumbnailPath" text, "unitOfMeasureCode" text, "leadTime" integer, "lotSize" integer, "reorderingPolicy" "itemReorderingPolicy", "demandAccumulationPeriod" integer, "demandAccumulationSafetyStock" numeric, "reorderPoint" integer, "reorderQuantity" integer, "minimumOrderQuantity" integer, "maximumOrderQuantity" integer, "maximumInventoryQuantity" numeric, "orderMultiple" integer, "quantityOnHand" numeric, "quantityOnHold" numeric, "quantityRejected" numeric, "quantityOnSalesOrder" numeric, "quantityOnPurchaseOrder" numeric, "quantityOnProductionOrder" numeric, "quantityOnProductionDemand" numeric, "demandForecast" numeric, "usageLast30Days" numeric, "usageLast90Days" numeric, "daysRemaining" numeric, "storageTypeIds" text[], "storageUnitIds" text[], tags text[])
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  DECLARE
    v_cutoff TIMESTAMPTZ;
  BEGIN
  PERFORM assert_company_access(company_id);

    SELECT MAX("snapshotCutoff") INTO v_cutoff
    FROM "itemLedgerSnapshot"
    WHERE "companyId" = company_id;

    RETURN QUERY

WITH
  open_purchase_orders AS (
    SELECT
      pol."itemId",
      SUM(pol."quantityToReceive" * pol."conversionFactor") AS "quantityOnPurchaseOrder"
    FROM
      "purchaseOrder" po
      INNER JOIN "purchaseOrderLine" pol
        ON pol."purchaseOrderId" = po."id"
    WHERE
      po."status" IN (
        'Planned',
        'To Receive',
        'To Receive and Invoice'
      )
      AND po."companyId" = company_id
      AND pol."locationId" = location_id
      AND (item_id IS NULL OR pol."itemId" = item_id)
    GROUP BY pol."itemId"
  ),
  open_sales_orders AS (
    SELECT
      sol."itemId",
      SUM(sol."quantityToSend") AS "quantityOnSalesOrder"
    FROM
      "salesOrder" so
      INNER JOIN "salesOrderLine" sol
        ON sol."salesOrderId" = so."id"
    WHERE
      so."status" IN (
        'Confirmed',
        'To Ship and Invoice',
        'To Ship',
        'To Invoice',
        'In Progress'
      )
      AND so."companyId" = company_id
      AND sol."locationId" = location_id
      AND (item_id IS NULL OR sol."itemId" = item_id)
    GROUP BY sol."itemId"
  ),
  open_job_requirements AS (
    SELECT
      jm."itemId",
      SUM(jm."quantityToIssue") AS "quantityOnProductionDemand"
    FROM "jobMaterial" jm
    INNER JOIN "job" j ON jm."jobId" = j."id"
    WHERE j."status" IN (
        'Planned',
        'Ready',
        'In Progress',
        'Paused'
      )
    AND jm."methodType" != 'Make to Order'
    AND j."companyId" = company_id
    AND j."locationId" = location_id
    AND (item_id IS NULL OR jm."itemId" = item_id)
    GROUP BY jm."itemId"
  ),
  open_jobs AS (
    SELECT
      j."itemId",
      SUM(j."productionQuantity" + j."scrapQuantity" - j."quantityReceivedToInventory" - j."quantityShipped") AS "quantityOnProductionOrder"
    FROM job j
    WHERE j."status" IN (
      'Planned',
      'Ready',
      'In Progress',
      'Paused'
    )
    AND j."companyId" = company_id
    AND j."locationId" = location_id
    AND (item_id IS NULL OR j."itemId" = item_id)
    -- A rework job returns units already in stock: it is not supply.
    AND NOT j."reworkFromStock"
    GROUP BY j."itemId"
  ),
  -- Snapshot (immutable untracked rows) + live tracked rows + live untracked
  -- rows past the snapshot cutoff. With no snapshot (v_cutoff NULL) the third
  -- arm is the full untracked history — the pre-snapshot behavior.
  item_ledgers AS (
    SELECT
      combined."itemId",
      SUM(combined."quantityOnHand") AS "quantityOnHand",
      SUM(combined."quantityOnHold") AS "quantityOnHold",
      SUM(combined."quantityRejected") AS "quantityRejected",
      SUM(combined."consumed30") / 30 AS "usageLast30Days",
      SUM(combined."consumed90") / 90 AS "usageLast90Days"
    FROM (
      SELECT
        s."itemId",
        s."quantity" AS "quantityOnHand",
        0::NUMERIC AS "quantityOnHold",
        0::NUMERIC AS "quantityRejected",
        s."consumed30",
        s."consumed90"
      FROM "itemLedgerSnapshot" s
      WHERE s."companyId" = company_id
        AND s."locationId" = location_id
        AND (item_id IS NULL OR s."itemId" = item_id)
        AND (project_id IS NULL OR s."projectId" = project_id)

      UNION ALL

      SELECT
        il."itemId",
        CASE WHEN il."trackedEntityStatus" IS NULL
               OR il."trackedEntityStatus" != 'Rejected'
             THEN il."quantity" ELSE 0 END,
        CASE WHEN il."trackedEntityStatus" = 'On Hold'
             THEN il."quantity" ELSE 0 END,
        CASE WHEN il."trackedEntityStatus" = 'Rejected'
             THEN il."quantity" ELSE 0 END,
        CASE WHEN il."entryType" IN ('Negative Adjmt.', 'Sale', 'Consumption', 'Assembly Consumption')
               AND il."createdAt" >= CURRENT_DATE - INTERVAL '30 days'
             THEN -il."quantity" ELSE 0 END,
        CASE WHEN il."entryType" IN ('Negative Adjmt.', 'Sale', 'Consumption', 'Assembly Consumption')
               AND il."createdAt" >= CURRENT_DATE - INTERVAL '90 days'
             THEN -il."quantity" ELSE 0 END
      FROM "itemLedger" il
      WHERE il."companyId" = company_id
        AND il."locationId" = location_id
        AND (item_id IS NULL OR il."itemId" = item_id)
        AND (project_id IS NULL OR COALESCE(il."projectId", '') = project_id)
        AND il."trackedEntityId" IS NOT NULL

      UNION ALL

      SELECT
        il."itemId",
        CASE WHEN il."trackedEntityStatus" IS NULL
               OR il."trackedEntityStatus" != 'Rejected'
             THEN il."quantity" ELSE 0 END,
        CASE WHEN il."trackedEntityStatus" = 'On Hold'
             THEN il."quantity" ELSE 0 END,
        CASE WHEN il."trackedEntityStatus" = 'Rejected'
             THEN il."quantity" ELSE 0 END,
        CASE WHEN il."entryType" IN ('Negative Adjmt.', 'Sale', 'Consumption', 'Assembly Consumption')
               AND il."createdAt" >= CURRENT_DATE - INTERVAL '30 days'
             THEN -il."quantity" ELSE 0 END,
        CASE WHEN il."entryType" IN ('Negative Adjmt.', 'Sale', 'Consumption', 'Assembly Consumption')
               AND il."createdAt" >= CURRENT_DATE - INTERVAL '90 days'
             THEN -il."quantity" ELSE 0 END
      FROM "itemLedger" il
      WHERE il."companyId" = company_id
        AND il."locationId" = location_id
        AND (item_id IS NULL OR il."itemId" = item_id)
        AND (project_id IS NULL OR COALESCE(il."projectId", '') = project_id)
        AND il."trackedEntityId" IS NULL
        AND (v_cutoff IS NULL OR il."createdAt" >= v_cutoff)
    ) combined
    GROUP BY combined."itemId"
  ),
  -- Distinct storage units the item is stocked in: snapshot arrays plus the
  -- same live arms. NULL storageUnitId rows are excluded.
  item_storage_units AS (
    SELECT
      u."itemId",
      ARRAY_AGG(DISTINCT u."storageUnitId") AS "storageUnitIds"
    FROM (
      SELECT s."itemId", su_id AS "storageUnitId"
      FROM "itemLedgerSnapshot" s
      CROSS JOIN LATERAL unnest(s."storageUnitIds") AS su_id
      WHERE s."companyId" = company_id
        AND s."locationId" = location_id
        AND (item_id IS NULL OR s."itemId" = item_id)
        AND (project_id IS NULL OR s."projectId" = project_id)

      UNION ALL

      SELECT il."itemId", il."storageUnitId"
      FROM "itemLedger" il
      WHERE il."companyId" = company_id
        AND il."locationId" = location_id
        AND il."storageUnitId" IS NOT NULL
        AND (item_id IS NULL OR il."itemId" = item_id)
        AND (project_id IS NULL OR COALESCE(il."projectId", '') = project_id)
        AND il."trackedEntityId" IS NOT NULL

      UNION ALL

      SELECT il."itemId", il."storageUnitId"
      FROM "itemLedger" il
      WHERE il."companyId" = company_id
        AND il."locationId" = location_id
        AND il."storageUnitId" IS NOT NULL
        AND (item_id IS NULL OR il."itemId" = item_id)
        AND (project_id IS NULL OR COALESCE(il."projectId", '') = project_id)
        AND il."trackedEntityId" IS NULL
        AND (v_cutoff IS NULL OR il."createdAt" >= v_cutoff)
    ) u
    GROUP BY u."itemId"
  ),
  -- Distinct storage types, derived from the merged storage-unit ids.
  item_storage_types AS (
    SELECT
      isu."itemId",
      ARRAY_AGG(DISTINCT t) AS "storageTypeIds"
    FROM item_storage_units isu
    INNER JOIN "storageUnit" su
      ON su."id" = ANY(isu."storageUnitIds")
     AND su."companyId" = company_id
    CROSS JOIN LATERAL unnest(su."storageTypeIds") AS t
    GROUP BY isu."itemId"
  ),
  demand_forecast AS (
    SELECT combined."itemId", SUM(qty) AS "demandForecast"
    FROM (
      SELECT da."itemId", da."actualQuantity" AS qty
      FROM "demandActual" da
      WHERE da."companyId" = company_id AND da."locationId" = location_id
        AND (item_id IS NULL OR da."itemId" = item_id)
      UNION ALL
      SELECT df."itemId", df."forecastQuantity" AS qty
      FROM "demandForecast" df
      WHERE df."companyId" = company_id AND df."locationId" = location_id
        AND (item_id IS NULL OR df."itemId" = item_id)
      UNION ALL
      -- Planner-entered projections, net of forecast consumption. Previously
      -- omitted entirely, so a top-level item whose only demand was a
      -- projection showed zero forecast demand on the Inventory screen.
      -- Current and future weeks only: MRP re-nets a projection's consumption
      -- only inside its window, so a past week kept its last leftover and,
      -- unfiltered, every week that passed added to this total for good.
      SELECT dp."itemId", GREATEST(dp."forecastQuantity" - dp."consumedQuantity", 0) AS qty
      FROM "demandProjection" dp
      INNER JOIN "period" pr ON pr."id" = dp."periodId"
      WHERE dp."companyId" = company_id AND dp."locationId" = location_id
        AND (item_id IS NULL OR dp."itemId" = item_id)
        AND pr."endDate" >= location_today(location_id, company_id)
    ) combined
    GROUP BY combined."itemId"
  )

SELECT
  i."id",
  i."readableId",
  i."readableIdWithRevision",
  i."name",
  i."active",
  i."type",
  i."itemTrackingType",
  i."replenishmentSystem",
  m."materialSubstanceId",
  m."materialFormId",
  m."dimensionId",
  md."name" AS "dimension",
  m."finishId",
  mf."name" AS "finish",
  m."gradeId",
  mg."name" AS "grade",
  mt."name" AS "materialType",
  m."materialTypeId",
  CASE
    WHEN i."thumbnailPath" IS NULL AND mu."thumbnailPath" IS NOT NULL THEN mu."thumbnailPath"
    ELSE i."thumbnailPath"
  END AS "thumbnailPath",
  i."unitOfMeasureCode",
  ir."leadTime",
  ir."lotSize",
  ip."reorderingPolicy",
  ip."demandAccumulationPeriod",
  ip."demandAccumulationSafetyStock",
  ip."reorderPoint",
  ip."reorderQuantity",
  ip."minimumOrderQuantity",
  ip."maximumOrderQuantity",
  ip."maximumInventoryQuantity",
  ip."orderMultiple",
  COALESCE(il."quantityOnHand", 0) AS "quantityOnHand",
  COALESCE(il."quantityOnHold", 0) AS "quantityOnHold",
  COALESCE(il."quantityRejected", 0) AS "quantityRejected",
  COALESCE(so."quantityOnSalesOrder", 0) AS "quantityOnSalesOrder",
  COALESCE(po."quantityOnPurchaseOrder", 0) AS "quantityOnPurchaseOrder",
  COALESCE(jo."quantityOnProductionOrder", 0) AS "quantityOnProductionOrder",
  COALESCE(jr."quantityOnProductionDemand", 0) AS "quantityOnProductionDemand",
  COALESCE(df."demandForecast", 0) AS "demandForecast",
  COALESCE(il."usageLast30Days", 0) AS "usageLast30Days",
  COALESCE(il."usageLast90Days", 0) AS "usageLast90Days",
  CASE
    WHEN COALESCE(il."usageLast30Days", 0) > 0
    THEN ROUND(COALESCE(il."quantityOnHand", 0) / il."usageLast30Days", 2)
    ELSE NULL
  END AS "daysRemaining",
  COALESCE(ist."storageTypeIds", ARRAY[]::TEXT[]) AS "storageTypeIds",
  COALESCE(isu."storageUnitIds", ARRAY[]::TEXT[]) AS "storageUnitIds",
  COALESCE(m."tags", p."tags", t."tags", c."tags") AS "tags"
FROM
  "item" i
  LEFT JOIN item_ledgers il ON i."id" = il."itemId"
  LEFT JOIN item_storage_types ist ON i."id" = ist."itemId"
  LEFT JOIN item_storage_units isu ON i."id" = isu."itemId"
  LEFT JOIN open_sales_orders so ON i."id" = so."itemId"
  LEFT JOIN open_purchase_orders po ON i."id" = po."itemId"
  LEFT JOIN open_jobs jo ON i."id" = jo."itemId"
  LEFT JOIN open_job_requirements jr ON i."id" = jr."itemId"
  LEFT JOIN demand_forecast df ON i."id" = df."itemId"
  LEFT JOIN material m ON i."readableId" = m."id" AND m."companyId" = company_id
  LEFT JOIN part p ON i."readableId" = p."id" AND p."companyId" = company_id
  LEFT JOIN tool t ON i."readableId" = t."id" AND t."companyId" = company_id
  LEFT JOIN consumable c ON i."readableId" = c."id" AND c."companyId" = company_id
  LEFT JOIN "modelUpload" mu ON mu.id = i."modelUploadId"
  LEFT JOIN "materialDimension" md ON m."dimensionId" = md."id"
  LEFT JOIN "materialFinish" mf ON m."finishId" = mf."id"
  LEFT JOIN "materialGrade" mg ON m."gradeId" = mg."id"
  LEFT JOIN "materialType" mt ON m."materialTypeId" = mt."id"
  LEFT JOIN "itemReplenishment" ir ON i."id" = ir."itemId" AND ir."companyId" = company_id
  LEFT JOIN "itemPlanning" ip ON i."id" = ip."itemId" AND ip."locationId" = location_id
WHERE
  i."itemTrackingType" <> 'Non-Inventory' AND i."companyId" = company_id
  AND (item_id IS NULL OR i."id" = item_id);
  END;
$function$;

-- ---------------------------------------------------------------------------
-- A rework job (job."reworkFromStock") receives the units it issued from
-- stock: each comes back to the place it left, as the same serial or lot, and
-- is Available again. The receipt takes the job's WIP, as any receipt does;
-- a Standard item comes back at standard, and the rest stays in WIP for the
-- close. Every other job receives as before.
--
-- Forked from 20261202123102_job-ledger-rows-on-the-company-day.sql (the live
-- definition), with the rework branches added.
CREATE OR REPLACE FUNCTION util.receive_job_output(p_job_id text, p_quantity_complete numeric, p_storage_unit_id text, p_location_id text, p_company_id text, p_user_id text, p_worked_unit_ids text[])
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_item_id TEXT;
  -- A rework job receives the units it took from stock (jobReworkUnit).
  v_rework BOOLEAN := false;
  v_rework_entity_ids TEXT[] := '{}';
  v_rework_quantities NUMERIC[] := '{}';
  v_rework_activity_id TEXT;
  v_rework_index INTEGER;
  v_standard_cost NUMERIC;
  v_item_tracking_type "itemTrackingType";
  v_cogs_account TEXT;
  v_sales_order_line_id TEXT;
  v_line_quantity_complete NUMERIC;
  v_job_company_id TEXT;
  v_prior_quantity_received NUMERIC;
  v_quantity_received_to_inventory NUMERIC;
  v_hold_units BOOLEAN := false;
  v_unidentified_prior NUMERIC;
  v_prior_other_units INTEGER;
  v_anonymous_quantity NUMERIC;
  v_named_only BOOLEAN := false;
  v_blocked_unit_ids TEXT[] := '{}';
  v_held_quantity NUMERIC;
  v_receivable_quantity NUMERIC;
  v_job_id_readable TEXT;
  v_job_make_method RECORD;
  v_tracked_entity RECORD;
  v_posting_status "journalEntryStatus";
  v_company_group_id TEXT;
  v_raw_materials_account TEXT;
  v_finished_goods_account TEXT;
  v_item_inventory_account TEXT;
  v_item_inventory_description TEXT;
  v_wip_account TEXT;
  v_labor_absorption_account TEXT;
  v_overhead_absorption_account TEXT;
  v_dimension_item_posting_group TEXT;
  v_dimension_item TEXT;
  v_dimension_location TEXT;
  v_dimension_cost_center TEXT;
  v_dimension_employee TEXT;
  v_event RECORD;
  v_duration_hours NUMERIC;
  v_rate NUMERIC;
  v_labor_cost NUMERIC;
  v_overhead_cost NUMERIC;
  v_event_reference TEXT;
  v_labor_journal_line_reference TEXT;
  v_labor_accounting_period_id TEXT;
  v_labor_journal_entry_id TEXT;
  v_labor_journal_id TEXT;
  v_labor_jl_id TEXT;
  v_accumulated_wip_cost NUMERIC;
  v_today DATE;
  v_journal_line_reference TEXT;
  v_accounting_period_id TEXT;
  v_journal_entry_id TEXT;
  v_journal_id TEXT;
  v_jl_ids TEXT[];
  v_new_per_unit_cost NUMERIC;
  v_costing_method TEXT;
  v_existing_unit_cost NUMERIC;
  v_item_posting_group_id TEXT;
  v_job_location_id TEXT;
  v_total_qty_on_hand NUMERIC;
  v_prior_qty NUMERIC;
  v_prior_value NUMERIC;
  v_new_unit_cost NUMERIC;
  v_serial_unit_ids TEXT[];
  v_issued_units_received NUMERIC := 0;
  v_units_taken INTEGER;
  v_seed_units_left NUMERIC := 0;
  v_units_without_row NUMERIC := 0;
  -- Merge: the units issued before the receipt, per stripe, so each stripe's
  -- Output layer leaves them out of its remaining quantity.
  v_stripe_issued_units NUMERIC[] := '{}';
  v_company_today DATE := company_today(p_company_id);
  v_job_asset_class_id TEXT;
  v_job_asset_id TEXT;
  v_asset_target TEXT;
  v_target_class RECORD;
  v_asset_ids TEXT[] := '{}';
  v_transfer_ids TEXT[] := '{}';
  v_asset_unit_ids TEXT[];
  v_split_done BOOLEAN := false;
  v_new_asset_id TEXT;
  v_transfer_id TEXT;
  v_per_unit_cost NUMERIC;
  v_activity_id TEXT;
  v_asset_class_id TEXT;
  v_journal_source_type "journalEntrySourceType" := 'Job Receipt';
  v_journal_document_type "journalLineDocumentType" := 'Job Receipt';
  v_journal_description TEXT;
  v_dimension_fixed_asset_class TEXT;
  i INTEGER;
  v_consume_to_project BOOLEAN;
  v_project_id TEXT;
  v_project_element_id TEXT;
  v_debit_account TEXT;
  v_dimension_project TEXT;
  v_dimension_project_element TEXT;
  v_capital_job BOOLEAN := FALSE;
  v_receive_to_project_stock BOOLEAN;
  v_output_project_id TEXT;
  v_planning_group_id TEXT;
  -- The stripes this completion receives into, in order: one stripe (the
  -- output project, or common stock) for every job but a grouped one.
  v_stripe_project_ids TEXT[];
  v_stripe_quantities NUMERIC[];
  v_stripe_peg_ids TEXT[];
  v_stripe_index INTEGER;
  v_unit_offset INTEGER;
  v_stripe_units INTEGER;
  v_ledger_id TEXT;
  v_layer_cost NUMERIC;
  v_layer_cost_left NUMERIC;
  v_job_status "jobStatus";
BEGIN
  PERFORM assert_company_access(p_company_id);

  -- Never let a NULL user reach NOT NULL audit columns; fall back to the job creator
  p_user_id := COALESCE(p_user_id, (SELECT "createdBy" FROM "job" WHERE id = p_job_id));

  -- Fetch job details. The row lock makes a concurrent completion wait and then
  -- read this completion's cumulative quantity, so both cannot compute the same
  -- receipt delta.
  SELECT "itemId", "quantityReceivedToInventory", "jobId", "locationId", "salesOrderLineId", "companyId",
         "fixedAssetClassId", "fixedAssetId", "consumeToProject", "projectId", "projectElementId",
         "receiveToProjectStock", "planningGroupId", status, "reworkFromStock"
  INTO STRICT v_item_id, v_prior_quantity_received, v_job_id_readable, v_job_location_id, v_sales_order_line_id, v_job_company_id,
              v_job_asset_class_id, v_job_asset_id, v_consume_to_project, v_project_id, v_project_element_id,
              v_receive_to_project_stock, v_planning_group_id, v_job_status, v_rework
  FROM "job"
  WHERE id = p_job_id
  FOR UPDATE;

  -- Receive to project stock: the output enters the stock stripe of the job's
  -- project, when that project has project stock. Every other job receives
  -- into common stock (NULL).
  IF COALESCE(v_receive_to_project_stock, FALSE) AND v_project_id IS NOT NULL THEN
    SELECT CASE WHEN "projectStock" THEN v_project_id END
    INTO v_output_project_id
    FROM "project"
    WHERE id = v_project_id
      AND "companyId" = p_company_id;
  END IF;

  -- SECURITY DEFINER bypasses RLS: bind the call to the job's own company so a
  -- caller can never complete another tenant's job or post into a mismatched
  -- company's ledger/journal.
  IF p_company_id IS NULL OR v_job_company_id IS DISTINCT FROM p_company_id THEN
    RAISE EXCEPTION 'Job % does not belong to company %', p_job_id, COALESCE(p_company_id, '<null>');
  END IF;

  -- A Closed job's WIP is written off and a Cancelled job's picks are
  -- returned: receiving into either would bring units in at no cost.
  IF v_job_status IN ('Closed', 'Cancelled') THEN
    RAISE EXCEPTION 'Job % is %, so it cannot be completed', v_job_id_readable, v_job_status;
  END IF;

  -- A caller that names no location receives into the job's own location. A
  -- bin of another location would split the units between two counts, so:
  --   * a storage unit the caller names must be at that location, else refused;
  --   * with none named, the job's own storage unit is used when it is at that
  --     location, and skipped when it is not (a stale default must not block
  --     the completion).
  -- A caller that names a location keeps its own storage unit choice: the job's
  -- storage unit belongs to the job's location.
  IF p_location_id IS NULL THEN
    p_location_id := v_job_location_id;
    IF p_storage_unit_id IS NULL THEN
      SELECT j."storageUnitId"
      INTO p_storage_unit_id
      FROM "job" j
      INNER JOIN "storageUnit" su
        ON su.id = j."storageUnitId"
        AND su."companyId" = p_company_id
        AND su."locationId" = v_job_location_id
      WHERE j.id = p_job_id
        AND j."companyId" = p_company_id;
    ELSIF NOT EXISTS (
      SELECT 1
      FROM "storageUnit"
      WHERE id = p_storage_unit_id
        AND "companyId" = p_company_id
        AND "locationId" = v_job_location_id
    ) THEN
      RAISE EXCEPTION 'Storage unit % is not at the location of job %', p_storage_unit_id, v_job_id_readable;
    END IF;
  END IF;

  -- Make to Asset: a job that targets a fixed asset class completes into one
  -- new asset per unit; a job attached to a Construction in Progress asset
  -- sweeps its cost onto that asset. Either way the units never enter stock.
  v_asset_target := CASE
    WHEN v_job_asset_id IS NOT NULL THEN 'asset'
    WHEN v_job_asset_class_id IS NOT NULL THEN 'class'
  END;

  IF v_asset_target IS NOT NULL AND v_sales_order_line_id IS NOT NULL THEN
    RAISE EXCEPTION 'A job linked to a sales order line cannot complete to a fixed asset';
  END IF;

  -- Consume to project: the job's material, labor and overhead were charged to
  -- the project as they were incurred, so its output never enters stock or WIP.
  -- Nothing is left to sweep onto an asset.
  IF v_consume_to_project AND v_asset_target IS NOT NULL THEN
    RAISE EXCEPTION 'A job that consumes to a project cannot complete to a fixed asset';
  END IF;

  -- Non-Inventory items (services) never enter inventory
  SELECT "itemTrackingType"
  INTO v_item_tracking_type
  FROM "item"
  WHERE id = v_item_id
    AND "companyId" = p_company_id;

  -- A job that targets a class makes new assets, and every one of them is a
  -- fleet unit that rental, return to inventory and capitalization follow by
  -- its serial. So the item must be serialized, whatever the quantity.
  IF v_asset_target = 'class'
     AND v_item_tracking_type IS DISTINCT FROM 'Serial' THEN
    RAISE EXCEPTION 'A job that completes to a fixed asset class needs a serialized item';
  END IF;

  -- A sweep onto an asset under construction makes no new unit, so an
  -- unserialized item is fine there, but only as a single unit: an untracked
  -- or batch quantity cannot be told apart.
  IF v_asset_target = 'asset'
     AND v_item_tracking_type IS DISTINCT FROM 'Serial'
     AND COALESCE(p_quantity_complete, 0) <> 1 THEN
    RAISE EXCEPTION 'Make to Asset needs a serialized item or a quantity of one';
  END IF;

  -- A stocked item completed at zero marks the job Completed, receives nothing
  -- and backflushes nothing. Refuse it at the one function every completion path
  -- crosses (ERP complete route, API/MCP, sync_finish_job_operation).
  IF v_item_tracking_type IS DISTINCT FROM 'Non-Inventory'
     AND COALESCE(p_quantity_complete, 0) <= 0 THEN
    RAISE EXCEPTION 'Quantity completed must be greater than 0 for job %', v_job_id_readable;
  END IF;

  -- Delta for this completion: drives the itemLedger/costLedger quantities and
  -- the WIP-discharge journal. The job column itself stores the CUMULATIVE
  -- quantity (get_inventory_quantities computes on-production supply as
  -- production + scrap - received - shipped, which requires cumulative).
  v_quantity_received_to_inventory := p_quantity_complete - COALESCE(v_prior_quantity_received, 0);

  -- A rework job receives the units it issued that are not yet received or
  -- scrapped, whatever quantity the completion names.
  IF v_rework THEN
    SELECT COALESCE(SUM("quantityIssued" - "quantityReceived" - "quantityScrapped"), 0)
    INTO v_quantity_received_to_inventory
    FROM "jobReworkUnit"
    WHERE "jobId" = p_job_id AND "companyId" = p_company_id;
  END IF;

  -- Fetch jobMakeMethod for the top-level (no parentMaterialId)
  SELECT *
  INTO STRICT v_job_make_method
  FROM "jobMakeMethod"
  WHERE "jobId" = p_job_id
    AND "parentMaterialId" IS NULL;

  -- Serial units are received one tracked entity at a time, so a fractional
  -- quantity cannot be honoured; it would be stored on the job and rounded by
  -- the receipt.
  IF v_job_make_method."requiresSerialTracking"
     AND p_quantity_complete <> trunc(p_quantity_complete) THEN
    RAISE EXCEPTION 'Quantity completed must be a whole number for serial-tracked job %', v_job_id_readable;
  END IF;

  -- A completion receives eligible serials only. Closing an issue releases
  -- an accepted serial. Scrap and Return to Supplier exclude that serial
  -- from subsequent receipts while the company uses quality holds. Finishing an
  -- operation by hand, the ERP's Complete and a batch completion name no unit,
  -- so this is where a unit on hold is kept out of stock.
  IF v_job_make_method."requiresSerialTracking" AND NOT v_rework THEN
    SELECT COALESCE(cs."holdUnitsWithOpenIssues", false)
    INTO v_hold_units
    FROM "companySettings" cs
    WHERE cs.id = p_company_id;
    v_hold_units := COALESCE(v_hold_units, false);

    IF v_hold_units OR p_worked_unit_ids IS NOT NULL THEN
      -- Quality's disposition posting locks the affected units. Wait for any
      -- such posting, then read issue state in a new statement. Keep the ids
      -- from that snapshot for the cap, seed splitting and both receipt paths.
      PERFORM te.id FROM "trackedEntity" te
      WHERE te."companyId" = p_company_id AND te.attributes->>'Job Make Method' = v_job_make_method.id
      ORDER BY te.id FOR UPDATE;

      v_blocked_unit_ids := ARRAY(
        SELECT DISTINCT te.id FROM "trackedEntity" te JOIN "unitQualityHold" h
          ON h."trackedEntityId" = te.id AND h."companyId" = te."companyId"
        WHERE te."companyId" = p_company_id AND te.attributes->>'Job Make Method' = v_job_make_method.id
      );

      IF p_worked_unit_ids IS NOT NULL THEN
        -- A multi-unit receipt on a seed identifies one row. Its remaining
        -- quantity has already been received, but cannot be tied to a serial.
        SELECT GREATEST(COALESCE(v_prior_quantity_received, 0) - count(*), 0),
               count(*) FILTER (WHERE NOT (prior.unit_id = ANY(p_worked_unit_ids)))
        INTO v_unidentified_prior, v_prior_other_units
        FROM util.received_job_serials(p_job_id, p_company_id) prior(unit_id);

        -- Receipts of other serials cover anonymous work. Apply any grouped
        -- prior quantity to the remaining anonymous slots before named units.
        v_anonymous_quantity := GREATEST(p_quantity_complete - cardinality(p_worked_unit_ids) - v_prior_other_units, 0);
        v_named_only := v_anonymous_quantity <= v_unidentified_prior;

        -- A named completion receives the worked serials not received yet.
        -- An ineligible named serial does not create an anonymous slot.
        SELECT count(*) FILTER (WHERE NOT (te.id = ANY(v_blocked_unit_ids))),
               count(*) FILTER (WHERE te.id = ANY(v_blocked_unit_ids))
        INTO v_receivable_quantity, v_held_quantity
        FROM "trackedEntity" te
        WHERE te."companyId" = p_company_id
          AND te.attributes->>'Job Make Method' = v_job_make_method.id
          AND te.id = ANY(p_worked_unit_ids)
          AND te.quantity = 1
          AND NOT EXISTS (
            SELECT 1 FROM util.received_job_serials(p_job_id, p_company_id) prior(unit_id)
            WHERE prior.unit_id = te.id
          )
          -- A held unit still explains the shortfall after Quality marks it
          -- Rejected. Only the receivable count requires an eligible status.
          AND (te.id = ANY(v_blocked_unit_ids) OR CASE WHEN v_asset_target IS NULL THEN
                te.status NOT IN ('Consumed', 'Rejected', 'Scrapped') OR (
                  te.status = 'Consumed' AND EXISTS (
                    SELECT 1 FROM "itemLedger" il
                    WHERE il."trackedEntityId" = te.id AND il."companyId" = p_company_id AND il.quantity < 0
                  )
                )
              ELSE te.status NOT IN ('Consumed', 'Rejected', 'Scrapped') AND NOT (te.attributes ? 'Fixed Asset')
              END);

        v_quantity_received_to_inventory := GREATEST(v_receivable_quantity + v_anonymous_quantity - v_unidentified_prior, 0);
        p_quantity_complete := COALESCE(v_prior_quantity_received, 0) + v_quantity_received_to_inventory;
        IF v_quantity_received_to_inventory = 0 AND v_held_quantity > 0 AND
           v_receivable_quantity + v_anonymous_quantity + v_held_quantity > v_unidentified_prior THEN
          RAISE EXCEPTION 'Job % has no unit to receive: % unit(s) are blocked by a quality issue',
            v_job_id_readable, v_held_quantity;
        END IF;
      END IF;

      IF NOT v_named_only AND cardinality(v_blocked_unit_ids) > 0 THEN
        -- Count actual remaining units. A multi-unit seed may have been
        -- partly received, a replacement may exceed the original unit count,
        -- and inspection may have rejected a peer with no linked NCR. The
        -- Complete dialog reads the same capacity from the preview state.
        SELECT c.held, c.receivable
        INTO v_held_quantity, v_receivable_quantity
        FROM util.job_serial_receipt_capacity(
          p_job_id, p_company_id, v_job_make_method.id, v_item_id, v_asset_target, v_blocked_unit_ids
        ) c;

        IF v_held_quantity > 0 THEN
          p_quantity_complete := LEAST(p_quantity_complete, COALESCE(v_prior_quantity_received, 0) + v_receivable_quantity);
          v_quantity_received_to_inventory := p_quantity_complete - COALESCE(v_prior_quantity_received, 0);
          IF v_quantity_received_to_inventory = 0 AND v_receivable_quantity = 0 THEN
            RAISE EXCEPTION 'Job % has no unit to receive: % unit(s) are blocked by a quality issue',
              v_job_id_readable, v_held_quantity;
          END IF;
        END IF;
      END IF;
    END IF;
  END IF;

  -- The quantity is cumulative, so a stocked job cannot be completed at less than
  -- it has already received: the negative delta would post a negative receipt,
  -- cost layer and WIP journal. Received stock is corrected through inventory
  -- adjustments, not by re-completing the job. Non-Inventory jobs never receive.
  IF v_item_tracking_type IS DISTINCT FROM 'Non-Inventory'
     AND p_quantity_complete < COALESCE(v_prior_quantity_received, 0) THEN
    RAISE EXCEPTION 'Quantity completed cannot be lower than the % already received for job %',
      COALESCE(v_prior_quantity_received, 0), v_job_id_readable;
  END IF;

  -- Update job status. quantityReceivedToInventory is CUMULATIVE (not the
  -- delta): re-completions previously overwrote it with the delta, corrupting
  -- get_inventory_quantities' on-production supply math. Non-Inventory items
  -- never receive to inventory, so their value is left unchanged. Neither does
  -- the output of a consume-to-project job.
  UPDATE "job"
  SET status = 'Completed',
      "completedDate" = NOW(),
      "quantityComplete" = p_quantity_complete,
      "quantityReceivedToInventory" = CASE
        WHEN v_item_tracking_type = 'Non-Inventory' OR v_consume_to_project THEN v_prior_quantity_received
        WHEN v_rework THEN COALESCE(v_prior_quantity_received, 0) + v_quantity_received_to_inventory
        ELSE p_quantity_complete
      END,
      "updatedAt" = NOW(),
      "updatedBy" = p_user_id
  WHERE id = p_job_id;

  -- Make to Asset: the newly completed units leave the job as fixed assets
  -- instead of stock. Assets and their transfers are created at cost 0 here and
  -- priced once the WIP journal exists below; with accounting disabled they stay
  -- at 0, the same posture as registering an asset with accounting off.
  IF v_asset_target IS NOT NULL AND v_quantity_received_to_inventory > 0 THEN
    IF v_asset_target = 'class' THEN
      SELECT fac.*
      INTO STRICT v_target_class
      FROM "fixedAssetClass" fac
      WHERE fac.id = v_job_asset_class_id
        AND fac."companyId" = p_company_id;
    ELSE
      SELECT fac.*
      INTO STRICT v_target_class
      FROM "fixedAsset" fa
      JOIN "fixedAssetClass" fac ON fac.id = fa."fixedAssetClassId"
      WHERE fa.id = v_job_asset_id
        AND fa."companyId" = p_company_id;

      -- Only a Construction in Progress asset accumulates cost; sweeping WIP
      -- onto a live, depreciating asset would restate its basis.
      IF NOT v_target_class."isConstructionInProgress" THEN
        RAISE EXCEPTION 'Job % targets fixed asset % which is not in a Construction in Progress class',
          v_job_id_readable, v_job_asset_id;
      END IF;
    END IF;
    v_asset_class_id := v_target_class.id;

    IF v_job_make_method."requiresSerialTracking" THEN
      -- The same unit order as a receipt: shop-floor-finished units first, then
      -- by serial number. A unit already turned into an asset is never taken
      -- twice (it is Consumed and carries the asset id).
      --
      -- Units still on the job's unsplit seed (a deferred serial number timing)
      -- are split off and the units picked again, then the units taken are
      -- numbered: the completion is their first touch.
      LOOP
        v_asset_unit_ids := ARRAY(
          SELECT te.id
          FROM "trackedEntity" te
          WHERE te.attributes->>'Job Make Method' = v_job_make_method.id
            AND te."companyId" = p_company_id
            AND te.status NOT IN ('Consumed', 'Rejected', 'Scrapped')
            AND te.quantity = 1
            AND NOT (te.attributes ? 'Fixed Asset')
            AND NOT (te.id = ANY(v_blocked_unit_ids))
            AND (NOT v_named_only OR te.id = ANY(p_worked_unit_ids))
          ORDER BY
            (te.id = ANY(p_worked_unit_ids)) DESC,
            CASE te.status WHEN 'Available' THEN 0 WHEN 'Reserved' THEN 1 ELSE 2 END,
            te."readableId" NULLS LAST,
            te."createdAt",
            te.id
          FOR UPDATE OF te
        );
        EXIT WHEN v_named_only OR v_split_done
          OR COALESCE(array_length(v_asset_unit_ids, 1), 0) >= v_quantity_received_to_inventory;
        v_split_done := true;
        EXIT WHEN util.split_receivable_serial_units(
          p_job_id, v_job_make_method.id, p_company_id,
          v_quantity_received_to_inventory::INTEGER - COALESCE(array_length(v_asset_unit_ids, 1), 0), v_blocked_unit_ids
        ) = 0;
      END LOOP;

      IF COALESCE(array_length(v_asset_unit_ids, 1), 0) < v_quantity_received_to_inventory THEN
        RAISE EXCEPTION 'Job % has % serial unit(s) left to capitalize, fewer than the % being completed',
          v_job_id_readable, COALESCE(array_length(v_asset_unit_ids, 1), 0), v_quantity_received_to_inventory;
      END IF;

      v_asset_unit_ids := v_asset_unit_ids[1:v_quantity_received_to_inventory::INTEGER];
      PERFORM number_serial_units_for_receipt(
        v_asset_unit_ids, v_item_id, p_company_id, v_job_location_id
      );
    ELSE
      -- A class target makes one asset per serial unit. A job created before
      -- its item was serialized has no units to follow, and would otherwise
      -- make ONE asset for the whole quantity.
      IF v_asset_target = 'class' THEN
        RAISE EXCEPTION 'Job % does not track serial numbers, so it cannot complete to a fixed asset class',
          v_job_id_readable;
      END IF;
      -- One untracked or batch unit swept onto an asset under construction; the
      -- guard above holds the quantity at 1.
      v_asset_unit_ids := ARRAY[NULL::TEXT];
    END IF;

    FOR i IN 1..array_length(v_asset_unit_ids, 1) LOOP
      IF v_asset_target = 'class' THEN
        INSERT INTO "fixedAsset" (
          "fixedAssetId", "fixedAssetClassId", name, "serialNumber",
          "itemId", "trackedEntityId", quantity, status,
          "depreciationMethod", "usefulLifeMonths", "residualValuePercent",
          "acquisitionCost", "acquisitionDate", "depreciationStartDate",
          "locationId", "companyId", "createdBy"
        )
        SELECT
          get_next_sequence('fixedAsset', p_company_id), v_job_asset_class_id,
          it.name || ' ' || COALESCE(te."readableId", v_job_id_readable), te."readableId",
          v_item_id, v_asset_unit_ids[i], 1,
          CASE WHEN v_target_class."isConstructionInProgress" THEN 'Under Construction' ELSE 'Active' END::"fixedAssetStatus",
          v_target_class."depreciationMethod", v_target_class."usefulLifeMonths", v_target_class."residualValuePercent",
          0, v_company_today, v_company_today,
          v_job_location_id, p_company_id, p_user_id
        FROM "item" it
        LEFT JOIN "trackedEntity" te ON te.id = v_asset_unit_ids[i]
        WHERE it.id = v_item_id
        RETURNING id INTO v_new_asset_id;

        INSERT INTO "fixedAssetTransfer" (
          "transferId", type, "sourceType", "fixedAssetId", "itemId", "trackedEntityId",
          "jobId", "locationId", quantity, "transferDate", amount, status,
          "postedAt", "postedBy", "companyId", "createdBy"
        ) VALUES (
          get_next_sequence('fixedAssetTransfer', p_company_id), 'Capitalization', 'Job',
          v_new_asset_id, v_item_id, v_asset_unit_ids[i],
          p_job_id, v_job_location_id, 1, v_company_today, 0, 'Posted',
          NOW(), p_user_id, p_company_id, p_user_id
        )
        RETURNING id INTO v_transfer_id;

        v_asset_ids := v_asset_ids || v_new_asset_id;
        v_transfer_ids := v_transfer_ids || v_transfer_id;
      ELSE
        v_new_asset_id := v_job_asset_id;
      END IF;

      -- The unit is consumed into the asset: it is no longer stock, and the
      -- asset id on its attributes is how the fleet finds it again.
      IF v_asset_unit_ids[i] IS NOT NULL THEN
        UPDATE "trackedEntity"
        SET status = 'Consumed',
            attributes = COALESCE(attributes, '{}'::jsonb) || jsonb_build_object('Fixed Asset', v_new_asset_id)
        WHERE id = v_asset_unit_ids[i];

        INSERT INTO "trackedActivity" (
          type, "sourceDocument", "sourceDocumentId", "sourceDocumentReadableId",
          attributes, "companyId", "createdBy"
        )
        SELECT
          'Capitalize', 'Fixed Asset', fa.id, fa."fixedAssetId",
          jsonb_build_object('Fixed Asset', fa.id, 'Job', p_job_id), p_company_id, p_user_id
        FROM "fixedAsset" fa
        WHERE fa.id = v_new_asset_id
        RETURNING id INTO v_activity_id;

        INSERT INTO "trackedActivityInput" (
          "trackedActivityId", "trackedEntityId", quantity, "companyId", "createdBy"
        ) VALUES (
          v_activity_id, v_asset_unit_ids[i], 1, p_company_id, p_user_id
        );
      END IF;
    END LOOP;
  END IF;

  -- Complete the quantities behind the status: raise the terminal operations so
  -- the routing agrees with a Completed job, and refuse a serial job whose units
  -- still need serial numbers.
  --
  -- AFTER the status flip, never before. Closing an operation fires
  -- sync_finish_job_operation, which re-enters this function for a job in
  -- Ready/In Progress/Paused. Being a BEFORE row trigger it runs mid-statement,
  -- so it reads the operation's OLD quantityComplete (still 0 on a desk
  -- completion), falls back to the job's planned quantity and receives a second
  -- time — while this call's own receipt delta was computed further up, before
  -- any of it happened. With the job already Completed the interceptor's status
  -- gate returns early, so the operations close without a second receipt.
  PERFORM complete_job_remaining_quantities(p_job_id, p_quantity_complete, p_user_id);

  -- Services never ship, so job completion is the fulfillment event: advance
  -- the linked sales-order line the way post-shipment does for physical lines.
  -- Lives HERE (not in app code) because completion has multiple entry points —
  -- the ERP complete route AND the sync_finish_job_operation interceptor that
  -- auto-completes when the last operation finishes. Recomputed from ALL jobs
  -- on the line, so it is idempotent and lot-split safe. Runs before the
  -- accounting-enabled / zero-WIP early returns.
  -- NARROWED: only genuine Service lines (salesOrderLineType = 'Service') fulfill
  -- by completion. They never receive a shipment line (the `create` edge fn skips
  -- salesOrderLineType='Service'), so completion is their only fulfillment event.
  -- A Non-Inventory *Part* (or Material/Tool/etc.) still ships via post-shipment and
  -- must NOT be auto-fulfilled here — that was marking SO lines "Shipped" with no shipment.
  IF v_item_tracking_type = 'Non-Inventory' AND v_sales_order_line_id IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM "salesOrderLine" sol
       WHERE sol.id = v_sales_order_line_id
         AND sol."companyId" = p_company_id
         AND sol."salesOrderLineType" = 'Service'
     ) THEN
    SELECT COALESCE(SUM("quantityComplete"), 0)
    INTO v_line_quantity_complete
    FROM "job"
    WHERE "salesOrderLineId" = v_sales_order_line_id
      AND "companyId" = p_company_id
      AND status != 'Cancelled';

    UPDATE "salesOrderLine" sol
    SET "quantitySent" = v_line_quantity_complete,
        "sentComplete" = (COALESCE(sol."saleQuantity", 0) > 0 AND v_line_quantity_complete >= sol."saleQuantity"),
        "sentDate" = CASE
          WHEN COALESCE(sol."saleQuantity", 0) > 0
            AND v_line_quantity_complete >= sol."saleQuantity"
            AND sol."sentDate" IS NULL
          THEN v_company_today
          ELSE sol."sentDate"
        END,
        "updatedBy" = p_user_id,
        "updatedAt" = NOW()
    WHERE sol.id = v_sales_order_line_id
      AND sol."companyId" = p_company_id;
  END IF;

  -- Insert itemLedger entries based on tracking type.
  -- Non-Inventory items (services) never enter inventory, and a re-completion at
  -- the quantity already received has nothing new to receive. The output of a
  -- consume-to-project job is consumed by the project, so it is never received.
  IF v_item_tracking_type IS DISTINCT FROM 'Non-Inventory'
     AND v_asset_target IS NULL
     AND NOT v_consume_to_project
     AND v_quantity_received_to_inventory > 0 THEN
  IF v_rework THEN
    -- Each unit comes back to the place it was issued from, as the same
    -- serial or lot. A tracked unit is Available again, with a "Rework
    -- Receipt" activity that gives it as output.
    SELECT COALESCE(array_agg(u."trackedEntityId" ORDER BY u.id), '{}'),
           COALESCE(array_agg(u."quantityIssued" - u."quantityReceived" - u."quantityScrapped" ORDER BY u.id), '{}')
    INTO v_rework_entity_ids, v_rework_quantities
    FROM "jobReworkUnit" u
    WHERE u."jobId" = p_job_id AND u."companyId" = p_company_id
      AND u."quantityIssued" - u."quantityReceived" - u."quantityScrapped" > 0;

    INSERT INTO "itemLedger" (
      "postingDate", "entryType", "documentType", "documentId", "companyId",
      "itemId", quantity, "locationId", "storageUnitId", "trackedEntityId", "createdBy"
    )
    SELECT v_company_today, 'Assembly Output', 'Job Receipt', p_job_id, p_company_id,
           v_item_id, u."quantityIssued" - u."quantityReceived" - u."quantityScrapped",
           u."locationId", u."storageUnitId", u."trackedEntityId", p_user_id
    FROM "jobReworkUnit" u
    WHERE u."jobId" = p_job_id AND u."companyId" = p_company_id
      AND u."quantityIssued" - u."quantityReceived" - u."quantityScrapped" > 0
    ORDER BY u.id;

    UPDATE "trackedEntity"
    SET status = 'Available'
    WHERE id = ANY(v_rework_entity_ids)
      AND "companyId" = p_company_id
      AND status = 'Consumed';

    IF EXISTS (SELECT 1 FROM unnest(v_rework_entity_ids) AS e(id) WHERE e.id IS NOT NULL) THEN
      INSERT INTO "trackedActivity" (
        type, "sourceDocument", "sourceDocumentId", "sourceDocumentReadableId",
        attributes, "companyId", "createdBy"
      ) VALUES (
        'Rework Receipt', 'Job', p_job_id, v_job_id_readable,
        jsonb_build_object('Job', p_job_id, 'Employee', p_user_id),
        p_company_id, p_user_id
      )
      RETURNING id INTO v_rework_activity_id;

      INSERT INTO "trackedActivityOutput" (
        "trackedActivityId", "trackedEntityId", quantity, "companyId", "createdBy"
      )
      SELECT v_rework_activity_id, received.id, received.quantity, p_company_id, p_user_id
      FROM unnest(v_rework_entity_ids, v_rework_quantities) AS received(id, quantity)
      WHERE received.id IS NOT NULL;
    END IF;

    UPDATE "jobReworkUnit"
    SET "quantityReceived" = "quantityIssued" - "quantityScrapped",
        "updatedBy" = p_user_id,
        "updatedAt" = NOW()
    WHERE "jobId" = p_job_id AND "companyId" = p_company_id
      AND "quantityIssued" - "quantityReceived" - "quantityScrapped" > 0;
  ELSE
  -- One stripe for every job but a grouped one: the output project (Receive
  -- to project stock) or common stock, with the whole delta.
  v_stripe_project_ids := ARRAY[v_output_project_id]::TEXT[];
  v_stripe_quantities := ARRAY[v_quantity_received_to_inventory]::NUMERIC[];
  v_stripe_peg_ids := ARRAY[NULL]::TEXT[];

  -- A job made for a planning group (Projects Phase 3) receives into its
  -- members' stripes by its pegs: harden_pegs_for_supply, the one peg split
  -- rule, turns the pegs it covers Hard and returns one row per stripe; the
  -- last row is the excess under the group's excess rule.
  IF v_planning_group_id IS NOT NULL THEN
    SELECT array_agg(h."projectId" ORDER BY h.ord),
           array_agg(h."quantity" ORDER BY h.ord),
           array_agg(h."pegId" ORDER BY h.ord)
    INTO v_stripe_project_ids, v_stripe_quantities, v_stripe_peg_ids
    FROM harden_pegs_for_supply(
      p_company_id, p_user_id, 'Job', p_job_id, v_quantity_received_to_inventory
    ) WITH ORDINALITY AS h("projectId", "quantity", "pegId", ord);
  END IF;

  IF v_job_make_method."requiresBatchTracking" THEN
    SELECT *
    INTO v_tracked_entity
    FROM "trackedEntity"
    WHERE attributes->>'Job Make Method' = v_job_make_method.id
      AND "companyId" = p_company_id
      AND status != 'Consumed'
    ORDER BY "createdAt" DESC
    LIMIT 1;

    -- The job's own lot can already be Consumed by a lot MERGE: the batch
    -- completion prompt offers the merge before member jobs are received,
    -- and the merge is identity-only (it moves no unreceived stock). This
    -- job's receipt must then land on the merge's output lot — walk Merge
    -- activities from the job's lot to the terminal, still-live output.
    IF v_tracked_entity.id IS NULL THEN
      WITH RECURSIVE merge_walk(id) AS (
        SELECT te.id
        FROM "trackedEntity" te
        WHERE te.attributes->>'Job Make Method' = v_job_make_method.id
          AND te."companyId" = p_company_id
        UNION
        SELECT tao."trackedEntityId"
        FROM merge_walk
        JOIN "trackedActivityInput" tai
          ON tai."trackedEntityId" = merge_walk.id
         AND tai."companyId" = p_company_id
        JOIN "trackedActivity" ta
          ON ta.id = tai."trackedActivityId"
         AND ta."companyId" = p_company_id
         AND ta.type = 'Merge'
        JOIN "trackedActivityOutput" tao
          ON tao."trackedActivityId" = ta.id
         AND tao."companyId" = p_company_id
      )
      SELECT te.*
      INTO v_tracked_entity
      FROM merge_walk
      JOIN "trackedEntity" te ON te.id = merge_walk.id
      WHERE te.status != 'Consumed'
      ORDER BY te."createdAt" DESC
      LIMIT 1;
    END IF;

    IF v_tracked_entity.id IS NULL THEN
      RAISE EXCEPTION 'Tracked entity not found';
    END IF;

    -- A lot that spans 2 stripes gets 2 rows with the same tracked entity.
    FOR v_stripe_index IN 1..array_length(v_stripe_project_ids, 1) LOOP
      INSERT INTO "itemLedger" (
        "postingDate", "entryType", "documentType", "documentId", "companyId",
        "itemId", quantity, "locationId", "storageUnitId",
        "trackedEntityId", "projectId", "createdBy"
      ) VALUES (
        v_company_today, 'Assembly Output', 'Job Receipt', p_job_id, p_company_id,
        v_item_id, v_stripe_quantities[v_stripe_index], p_location_id, p_storage_unit_id,
        v_tracked_entity.id, v_stripe_project_ids[v_stripe_index], p_user_id
      )
      RETURNING id INTO v_ledger_id;

      IF v_stripe_peg_ids[v_stripe_index] IS NOT NULL THEN
        UPDATE "projectPeg" SET "itemLedgerId" = v_ledger_id
        WHERE id = v_stripe_peg_ids[v_stripe_index] AND "companyId" = p_company_id;
      END IF;
    END LOOP;

  ELSIF v_job_make_method."requiresSerialTracking" THEN
    -- Receive exactly the newly completed units: finished units first (Available
    -- on the shop floor, or already issued elsewhere), then by serial number. A
    -- unit this job already received is never received again, so re-completion
    -- cannot double-count. Rejected (failed inspection) and Scrapped units never
    -- enter stock. The candidates are locked so a concurrent completion cannot
    -- take the same units.
    --
    -- A finished unit can leave before its job is received: the MES issues it
    -- into another job (or a shipment takes it), which marks it Consumed and
    -- books it out of stock. It was still made here, so it is received too.
    -- Skipping it left the job short of units, and its last unit could never
    -- be completed. Only a unit that was booked out counts: receiving one that
    -- never left stock would add a unit that is not there.
    --
    -- Units still on the job's unsplit seed (a deferred serial number timing)
    -- are split off and the units picked again, then the units taken are
    -- numbered: the completion is their first touch.
    LOOP
      v_serial_unit_ids := ARRAY(
        SELECT te.id
        FROM "trackedEntity" te
        WHERE te.attributes->>'Job Make Method' = v_job_make_method.id
          AND te."companyId" = p_company_id
          AND (
            te.status NOT IN ('Consumed', 'Rejected', 'Scrapped')
            OR (
              te.status = 'Consumed'
              AND EXISTS (
                SELECT 1
                FROM "itemLedger" il
                WHERE il."trackedEntityId" = te.id
                  AND il."companyId" = p_company_id
                  AND il.quantity < 0
              )
            )
          )
          AND te.quantity = 1
          AND NOT EXISTS (
            SELECT 1
            FROM "itemLedger" il
            WHERE il."trackedEntityId" = te.id
              AND il."documentType" = 'Job Receipt'
              AND il."documentId" = p_job_id
          )
          AND NOT (te.id = ANY(v_blocked_unit_ids))
          AND (NOT v_named_only OR te.id = ANY(p_worked_unit_ids))
        ORDER BY
          (te.id = ANY(p_worked_unit_ids)) DESC,
          CASE te.status WHEN 'Available' THEN 0 WHEN 'Consumed' THEN 0 WHEN 'Reserved' THEN 1 ELSE 2 END,
          te."readableId" NULLS LAST,
          te."createdAt",
          te.id
        FOR UPDATE OF te
      );
      EXIT WHEN v_named_only OR v_split_done
        OR COALESCE(array_length(v_serial_unit_ids, 1), 0) >= v_quantity_received_to_inventory;
      v_split_done := true;
      EXIT WHEN util.split_receivable_serial_units(
        p_job_id, v_job_make_method.id, p_company_id,
        v_quantity_received_to_inventory::INTEGER - COALESCE(array_length(v_serial_unit_ids, 1), 0), v_blocked_unit_ids
      ) = 0;
    END LOOP;

    -- Short of single units: an item with no serial sequence is never split,
    -- so the units the shop floor has not touched are still on its seed (one
    -- entity holding several). The single units are received first, then the
    -- rest against that seed, the way the batch branch receives. Raising
    -- instead would abort the jobOperation UPDATE itself: completion also runs
    -- inside sync_finish_job_operation, a BEFORE trigger interceptor.
    v_units_taken := LEAST(
      COALESCE(array_length(v_serial_unit_ids, 1), 0),
      v_quantity_received_to_inventory::INTEGER
    );
    IF v_units_taken < v_quantity_received_to_inventory THEN
      SELECT *
      INTO v_tracked_entity
      FROM "trackedEntity" te
      WHERE te.attributes->>'Job Make Method' = v_job_make_method.id
        AND te."companyId" = p_company_id
        AND te.status NOT IN ('Consumed', 'Rejected', 'Scrapped')
        AND te.quantity > 1
        AND NOT v_named_only
        AND NOT (te.id = ANY(v_blocked_unit_ids))
      ORDER BY te."createdAt"
      LIMIT 1
      FOR UPDATE;

      -- The seed gives the units this job has not received from it, and the
      -- units no row holds yet (the job quantity was raised after the seed was
      -- made), as the sequence path creates them; a scrapped unit does not
      -- count: the job still owes it.
      IF v_tracked_entity.id IS NOT NULL THEN
        SELECT v_tracked_entity.quantity - COALESCE(SUM(il.quantity), 0)
        INTO v_seed_units_left
        FROM "itemLedger" il
        WHERE il."trackedEntityId" = v_tracked_entity.id
          AND il."companyId" = p_company_id
          AND il."documentType" = 'Job Receipt'
          AND il."documentId" = p_job_id;

        SELECT GREATEST(
          (SELECT j.quantity FROM "job" j WHERE j.id = p_job_id AND j."companyId" = p_company_id)
            - COALESCE(SUM(te.quantity), 0),
          0
        )
        INTO v_units_without_row
        FROM "trackedEntity" te
        WHERE te.attributes->>'Job Make Method' = v_job_make_method.id
          AND te."companyId" = p_company_id
          AND te.status <> 'Scrapped';
      END IF;

      -- Genuinely short of units (some scrapped, some already received) rather
      -- than un-numbered: receiving fewer than completed would leave the job's
      -- received quantity ahead of the ledger.
      IF v_tracked_entity.id IS NULL
        OR GREATEST(v_seed_units_left, 0) + v_units_without_row
          < v_quantity_received_to_inventory - v_units_taken THEN
        RAISE EXCEPTION 'Job % has % serial unit(s) left to receive, fewer than the % being completed',
          v_job_id_readable,
          COALESCE(array_length(v_serial_unit_ids, 1), 0)
            + GREATEST(v_seed_units_left, 0) + v_units_without_row,
          v_quantity_received_to_inventory;
      END IF;
    END IF;

    IF v_units_taken > 0 THEN
      PERFORM number_serial_units_for_receipt(
        v_serial_unit_ids[1:v_units_taken],
        v_item_id, p_company_id, v_job_location_id
      );

      -- The units take the stripes in order. Merge: only the v_units_taken
      -- single units; what they leave of a stripe is received against the seed
      -- below, in that stripe.
      v_unit_offset := 0;
      FOR v_stripe_index IN 1..array_length(v_stripe_project_ids, 1) LOOP
        v_stripe_units := LEAST(
          v_stripe_quantities[v_stripe_index]::INTEGER,
          v_units_taken - v_unit_offset
        );
        CONTINUE WHEN v_stripe_units <= 0;

        -- An issued unit is received where it was booked out, so its own
        -- movements net to nothing in that bin. Merge: and in that stripe —
        -- it takes the projectId of the row that booked it out, not the
        -- receipt's stripe, or one project would show the unit on hand while
        -- the stripe it left went negative.
        WITH inserted AS (
          INSERT INTO "itemLedger" (
            "postingDate", "entryType", "documentType", "documentId", "companyId",
            "itemId", quantity, "locationId", "storageUnitId",
            "trackedEntityId", "projectId", "createdBy"
          )
          SELECT
            v_company_today, 'Assembly Output', 'Job Receipt', p_job_id, p_company_id,
            v_item_id, 1,
            CASE WHEN issued.id IS NULL THEN p_location_id ELSE issued."locationId" END,
            CASE WHEN issued.id IS NULL THEN p_storage_unit_id ELSE issued."storageUnitId" END,
            te.id,
            CASE WHEN issued.id IS NULL THEN v_stripe_project_ids[v_stripe_index] ELSE issued."projectId" END,
            p_user_id
          FROM unnest(v_serial_unit_ids[v_unit_offset + 1:v_unit_offset + v_stripe_units]) AS unit_id
          JOIN "trackedEntity" te ON te.id = unit_id
          LEFT JOIN LATERAL (
            SELECT il.id, il."locationId", il."storageUnitId", il."projectId"
            FROM "itemLedger" il
            WHERE il."trackedEntityId" = te.id
              AND il."companyId" = p_company_id
              AND il.quantity < 0
              AND te.status = 'Consumed'
            ORDER BY il."createdAt" DESC
            LIMIT 1
          ) issued ON true
          RETURNING id
        )
        SELECT id INTO v_ledger_id FROM inserted LIMIT 1;

        SELECT COUNT(*)
        INTO v_issued_units_received
        FROM "trackedEntity"
        WHERE id = ANY(v_serial_unit_ids[v_unit_offset + 1:v_unit_offset + v_stripe_units])
          AND status = 'Consumed';
        v_stripe_issued_units[v_stripe_index] := v_issued_units_received;

        IF v_stripe_peg_ids[v_stripe_index] IS NOT NULL THEN
          UPDATE "projectPeg" SET "itemLedgerId" = v_ledger_id
          WHERE id = v_stripe_peg_ids[v_stripe_index] AND "companyId" = p_company_id;
        END IF;

        v_unit_offset := v_unit_offset + v_stripe_units;
      END LOOP;

      -- An issued unit stays Consumed: it is in the job it went to.
      UPDATE "trackedEntity"
      SET status = 'Available'
      WHERE id = ANY(v_serial_unit_ids[1:v_units_taken])
        AND status <> 'Consumed';
    END IF;

    IF v_units_taken < v_quantity_received_to_inventory THEN
      -- Merge: each stripe's rest (what its single units above did not cover)
      -- is received against the seed, in that stripe.
      v_unit_offset := 0;
      FOR v_stripe_index IN 1..array_length(v_stripe_project_ids, 1) LOOP
        v_stripe_units := LEAST(
          v_stripe_quantities[v_stripe_index]::INTEGER,
          GREATEST(v_units_taken - v_unit_offset, 0)
        );
        v_unit_offset := v_unit_offset + v_stripe_quantities[v_stripe_index]::INTEGER;
        CONTINUE WHEN v_stripe_quantities[v_stripe_index] - v_stripe_units <= 0;

        INSERT INTO "itemLedger" (
          "postingDate", "entryType", "documentType", "documentId", "companyId",
          "itemId", quantity, "locationId", "storageUnitId",
          "trackedEntityId", "projectId", "createdBy"
        ) VALUES (
          v_company_today, 'Assembly Output', 'Job Receipt', p_job_id, p_company_id,
          v_item_id, v_stripe_quantities[v_stripe_index] - v_stripe_units,
          p_location_id, p_storage_unit_id,
          v_tracked_entity.id, v_stripe_project_ids[v_stripe_index], p_user_id
        )
        RETURNING id INTO v_ledger_id;

        -- A stripe its single units already received keeps that receipt row.
        IF v_stripe_peg_ids[v_stripe_index] IS NOT NULL AND v_stripe_units = 0 THEN
          UPDATE "projectPeg" SET "itemLedgerId" = v_ledger_id
          WHERE id = v_stripe_peg_ids[v_stripe_index] AND "companyId" = p_company_id;
        END IF;
      END LOOP;

      -- The seed grows by the units no row held, so it holds what it received.
      UPDATE "trackedEntity"
      SET status = 'Available',
          quantity = quantity + GREATEST(
            v_quantity_received_to_inventory - v_units_taken
              - GREATEST(v_seed_units_left, 0),
            0
          )
      WHERE id = v_tracked_entity.id;
    END IF;

  ELSE
    FOR v_stripe_index IN 1..array_length(v_stripe_project_ids, 1) LOOP
      INSERT INTO "itemLedger" (
        "postingDate", "entryType", "documentType", "documentId", "companyId",
        "itemId", quantity, "locationId", "storageUnitId", "projectId", "createdBy"
      ) VALUES (
        v_company_today, 'Assembly Output', 'Job Receipt', p_job_id, p_company_id,
        v_item_id, v_stripe_quantities[v_stripe_index], p_location_id, p_storage_unit_id,
        v_stripe_project_ids[v_stripe_index], p_user_id
      )
      RETURNING id INTO v_ledger_id;

      IF v_stripe_peg_ids[v_stripe_index] IS NOT NULL THEN
        UPDATE "projectPeg" SET "itemLedgerId" = v_ledger_id
        WHERE id = v_stripe_peg_ids[v_stripe_index] AND "companyId" = p_company_id;
      END IF;
    END LOOP;
  END IF;
  END IF;
  END IF;

  -- Update pickMethod defaultStorageUnitId if needed. Never to a non-nettable
  -- (quarantine) unit: nobody chose it as the item's default bin.
  IF v_item_tracking_type IS DISTINCT FROM 'Non-Inventory' AND v_asset_target IS NULL AND NOT v_consume_to_project AND p_storage_unit_id IS NOT NULL AND p_location_id IS NOT NULL AND storage_unit_is_nettable(p_storage_unit_id) THEN
    IF NOT EXISTS (
      SELECT 1 FROM "itemLedger"
      WHERE "itemId" = v_item_id
        AND "locationId" = p_location_id
        AND "storageUnitId" IS NOT NULL
        AND "storageUnitId" != p_storage_unit_id
      LIMIT 1
    ) THEN
      IF EXISTS (
        SELECT 1 FROM "pickMethod"
        WHERE "itemId" = v_item_id AND "locationId" = p_location_id
      ) THEN
        UPDATE "pickMethod"
        SET "defaultStorageUnitId" = p_storage_unit_id,
            "updatedBy" = p_user_id,
            "updatedAt" = NOW()
        WHERE "itemId" = v_item_id
          AND "locationId" = p_location_id;
      ELSE
        INSERT INTO "pickMethod" (
          "itemId", "locationId", "defaultStorageUnitId",
          "companyId", "createdBy", "createdAt"
        ) VALUES (
          v_item_id, p_location_id, p_storage_unit_id,
          p_company_id, p_user_id, NOW()
        );
      END IF;
    END IF;
  END IF;

  -- Backflush unissued materials (delegated to shared function)
  PERFORM backflush_job_materials(p_job_id, p_quantity_complete, p_company_id, p_user_id);

  -- Every company posts; the accounting cutover decides the status
  -- (.ai/specs/2026-10-08-accounting-cutover.md section 1).
  v_posting_status := journal_posting_status(p_company_id);

  -- Fetch company group
  SELECT "companyGroupId"
  INTO STRICT v_company_group_id
  FROM company
  WHERE id = p_company_id;

  -- Fetch account defaults
  SELECT "rawMaterialsAccount", "finishedGoodsAccount", "workInProgressAccount", "laborAbsorptionAccount", "overheadAbsorptionAccount", "costOfGoodsSoldAccount"
  INTO STRICT v_raw_materials_account, v_finished_goods_account, v_wip_account, v_labor_absorption_account, v_overhead_absorption_account, v_cogs_account
  FROM "accountDefault"
  WHERE "companyId" = p_company_id;

  -- Resolve Raw Materials vs Finished Goods from the produced item:
  -- Buy → Raw Materials; Make / Buy and Make → Finished Goods.
  SELECT
    CASE WHEN i."replenishmentSystem" = 'Buy' THEN v_raw_materials_account ELSE v_finished_goods_account END,
    CASE WHEN i."replenishmentSystem" = 'Buy' THEN 'Raw Materials Account' ELSE 'Finished Goods Account' END
  INTO v_item_inventory_account, v_item_inventory_description
  FROM "item" i
  WHERE i."id" = v_item_id
    AND i."companyId" = p_company_id;

  -- Non-Inventory (Service): the produced output is never stocked, so completion
  -- relieves WIP straight to Cost of Goods Sold (Epicor "Make Direct" pattern).
  -- >>> REV-REC SEAM (spec .ai/specs/2026-07-04-revenue-recognition.md, issue #1048):
  -- when revenue recognition lands, Percent-of-Completion elements will gate THIS
  -- branch off and post COGS as-incurred in the recognition run instead. <<<
  IF v_item_tracking_type = 'Non-Inventory' THEN
    v_item_inventory_account := v_cogs_account;
    v_item_inventory_description := 'Cost of Goods Sold';
  END IF;

  -- Fetch dimension IDs
  SELECT
    MAX(CASE WHEN "entityType" = 'ItemPostingGroup' THEN id END),
    MAX(CASE WHEN "entityType" = 'Item' THEN "id" END),
    MAX(CASE WHEN "entityType" = 'Location' THEN id END),
    MAX(CASE WHEN "entityType" = 'CostCenter' THEN id END),
    MAX(CASE WHEN "entityType" = 'Employee' THEN id END),
    MAX(CASE WHEN "entityType" = 'FixedAssetClass' THEN id END),
    MAX(CASE WHEN "entityType" = 'Project' THEN id END),
    MAX(CASE WHEN "entityType" = 'ProjectElement' THEN id END)
  INTO v_dimension_item_posting_group, v_dimension_item, v_dimension_location,
       v_dimension_cost_center, v_dimension_employee, v_dimension_fixed_asset_class,
       v_dimension_project, v_dimension_project_element
  FROM dimension
  WHERE "companyGroupId" = v_company_group_id
    AND active = true
    AND "entityType" IN ('ItemPostingGroup', 'Item', 'Location', 'CostCenter', 'Employee', 'FixedAssetClass', 'Project', 'ProjectElement');

  -- A consume-to-project job charges its catch-up labor and overhead to the
  -- project account (the cost treatment) instead of WIP. A Statistical project
  -- has no account, and a consume-to-project job cannot charge one.
  -- A capital job (a Capitalize charge number, not consume-to-project, an
  -- asset under construction as its target) keeps WIP, which completion sweeps
  -- onto the asset. Its costs still write projectLedger rows, as issue and
  -- post-production-event do (loadJobProjectCharge, keepsWip).
  v_capital_job := v_project_id IS NOT NULL
    AND NOT COALESCE(v_consume_to_project, FALSE)
    AND v_job_asset_id IS NOT NULL
    AND project_cost_treatment(p_company_id, v_project_id, v_project_element_id, v_company_today) = 'Capitalize';

  v_debit_account := v_wip_account;
  IF v_consume_to_project THEN
    v_debit_account := project_posting_account(p_company_id, v_project_id, v_project_element_id, v_company_today);
    IF v_debit_account IS NULL THEN
      RAISE EXCEPTION 'Job % consumes to a Statistical project, which has no account to charge', v_job_id_readable;
    END IF;
    -- Only a capital job's completion sweep builds an asset: a job that consumed
    -- here would debit the asset account with no asset cost row.
    IF project_cost_treatment(p_company_id, v_project_id, v_project_element_id, v_company_today) = 'Capitalize' THEN
      RAISE EXCEPTION 'Job % consumes to a project that capitalizes this cost. A capital job builds its asset under construction, so it cannot consume to the project.', v_job_id_readable;
    END IF;
  END IF;

  -- Post unposted production events as labor/machine + overhead absorption JEs
  -- (mirrors post-production-event; this is the catch-up path for events that
  -- were never posted individually)
  FOR v_event IN
    SELECT
      pe.id,
      pe.duration,
      pe.type,
      pe."employeeId",
      wc."laborRate",
      wc."machineRate",
      wc."overheadRate"
    FROM "productionEvent" pe
    INNER JOIN "jobOperation" jo ON jo.id = pe."jobOperationId"
    INNER JOIN "workCenter" wc ON wc.id = pe."workCenterId"
    WHERE jo."jobId" = p_job_id
      AND pe."endTime" IS NOT NULL
      AND pe."postedToGL" = false
      AND pe.duration > 0
    ORDER BY pe.id
    -- Waits for a concurrent post-production-event, then skips the event if
    -- it posted it (the WHERE is re-checked on the committed row).
    FOR UPDATE OF pe
  LOOP
    v_duration_hours := v_event.duration::NUMERIC / 3600;
    v_rate := CASE
      WHEN v_event.type = 'Machine' THEN COALESCE(v_event."machineRate", 0)
      ELSE COALESCE(v_event."laborRate", 0)
    END;
    v_labor_cost := v_duration_hours * v_rate;
    v_overhead_cost := v_duration_hours * COALESCE(v_event."overheadRate", 0);
    v_event_reference := 'production-event:' || v_event.id;

    IF (v_labor_cost > 0 AND v_labor_absorption_account IS NOT NULL)
       OR (v_overhead_cost > 0 AND v_overhead_absorption_account IS NOT NULL) THEN
      v_labor_journal_line_reference := nanoid();

      -- Get current accounting period
      SELECT id INTO v_labor_accounting_period_id
      FROM "accountingPeriod"
      WHERE "companyId" = p_company_id
        AND "startDate" <= v_company_today
        AND "endDate" >= v_company_today
        AND status = 'Active'
      LIMIT 1;

      IF v_labor_accounting_period_id IS NULL AND v_posting_status = 'Posted' THEN
        UPDATE "accountingPeriod"
        SET status = 'Inactive'
        WHERE status = 'Active' AND "companyId" = p_company_id;

        UPDATE "accountingPeriod"
        SET status = 'Active'
        WHERE "companyId" = p_company_id
          AND "startDate" <= v_company_today
          AND "endDate" >= v_company_today
        RETURNING id INTO v_labor_accounting_period_id;

        IF v_labor_accounting_period_id IS NULL THEN
          INSERT INTO "accountingPeriod" (
            "startDate", "endDate", "companyId", status, "createdBy"
          ) VALUES (
            date_trunc('month', v_company_today)::DATE,
            (date_trunc('month', v_company_today) + INTERVAL '1 month' - INTERVAL '1 day')::DATE,
            p_company_id, 'Active', 'system'
          )
          RETURNING id INTO v_labor_accounting_period_id;
        END IF;
      END IF;

      -- A Provisional journal has no accounting period (spec section 1).
      IF v_posting_status <> 'Posted' THEN
        v_labor_accounting_period_id := NULL;
      END IF;

      v_labor_journal_entry_id := get_next_sequence('journalEntry', p_company_id);

      INSERT INTO journal (
        "journalEntryId", "accountingPeriodId", description,
        "postingDate", "companyId", "sourceType", status,
        "postedAt", "postedBy", "createdBy"
      ) VALUES (
        v_labor_journal_entry_id, v_labor_accounting_period_id,
        v_event.type || ' Time — Job ' || v_job_id_readable,
        v_company_today, p_company_id, 'Production Event', v_posting_status,
        NOW(), p_user_id, p_user_id
      )
      RETURNING id INTO v_labor_journal_id;

      IF v_labor_cost > 0 AND v_labor_absorption_account IS NOT NULL THEN
        -- DR WIP (labor/machine)
        INSERT INTO "journalLine" (
          "journalId", "accountId", description, amount, quantity,
          "documentType", "documentId", "documentLineReference",
          "journalLineReference", "companyId"
        ) VALUES (
          v_labor_journal_id, v_debit_account,
          CASE WHEN v_consume_to_project THEN 'Project Labor' ELSE 'WIP Account' END,
          v_labor_cost, 1,
          'Production Event', p_job_id, v_event_reference,
          v_labor_journal_line_reference, p_company_id
        )
        RETURNING id INTO v_labor_jl_id;

        -- Employee dimension on WIP line
        IF v_dimension_employee IS NOT NULL AND v_event."employeeId" IS NOT NULL THEN
          INSERT INTO "journalLineDimension" (
            "journalLineId", "dimensionId", "valueId", "companyId"
          ) VALUES (
            v_labor_jl_id, v_dimension_employee, v_event."employeeId", p_company_id
          );
        END IF;

        -- Item dimension on WIP line (the finished good this labor rolls into)
        IF v_dimension_item IS NOT NULL AND v_item_id IS NOT NULL THEN
          INSERT INTO "journalLineDimension" (
            "journalLineId", "dimensionId", "valueId", "companyId"
          ) VALUES (
            v_labor_jl_id, v_dimension_item, v_item_id, p_company_id
          );
        END IF;

        -- Project tags and the projectLedger row on the project debit
        -- (mirrors post-production-event)
        IF v_consume_to_project OR v_capital_job THEN
          IF v_dimension_project IS NOT NULL THEN
            INSERT INTO "journalLineDimension" (
              "journalLineId", "dimensionId", "valueId", "companyId"
            ) VALUES (
              v_labor_jl_id, v_dimension_project, v_project_id, p_company_id
            );
          END IF;
          IF v_dimension_project_element IS NOT NULL AND v_project_element_id IS NOT NULL THEN
            INSERT INTO "journalLineDimension" (
              "journalLineId", "dimensionId", "valueId", "companyId"
            ) VALUES (
              v_labor_jl_id, v_dimension_project_element, v_project_element_id, p_company_id
            );
          END IF;

          INSERT INTO "projectLedger" (
            "companyId", "projectId", "projectElementId", "postingDate", "costType",
            "documentType", "documentId", "jobId", "employeeId", "laborCategoryId", quantity, amount,
            "journalLineId", "createdBy"
          ) VALUES (
            p_company_id, v_project_id, v_project_element_id, v_company_today, CASE WHEN v_event.type = 'Machine' THEN 'Machine' ELSE 'Labor' END::"projectCostType",
            'Production Event', v_event.id, p_job_id, v_event."employeeId",
            -- A labor row bills by its category, as post-production-event stamps it.
            CASE WHEN v_event.type = 'Machine' THEN NULL ELSE (
              SELECT ej."laborCategoryId" FROM "employeeJob" ej
              WHERE ej."id" = v_event."employeeId" AND ej."companyId" = p_company_id
            ) END,
            ROUND(v_duration_hours, 5), ROUND(v_labor_cost, 5),
            v_labor_jl_id, p_user_id
          );
        END IF;

        -- CR Labor/Machine Absorption
        INSERT INTO "journalLine" (
          "journalId", "accountId", description, amount, quantity,
          "documentType", "documentId", "documentLineReference",
          "journalLineReference", "companyId"
        ) VALUES (
          v_labor_journal_id, v_labor_absorption_account, 'Labor/Machine Absorption',
          -v_labor_cost, 1,
          'Production Event', p_job_id, v_event_reference,
          v_labor_journal_line_reference, p_company_id
        )
        RETURNING id INTO v_labor_jl_id;

        -- Employee dimension on absorption line
        IF v_dimension_employee IS NOT NULL AND v_event."employeeId" IS NOT NULL THEN
          INSERT INTO "journalLineDimension" (
            "journalLineId", "dimensionId", "valueId", "companyId"
          ) VALUES (
            v_labor_jl_id, v_dimension_employee, v_event."employeeId", p_company_id
          );
        END IF;

        -- Item dimension on absorption line
        IF v_dimension_item IS NOT NULL AND v_item_id IS NOT NULL THEN
          INSERT INTO "journalLineDimension" (
            "journalLineId", "dimensionId", "valueId", "companyId"
          ) VALUES (
            v_labor_jl_id, v_dimension_item, v_item_id, p_company_id
          );
        END IF;
      END IF;

      IF v_overhead_cost > 0 AND v_overhead_absorption_account IS NOT NULL THEN
        -- DR WIP (overhead)
        INSERT INTO "journalLine" (
          "journalId", "accountId", description, amount, quantity,
          "documentType", "documentId", "documentLineReference",
          "journalLineReference", "companyId"
        ) VALUES (
          v_labor_journal_id, v_debit_account,
          CASE WHEN v_consume_to_project THEN 'Project Overhead' ELSE 'WIP Account (Overhead)' END,
          v_overhead_cost, 1,
          'Production Event', p_job_id, v_event_reference,
          v_labor_journal_line_reference, p_company_id
        )
        RETURNING id INTO v_labor_jl_id;

        -- Employee dimension on WIP overhead line
        IF v_dimension_employee IS NOT NULL AND v_event."employeeId" IS NOT NULL THEN
          INSERT INTO "journalLineDimension" (
            "journalLineId", "dimensionId", "valueId", "companyId"
          ) VALUES (
            v_labor_jl_id, v_dimension_employee, v_event."employeeId", p_company_id
          );
        END IF;

        -- Item dimension on WIP overhead line
        IF v_dimension_item IS NOT NULL AND v_item_id IS NOT NULL THEN
          INSERT INTO "journalLineDimension" (
            "journalLineId", "dimensionId", "valueId", "companyId"
          ) VALUES (
            v_labor_jl_id, v_dimension_item, v_item_id, p_company_id
          );
        END IF;

        -- Project tags and the projectLedger row on the project overhead debit
        IF v_consume_to_project OR v_capital_job THEN
          IF v_dimension_project IS NOT NULL THEN
            INSERT INTO "journalLineDimension" (
              "journalLineId", "dimensionId", "valueId", "companyId"
            ) VALUES (
              v_labor_jl_id, v_dimension_project, v_project_id, p_company_id
            );
          END IF;
          IF v_dimension_project_element IS NOT NULL AND v_project_element_id IS NOT NULL THEN
            INSERT INTO "journalLineDimension" (
              "journalLineId", "dimensionId", "valueId", "companyId"
            ) VALUES (
              v_labor_jl_id, v_dimension_project_element, v_project_element_id, p_company_id
            );
          END IF;

          INSERT INTO "projectLedger" (
            "companyId", "projectId", "projectElementId", "postingDate", "costType",
            "documentType", "documentId", "jobId", "employeeId", quantity, amount,
            "journalLineId", "createdBy"
          ) VALUES (
            p_company_id, v_project_id, v_project_element_id, v_company_today, 'Overhead'::"projectCostType",
            'Production Event', v_event.id, p_job_id, v_event."employeeId",
            ROUND(v_duration_hours, 5), ROUND(v_overhead_cost, 5),
            v_labor_jl_id, p_user_id
          );
        END IF;

        -- CR Overhead Absorption
        INSERT INTO "journalLine" (
          "journalId", "accountId", description, amount, quantity,
          "documentType", "documentId", "documentLineReference",
          "journalLineReference", "companyId"
        ) VALUES (
          v_labor_journal_id, v_overhead_absorption_account, 'Overhead Absorption',
          -v_overhead_cost, 1,
          'Production Event', p_job_id, v_event_reference,
          v_labor_journal_line_reference, p_company_id
        )
        RETURNING id INTO v_labor_jl_id;

        -- Employee dimension on overhead absorption line
        IF v_dimension_employee IS NOT NULL AND v_event."employeeId" IS NOT NULL THEN
          INSERT INTO "journalLineDimension" (
            "journalLineId", "dimensionId", "valueId", "companyId"
          ) VALUES (
            v_labor_jl_id, v_dimension_employee, v_event."employeeId", p_company_id
          );
        END IF;

        -- Item dimension on overhead absorption line
        IF v_dimension_item IS NOT NULL AND v_item_id IS NOT NULL THEN
          INSERT INTO "journalLineDimension" (
            "journalLineId", "dimensionId", "valueId", "companyId"
          ) VALUES (
            v_labor_jl_id, v_dimension_item, v_item_id, p_company_id
          );
        END IF;
      END IF;
    END IF;

    UPDATE "productionEvent"
    SET "postedToGL" = true
    WHERE id = v_event.id;
  END LOOP;

  -- Consume to project: every cost already sits on the project account, so
  -- there is no WIP to discharge, no output cost layer and no unit cost to
  -- update. The completed quantities were set above, as for Non-Inventory.
  IF v_consume_to_project THEN
    RETURN;
  END IF;

  -- A negative balance (a returned outside processing receipt) is not moved
  -- to finished goods; it stays in WIP for the close.
  v_accumulated_wip_cost := job_wip_balance(p_job_id, p_company_id);

  IF v_accumulated_wip_cost <= 0 THEN
    RETURN;
  END IF;

  -- A Standard item comes back at standard; the rest of the rework cost stays
  -- in WIP, and the close writes it to production variance.
  IF v_rework THEN
    SELECT "costingMethod", "standardCost"
    INTO v_costing_method, v_standard_cost
    FROM "itemCost"
    WHERE "itemId" = v_item_id AND "companyId" = p_company_id;

    IF v_costing_method = 'Standard' THEN
      v_accumulated_wip_cost := COALESCE(v_standard_cost, 0) * v_quantity_received_to_inventory;
    END IF;
  END IF;

  -- A stocked re-completion at the quantity already received has no units to
  -- carry this cost. The catch-up WIP above stays in WIP and is discharged with
  -- the next receipt; the per-unit cost below would otherwise divide by zero.
  IF v_item_tracking_type IS DISTINCT FROM 'Non-Inventory'
     AND v_quantity_received_to_inventory <= 0 THEN
    RETURN;
  END IF;

  -- Make to Asset: the swept WIP lands on the target class's asset account as
  -- an Asset Transfer journal. Both lines stay documented against the job so
  -- the WIP credit still nets this job's WIP to zero for a re-completion.
  IF v_asset_target IS NOT NULL THEN
    v_item_inventory_account := v_target_class."assetAccountId";
    v_item_inventory_description := 'Fixed Asset';
    v_journal_source_type := 'Asset Transfer';
    v_journal_document_type := 'Asset Transfer';
    v_journal_description := 'Job Completion to Fixed Asset ' || v_job_id_readable;
  ELSE
    v_journal_description := 'Job Completion ' || v_job_id_readable;
  END IF;

  v_today := v_company_today;
  v_journal_line_reference := nanoid();

  -- Get accounting period for WIP discharge
  SELECT id INTO v_accounting_period_id
  FROM "accountingPeriod"
  WHERE "companyId" = p_company_id
    AND "startDate" <= v_today
    AND "endDate" >= v_today
    AND status = 'Active'
  LIMIT 1;

  IF v_accounting_period_id IS NULL AND v_posting_status = 'Posted' THEN
    UPDATE "accountingPeriod"
    SET status = 'Inactive'
    WHERE status = 'Active' AND "companyId" = p_company_id;

    UPDATE "accountingPeriod"
    SET status = 'Active'
    WHERE "companyId" = p_company_id
      AND "startDate" <= v_today
      AND "endDate" >= v_today
    RETURNING id INTO v_accounting_period_id;

    IF v_accounting_period_id IS NULL THEN
      INSERT INTO "accountingPeriod" (
        "startDate", "endDate", "companyId", status, "createdBy"
      ) VALUES (
        date_trunc('month', v_today)::DATE,
        (date_trunc('month', v_today) + INTERVAL '1 month' - INTERVAL '1 day')::DATE,
        p_company_id, 'Active', 'system'
      )
      RETURNING id INTO v_accounting_period_id;
    END IF;
  END IF;

  -- A Provisional journal has no accounting period (spec section 1).
  IF v_posting_status <> 'Posted' THEN
    v_accounting_period_id := NULL;
  END IF;

  v_journal_entry_id := get_next_sequence('journalEntry', p_company_id);

  INSERT INTO journal (
    "journalEntryId", "accountingPeriodId", description,
    "postingDate", "companyId", "sourceType", status,
    "postedAt", "postedBy", "createdBy"
  ) VALUES (
    v_journal_entry_id, v_accounting_period_id,
    v_journal_description,
    v_today, p_company_id, v_journal_source_type, v_posting_status,
    NOW(), p_user_id, p_user_id
  )
  RETURNING id INTO v_journal_id;

  -- DR Inventory (Raw Materials or Finished Goods by item)
  INSERT INTO "journalLine" (
    "journalId", "accountId", description, amount, quantity,
    "documentType", "documentId", "documentLineReference",
    "journalLineReference", "companyId"
  ) VALUES (
    v_journal_id, v_item_inventory_account, v_item_inventory_description,
    v_accumulated_wip_cost, v_quantity_received_to_inventory,
    v_journal_document_type, p_job_id, 'job:' || p_job_id,
    v_journal_line_reference, p_company_id
  )
  RETURNING id INTO v_labor_jl_id;

  v_jl_ids := ARRAY[v_labor_jl_id];

  -- CR WIP
  INSERT INTO "journalLine" (
    "journalId", "accountId", description, amount, quantity,
    "documentType", "documentId", "documentLineReference",
    "journalLineReference", "companyId"
  ) VALUES (
    v_journal_id, v_wip_account, 'WIP Account',
    -v_accumulated_wip_cost, v_quantity_received_to_inventory,
    v_journal_document_type, p_job_id, 'job:' || p_job_id,
    v_journal_line_reference, p_company_id
  )
  RETURNING id INTO v_labor_jl_id;

  v_jl_ids := v_jl_ids || v_labor_jl_id;

  -- Write costLedger entry for finished good (skipped for Non-Inventory: no
  -- output layer exists for a service — its cost went straight to COGS above)
  -- One Output layer per stripe of the receipt rows above, each at the job's
  -- unit cost; the last stripe takes the rounding rest. The unit cost already
  -- carries the scrap cost, so scrap spreads over the stripes by quantity.
  -- A rework job: one Output layer per unit, by quantity; the last takes the
  -- rounding rest. A serial's layer names the serial, so its cost follows it.
  IF v_rework AND cardinality(v_rework_quantities) > 0 THEN
    v_layer_cost_left := v_accumulated_wip_cost;
    FOR v_rework_index IN 1..cardinality(v_rework_quantities) LOOP
      v_layer_cost := CASE
        WHEN v_rework_index = cardinality(v_rework_quantities) THEN v_layer_cost_left
        ELSE ROUND(v_accumulated_wip_cost * v_rework_quantities[v_rework_index] / v_quantity_received_to_inventory, 5)
      END;
      v_layer_cost_left := v_layer_cost_left - v_layer_cost;

      INSERT INTO "costLedger" (
        "postingDate", "itemLedgerType", "costLedgerType", adjustment,
        "documentType", "documentId", "itemId",
        quantity, cost, "remainingQuantity", "trackedEntityId", "companyId"
      ) VALUES (
        v_company_today, 'Output', 'Direct Cost', false,
        'Job Receipt', p_job_id, v_item_id,
        v_rework_quantities[v_rework_index], v_layer_cost,
        v_rework_quantities[v_rework_index],
        CASE WHEN v_item_tracking_type = 'Serial' THEN v_rework_entity_ids[v_rework_index] END,
        p_company_id
      );
    END LOOP;
  ELSIF v_item_tracking_type IS DISTINCT FROM 'Non-Inventory' AND v_asset_target IS NULL THEN
    v_layer_cost_left := v_accumulated_wip_cost;
    FOR v_stripe_index IN 1..array_length(v_stripe_project_ids, 1) LOOP
      v_layer_cost := CASE
        WHEN v_stripe_index = array_length(v_stripe_project_ids, 1) THEN v_layer_cost_left
        ELSE ROUND(v_accumulated_wip_cost * v_stripe_quantities[v_stripe_index] / v_quantity_received_to_inventory, 5)
      END;
      v_layer_cost_left := v_layer_cost_left - v_layer_cost;

      INSERT INTO "costLedger" (
        "postingDate", "itemLedgerType", "costLedgerType", adjustment,
        "documentType", "documentId", "itemId",
        quantity, cost, "remainingQuantity", "projectId", "companyId"
      ) VALUES (
        v_company_today, 'Output', 'Direct Cost', false,
        'Job Receipt', p_job_id, v_item_id,
        v_stripe_quantities[v_stripe_index], v_layer_cost,
        -- Units issued before the receipt are already gone: only the rest can
        -- still be consumed from this layer.
        v_stripe_quantities[v_stripe_index] - COALESCE(v_stripe_issued_units[v_stripe_index], 0),
        v_stripe_project_ids[v_stripe_index], p_company_id
      );
    END LOOP;
  END IF;

  -- Update item cost
  SELECT "costingMethod", "unitCost", "itemPostingGroupId"
  INTO v_costing_method, v_existing_unit_cost, v_item_posting_group_id
  FROM "itemCost"
  WHERE "itemId" = v_item_id
    AND "companyId" = p_company_id;

  -- Update itemCost.unitCost (skipped for Non-Inventory: a service has no
  -- stocked unit cost; the read above still feeds the dimension inserts below)
  IF v_item_tracking_type IS DISTINCT FROM 'Non-Inventory' AND v_asset_target IS NULL THEN
    v_new_per_unit_cost := v_accumulated_wip_cost / v_quantity_received_to_inventory;

    IF v_costing_method = 'Average' THEN
      SELECT COALESCE(SUM(quantity), 0)
      INTO v_total_qty_on_hand
      FROM "itemLedger"
      WHERE "itemId" = v_item_id
        AND "companyId" = p_company_id;

      v_prior_qty := v_total_qty_on_hand - v_quantity_received_to_inventory;
      v_prior_value := v_prior_qty * COALESCE(v_existing_unit_cost, 0);

      IF v_total_qty_on_hand > 0 THEN
        v_new_unit_cost := (v_prior_value + v_accumulated_wip_cost) / v_total_qty_on_hand;
        UPDATE "itemCost"
        SET "unitCost" = v_new_unit_cost
        WHERE "itemId" = v_item_id
          AND "companyId" = p_company_id;
      END IF;

    ELSIF v_costing_method IN ('FIFO', 'LIFO') THEN
      UPDATE "itemCost"
      SET "unitCost" = v_new_per_unit_cost
      WHERE "itemId" = v_item_id
        AND "companyId" = p_company_id;
    END IF;
  END IF;

  -- Make to Asset: price the assets created above from the swept WIP and link
  -- their transfers to the journal. A Construction in Progress target takes the
  -- whole cost as one CIP cost row and one transfer.
  IF v_asset_target = 'class' THEN
    -- Rounded at persist; the last asset takes the residual so the assets add
    -- up to exactly the WIP the journal debits to the asset account.
    v_per_unit_cost := ROUND(v_accumulated_wip_cost / array_length(v_asset_ids, 1), 5);

    UPDATE "fixedAsset"
    SET "acquisitionCost" = CASE
          WHEN id = v_asset_ids[array_length(v_asset_ids, 1)]
            THEN v_accumulated_wip_cost - v_per_unit_cost * (array_length(v_asset_ids, 1) - 1)
          ELSE v_per_unit_cost
        END,
        "updatedAt" = NOW(),
        "updatedBy" = p_user_id
    WHERE id = ANY(v_asset_ids);

    UPDATE "fixedAssetTransfer"
    SET amount = CASE
          WHEN id = v_transfer_ids[array_length(v_transfer_ids, 1)]
            THEN v_accumulated_wip_cost - v_per_unit_cost * (array_length(v_transfer_ids, 1) - 1)
          ELSE v_per_unit_cost
        END,
        "journalId" = v_journal_id,
        "updatedAt" = NOW(),
        "updatedBy" = p_user_id
    WHERE id = ANY(v_transfer_ids);
  ELSIF v_asset_target = 'asset' THEN
    -- A capital job's sweep row names its project and element. The
    -- projectLedger already holds each cost, so the sweep writes no ledger row.
    INSERT INTO "fixedAssetCipCost" (
      "fixedAssetId", "sourceType", "jobId", amount, "costDate", "journalId", "companyId", "createdBy",
      "projectId", "projectElementId"
    ) VALUES (
      v_job_asset_id, 'Job', p_job_id, v_accumulated_wip_cost, v_company_today, v_journal_id, p_company_id, p_user_id,
      v_project_id, v_project_element_id
    );

    UPDATE "fixedAsset"
    SET "acquisitionCost" = "acquisitionCost" + v_accumulated_wip_cost,
        status = 'Under Construction',
        "updatedAt" = NOW(),
        "updatedBy" = p_user_id
    WHERE id = v_job_asset_id;

    INSERT INTO "fixedAssetTransfer" (
      "transferId", type, "sourceType", "fixedAssetId", "itemId", "jobId",
      "locationId", quantity, "transferDate", amount, "journalId", status,
      "postedAt", "postedBy", "companyId", "createdBy"
    ) VALUES (
      get_next_sequence('fixedAssetTransfer', p_company_id), 'Capitalization', 'Job',
      v_job_asset_id, v_item_id, p_job_id,
      v_job_location_id, v_quantity_received_to_inventory, v_company_today, v_accumulated_wip_cost, v_journal_id, 'Posted',
      NOW(), p_user_id, p_company_id, p_user_id
    );
  END IF;

  -- Insert dimensions on WIP discharge journal lines
  IF v_jl_ids IS NOT NULL AND array_length(v_jl_ids, 1) > 0 THEN
    FOR i IN 1..array_length(v_jl_ids, 1)
    LOOP
      IF v_item_posting_group_id IS NOT NULL AND v_dimension_item_posting_group IS NOT NULL THEN
        INSERT INTO "journalLineDimension" (
          "journalLineId", "dimensionId", "valueId", "companyId"
        ) VALUES (
          v_jl_ids[i], v_dimension_item_posting_group, v_item_posting_group_id, p_company_id
        );
      END IF;

      IF v_dimension_item IS NOT NULL AND v_item_id IS NOT NULL THEN
        INSERT INTO "journalLineDimension" (
          "journalLineId", "dimensionId", "valueId", "companyId"
        ) VALUES (
          v_jl_ids[i], v_dimension_item, v_item_id, p_company_id
        );
      END IF;

      IF v_job_location_id IS NOT NULL AND v_dimension_location IS NOT NULL THEN
        INSERT INTO "journalLineDimension" (
          "journalLineId", "dimensionId", "valueId", "companyId"
        ) VALUES (
          v_jl_ids[i], v_dimension_location, v_job_location_id, p_company_id
        );
      END IF;

      IF v_asset_class_id IS NOT NULL AND v_dimension_fixed_asset_class IS NOT NULL THEN
        INSERT INTO "journalLineDimension" (
          "journalLineId", "dimensionId", "valueId", "companyId"
        ) VALUES (
          v_jl_ids[i], v_dimension_fixed_asset_class, v_asset_class_id, p_company_id
        );
      END IF;
    END LOOP;
  END IF;
END;
$function$;

-- ---------------------------------------------------------------------------
-- The jobs list shows and filters rework jobs: the view gains the job's
-- reworkFromStock flag, as its last column so CREATE OR REPLACE keeps the rest.
CREATE OR REPLACE VIEW "jobs" WITH (SECURITY_INVOKER = true) AS
 WITH job_model AS (
         SELECT j_1.id AS job_id,
            j_1."companyId",
            COALESCE(j_1."modelUploadId", i_1."modelUploadId") AS model_upload_id
           FROM job j_1
             JOIN item i_1 ON j_1."itemId" = i_1.id AND j_1."companyId" = i_1."companyId"
        )
 SELECT j.id,
    j."jobId",
    j."itemId",
    j."unitOfMeasureCode",
    j."customerId",
    j."locationId",
    j.status,
    j."dueDate",
    j."deadlineType",
    j.quantity,
    j."scrapQuantity",
    j."quantityComplete",
    j."quantityShipped",
    j."quantityReceivedToInventory",
    j."salesOrderId",
    j."salesOrderLineId",
    j."quoteId",
    j."quoteLineId",
    j."modelUploadId",
    j.notes,
    j.assignee,
    j."customFields",
    j."companyId",
    j."createdAt",
    j."createdBy",
    j."updatedAt",
    j."updatedBy",
    j.tags,
    j.configuration,
    j."releasedDate",
    j."completedDate",
    j."estimatedTime",
    j."actualTime",
    j."secondsToComplete",
    j."startDate",
    j."storageUnitId",
    j.priority,
    j."projectedCompletionAt",
    j."scheduleOutdatedReason",
    j."scheduleOutdatedAt",
    j."productionQuantity",
    j."fixedAssetClassId",
    j."fixedAssetId",
    jmm.id AS "jobMakeMethodId",
    i.name,
    i."readableIdWithRevision" AS "itemReadableIdWithRevision",
    i.type AS "itemType",
    i.name AS description,
    i."itemTrackingType",
    i.active,
    i."replenishmentSystem",
    mu.id AS "modelId",
    mu."autodeskUrn",
    mu."modelPath",
        CASE
            WHEN i."thumbnailPath" IS NULL AND mu."thumbnailPath" IS NOT NULL THEN mu."thumbnailPath"
            ELSE i."thumbnailPath"
        END AS "thumbnailPath",
    mu.name AS "modelName",
    mu.size AS "modelSize",
    so."salesOrderId" AS "salesOrderReadableId",
    qo."quoteId" AS "quoteReadableId",
    j."reworkFromStock"
   FROM job j
     LEFT JOIN "jobMakeMethod" jmm ON jmm."jobId" = j.id AND jmm."parentMaterialId" IS NULL
     JOIN item i ON j."itemId" = i.id AND j."companyId" = i."companyId"
     LEFT JOIN job_model jm ON j.id = jm.job_id AND j."companyId" = jm."companyId"
     LEFT JOIN "modelUpload" mu ON mu.id = jm.model_upload_id
     LEFT JOIN "salesOrder" so ON j."salesOrderId" = so.id AND j."companyId" = so."companyId"
     LEFT JOIN quote qo ON j."quoteId" = qo.id AND j."companyId" = qo."companyId";

-- ---------------------------------------------------------------------------
-- A rule has one list of approvers. The default approver was one more person
-- who could approve, with no other effect: they join the list, then the column
-- goes. The guard lets a failed deploy run this again.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'approvalRule'
      AND column_name = 'defaultApproverId'
  ) THEN
    UPDATE "approvalRule"
    SET "approverGroupIds" =
      array_append(COALESCE("approverGroupIds", ARRAY[]::TEXT[]), "defaultApproverId")
    WHERE "defaultApproverId" IS NOT NULL
      AND NOT ("defaultApproverId" = ANY (COALESCE("approverGroupIds", ARRAY[]::TEXT[])));
  END IF;
END $$;

ALTER TABLE "approvalRule" DROP COLUMN IF EXISTS "defaultApproverId";
