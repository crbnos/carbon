-- Each partial ID tag names the log it tags: the Production quantity the MES
-- Log Completed dialog just recorded. The save checks the log (its operation,
-- its operator, its quantity), and one log gets at most one set of tags.
--
-- Nullable: the ERP can delete a log to correct it (`deleteProductionQuantity`),
-- and the tags printed for it stay, to be found and voided. Tags saved before
-- this column have none.

-- Adding the foreign key locks productionQuantity, which every log writes.
SET lock_timeout = '5s';

ALTER TABLE "partialIdTag" ADD COLUMN IF NOT EXISTS "productionQuantityId" TEXT;

ALTER TABLE "partialIdTag" DROP CONSTRAINT IF EXISTS "partialIdTag_productionQuantityId_fkey";
ALTER TABLE "partialIdTag" ADD CONSTRAINT "partialIdTag_productionQuantityId_fkey"
  FOREIGN KEY ("productionQuantityId") REFERENCES "productionQuantity"("id")
  ON DELETE SET NULL;

-- One set of tags per log: a second set, even one racing the first under
-- another save key, fails here on container 1. Leads with the log, so it is
-- also the foreign key's index.
CREATE UNIQUE INDEX IF NOT EXISTS "partialIdTag_productionQuantityId_containerNumber_key"
  ON "partialIdTag" ("productionQuantityId", "containerNumber")
  WHERE "productionQuantityId" IS NOT NULL;

-- Only the service role and a dataset load insert a tag, and both may write
-- the sequence; get_next_sequence is a definer function of its own. Nothing
-- here needs to see past row-level security.
ALTER FUNCTION set_partial_id_tag_readable_id_on_insert() SECURITY INVOKER;

-- Covered by "partialIdTag_partialIdTagId_companyId_key" (companyId, partialIdTagId).
DROP INDEX IF EXISTS "partialIdTag_companyId_idx";
-- Covered by "partialIdTagPrint_companyId_partialIdTagId_printJobId_key"
-- (companyId, partialIdTagId, printJobId): the foreign key's lookup is
-- equality on both of its leading columns.
DROP INDEX IF EXISTS "partialIdTagPrint_partialIdTagId_companyId_idx";

RESET lock_timeout;
