-- A feed can confirm a file row without creating a second transaction.
-- Previously skipped observations cannot be recovered from the import count.
ALTER TABLE public."bankStatementLine"
  ADD COLUMN IF NOT EXISTS "feedConfirmedAt" TIMESTAMPTZ;
