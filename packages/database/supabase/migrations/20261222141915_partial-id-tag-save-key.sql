-- The key the MES Log Completed dialog sends with one save of a log's tags.
-- Try again resends it, so a save that committed but whose answer was lost
-- answers the tags it saved instead of saving them again under new numbers.
-- NULL for tags saved before the key, and in the demo datasets.

SET lock_timeout = '5s';

ALTER TABLE "partialIdTag" ADD COLUMN IF NOT EXISTS "saveKey" TEXT;

-- One tag per container of a save: a resend that races the first save fails
-- here and reads the first save's tags.
CREATE UNIQUE INDEX IF NOT EXISTS "partialIdTag_companyId_saveKey_containerNumber_key"
  ON "partialIdTag" ("companyId", "saveKey", "containerNumber")
  WHERE "saveKey" IS NOT NULL;

RESET lock_timeout;
