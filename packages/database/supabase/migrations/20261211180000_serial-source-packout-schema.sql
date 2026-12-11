-- Additive schema for component serial carry-through on pack-out jobs.
-- All additions have neutral defaults so existing methods, jobs and historical serials
-- require no backfill and older builds continue working on ordinary jobs.
SET lock_timeout = '5s';

-- Method / quote / job material opt-in mark (default off).
ALTER TABLE public."methodMaterial"
  ADD COLUMN IF NOT EXISTS "isSerialSource" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public."quoteMaterial"
  ADD COLUMN IF NOT EXISTS "isSerialSource" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public."jobMaterial"
  ADD COLUMN IF NOT EXISTS "isSerialSource" BOOLEAN NOT NULL DEFAULT false;

-- Correction rows share methodMaterial and cannot be marked as a serial source.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'methodMaterial_serial_source_not_correction'
  ) THEN
    ALTER TABLE public."methodMaterial"
      ADD CONSTRAINT "methodMaterial_serial_source_not_correction"
      CHECK (NOT "isSerialSource" OR "methodCorrectionId" IS NULL);
  END IF;
END
$$;

-- A serial source fits exactly one component to each finished unit, whatever
-- writer saves the row.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'methodMaterial_serial_source_quantity_one') THEN
    ALTER TABLE public."methodMaterial"
      ADD CONSTRAINT "methodMaterial_serial_source_quantity_one"
      CHECK (NOT "isSerialSource" OR quantity = 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quoteMaterial_serial_source_quantity_one') THEN
    ALTER TABLE public."quoteMaterial"
      ADD CONSTRAINT "quoteMaterial_serial_source_quantity_one"
      CHECK (NOT "isSerialSource" OR quantity = 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'jobMaterial_serial_source_quantity_one') THEN
    ALTER TABLE public."jobMaterial"
      ADD CONSTRAINT "jobMaterial_serial_source_quantity_one"
      CHECK (NOT "isSerialSource" OR quantity = 1);
  END IF;
END
$$;

-- Enforce at most one serial source per root method version, quote method, and job method
-- even under concurrent edits.
CREATE UNIQUE INDEX IF NOT EXISTS "methodMaterial_one_serial_source"
  ON public."methodMaterial" ("companyId", "makeMethodId")
  WHERE "isSerialSource" AND "methodCorrectionId" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "quoteMaterial_one_serial_source"
  ON public."quoteMaterial" ("companyId", "quoteMakeMethodId")
  WHERE "isSerialSource";

CREATE UNIQUE INDEX IF NOT EXISTS "jobMaterial_one_serial_source"
  ON public."jobMaterial" ("companyId", "jobMakeMethodId")
  WHERE "isSerialSource";

-- Track delivered tracked entity IDs on resolved material requests so a retry
-- with a different serial/lot cannot silently match a prior quantity-one delivery.
ALTER TABLE public."materialRequest"
  ADD COLUMN IF NOT EXISTS "deliveredTrackedEntityIds" TEXT[];

-- Durable active & historical binding between a consumed serial component and
-- the specific job output that inherits its label.
CREATE TABLE IF NOT EXISTS public."jobUnitPairing" (
  "id" TEXT NOT NULL DEFAULT id('jup'),
  "companyId" TEXT NOT NULL REFERENCES public.company(id) ON DELETE CASCADE,
  "jobId" TEXT NOT NULL REFERENCES public.job(id) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED,
  "jobMaterialId" TEXT REFERENCES public."jobMaterial"(id) ON DELETE SET NULL,
  "sourceId" TEXT NOT NULL REFERENCES public."trackedEntity"(id) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED,
  "outputId" TEXT NOT NULL REFERENCES public."trackedEntity"(id) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED,
  "serial" TEXT NOT NULL CHECK (btrim(serial) <> ''),
  -- Preserves an already matching manual output serial when the issue is undone.
  "assignedSerial" BOOLEAN NOT NULL DEFAULT true,
  "releasedAt" TIMESTAMPTZ,
  -- Durable attempt identity and normalized payload for exact replay reconciliation.
  "attemptId" TEXT,
  "attemptPayload" JSONB,
  -- Immutable booked cost of the source issue (including 0) and its costLedger link.
  "bookedIssueCost" NUMERIC,
  "bookedCostLedgerId" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "createdBy" TEXT NOT NULL REFERENCES public."user"(id) ON DELETE RESTRICT,
  "updatedAt" TIMESTAMPTZ,
  "updatedBy" TEXT REFERENCES public."user"(id) ON DELETE RESTRICT,
  PRIMARY KEY ("id", "companyId"),
  CHECK ("sourceId" <> "outputId"),
  -- A method replacement can clear jobMaterialId only on released history; an active
  -- pairing cannot lose its material row.
  CHECK ("jobMaterialId" IS NOT NULL OR "releasedAt" IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS "jobUnitPairing_active_source"
  ON public."jobUnitPairing" ("companyId", "sourceId")
  WHERE "releasedAt" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "jobUnitPairing_active_output"
  ON public."jobUnitPairing" ("companyId", "outputId")
  WHERE "releasedAt" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "jobUnitPairing_attempt"
  ON public."jobUnitPairing" ("companyId", "attemptId")
  WHERE "attemptId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "jobUnitPairing_job"
  ON public."jobUnitPairing" ("companyId", "jobId");
CREATE INDEX IF NOT EXISTS "jobUnitPairing_material"
  ON public."jobUnitPairing" ("jobMaterialId");
-- A resolved material request's replay check finds its pairing by the
-- request, which outlives the material line it fitted.
CREATE INDEX IF NOT EXISTS "jobUnitPairing_materialRequest"
  ON public."jobUnitPairing" ("companyId", ("attemptPayload"->>'materialRequestId'));
CREATE INDEX IF NOT EXISTS "jobUnitPairing_source"
  ON public."jobUnitPairing" ("sourceId");
CREATE INDEX IF NOT EXISTS "jobUnitPairing_output"
  ON public."jobUnitPairing" ("outputId");
CREATE INDEX IF NOT EXISTS "jobUnitPairing_createdBy"
  ON public."jobUnitPairing" ("createdBy");
CREATE INDEX IF NOT EXISTS "jobUnitPairing_updatedBy"
  ON public."jobUnitPairing" ("updatedBy");

ALTER TABLE public."jobUnitPairing" ENABLE ROW LEVEL SECURITY;

-- Durable receipt confirmation results so partial/final replays return their
-- original outcome even after the job closes, and post-commit cleanup retries
-- exactly once on failure without re-posting stock or journals.
CREATE TABLE IF NOT EXISTS public."jobReceiptConfirmation" (
  "id" TEXT NOT NULL DEFAULT id('jrc'),
  "companyId" TEXT NOT NULL REFERENCES public.company(id) ON DELETE CASCADE,
  "jobId" TEXT NOT NULL REFERENCES public.job(id) ON DELETE CASCADE,
  "confirmationHash" TEXT NOT NULL,
  "isFinal" BOOLEAN NOT NULL,
  "receivedUnitIds" TEXT[] NOT NULL DEFAULT '{}'::text[],
  "cleanupCompletedAt" TIMESTAMPTZ,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "createdBy" TEXT NOT NULL REFERENCES public."user"(id) ON DELETE RESTRICT,
  "updatedAt" TIMESTAMPTZ,
  "updatedBy" TEXT REFERENCES public."user"(id) ON DELETE RESTRICT,
  PRIMARY KEY ("id", "companyId"),
  UNIQUE ("companyId", "jobId", "confirmationHash")
);

CREATE INDEX IF NOT EXISTS "jobReceiptConfirmation_job"
  ON public."jobReceiptConfirmation" ("companyId", "jobId");
CREATE INDEX IF NOT EXISTS "jobReceiptConfirmation_createdBy"
  ON public."jobReceiptConfirmation" ("createdBy");
CREATE INDEX IF NOT EXISTS "jobReceiptConfirmation_updatedBy"
  ON public."jobReceiptConfirmation" ("updatedBy");

ALTER TABLE public."jobReceiptConfirmation" ENABLE ROW LEVEL SECURITY;

-- Set when a job is made whose method is copied to it next, or from a method
-- that marks a serial source; cleared by a copy of its bill of material that
-- succeeds, after which the job's own lines say whether it is pack-out. The
-- item's method may change in between, so the job keeps the fact itself.
ALTER TABLE public."job"
  ADD COLUMN IF NOT EXISTS "serialSourceMethodPending" BOOLEAN NOT NULL DEFAULT false;

-- True when the job has a root serial-source material snapshot or already holds
-- pairing history (active or released). Independent of itemSerialSequence so a
-- marked job never spends destination sequence numbers. A job whose method copy
-- failed counts as paired until Get Method succeeds, so it is neither numbered
-- nor received as an ordinary job. Only the job's own state counts: an edit to
-- its item's method does not change an existing job.
CREATE OR REPLACE FUNCTION public.job_requires_serial_pairing(p_job_id text, p_company_id text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM "jobUnitPairing" p
    WHERE p."companyId" = p_company_id AND p."jobId" = p_job_id
  ) OR EXISTS (
    SELECT 1 FROM job j
    WHERE j.id = p_job_id
      AND j."companyId" = p_company_id
      AND j."serialSourceMethodPending"
  ) OR EXISTS (
    SELECT 1
    FROM "jobMakeMethod" mm
    JOIN "jobMaterial" m
      ON m."jobMakeMethodId" = mm.id
     AND m."jobId" = mm."jobId"
     AND m."companyId" = mm."companyId"
    WHERE mm."companyId" = p_company_id
      AND mm."jobId" = p_job_id
      AND mm."parentMaterialId" IS NULL
      AND m."isSerialSource"
  );
$$;

NOTIFY pgrst, 'reload schema';
RESET lock_timeout;
