-- Methods editor redesign (.ai/specs/2026-12-09-methods-editor-redesign.md).
--
-- methodRevision: one row per commit to a method root (make, quote or job).
-- methodVersionSnapshot: the immutable content of a released item method version.
-- methodDraft: one private, unsaved draft per user and method root.
-- *MaterialUse: the point of use of a kit part. Only the kit line's supply
-- point counts quantity; a use never adds demand or issue.
--
-- RLS ships through the authz manifest (packages/database/src/authz/manifest.ts).
-- This migration adds no trigger.

SET lock_timeout = '5s';

DO $$ BEGIN
  CREATE TYPE "methodRevisionSource" AS ENUM ('Editor', 'API', 'Sync', 'Copy', 'Upgrade', 'Change Notice');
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
