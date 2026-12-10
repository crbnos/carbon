-- Shop-floor gates (spec 2026-12-09-shop-floor-sequencing §2, §3).
--
-- stepOrderPolicy: whether a Start on an operation whose direct predecessors
-- are not Done or Canceled is allowed (Off), confirmed (Warn) or refused
-- (Block). requirePauseReason: an operator's own Pause press must name a
-- pauseReason. Both default off, so nothing changes until a company opts in.

ALTER TABLE "companySettings"
  ADD COLUMN IF NOT EXISTS "stepOrderPolicy" TEXT NOT NULL DEFAULT 'Off'
  CHECK ("stepOrderPolicy" IN ('Off', 'Warn', 'Block'));

ALTER TABLE "companySettings"
  ADD COLUMN IF NOT EXISTS "requirePauseReason" BOOLEAN NOT NULL DEFAULT false;

-- The company's list of reasons for pausing a timer, shaped like scrapReason.
CREATE TABLE IF NOT EXISTS "pauseReason" (
  "id" TEXT NOT NULL DEFAULT id('psr'),
  "name" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "customFields" JSONB,
  "createdBy" TEXT NOT NULL REFERENCES "user"("id") ON DELETE RESTRICT,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  "updatedBy" TEXT REFERENCES "user"("id") ON DELETE RESTRICT,
  "updatedAt" TIMESTAMP WITH TIME ZONE,
  CONSTRAINT "pauseReason_pkey" PRIMARY KEY ("id", "companyId"),
  CONSTRAINT "pauseReason_companyId_fkey" FOREIGN KEY ("companyId")
    REFERENCES "company"("id") ON DELETE CASCADE
);

ALTER TABLE "pauseReason" DROP CONSTRAINT IF EXISTS "pauseReason_name_unique";
ALTER TABLE "pauseReason"
  ADD CONSTRAINT "pauseReason_name_unique" UNIQUE ("companyId", "name");

CREATE INDEX IF NOT EXISTS "pauseReason_companyId_idx" ON "pauseReason" ("companyId");
CREATE INDEX IF NOT EXISTS "pauseReason_createdBy_idx" ON "pauseReason" ("createdBy");
CREATE INDEX IF NOT EXISTS "pauseReason_updatedBy_idx" ON "pauseReason" ("updatedBy")
  WHERE "updatedBy" IS NOT NULL;

-- The reason an operator gave when they paused this event. A reason in use
-- cannot be deleted (as productionQuantity.scrapReasonId).
ALTER TABLE "productionEvent" ADD COLUMN IF NOT EXISTS "pauseReasonId" TEXT;
ALTER TABLE "productionEvent" DROP CONSTRAINT IF EXISTS "productionEvent_pauseReasonId_fkey";
ALTER TABLE "productionEvent"
  ADD CONSTRAINT "productionEvent_pauseReasonId_fkey"
  FOREIGN KEY ("pauseReasonId", "companyId")
  REFERENCES "pauseReason"("id", "companyId") ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS "productionEvent_pauseReasonId_idx"
  ON "productionEvent" ("pauseReasonId", "companyId")
  WHERE "pauseReasonId" IS NOT NULL;
