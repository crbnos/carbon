-- MRP can create an item's Make jobs itself, per location. Off keeps today's
-- behaviour (MRP only suggests); Create makes Planned jobs from the suggestions;
-- Create and release also releases them. A job MRP made is marked, so the
-- planner can tell it from one a person made.
DO $$ BEGIN
  CREATE TYPE "itemAutoCreateJobs" AS ENUM ('Off', 'Create', 'Create and release');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "itemPlanning"
  ADD COLUMN IF NOT EXISTS "autoCreateJobs" "itemAutoCreateJobs" NOT NULL DEFAULT 'Off';

ALTER TABLE "job"
  ADD COLUMN IF NOT EXISTS "createdByMrp" BOOLEAN NOT NULL DEFAULT false;
