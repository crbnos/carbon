-- Approval moves from each save to a Draft method version to its release:
-- under an approval rule, making a version Active is one request.

ALTER TYPE "approvalDocumentType" ADD VALUE IF NOT EXISTS 'methodRelease';

-- What changed in the version and why, written when its release is asked for
-- or made. It stays on the version as its release note.
ALTER TABLE "makeMethod"
  ADD COLUMN IF NOT EXISTS "releaseNote" TEXT;
