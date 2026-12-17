-- A retried submit finds the request its first call opened.
ALTER TABLE "methodChangeRequest" ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "methodChangeRequest_idempotencyKey_key"
  ON "methodChangeRequest" ("companyId", "createdBy", "idempotencyKey")
  WHERE "idempotencyKey" IS NOT NULL;
