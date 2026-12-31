-- Existing connections passed the original Item check before storage.
ALTER TABLE public."bankFeedConnection"
  ADD COLUMN IF NOT EXISTS "validationPending" BOOLEAN NOT NULL DEFAULT FALSE
    CHECK (NOT "validationPending" OR "status" = 'reconnect');

-- Preserve the provider evidence and the original and replacement openings.
-- A provider withdrawal has a review instead of opening coverage.
ALTER TABLE public."bankStatementLine"
  ADD COLUMN IF NOT EXISTS "openingCoverage" JSONB
    CHECK ("openingCoverage" IS NULL OR "matchStatus" = 'Excluded');
