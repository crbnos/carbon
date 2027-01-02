-- One print record per tag per print job: a deliver event that arrives twice
-- records the print once. A download has no print job, and NULLs are
-- distinct, so every download still adds its own row.

SET lock_timeout = '5s';

CREATE UNIQUE INDEX IF NOT EXISTS "partialIdTagPrint_companyId_partialIdTagId_printJobId_key"
  ON "partialIdTagPrint" ("companyId", "partialIdTagId", "printJobId");

RESET lock_timeout;
