-- A line feeder with no stock to deliver asks purchasing for the part from
-- the material request itself. The requisition points at that request, and a
-- request has one live requisition at a time: the index refuses a second, so
-- two feeders tapping at once make one. A dismissed or cancelled requisition
-- frees the request to ask again.

SET lock_timeout = '5s';

ALTER TABLE "purchaseRequisition"
  ADD COLUMN IF NOT EXISTS "materialRequestId" TEXT;

DO $$ BEGIN
  ALTER TABLE "purchaseRequisition"
    ADD CONSTRAINT "purchaseRequisition_materialRequestId_fkey"
    FOREIGN KEY ("materialRequestId", "companyId")
    REFERENCES "materialRequest"("id", "companyId")
    ON DELETE SET NULL ("materialRequestId");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "purchaseRequisition_materialRequestId_key"
  ON "purchaseRequisition" ("materialRequestId", "companyId")
  WHERE "materialRequestId" IS NOT NULL AND "status" = 'Open';

-- The foreign key's own lookup: a material request's delete finds every
-- requisition that names it, closed ones too, which the index above skips.
CREATE INDEX IF NOT EXISTS "purchaseRequisition_materialRequestId_idx"
  ON "purchaseRequisition" ("materialRequestId")
  WHERE "materialRequestId" IS NOT NULL;

NOTIFY pgrst, 'reload schema';

RESET lock_timeout;
