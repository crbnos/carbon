-- A requester who no longer needs what they asked for cancels the request,
-- as one cancels a purchase requisition; a line feeder dismisses one instead.
-- Neither moves stock. "updatedBy" and "updatedAt" record who and when.
ALTER TYPE "materialRequestStatus" ADD VALUE IF NOT EXISTS 'Cancelled';

-- The board's history lists a location's requests of one status, most
-- recently closed first.
CREATE INDEX IF NOT EXISTS "materialRequest_history_idx"
  ON "materialRequest" ("companyId", "locationId", "status", "updatedAt" DESC);
