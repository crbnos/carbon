ALTER TABLE "approvalRequest" ADD COLUMN IF NOT EXISTS "approverId" TEXT;

ALTER TABLE "approvalRequest"
  DROP CONSTRAINT IF EXISTS "approvalRequest_approverId_fkey";

ALTER TABLE "approvalRequest"
  ADD CONSTRAINT "approvalRequest_approverId_fkey"
  FOREIGN KEY ("approverId") REFERENCES "user"("id") ON DELETE SET NULL;
