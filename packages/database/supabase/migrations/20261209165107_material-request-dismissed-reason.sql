-- A dismissed material request says why, as a dismissed purchase requisition
-- does: the requester sees the reason. Its own migration, because a CHECK
-- cannot name 'Dismissed' in the transaction that added the enum value.
ALTER TABLE "materialRequest"
  ADD COLUMN IF NOT EXISTS "dismissedReason" TEXT;

ALTER TABLE "materialRequest"
  DROP CONSTRAINT IF EXISTS "materialRequest_dismissedReason_check";
ALTER TABLE "materialRequest"
  ADD CONSTRAINT "materialRequest_dismissedReason_check"
  CHECK (("status" = 'Dismissed') = ("dismissedReason" IS NOT NULL));
