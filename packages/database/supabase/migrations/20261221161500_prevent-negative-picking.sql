ALTER TABLE "companySettings"
ADD COLUMN IF NOT EXISTS "preventNegativePicking" BOOLEAN NOT NULL DEFAULT false;
